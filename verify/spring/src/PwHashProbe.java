import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import org.springframework.security.core.SpringSecurityCoreVersion;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;

// "비밀번호 해시" 실습의 열두 가지 조합(저장 방식 4 x cost 3)을 실제로 실행한다.
//   - 저장값: JDK의 MessageDigest(SHA-256)와 스프링 시큐리티의 BCryptPasswordEncoder로 실제로 만든다.
//   - 미리 계산한 표: 사전의 SHA-256을 전부 계산해 둔 표(HashMap)에서 유출된 저장값을 찾아본다.
//   - 사전 대입: 사전의 낱말을 회원의 저장값에 하나씩 맞춰 본다(솔트가 있으면 그 회원의 솔트를 붙여서).
//   - 속도: 이 컴퓨터의 CPU 코어 하나에서 SHA-256 한 번, bcrypt 검증 한 번에 걸리는 시간을 잰다. 여러 번 재서 가장 빠른 값을 쓴다
//     (다른 프로그램이 함께 돌면 느려지기만 하므로, 가장 빠른 값이 방해를 가장 덜 받은 값이다).
// 화면에 보이는 bcrypt 저장값 여섯 개(RECORDED)는 이 프로그램이 처음 실행됐을 때 실제로 나온 값이다. bcrypt는 실행할 때마다
// 솔트가 달라 값이 바뀌므로, 값을 고정해 두고 실행할 때마다 matches로 다시 검증한다.
// 실행: java -cp "libs/*;verify/out/pwhash" PwHashProbe verify/spring/pwhash_probe.out.txt
public class PwHashProbe {
    static final String RAW = "password123";
    static final String[] SALTS = { "x7Kp2q", "M4nT9z" };            // 화면의 예시 솔트(예시로 정한 값)
    static final int[] COSTS = { 10, 12, 14 };
    // 처음 실행에서 실제로 나온 저장값. 비어 있으면 새로 만든 값을 적는다.
    static final Map<Integer, String[]> RECORDED = new HashMap<>();
    static {
        // RECORDED-BEGIN
        RECORDED.put(10, new String[] { "$2a$10$IL620VvDD/v8DrStGUQdNegWC9EK3XJtrZHQauidMRYCkkH9W6xlG", "$2a$10$2KY3mLJVm2sKHt1BzKi49.y6RFwLvKsxGd3CWb1/VvsdFY7x2oHp2" });
        RECORDED.put(12, new String[] { "$2a$12$HX/FcxweikhFcCpZSa7sUuDfEfeTjsjzKHKW8jPDSA0DMdAdPXDJO", "$2a$12$j8qdjFWvQ2/NDcY2WoxtluQ0e2.qz7qF14Ecap5vdBHVtyECw042q" });
        RECORDED.put(14, new String[] { "$2a$14$Wo9Z/CbpCf7./4MFmfYqOetuFQnKVINc9YV/YjI/4qqw4Ch5wT0bu", "$2a$14$hCA4yrFyrJt.Uju.c5thteM4kgvEaUhvKe207AY63zkF9q1kZcCwC" });
        // RECORDED-END
    }

