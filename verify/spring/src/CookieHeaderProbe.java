import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import org.springframework.core.SpringVersion;
import org.springframework.http.ResponseCookie;

// "쿠키" 실습의 화면 코드(ResponseCookie.from("sid", sid).path(...).maxAge(...).httpOnly(...).build())가
// 실제로 만드는 Set-Cookie 값을 Path 2 × 수명 3 × HttpOnly 2 = 12가지 모두 찍는다.
// verify/net/cookie_probe_chrome.js가 이 값을 그대로 응답 헤더로 써서 실제 Chrome에 내려 준다.
// 한 줄의 모양: path|life|http => ResponseCookie.toString()
public class CookieHeaderProbe {
    public static void main(String[] args) throws Exception {
        List<String> out = new ArrayList<>();
        out.add("# spring framework " + SpringVersion.getVersion() + " ResponseCookie | java " + System.getProperty("java.version"));
        for (String path : new String[] { "/", "/shop" }) for (String life : new String[] { "session", "hour", "short" }) for (boolean http : new boolean[] { false, true }) {
            ResponseCookie.ResponseCookieBuilder b = ResponseCookie.from("sid", "abc123").path(path);
            if (life.equals("hour")) b = b.maxAge(Duration.ofHours(1));
            if (life.equals("short")) b = b.maxAge(Duration.ofSeconds(3));
            ResponseCookie cookie = b.httpOnly(http).build();
            out.add(path + "|" + life + "|" + http + " => " + cookie.toString());
        }
        Files.write(Path.of(args[0]), out, StandardCharsets.UTF_8);
        out.forEach(System.out::println);
    }
}
