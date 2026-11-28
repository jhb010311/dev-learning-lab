package labconnpool;

import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import com.zaxxer.hikari.HikariDataSource;
import com.zaxxer.hikari.metrics.IMetricsTracker;
import jakarta.persistence.Entity;
import jakarta.persistence.EntityManager;
import jakarta.persistence.Id;
import jakarta.persistence.PersistenceContext;
import jakarta.persistence.Table;
import jakarta.servlet.DispatcherType;
import jakarta.servlet.Filter;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.ServletRequest;
import jakarta.servlet.ServletResponse;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.config.BeanPostProcessor;
import org.springframework.boot.Banner;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.SpringBootVersion;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.context.annotation.Bean;
import org.springframework.core.env.Environment;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.client.RestClient;

// "커넥션 풀과 OSIV" 실습의 애플리케이션. connpool_run.js가 화면의 application.yml(풀 크기, connection-timeout 5000, open-in-view)마다 한 번씩 띄운다.
// 스프링 부트 4.1.1(스프링 MVC, 내장 톰캣) + 스프링 데이터 JPA(Hibernate) + HikariCP + MySQL. 컨트롤러 메서드는 화면의 코드 그대로다(connpool_run.js가 ConnPoolScreen.java로 만든다).
//   orderService.find(id) : @Transactional. 주문을 읽고, DB가 q초 동안 일하게 한다(select sleep(q)). "DB 작업 q초"에 해당한다.
//   deliveryApi.track(o)  : 다른 서버(connpool_run.js가 띄운 HTTP 서버)를 RestClient로 호출한다. 그 서버는 ext초 뒤에 응답한다. DB는 쓰지 않는다.
// 측정은 HikariCP가 제공하는 관측 지점(IMetricsTracker)으로 한다: 커넥션을 얻기까지 기다린 시간, 커넥션을 쥐고 있던 시간, 얻지 못하고 시간이 초과된 일.
// 이 콜백들은 요청을 처리하는 스레드에서 불리므로, 필터가 요청마다 만들어 둔 기록(스레드 로컬)에 적는다.
@SpringBootApplication
public class ConnPoolApp {
    static volatile double q = 0.5; static volatile int extMs = 0; static volatile long t0 = System.nanoTime(); static volatile int extPort;
    static final AtomicInteger seq = new AtomicInteger();
    static final List<Rec> recs = new ArrayList<>();
    static final ThreadLocal<Rec> cur = new ThreadLocal<>();
    static long now() { return (System.nanoTime() - t0) / 1_000_000; }

    static class Rec {
        int no; long at, waitMs = -1, acquiredAt = -1, usageMs = -1, releasedAt = -1, timeoutAt = -1, doneAt = -1, acquiredNs; int status, acquires; String err = "-";
        String line() { return no + ":" + at + ":" + waitMs + ":" + acquiredAt + ":" + usageMs + ":" + releasedAt + ":" + timeoutAt + ":" + doneAt + ":" + status + ":" + acquires; }
    }

    // HikariDataSource가 만들어지자마자(풀이 첫 커넥션을 열기 전에) 관측 지점을 단다
    @Bean static BeanPostProcessor hikariTracker() {
        return new BeanPostProcessor() {
            @Override public Object postProcessBeforeInitialization(Object bean, String name) {
                if (bean instanceof HikariDataSource ds) ds.setMetricsTrackerFactory((pool, stats) -> new IMetricsTracker() {
                    @Override public void recordConnectionAcquiredNanos(long ns) { Rec r = cur.get(); if (r != null) { r.waitMs = ns / 1_000_000; r.acquiredAt = now(); r.acquiredNs = System.nanoTime(); r.acquires++; } }
                    @Override public void recordConnectionUsageMillis(long ms) { Rec r = cur.get(); if (r != null) { r.usageMs = ms; r.releasedAt = now(); } }
                    @Override public void recordConnectionTimeout() { Rec r = cur.get(); if (r != null) r.timeoutAt = now(); }
                });
                return bean;
            }
        };
    }