    static String sha(String s) throws Exception { return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(s.getBytes(StandardCharsets.UTF_8))); }

    // 사전: 흔한 비밀번호 20개(password123은 20번째) + 기계적으로 만든 낱말. 모두 100만 개.
    static List<String> dictionary() {
        List<String> d = new ArrayList<>(Arrays.asList("123456", "password", "12345678", "qwerty", "123456789", "12345", "1234", "111111", "1234567", "dragon",
            "123123", "baseball", "abc123", "football", "monkey", "letmein", "696969", "shadow", "master", RAW));
        for (int i = 0; d.size() < 1_000_000; i++) d.add("word" + i);
        return d;
    }

    static double min(double[] a) { return Arrays.stream(a).min().getAsDouble(); }
    static double max(double[] a) { return Arrays.stream(a).max().getAsDouble(); }

    public static void main(String[] args) throws Exception {
        StringBuilder out = new StringBuilder();
        out.append("# JDK ").append(Runtime.version()).append(", spring-security-crypto ").append(SpringSecurityCoreVersion.getVersion()).append(", 프로세서 ").append(Runtime.getRuntime().availableProcessors()).append("개\n");
        List<String> dict = dictionary();

        // 1. 저장값
        String shaV = sha(RAW), s1 = sha(SALTS[0] + RAW), s2 = sha(SALTS[1] + RAW);
        out.append("stored|sha => ").append(shaV).append('|').append(sha(RAW)).append('\n');
        out.append("stored|salt => ").append(s1).append('|').append(s2).append('\n');
        Map<Integer, String[]> bc = new HashMap<>();
        for (int cost : COSTS) {
            PasswordEncoder enc = new BCryptPasswordEncoder(cost);
            String a = enc.encode(RAW), b = enc.encode(RAW);       // 실행할 때마다 달라지는 새 값
            boolean fresh = !a.equals(b) && a.startsWith("$2a$" + cost + "$") && a.length() == 60 && enc.matches(RAW, a) && enc.matches(RAW, b) && !enc.matches("password124", a);
            String[] rec = RECORDED.containsKey(cost) ? RECORDED.get(cost) : new String[] { a, b };
            boolean recOk = !rec[0].equals(rec[1]) && rec[0].startsWith("$2a$" + cost + "$") && rec[1].startsWith("$2a$" + cost + "$") && rec[0].length() == 60 && rec[1].length() == 60
                && enc.matches(RAW, rec[0]) && enc.matches(RAW, rec[1]) && !enc.matches("password124", rec[0]);
            bc.put(cost, rec);
            out.append("stored|bcrypt|").append(cost).append(" => ").append(rec[0]).append('|').append(rec[1]).append("|고정한 값 검증=").append(recOk).append("|새로 만든 두 값도 서로 다르고 형식과 matches가 맞음=").append(fresh).append('\n');
        }
        // 기본 생성자의 cost
        String def = new BCryptPasswordEncoder().encode(RAW);
        out.append("extra|BCryptPasswordEncoder 기본 cost => ").append(def.substring(4, 6)).append('\n');
        out.append("extra|bcrypt 저장값의 구조 => ").append("길이 ").append(def.length()).append(", $2a$ + cost 2자 + $ + 솔트 22자 + 해시 31자=").append(def.matches("\\$2a\\$\\d\\d\\$[./A-Za-z0-9]{53}")).append('\n');

        // 2. 미리 계산한 표: 사전 100만 개의 SHA-256을 솔트 없이 계산해 둔 표
        long t0 = System.nanoTime();
        Map<String, String> table = new HashMap<>(2_000_000);
        for (String w : dict) table.put(sha(w), w);
        out.append("extra|미리 계산한 표 => 낱말 ").append(table.size()).append("개, 만드는 데 ").append((System.nanoTime() - t0) / 1_000_000).append("ms\n");

        // 3. 속도: SHA-256 (코어 하나, 솔트 6자 + 비밀번호 11자 정도의 짧은 입력)
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        byte[][] inputs = new byte[4096][];
        for (int i = 0; i < inputs.length; i++) inputs[i] = (SALTS[0] + dict.get(i)).getBytes(StandardCharsets.UTF_8);
        long sink = 0;
        for (int i = 0; i < 3_000_000; i++) sink += md.digest(inputs[i & 4095])[0];      // 워밍업
        double[] shaRuns = new double[5];
        for (int r = 0; r < 5; r++) {
            long n = 0, t = System.nanoTime(), end = t + 1_000_000_000L;
            while (System.nanoTime() < end) { for (int i = 0; i < 4096; i++) sink += md.digest(inputs[i])[0]; n += 4096; }
            shaRuns[r] = n / ((System.nanoTime() - t) / 1e9);
        }
        long shaPerSec = Math.round(max(shaRuns));                 // 다른 프로그램의 방해를 가장 덜 받은 값
        out.append("speed|sha => ").append(shaPerSec).append("|다섯 번 잰 값 ").append(Arrays.toString(Arrays.stream(shaRuns).mapToLong(Math::round).toArray())).append(" (sink ").append(sink & 1).append(")\n");

        // 3-1. 솔트를 붙인 SHA-256을 실제로 1억 번 계산해 본다(사전 1억 개를 회원 한 명에게 대입하는 양)
        {
            long t = System.nanoTime();
            for (int r = 0; r < 100_000_000 / 4096 + 1; r++) for (int i = 0; i < 4096 && r * 4096L + i < 100_000_000L; i++) sink += md.digest(inputs[i])[0];
            out.append("extra|SHA-256 1억 번을 실제로 계산한 시간 => ").append(String.format("%.1f", (System.nanoTime() - t) / 1e9)).append("초 (sink ").append(sink & 1).append(")\n");
        }

        // 4. 속도: bcrypt matches 한 번 (cost 10~14)
        Map<Integer, Double> bcMs = new HashMap<>();
        StringBuilder ratio = new StringBuilder();
        for (int cost = 10; cost <= 14; cost++) {
            PasswordEncoder enc = new BCryptPasswordEncoder(cost);
            String stored = bc.containsKey(cost) ? bc.get(cost)[0] : enc.encode(RAW);
            int runs = cost <= 11 ? 21 : cost == 12 ? 11 : 7;
            enc.matches(RAW, stored);                                                  // 워밍업
            double[] ms = new double[runs];
            for (int r = 0; r < runs; r++) { long t = System.nanoTime(); if (!enc.matches(RAW, stored)) throw new IllegalStateException(); ms[r] = (System.nanoTime() - t) / 1e6; }
            double[] sorted = ms.clone(); Arrays.sort(sorted);
            bcMs.put(cost, min(ms));                                   // 다른 프로그램의 방해를 가장 덜 받은 값
            out.append("speed|bcrypt|").append(cost).append(" => ").append(String.format("%.1f", min(ms))).append("|").append(runs).append("번 잰 값의 최소 ").append(String.format("%.1f", sorted[0])).append(", 중간 ").append(String.format("%.1f", sorted[runs / 2])).append(", 최대 ").append(String.format("%.1f", sorted[runs - 1])).append("ms\n");
            if (cost > 10) ratio.append(cost == 11 ? "" : ", ").append(cost - 1).append("→").append(cost).append(" ").append(String.format("%.2f", bcMs.get(cost) / bcMs.get(cost - 1))).append("배");
        }
        out.append("extra|cost를 1 올릴 때 검증 시간의 비 => ").append(ratio).append('\n');

        // 5. 조합마다: 두 회원의 저장값이 같은가 | 미리 계산한 표에서 찾았는가 | 사전 대입으로 몇 번째에 찾았는가 | 맞춰 보는 속도 | 로그인 1회 검증 시간(ms)
        for (String how : new String[] { "plain", "sha", "salt", "bcrypt" }) for (int cost : COSTS) {
            String a, b; String found, attack, guess; double verifyMs;
            if (how.equals("plain")) {
                a = RAW; b = RAW; found = "표가 필요 없음(저장값이 곧 비밀번호)"; attack = "대입이 필요 없음"; guess = "-";
                long t = System.nanoTime(); boolean ok = true; for (int i = 0; i < 1_000_000; i++) ok &= RAW.equals(new String(a.toCharArray())); verifyMs = (System.nanoTime() - t) / 1e6 / 1_000_000; if (!ok) throw new IllegalStateException();
            } else if (how.equals("sha") || how.equals("salt")) {
                boolean salted = how.equals("salt");
                a = salted ? s1 : shaV; b = salted ? s2 : shaV;
                found = table.containsKey(a) ? "찾음:" + table.get(a) : "못 찾음";
                int tries = 0; String hit = null; long t = System.nanoTime();
                for (String w : dict) { tries++; if (sha((salted ? SALTS[0] : "") + w).equals(a)) { hit = w; break; } }
                attack = (hit == null ? "못 찾음" : "찾음:" + hit) + ", " + tries + "번째";
                guess = "초당 " + shaPerSec + "번";
                t = System.nanoTime(); boolean ok = true; for (int i = 0; i < 1_000_000; i++) ok &= sha((salted ? SALTS[0] : "") + RAW).equals(a); verifyMs = (System.nanoTime() - t) / 1e6 / 1_000_000; if (!ok) throw new IllegalStateException();
            } else {
                PasswordEncoder enc = new BCryptPasswordEncoder(cost);
                a = bc.get(cost)[0]; b = bc.get(cost)[1];
                found = table.containsKey(a) ? "찾음:" + table.get(a) : "못 찾음";
                int tries = 0; String hit = null; long t = System.nanoTime();
                for (String w : dict.subList(0, 20)) { tries++; if (enc.matches(w, a)) { hit = w; break; } }     // 흔한 비밀번호 20개만 대입
                double took = (System.nanoTime() - t) / 1e6;
                attack = (hit == null ? "못 찾음" : "찾음:" + hit) + ", " + tries + "번째, " + Math.round(took) + "ms 걸림";
                guess = "한 번에 " + String.format("%.1f", bcMs.get(cost)) + "ms"; verifyMs = bcMs.get(cost);
            }
            out.append(how).append('|').append(cost).append(" => ").append(a.equals(b)).append('|').append(found).append('|').append(attack).append('|')
               .append(guess).append('|').append(String.format("%.7f", verifyMs)).append('\n');
        }
        Files.writeString(Path.of(args[0]), out.toString(), StandardCharsets.UTF_8);
        System.out.print(out);
    }
}
