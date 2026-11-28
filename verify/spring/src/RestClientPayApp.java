import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicInteger;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.boot.Banner;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.SpringBootConfiguration;
import org.springframework.boot.SpringBootVersion;
import org.springframework.boot.autoconfigure.EnableAutoConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.http.ResponseEntity;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RestController;

// "외부 API 호출과 타임아웃" 실습의 상대 서버(결제 서버). restclient_run.js가 컨테이너(labv-restclient-pay, labv-restclient-silent)에서 80번 포트로 띄운다.
// 화면의 주소 http://pay-server/payments/1 을 그대로 받는다. 서버의 상태(곧바로 200, 10초 뒤 200, 404, 500)는 /admin/mode/{m}으로 바꾼다.
// /drip은 1초마다 한 글자씩 여섯 번 보낸다(읽기 타임아웃이 "데이터가 오지 않는 시간"의 한도인지 보는 부가 확인용).
@SpringBootConfiguration
@EnableAutoConfiguration
public class RestClientPayApp {
    static final int SLOW_MS = 10_000;
    static volatile String mode = "ok";
    static final AtomicInteger arrived = new AtomicInteger(), completed = new AtomicInteger();
    static volatile long lastArrivedAt, lastCompletedAt;

    @Bean SecurityFilterChain open(HttpSecurity http) throws Exception { return http.csrf(c -> c.disable()).authorizeHttpRequests(a -> a.anyRequest().permitAll()).build(); }

    @RestController public static class PayController {
        @GetMapping("/payments/1") public ResponseEntity<String> pay() throws InterruptedException {
            String m = mode; arrived.incrementAndGet(); lastArrivedAt = System.currentTimeMillis();
            try {
                if (m.equals("slow")) Thread.sleep(SLOW_MS);
                return m.equals("e404") ? ResponseEntity.status(404).body("no such payment") : m.equals("e500") ? ResponseEntity.status(500).body("failed") : ResponseEntity.ok("paid");
            } finally { lastCompletedAt = System.currentTimeMillis(); completed.incrementAndGet(); }
        }
        @GetMapping("/drip") public void drip(HttpServletResponse res) throws Exception {
            res.setStatus(200); res.setContentType("text/plain");
            OutputStream o = res.getOutputStream();
            for (int i = 0; i < 6; i++) { Thread.sleep(1000); o.write('x'); o.flush(); res.flushBuffer(); }
        }
        @GetMapping("/warmup") public String warmup() { return "ready"; }
        @GetMapping("/admin/mode/{m}") public String mode(@PathVariable("m") String m) { mode = m; return "mode=" + m; }
        @GetMapping("/admin/stats") public String stats() { return "arrived=" + arrived.get() + "|completed=" + completed.get() + "|lastTookMs=" + (lastCompletedAt >= lastArrivedAt ? lastCompletedAt - lastArrivedAt : -1) + "|boot=" + SpringBootVersion.getVersion(); }
    }

    public static void main(String[] args) {
        SpringApplication app = new SpringApplication(RestClientPayApp.class);
        app.setBannerMode(Banner.Mode.OFF); app.setLogStartupInfo(false);
        app.run("--server.port=80", "--logging.level.root=OFF");
        System.out.println("READY");
    }
}