    // 요청마다 도착 시각과 끝난 시각, 응답 코드, 실패 원인을 적는다(/ext, /noext로 시작하는 것만)
    @Bean Filter recorder() {
        return new Filter() {
            @Override public void doFilter(ServletRequest rq, ServletResponse rs, FilterChain chain) throws IOException, ServletException {
                HttpServletRequest h = (HttpServletRequest) rq;
                if (h.getDispatcherType() != DispatcherType.REQUEST || !(h.getRequestURI().startsWith("/ext/") || h.getRequestURI().startsWith("/noext/"))) { chain.doFilter(rq, rs); return; }
                Rec r = new Rec(); r.at = now(); r.no = seq.incrementAndGet(); cur.set(r);
                try { chain.doFilter(rq, rs); r.status = ((HttpServletResponse) rs).getStatus(); }
                catch (IOException | ServletException | RuntimeException e) { Throwable t = e; while (t.getCause() != null) t = t.getCause(); r.status = 500; r.err = t.getClass().getSimpleName() + "(" + String.valueOf(t.getMessage()).replace(':', ' ').replace('|', '/').replace(';', ',') + ")"; throw e; }
                finally { r.doneAt = now(); cur.remove(); synchronized (recs) { recs.add(r); } }
            }
        };
    }

    @RestController static class Admin {
        @Autowired HikariDataSource ds; @Autowired Environment env; @Autowired JdbcTemplate jdbc;
        // 시나리오 시작: DB 작업 시간과 외부 호출 시간을 정하고, 풀이 다 채워지고 모두 쉬는 상태가 될 때까지 기다린 뒤 기록을 비운다
        @GetMapping("/admin/scenario") String scenario(@RequestParam("q") double qSec, @RequestParam("ext") int ext) throws InterruptedException {
            int max = ds.getMaximumPoolSize();
            for (int i = 0; i < 200 && !(ds.getHikariPoolMXBean().getTotalConnections() == max && ds.getHikariPoolMXBean().getActiveConnections() == 0); i++) Thread.sleep(50);
            q = qSec; extMs = ext; synchronized (recs) { recs.clear(); } seq.set(0); t0 = System.nanoTime();
            return "total=" + ds.getHikariPoolMXBean().getTotalConnections() + "|active=" + ds.getHikariPoolMXBean().getActiveConnections();
        }
        @GetMapping("/admin/results") String results() {
            StringBuilder o = new StringBuilder(); String err = "-";
            synchronized (recs) { recs.sort((a, b) -> a.no - b.no); for (Rec r : recs) { o.append(o.length() > 0 ? ";" : "").append(r.line()); if (!r.err.equals("-")) err = r.err; } }
            return "reqs=" + o + "|err=" + err;
        }
        // 요약 글의 근거: 트랜잭션이 끝난 뒤(컨트롤러에서) 지연 로딩으로 둔 연관 엔티티에 처음 접근하면 어떻게 되는가. OSIV가 켜져 있으면 읽히고, 꺼져 있으면 예외가 난다
        @Autowired OrderService orderService;
        @GetMapping("/admin/lazy") String lazy() {
            q = 0;
            Order o = orderService.find(1);
            try { return "lazy=loaded:" + o.lines.size(); } catch (RuntimeException e) { return "lazy=" + e.getClass().getSimpleName(); }
        }
        @GetMapping("/admin/info") String info() {
            return "maxConnections=" + jdbc.queryForObject("select @@max_connections", String.class) + "|boot=" + SpringBootVersion.getVersion() + "|hibernate=" + org.hibernate.Version.getVersionString() + "|hikari=" + HikariDataSource.class.getPackage().getImplementationVersion() + "|mysql=" + jdbc.queryForObject("select version()", String.class)
                + "|maximumPoolSize=" + ds.getMaximumPoolSize() + "|connectionTimeout=" + ds.getConnectionTimeout() + "|openInView=" + env.getProperty("spring.jpa.open-in-view") + "|java=" + System.getProperty("java.version") + "|os=" + System.getProperty("os.name");
        }
    }

