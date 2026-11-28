import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Supplier;
import jakarta.servlet.DispatcherType;
import jakarta.servlet.Filter;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.ServletRequest;
import jakarta.servlet.ServletResponse;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.Banner;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.SpringBootConfiguration;
import org.springframework.boot.SpringBootVersion;
import org.springframework.boot.autoconfigure.EnableAutoConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;

// "재시도와 멱등성" 실습의 서버(주문 서버). idem_run.js가 컨테이너(labv-idem-server)에서 8080번 포트로 띄운다. 스프링 부트 4.1.1(스프링 MVC, 내장 톰캣), 주문은 H2 메모리 DB에 둔다.
// 화면의 다섯 요청을 받는다: GET /orders/1, PUT /orders/1 {"quantity":3}, DELETE /orders/1, POST /orders {"item":..,"quantity":..}, PATCH /orders/1 {"quantityDelta":1}
// Idempotency-Key 헤더가 있는 POST·PATCH는 화면의 설명대로 처리한다: 처음 보는 키면 처리하고 응답을 키와 함께 저장, 이미 본 키면 처리하지 않고 저장해 둔 응답을 돌려준다.
// /admin/reset은 처음 상태(주문 1: 마우스, 수량 2)로 되돌리고, /admin/state는 지금까지 닿은 요청과 실행한 횟수, 요청마다 한 일, 남은 주문을 알려 준다.
@SpringBootConfiguration
@EnableAutoConfiguration
public class IdemOrderApp {
    static final AtomicInteger arrived = new AtomicInteger(), executed = new AtomicInteger();
    static final List<String> log = new ArrayList<>();
    record Saved(int status, String body) {}
    static final Map<String, Saved> keys = new ConcurrentHashMap<>();

    @Bean SecurityFilterChain open(HttpSecurity http) throws Exception { return http.csrf(c -> c.disable()).authorizeHttpRequests(a -> a.anyRequest().permitAll()).build(); }

    // 서버 프로그램에 닿은 요청을 센다(/orders로 시작하는 것만. 오류 페이지로 다시 넘어간 것은 세지 않는다)
    @Bean Filter arrivalCounter() {
        return new Filter() {
            @Override public void doFilter(ServletRequest rq, ServletResponse rs, FilterChain chain) throws IOException, ServletException {
                HttpServletRequest h = (HttpServletRequest) rq;
                if (h.getDispatcherType() == DispatcherType.REQUEST && h.getRequestURI().startsWith("/orders")) arrived.incrementAndGet();
                chain.doFilter(rq, rs);
            }
        };
    }

    @RestController public static class OrderController {
        @Autowired JdbcTemplate jdbc;

        Integer qty(long id) { List<Integer> q = jdbc.queryForList("select qty from orders where id = ?", Integer.class, id); return q.isEmpty() ? null : q.get(0); }
        String json(long id) { Map<String, Object> o = jdbc.queryForMap("select id, item, qty from orders where id = ?", id); return "{\"id\":" + o.get("ID") + ",\"item\":\"" + o.get("ITEM") + "\",\"quantity\":" + o.get("QTY") + "}"; }
        ResponseEntity<String> res(int status, String body) { return body == null ? ResponseEntity.status(status).build() : ResponseEntity.status(status).contentType(MediaType.APPLICATION_JSON).body(body); }

        // 요청 하나를 처리한다. 멱등키가 있고 이미 본 키면 op를 실행하지 않는다.
        synchronized ResponseEntity<String> handle(String method, String key, Supplier<Saved> op, Supplier<String> detail) {
            Saved s = key == null ? null : keys.get(key); boolean replay = s != null;
            if (!replay) { executed.incrementAndGet(); s = op.get(); if (key != null) keys.put(key, s); }
            log.add(method + ":" + (replay ? "replay" : "exec") + ":" + s.status() + ":" + (replay ? "saved" : detail.get()));
            return res(s.status(), s.body());
        }

        @GetMapping("/orders/{id}") public ResponseEntity<String> get(@PathVariable("id") long id) {
            return handle("GET", null, () -> qty(id) == null ? new Saved(404, null) : new Saved(200, json(id)), () -> "qty=" + qty(id));
        }
        @PutMapping("/orders/{id}") public ResponseEntity<String> put(@PathVariable("id") long id, @RequestBody Map<String, Object> b) {
            return handle("PUT", null, () -> jdbc.update("update orders set qty = ? where id = ?", ((Number) b.get("quantity")).intValue(), id) == 0 ? new Saved(404, null) : new Saved(200, json(id)), () -> "qty=" + qty(id));
        }
        @DeleteMapping("/orders/{id}") public ResponseEntity<String> delete(@PathVariable("id") long id) {
            return handle("DELETE", null, () -> jdbc.update("delete from orders where id = ?", id) == 0 ? new Saved(404, null) : new Saved(204, null), () -> "-");
        }
        @PostMapping("/orders") public ResponseEntity<String> post(@RequestHeader(name = "Idempotency-Key", required = false) String key, @RequestBody Map<String, Object> b) {
            long[] id = new long[1];
            return handle("POST", key, () -> {
                jdbc.update("insert into orders(item, qty) values(?, ?)", String.valueOf(b.get("item")), ((Number) b.get("quantity")).intValue());
                id[0] = jdbc.queryForObject("select max(id) from orders", Long.class);
                return new Saved(201, json(id[0]));
            }, () -> "id=" + id[0]);
        }
        @PatchMapping("/orders/{id}") public ResponseEntity<String> patch(@PathVariable("id") long id, @RequestHeader(name = "Idempotency-Key", required = false) String key, @RequestBody Map<String, Object> b) {
            return handle("PATCH", key, () -> jdbc.update("update orders set qty = qty + ? where id = ?", ((Number) b.get("quantityDelta")).intValue(), id) == 0 ? new Saved(404, null) : new Saved(200, json(id)), () -> "qty=" + qty(id));
        }

        @PostMapping("/admin/reset") public synchronized String reset() {
            jdbc.execute("drop table if exists orders");
            jdbc.execute("create table orders(id bigint generated by default as identity primary key, item varchar(100), qty int)");
            jdbc.update("insert into orders(item, qty) values(?, ?)", "마우스", 2);
            arrived.set(0); executed.set(0); log.clear(); keys.clear();
            return "reset";
        }
        @GetMapping(value = "/admin/state", produces = "text/plain;charset=UTF-8") public synchronized String state() {
            StringBuilder o = new StringBuilder(), k = new StringBuilder();
            for (Map<String, Object> r : jdbc.queryForList("select id, item, qty from orders order by id")) o.append(o.length() > 0 ? "," : "").append(r.get("ID")).append(":").append(r.get("ITEM")).append(":").append(r.get("QTY"));
            keys.forEach((key, s) -> k.append(k.length() > 0 ? "," : "").append(key).append(">").append(s.status()).append(">").append(s.body()));
            return "arrived=" + arrived.get() + "|executed=" + executed.get() + "|orders=" + o + "|keys=" + k + "|log=" + String.join(";", log) + "|boot=" + SpringBootVersion.getVersion();
        }
    }

    public static void main(String[] args) {
        SpringApplication app = new SpringApplication(IdemOrderApp.class);
        app.setBannerMode(Banner.Mode.OFF); app.setLogStartupInfo(false);
        app.run("--server.port=8080", "--logging.level.root=OFF", "--spring.datasource.url=jdbc:h2:mem:idem;DB_CLOSE_DELAY=-1");
        System.out.println("READY");
    }
}
