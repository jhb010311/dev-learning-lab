import java.io.PrintWriter;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;

import io.github.bucket4j.Bucket;
import io.github.bucket4j.TimeMeter;
import redis.clients.jedis.Jedis;

// "요청 수 제한" 실습의 화면 코드(RateLimitScreen.java, ratelimit_run.js가 만든다)를 실제 Redis와 Bucket4j로 실행한다.
// 인자: Redis 호스트, Redis 포트, 요청 시각표 파일(패턴 이름과 밀리초 목록), 결과 파일, 화면 코드의 sha256(결과 파일 첫 줄에 적는다), real을 되풀이할 횟수
// ratelimit_run.js가 Redis와 같은 Docker 네트워크의 eclipse-temurin:21-jre 컨테이너 안에서 실행한다(왕복이 1밀리초보다 훨씬 짧아 요청이 정한 밀리초에 처리된다).
// 줄 모양
//   logical|알고리즘|패턴 => 시각(ms):응답:관찰값, ...
//   real|회차|알고리즘|패턴 => 시각(ms):응답:관찰값:늦은 정도(ms), ...
//   par|알고리즘|패턴 => 시각(ms):그 시각에 보낸 수:통과한 수, ...
//   concurrent|알고리즘 => 반복마다 통과한 수 (sliding3은 비교용: 명령 세 개를 따로 보내는 슬라이딩 윈도)
// 관찰값: 고정 윈도는 그 요청 뒤의 카운터 값(GET), 슬라이딩 윈도는 코드가 본 "직전 1초의 기록 수"(요청 뒤의 ZCARD에서 방금 넣은 것을 뺀 값),
//         토큰 버킷은 요청 직전에 쓸 수 있는 토큰 수(getAvailableTokens, 정수).
public class RateLimitProbe {
    static final String[] ALGOS = { "fixed", "sliding", "bucket" };

    static void waitUntil(long targetMs) throws InterruptedException {
        long d = targetMs - System.currentTimeMillis();
        if (d > 3) Thread.sleep(d - 3);
        while (System.currentTimeMillis() < targetMs) Thread.onSpinWait();
    }

    public static void main(String[] args) throws Exception {
        String host = args[0];
        int port = Integer.parseInt(args[1]), rounds = Integer.parseInt(args[5]);
        Map<String, long[]> plan = new LinkedHashMap<>();
        for (String line : Files.readAllLines(Path.of(args[2]), StandardCharsets.UTF_8)) {
            if (line.isBlank()) continue;
            String[] p = line.trim().split(" ");
            String[] ts = p[1].split(",");
            long[] t = new long[ts.length];
            for (int i = 0; i < ts.length; i++) t[i] = Long.parseLong(ts[i]);
            plan.put(p[0], t);
        }
        List<String> out = new ArrayList<>();
        try (Jedis redis = new Jedis(host, port); Jedis watch = new Jedis(host, port)) {
            String ver = "?";
            for (String s : redis.info("server").split("\r?\n")) if (s.startsWith("redis_version:")) ver = s.substring(14).trim();
            out.add("# redis " + ver + " | jedis " + jar(Jedis.class) + " | bucket4j " + jar(Bucket.class) + " | java " + System.getProperty("java.version") + " | code " + args[4]);

            // 1. logical: 시각표의 시각을 now와 Bucket4j의 시계에 넣는다. 요청은 실제로 그 시각에 보낸다(EXPIRE는 실제 시간으로 돈다)
            for (String algo : ALGOS) for (Map.Entry<String, long[]> e : plan.entrySet()) {
                redis.flushDB();
                String user = "L-" + algo + "-" + e.getKey();
                long base = (System.currentTimeMillis() / 1000 + 2) * 1000;
                AtomicLong clockMs = new AtomicLong(base);
                TimeMeter clock = new TimeMeter() {
                    public long currentTimeNanos() { return clockMs.get() * 1_000_000L; }
                    public boolean isWallClockBased() { return true; }
                };
                waitUntil(base);
                Bucket bucket = algo.equals("bucket") ? RateLimitScreen.newBucket(clock) : null;
                StringBuilder sb = new StringBuilder();
                long[] ts = e.getValue();
                for (int i = 0; i < ts.length; i++) {
                    waitUntil(base + ts[i]);
                    long now = base + ts[i];
                    clockMs.set(now);
                    sb.append(i == 0 ? "" : ",").append(ts[i]).append(':').append(call(algo, redis, watch, bucket, user, now, "req-" + i));
                }
                out.add("logical|" + algo + "|" + e.getKey() + " => " + sb);
            }

            // 2. real: 화면의 코드 그대로. now는 그 순간의 System.currentTimeMillis(), Bucket4j는 기본 시계
            for (int round = 1; round <= rounds; round++) for (String algo : ALGOS) for (Map.Entry<String, long[]> e : plan.entrySet()) {
                redis.flushDB();
                String user = "R" + round + "-" + algo + "-" + e.getKey();
                long base = (System.currentTimeMillis() / 1000 + 2) * 1000;
                waitUntil(base);
                Bucket bucket = algo.equals("bucket") ? RateLimitScreen.newBucket() : null;
                StringBuilder sb = new StringBuilder();
                long[] ts = e.getValue();
                for (int i = 0; i < ts.length; i++) {
                    waitUntil(base + ts[i]);
                    long now = System.currentTimeMillis();
                    sb.append(i == 0 ? "" : ",").append(ts[i]).append(':').append(call(algo, redis, watch, bucket, user, now, "req-" + i)).append(':').append(now - base - ts[i]);
                }
                out.add("real|" + round + "|" + algo + "|" + e.getKey() + " => " + sb);
            }

            final int N = 12, REPS = 20;
            Jedis[] conns = new Jedis[N];
            for (int i = 0; i < N; i++) conns[i] = new Jedis(host, port);

            // 3. par: logical과 같되 같은 시각의 요청은 스레드 여러 개가 각자의 연결로 동시에 처리한다. 시각마다 "시각:보낸 수:통과한 수"
            for (String algo : ALGOS) for (Map.Entry<String, long[]> e : plan.entrySet()) {
                redis.flushDB();
                String user = "P-" + algo + "-" + e.getKey();
                long base = (System.currentTimeMillis() / 1000 + 2) * 1000;
                AtomicLong clockMs = new AtomicLong(base);
                TimeMeter clock = new TimeMeter() {
                    public long currentTimeNanos() { return clockMs.get() * 1_000_000L; }
                    public boolean isWallClockBased() { return true; }
                };
                waitUntil(base);
                Bucket bucket = algo.equals("bucket") ? RateLimitScreen.newBucket(clock) : null;
                StringBuilder sb = new StringBuilder();
                long[] ts = e.getValue();
                for (int i = 0; i < ts.length; ) {
                    int j = i;
                    while (j < ts.length && ts[j] == ts[i]) j++;
                    waitUntil(base + ts[i]);
                    long now = base + ts[i];
                    clockMs.set(now);
                    int pass = together(algo, conns, j - i, bucket, user, now, "req-" + i + "-");
                    sb.append(i == 0 ? "" : ",").append(ts[i]).append(':').append(j - i).append(':').append(pass);
                    i = j;
                }
                out.add("par|" + algo + "|" + e.getKey() + " => " + sb);
            }

            // 4. concurrent: 빈 상태에서 12건을 스레드 12개가 각자의 연결로 같은 순간에 처리한다. sliding3은 비교용(명령 세 개를 따로 보냄)
            for (String algo : new String[] { "fixed", "sliding", "bucket", "sliding3" }) {
                StringBuilder sb = new StringBuilder();
                for (int rep = 0; rep < REPS; rep++) {
                    redis.flushDB();
                    long now = (System.currentTimeMillis() / 1000) * 1000 + 300;   // 초의 경계에서 떨어진 한 시각을 12건이 함께 쓴다
                    Bucket bucket = algo.equals("bucket") ? RateLimitScreen.newBucket() : null;
                    sb.append(rep == 0 ? "" : ",").append(together(algo, conns, N, bucket, "C-" + algo + "-" + rep, now, "req-"));
                }
                out.add("concurrent|" + algo + " => " + sb);
            }
            for (Jedis c : conns) c.close();
            redis.flushDB();
        }
        try (PrintWriter w = new PrintWriter(Files.newBufferedWriter(Path.of(args[3]), StandardCharsets.UTF_8))) { for (String s : out) w.println(s); }
    }

