import io.micrometer.observation.Observation;
import io.micrometer.observation.ObservationRegistry;
import jakarta.servlet.http.HttpServletRequest;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.SpringBootConfiguration;
import org.springframework.boot.autoconfigure.EnableAutoConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.client.RestClient;

import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.util.ArrayList;
import java.util.List;

// "분산 추적" 실습의 서비스 하나를 띄운다. 역할(gateway, order, payment, pg)은 첫 번째 인자로 정한다.
//   gateway : POST /orders -> 주문 서비스의 POST /orders
//   order   : POST /orders -> MySQL 8.4(같은 네트워크의 labv-trace-mysql)에서 SELECT SLEEP(넣은 지연) -> 결제 서비스의 POST /payments
//   payment : POST /payments -> 넣은 지연만큼 처리 -> 외부 결제사의 POST /approve
//   pg      : POST /approve -> 넣은 지연만큼 기다렸다가 응답 (외부 결제사. 추적 라이브러리 없이 띄운다)
// 추적을 켠 조합은 클래스패스에 libs-trace(Micrometer Tracing + OpenTelemetry 브리지, 관측 자동 설정)를 넣고 TraceSpanFile을 함께 등록한다.
// 끈 조합은 libs만 둔다(추적 설정 없음). 서비스 코드는 두 경우 같다.
public class TraceProbe {
    static String ROLE;
    static Path OUT;
    static final Logger log = LoggerFactory.getLogger("lab");

    static void sleep(String env) { try { Thread.sleep(Long.parseLong(System.getenv().getOrDefault(env, "0"))); } catch (InterruptedException e) { throw new RuntimeException(e); } }
    static synchronized void record(String line) {
        try { Files.writeString(OUT.resolve(ROLE + "-headers.txt"), line + "\n", StandardOpenOption.CREATE, StandardOpenOption.APPEND); } catch (Exception e) { throw new RuntimeException(e); }
    }
    static void headers(HttpServletRequest req) { record("traceparent=" + req.getHeader("traceparent") + " b3=" + req.getHeader("b3") + " X-B3-TraceId=" + req.getHeader("X-B3-TraceId")); }

    @SpringBootConfiguration
    @EnableAutoConfiguration
    static class Config {
        @Bean RestClient restClient(ObjectProvider<RestClient.Builder> builder) { return builder.getIfAvailable(RestClient::builder).build(); }
    }

    @RestController
    static class Web {
        final RestClient http; final ObjectProvider<JdbcTemplate> jdbc; final ObservationRegistry registry;
        Web(RestClient http, ObjectProvider<JdbcTemplate> jdbc, ObjectProvider<ObservationRegistry> reg) { this.http = http; this.jdbc = jdbc; this.registry = reg.getIfAvailable(() -> ObservationRegistry.NOOP); }

        @PostMapping("/orders")
        String orders(HttpServletRequest req) {
            headers(req);
            if (ROLE.equals("gateway")) {
                log.info("POST /orders 수신");
                sleep("D_GW");
                return http.post().uri("http://labv-trace-order:8080/orders").retrieve().body(String.class);
            }
            log.info("주문 처리 시작 orderId=1024");
            sleep("D_ORDER_A");
            log.info("주문 조회 쿼리 실행");
            double sec = Long.parseLong(System.getenv("D_DB")) / 1000.0;
            Observation.createNotStarted("order.db.query", registry).observe(() -> jdbc.getObject().queryForObject("select sleep(?)", Integer.class, sec));
            sleep("D_ORDER_B");
            return http.post().uri("http://labv-trace-pay:8080/payments").retrieve().body(String.class);
        }

        @PostMapping("/payments")
        String payments(HttpServletRequest req) {
            headers(req);
            log.info("결제 요청 amount=30000");
            sleep("D_PAY");
            log.info("외부 결제사 호출");
            return http.post().uri("http://labv-trace-pg:8080/approve").retrieve().body(String.class);
        }

        @PostMapping("/approve")
        String approve(HttpServletRequest req) {
            headers(req);
            sleep("D_PG");
            return "approved";
        }
    }

    public static void main(String[] args) throws Exception {
        ROLE = args[0]; OUT = Path.of(args[1]);
        List<Class<?>> src = new ArrayList<>(List.of(Config.class, Web.class));
        boolean tracing;
        try { Class.forName("org.springframework.boot.micrometer.tracing.autoconfigure.MicrometerTracingAutoConfiguration", false, TraceProbe.class.getClassLoader()); tracing = true; } catch (ClassNotFoundException e) { tracing = false; }
        if (tracing) src.add(Class.forName("TraceSpanFile"));
        String ex = "org.springframework.boot.security.autoconfigure.SecurityAutoConfiguration,org.springframework.boot.security.autoconfigure.UserDetailsServiceAutoConfiguration,"
            + "org.springframework.boot.security.autoconfigure.web.servlet.ServletWebSecurityAutoConfiguration,org.springframework.boot.security.autoconfigure.web.servlet.SecurityFilterAutoConfiguration,"
            + "org.springframework.boot.hibernate.autoconfigure.HibernateJpaAutoConfiguration,org.springframework.boot.data.jpa.autoconfigure.DataJpaRepositoriesAutoConfiguration";
        if (!ROLE.equals("order")) ex += ",org.springframework.boot.jdbc.autoconfigure.DataSourceAutoConfiguration";
        List<String> a = new ArrayList<>(List.of(
            "--spring.application.name=" + ROLE, "--server.port=8080", "--spring.autoconfigure.exclude=" + ex,
            "--logging.file.name=" + OUT.resolve(ROLE + ".log"), "--logging.level.root=WARN", "--logging.level.lab=INFO"));
        String prob = System.getenv("SAMPLING");
        if (prob != null && !prob.isEmpty()) a.add("--management.tracing.sampling.probability=" + prob);
        if (ROLE.equals("order")) {
            a.add("--spring.datasource.url=jdbc:mysql://labv-trace-mysql:3306/lab_trace?allowPublicKeyRetrieval=true&useSSL=false");
            a.add("--spring.datasource.username=root"); a.add("--spring.datasource.password=labtest");
        }
        SpringApplication app = new SpringApplication(src.toArray(new Class<?>[0]));
        app.run(a.toArray(new String[0]));
        Files.writeString(OUT.resolve(ROLE + ".ready"), tracing ? "tracing" : "plain");
    }
}
