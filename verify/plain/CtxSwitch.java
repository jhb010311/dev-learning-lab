import java.lang.management.ManagementFactory;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.LongAdder;

// "스레드 수와 컨텍스트 스위칭" 실습의 측정 프로그램. 리눅스에서, CPU 코어 수를 정해 준 채로 실행한다(ctx_probe.js가 Docker의 --cpuset-cpus로 정한다).
// 고정 크기 스레드 풀에 작업을 쌓아 두고(화면의 코드와 같은 구조), 1초 단위로 다음을 잰다.
//   - 끝난 작업 수, 작업 하나가 스레드에서 시작해 끝날 때까지 걸린 시간의 평균
//   - 프로세스가 쓴 CPU 시간 ÷ (측정 시간 x 코어 수) = CPU 사용률
//   - 컨텍스트 스위칭 횟수: 리눅스 커널이 스레드마다 세어 /proc/self/task/<스레드>/status에 적어 두는
//     voluntary_ctxt_switches(스스로 CPU를 내놓은 횟수)와 nonvoluntary_ctxt_switches(쓰던 중에 밀려난 횟수)의 합
// 같은 컴퓨터에서 다른 프로그램이 함께 돌면 잠깐씩 느려지므로, 잰 구간 가운데 끝난 작업이 가장 많았던 연속 3초의 값을 낸다.
// 작업: cpu = 정해진 양의 계산(혼자 돌리면 약 10ms) / io = 같은 계산 뒤 Thread.sleep(90)
// 실행: java CtxSwitch <측정 초> <스레드 수,스레드 수,...>
public class CtxSwitch {
    static final int SPAN = 3;
    // 작업 하나의 계산량(반복 횟수). 측정에 쓴 컴퓨터에서 다른 프로그램의 방해가 없을 때 약 10ms 걸리는 양으로, 모든 실행에서 같은 값을 쓴다.
    static final long ITERS = 14_000_000L;
    static volatile long sink;
    static void work(long iters) { long s = 0; for (long i = 0; i < iters; i++) s += i * 31L ^ s >>> 3; sink = s; }

    static long[] switches() throws Exception {
        long vol = 0, non = 0;
        try (DirectoryStream<Path> ds = Files.newDirectoryStream(Path.of("/proc/self/task"))) {
            for (Path p : ds) {
                try { for (String line : Files.readAllLines(p.resolve("status"))) { if (line.startsWith("voluntary_ctxt_switches")) vol += Long.parseLong(line.split("\\s+")[1]); else if (line.startsWith("nonvoluntary_ctxt_switches")) non += Long.parseLong(line.split("\\s+")[1]); } }
                catch (java.io.IOException gone) { }              // 그사이 끝난 스레드
            }
        }
        return new long[] { vol, non };
    }

    static String measure(int cores, int threads, boolean io, long itersFor10ms, int seconds) throws Exception {
        LongAdder[] done = new LongAdder[seconds], latencyNs = new LongAdder[seconds];
        for (int i = 0; i < seconds; i++) { done[i] = new LongAdder(); latencyNs[i] = new LongAdder(); }
        long warmNs = 2_000_000_000L, start = System.nanoTime(), from = start + warmNs, until = from + seconds * 1_000_000_000L;
        ExecutorService pool = Executors.newFixedThreadPool(threads);
        Runnable task = () -> {
            long t0 = System.nanoTime();
            if (t0 >= until) return;
            work(itersFor10ms);                                                    // 계산 약 10ms
            if (io) { try { Thread.sleep(90); } catch (InterruptedException e) { return; } }   // 외부 응답을 기다리는 시간
            long t1 = System.nanoTime();
            if (t1 >= from && t1 < until) { int sec = (int) ((t1 - from) / 1_000_000_000L); done[sec].increment(); latencyNs[sec].add(t1 - t0); }   // 끝난 시각이 속한 1초 칸에 센다
        };
        int total = (int) ((warmNs / 1e9 + seconds + 1) * (io ? Math.min(threads * 10.0, cores * 100.0) : cores * 100.0) * 1.6) + threads * 4;
        for (int i = 0; i < total; i++) pool.submit(task);                        // 작업을 큐에 쌓아 둔다
        var os = (com.sun.management.OperatingSystemMXBean) ManagementFactory.getOperatingSystemMXBean();
        long[] cpu = new long[seconds + 1], wall = new long[seconds + 1]; long[][] sw = new long[seconds + 1][];
        for (int k = 0; k <= seconds; k++) {                                       // 1초마다 CPU 시간과 컨텍스트 스위칭 횟수를 읽어 둔다
            Thread.sleep(Math.max(0, (from + k * 1_000_000_000L - System.nanoTime()) / 1_000_000));
            cpu[k] = os.getProcessCpuTime(); wall[k] = System.nanoTime(); sw[k] = switches();
        }
        pool.shutdownNow(); pool.awaitTermination(30, TimeUnit.SECONDS);
        int best = 0; long bestN = -1;
        for (int k = 0; k + SPAN <= seconds; k++) { long n = 0; for (int i = k; i < k + SPAN; i++) n += done[i].sum(); if (n > bestN) { bestN = n; best = k; } }
        long lat = 0; for (int i = best; i < best + SPAN; i++) lat += latencyNs[i].sum();
        double w = (wall[best + SPAN] - wall[best]) / 1e9;
        return String.format("%.1f|%.1f|%.2f|%.0f|%.0f", bestN / (double) SPAN, (cpu[best + SPAN] - cpu[best]) / 1e9 / w / cores * 100, bestN == 0 ? 0 : lat / (double) bestN / 1e6,
            (sw[best + SPAN][0] - sw[best][0]) / w, (sw[best + SPAN][1] - sw[best][1]) / w);
    }

    public static void main(String[] args) throws Exception {
        int seconds = Integer.parseInt(args[0]), cores = Runtime.getRuntime().availableProcessors();
        for (int i = 0; i < 200; i++) work(2_000_000);                               // JIT 워밍업
        long itersFor10ms = ITERS;
        System.out.println("# cores=" + cores + " 작업 하나의 계산=반복 " + itersFor10ms + "번 java=" + Runtime.version() + " os=" + System.getProperty("os.name") + " " + System.getProperty("os.version"));
        for (String kind : new String[] { "cpu", "io" }) for (String th : args[1].split(",")) {
            // 초당 처리량 | CPU 사용률(%) | 작업 하나의 평균 시간(ms) | 초당 자발적 스위칭 | 초당 비자발적 스위칭
            System.out.println(cores + "|" + th + "|" + kind + " => " + measure(cores, Integer.parseInt(th), kind.equals("io"), itersFor10ms, seconds));
        }
    }
}