    public static void main(String[] args) {
        extPort = Integer.parseInt(System.getProperty("lab.extPort"));
        SpringApplication app = new SpringApplication(ConnPoolApp.class);
        app.setBannerMode(Banner.Mode.OFF); app.setLogStartupInfo(false);
        app.run(args);
        System.out.println("READY");
    }
}

// --- 화면의 컨트롤러 메서드가 쓰는 타입들(화면에서는 선언을 생략한, 예시로 만든 것)
@Entity(name = "Order") @Table(name = "orders")
class Order {
    @Id Long id; String item;
    @jakarta.persistence.OneToMany(mappedBy = "order", fetch = jakarta.persistence.FetchType.LAZY) java.util.List<OrderLine> lines;   // 지연 로딩 확인용(/admin/lazy)
}
@Entity(name = "OrderLine") @Table(name = "order_lines")
class OrderLine {
    @Id Long id; String name;
    @jakarta.persistence.ManyToOne(fetch = jakarta.persistence.FetchType.LAZY) @jakarta.persistence.JoinColumn(name = "order_id") Order order;
}
record Delivery(String status) {}
record OrderDto(Long id, String item, String delivery) {
    static OrderDto of(Order o) { return new OrderDto(o.id, o.item, null); }
    static OrderDto of(Order o, Delivery d) { return new OrderDto(o.id, o.item, d.status()); }
}

@Service
class OrderService {
    @PersistenceContext EntityManager em;
    // DB 작업이 "커넥션을 얻은 때부터 q초" 걸리게 한다: 주문을 읽고, 남은 시간에서 10ms를 뺀 만큼 DB가 일하게 하고(select sleep),
    // 나머지 몇 ms는 트랜잭션을 연 채로 기다려 q초를 채운다(쿼리 왕복에 드는 시간이 실행마다 달라서). 그 뒤에 커밋된다.
    @Transactional public Order find(long id) {
        ConnPoolApp.Rec r = ConnPoolApp.cur.get();
        long t = r != null && r.acquiredNs != 0 ? r.acquiredNs : System.nanoTime(), want = Math.round(ConnPoolApp.q * 1e9);
        Order o = em.find(Order.class, id);
        double dbSleep = (want - (System.nanoTime() - t)) / 1e9 - 0.010;
        if (dbSleep > 0) em.createNativeQuery("select sleep(:s)").setParameter("s", dbSleep).getSingleResult();
        for (long rest; (rest = want - (System.nanoTime() - t)) > 0; ) java.util.concurrent.locks.LockSupport.parkNanos(rest);
        return o;
    }
}

@Component
class DeliveryApi {
    final RestClient client = RestClient.create();
    // 외부 API 호출이 ext초 걸리게 한다: 상대 서버는 그보다 200ms 일찍 응답하고, 응답을 받은 뒤 남은 시간을 채운다(HTTP 왕복에 드는 시간이 실행마다 달라서)
    public Delivery track(Order order) {
        long t = System.nanoTime(), want = ConnPoolApp.extMs * 1_000_000L;
        String body = client.get().uri("http://127.0.0.1:" + ConnPoolApp.extPort + "/track?ms=" + Math.max(0, ConnPoolApp.extMs - 200)).retrieve().body(String.class);
        for (long rest; (rest = want - (System.nanoTime() - t)) > 0; ) java.util.concurrent.locks.LockSupport.parkNanos(rest);
        return new Delivery(body);
    }
}

// 시작할 때 주문 1을 넣어 둔다(테이블은 ddl-auto=create로 새로 만들어진다)
@Component
class Seed implements org.springframework.boot.ApplicationRunner {
    @Autowired JdbcTemplate jdbc;
    @Override public void run(org.springframework.boot.ApplicationArguments args) { jdbc.update("insert into orders(id, item) values(1, 'mouse')"); jdbc.update("insert into order_lines(id, name, order_id) values(1, 'line 1', 1)"); }
}
