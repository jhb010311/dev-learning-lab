import com.zaxxer.hikari.HikariDataSource;
import jakarta.servlet.Filter;
import jakarta.servlet.http.HttpServletRequest;
import java.util.List;
import java.util.Map;
import javax.sql.DataSource;
import org.springframework.boot.Banner;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.SpringBootConfiguration;
import org.springframework.boot.SpringBootVersion;
import org.springframework.boot.autoconfigure.EnableAutoConfiguration;
import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.context.annotation.Bean;
import org.springframework.jdbc.core.ConnectionCallback;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.DispatcherServlet;

// "주소 입력부터 응답까지" 실습의 애플리케이션 서버. nginx 뒤에서 8080 포트로 요청을 받는 스프링 부트(내장 톰캣)이다.
// /orders 요청이 톰캣의 스레드 → 필터 → DispatcherServlet → 컨트롤러 → 서비스 → 리포지토리 → 커넥션 풀의 커넥션으로 SQL 순서로 지나가는 것을
// 표준 출력에 "LAB ..." 줄로 남긴다. verify/net/journey_probe.js가 컨테이너로 띄우고 이 줄들을 읽는다.
@SpringBootConfiguration
@EnableAutoConfiguration   // 기본 패키지라서 컴포넌트 스캔은 쓰지 않는다
public class JourneyProbe {
    static void log(String s) { System.out.println("LAB " + s); System.out.flush(); }

    @Bean SecurityFilterChain permitAll(HttpSecurity http) throws Exception {    // 시큐리티는 이 실습의 주제가 아니므로 모두 허용
        http.authorizeHttpRequests(a -> a.anyRequest().permitAll()).csrf(c -> c.disable());
        return http.build();
    }
    @Bean FilterRegistrationBean<Filter> journeyFilter() {
        Filter f = (req, res, chain) -> {
            HttpServletRequest r = (HttpServletRequest) req;
            log("filter uri=" + r.getRequestURI() + " thread=" + Thread.currentThread().getName() + " remote=" + r.getRemoteAddr() + " xff=" + r.getHeader("X-Forwarded-For") + " scheme=" + r.getScheme() + " port=" + r.getLocalPort());
            chain.doFilter(req, res);
            log("filter-done uri=" + r.getRequestURI());
        };
        return new FilterRegistrationBean<>(f);
    }
    @Bean JourneyOrderRepository journeyOrderRepository(JdbcTemplate jdbc, DataSource ds) { return new JourneyOrderRepository(jdbc, ds); }
    @Bean JourneyOrderService journeyOrderService(JourneyOrderRepository r) { return new JourneyOrderService(r); }
    @Bean JourneyOrderController journeyOrderController(JourneyOrderService s) { return new JourneyOrderController(s); }

    public static void main(String[] args) {
        SpringApplication app = new SpringApplication(JourneyProbe.class);
        app.setBannerMode(Banner.Mode.OFF);
        ConfigurableApplicationContext ctx = app.run(args);
        JdbcTemplate jdbc = ctx.getBean(JdbcTemplate.class);
        jdbc.execute("drop table if exists orders");
        jdbc.execute("create table orders (id bigint primary key, item varchar(50), quantity int)");
        jdbc.update("insert into orders values (1, '키보드', 2), (2, '마우스', 1)");
        String db = jdbc.execute((ConnectionCallback<String>) con -> con.getMetaData().getDatabaseProductName() + " " + con.getMetaData().getDatabaseProductVersion());
        log("READY spring boot " + SpringBootVersion.getVersion() + " | " + org.apache.catalina.util.ServerInfo.getServerInfo() + " | " + ctx.getBean(DataSource.class).getClass().getSimpleName() + " | " + db + " | java " + System.getProperty("java.version"));
    }
}

@RestController
class JourneyOrderController {
    private final JourneyOrderService orderService;
    JourneyOrderController(JourneyOrderService orderService) { this.orderService = orderService; }

    @GetMapping("/orders")
    List<Map<String, Object>> orders(HttpServletRequest req) {
        // DispatcherServlet을 거쳐 온 요청에는 이 속성이 붙어 있다
        JourneyProbe.log("controller dispatcher=" + (req.getAttribute(DispatcherServlet.WEB_APPLICATION_CONTEXT_ATTRIBUTE) != null));
        return orderService.findOrders();
    }
}
class JourneyOrderService {
    private final JourneyOrderRepository orderRepository;
    JourneyOrderService(JourneyOrderRepository orderRepository) { this.orderRepository = orderRepository; }
    List<Map<String, Object>> findOrders() {
        JourneyProbe.log("service");
        return orderRepository.findAll();
    }
}
class JourneyOrderRepository {
    private final JdbcTemplate jdbc; private final HikariDataSource pool;
    JourneyOrderRepository(JdbcTemplate jdbc, DataSource ds) { this.jdbc = jdbc; this.pool = (HikariDataSource) ds; }
    List<Map<String, Object>> findAll() {
        JourneyProbe.log("repository pool-active-before=" + pool.getHikariPoolMXBean().getActiveConnections());
        List<Map<String, Object>> rows = jdbc.execute((ConnectionCallback<List<Map<String, Object>>>) con -> {
            // 여기서는 커넥션 풀에서 빌린 커넥션을 들고 있다
            JourneyProbe.log("db pool-active-during=" + pool.getHikariPoolMXBean().getActiveConnections() + " sql=select");
            return new JdbcTemplate(new org.springframework.jdbc.datasource.SingleConnectionDataSource(con, true)).queryForList("select id, item, quantity from orders order by id");
        });
        JourneyProbe.log("db-done rows=" + rows.size() + " pool-active-after=" + pool.getHikariPoolMXBean().getActiveConnections());
        return rows;
    }
}
