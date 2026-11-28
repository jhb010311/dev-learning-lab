import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.lang.reflect.Method;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.util.ArrayList;
import java.util.List;

import org.springframework.data.redis.connection.lettuce.LettuceConnectionFactory;
import org.springframework.data.redis.core.StringRedisTemplate;

// "Redis의 한 줄 처리" 실습의 화면 코드(RedisScreen.java, redis_run.js가 실습 파일의 code()에서 만든다)를 스프링 데이터 Redis로 실제 Redis에 실행하고,
// 그 코드가 서버에 어떤 명령을 보냈는지 Redis의 SLOWLOG로 읽어 결과 파일 끝에 덧붙인다. 인자: Redis 포트, 결과 파일
// 줄 모양: # code|끼어드는 명령|INCR 여부 => 서버가 받은 명령(연달아 온 SCAN은 처음 것만 적고 횟수를 적는다)
// SLOWLOG는 스프링 데이터 Redis를 거치지 않고 따로 연 소켓으로 읽는다(연결 이름 ctl. 화면 코드가 보낸 명령과 섞이지 않게 이름으로 거른다).
public class RedisCmdProbe {
    static InputStream in;
    static OutputStream os;

    static Object ctl(String... a) throws IOException {
        StringBuilder sb = new StringBuilder("*" + a.length + "\r\n");
        for (String x : a) sb.append('$').append(x.getBytes(StandardCharsets.UTF_8).length).append("\r\n").append(x).append("\r\n");
        os.write(sb.toString().getBytes(StandardCharsets.UTF_8));
        os.flush();
        return read();
    }

    static String line() throws IOException {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        for (int c = in.read(); c != '\r'; c = in.read()) b.write(c);
        in.read();
        return b.toString(StandardCharsets.UTF_8);
    }

    static Object read() throws IOException {
        int t = in.read();
        String head = line();
        if (t == '+' || t == '-') return head;
        if (t == ':') return Long.parseLong(head);
        if (t == '$') {
            int n = Integer.parseInt(head);
            if (n < 0) return null;
            byte[] buf = in.readNBytes(n);
            in.read();
            in.read();
            return new String(buf, StandardCharsets.UTF_8);
        }
        if (t == '*') {
            int n = Integer.parseInt(head);
            List<Object> l = new ArrayList<>();
            for (int i = 0; i < n; i++) l.add(read());
            return l;
        }
        throw new IOException("모르는 응답 " + (char) t);
    }

    @SuppressWarnings("unchecked")
    public static void main(String[] args) throws Exception {
        int port = Integer.parseInt(args[0]);
        LettuceConnectionFactory cf = new LettuceConnectionFactory("127.0.0.1", port);
        cf.afterPropertiesSet();
        cf.start();
        StringRedisTemplate redis = new StringRedisTemplate(cf);
        RedisScreen screen = new RedisScreen(redis);
        List<String> out = new ArrayList<>();
        try (Socket s = new Socket("127.0.0.1", port)) {
            in = new BufferedInputStream(s.getInputStream());
            os = s.getOutputStream();
            ctl("CLIENT", "SETNAME", "ctl");
            ctl("CONFIG", "SET", "slowlog-log-slower-than", "0");
            ctl("CONFIG", "SET", "slowlog-max-len", "8000");
            redis.hasKey("product:1");   // 스프링 쪽 연결을 미리 맺어 둔다(HELLO, CLIENT SETINFO가 여기서 나간다)
            for (String slow : new String[] { "none", "keys", "scan", "big" }) for (int incr = 0; incr <= 1; incr++) {
                Method m = RedisScreen.class.getDeclaredMethod(slow + "_" + incr);
                ctl("SLOWLOG", "RESET");
                screen.handled = 0;
                m.invoke(screen);
                List<Object> log = (List<Object>) ctl("SLOWLOG", "GET", "8000");
                List<String> cmds = new ArrayList<>();
                int scans = 0;
                for (int i = log.size() - 1; i >= 0; i--) {   // 새것부터 오므로 뒤에서부터 읽는다
                    List<Object> e = (List<Object>) log.get(i);
                    if ("ctl".equals(e.get(5))) continue;
                    StringBuilder sb = new StringBuilder();
                    for (Object a : (List<Object>) e.get(3)) sb.append(sb.length() == 0 ? "" : " ").append(a);
                    String c = sb.toString();
                    if (c.startsWith("SCAN ")) { if (scans++ == 0) cmds.add(c); continue; }
                    cmds.add(c);
                }
                out.add("# code|" + slow + "|" + incr + " => " + String.join(" / ", cmds) + (scans > 0 ? " (SCAN 모두 " + scans + "번, handle이 받은 키 " + screen.handled + "개)" : ""));
            }
        }
        cf.destroy();
        Files.write(Path.of(args[1]), (String.join("\n", out) + "\n").getBytes(StandardCharsets.UTF_8), StandardOpenOption.APPEND);
        System.exit(0);
    }
}