    // 비교용: 화면의 스크립트가 하는 세 가지 일을 명령 세 개로 따로 보내는 슬라이딩 윈도(화면에는 없다). 명령 사이에 다른 요청이 끼어들 수 있다
    static String slidingThreeCommands(Jedis redis, String userId, long now, String requestId) {
        String key = "rate:" + userId;
        redis.zremrangeByScore(key, 0, now - 1000);
        if (redis.zcard(key) >= 5) return RateLimitScreen.tooManyRequests();
        redis.zadd(key, now, requestId);
        return "200";
    }

    // 요청 n건을 스레드 n개가 같은 순간에 처리하고, 통과한 수를 돌려준다
    static int together(String algo, Jedis[] conns, int n, Bucket bucket, String user, long now, String idPrefix) throws Exception {
        CyclicBarrier gate = new CyclicBarrier(n);
        AtomicInteger pass = new AtomicInteger();
        Thread[] th = new Thread[n];
        for (int i = 0; i < n; i++) {
            final int k = i;
            th[i] = new Thread(() -> {
                try {
                    gate.await();
                    String r = algo.equals("fixed") ? RateLimitScreen.fixed(conns[k], user, now)
                            : algo.equals("sliding") ? RateLimitScreen.sliding(conns[k], user, now, idPrefix + k)
                            : algo.equals("sliding3") ? slidingThreeCommands(conns[k], user, now, idPrefix + k)
                            : RateLimitScreen.bucket(bucket);
                    if (r.equals("200")) pass.incrementAndGet();
                } catch (Exception ex) { throw new RuntimeException(ex); }
            });
            th[i].start();
        }
        for (Thread t : th) t.join();
        return pass.get();
    }

    // 화면의 코드를 한 번 부르고 "응답:관찰값"을 돌려준다
    static String call(String algo, Jedis redis, Jedis watch, Bucket bucket, String user, long now, String requestId) {
        if (algo.equals("fixed")) {
            String r = RateLimitScreen.fixed(redis, user, now);
            return r + ":" + watch.get("rate:" + user + ":" + (now / 1000));
        }
        if (algo.equals("sliding")) {
            String r = RateLimitScreen.sliding(redis, user, now, requestId);
            return r + ":" + (watch.zcard("rate:" + user) - (r.equals("200") ? 1 : 0));
        }
        long avail = bucket.getAvailableTokens();
        return RateLimitScreen.bucket(bucket) + ":" + avail;
    }

    static String jar(Class<?> c) {
        String v = c.getPackage().getImplementationVersion();
        if (v != null) return v;
        String p = c.getProtectionDomain().getCodeSource().getLocation().getPath();
        return p.substring(p.lastIndexOf('/') + 1).replaceAll("^.*-([0-9][0-9.]*)\\.jar$", "$1");
    }
}
