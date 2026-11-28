import java.io.IOException;
import java.io.UncheckedIOException;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Consumer;

import jakarta.servlet.DispatcherType;
import jakarta.servlet.Filter;
import jakarta.servlet.http.HttpServletRequest;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.SpringBootConfiguration;
import org.springframework.boot.SpringBootVersion;
import org.springframework.boot.autoconfigure.EnableAutoConfiguration;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.SpringVersion;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.context.request.async.DeferredResult;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;
import org.springframework.web.socket.config.annotation.EnableWebSocket;
import org.springframework.web.socket.config.annotation.WebSocketConfigurer;
import org.springframework.web.socket.config.annotation.WebSocketHandlerRegistry;

// "폴링·SSE·WebSocket" 실습(realtime)을 실행하는 스프링 부트 서버. realtime_run.js가 띄운다.
// 인자: "포트:방식:알림이 생기는 시각(초, 쉼표로 구분)"을 여러 개. 인자 하나마다 내장 톰캣 한 대(스프링 컨텍스트 하나)를 띄운다. 방식은 poll, long, sse, ws.
// 화면의 서버 코드(롱 폴링의 waitForNew, SSE의 stream, WebSocket의 ChatHandler)는 RealtimeScreen.java에 있다(realtime_run.js가 실습 파일에서 만든다).
// 이 파일에 있는 것은 화면에 없는 부분이다: 알림을 정해진 시각에 만드는 일, 폴링의 GET /notifications, 브라우저가 보내는 POST /messages,
// 화면의 코드가 쓰는 예시 객체(waiters, emitters), 그리고 받은 요청을 적어 두는 필터.
@SpringBootConfiguration
@EnableAutoConfiguration   // 기본 패키지라서 컴포넌트 스캔은 쓰지 않는다
public class RealtimeApp {
    @Bean SecurityFilterChain open(HttpSecurity http) throws Exception { return http.csrf(c -> c.disable()).authorizeHttpRequests(a -> a.anyRequest().permitAll()).build(); }
    @Bean LabState labState(org.springframework.core.env.Environment env) { return new LabState(env.getProperty("lab.how"), env.getProperty("lab.events")); }
    @Bean LabController labController(LabState state) { return new LabController(state); }
    @Bean Filter requestLog(LabState state) {
        return (req, res, chain) -> {
            HttpServletRequest r = (HttpServletRequest) req;
            if (r.getDispatcherType() == DispatcherType.REQUEST && !r.getRequestURI().startsWith("/lab/") && !r.getRequestURI().equals("/favicon.ico"))
                state.requests.add("{\"m\":\"" + r.getMethod() + "\",\"p\":\"" + r.getRequestURI() + (r.getQueryString() == null ? "" : "?" + r.getQueryString()) + "\",\"port\":" + r.getRemotePort() + ",\"t\":" + state.since() + (r.getHeader("Upgrade") == null ? "" : ",\"upgrade\":\"" + r.getHeader("Upgrade") + "\"") + "}");
            chain.doFilter(req, res);
        };
    }

    @Configuration @ConditionalOnProperty(name = "lab.how", havingValue = "poll")
    static class Poll { @Bean PollController pollController(LabState state) { return new PollController(state); } }

    @Configuration @ConditionalOnProperty(name = "lab.how", havingValue = "long")
    static class LongPoll {
        @Bean Waiters waiters(LabState state) { return new Waiters(state); }
        @Bean LongPollScreen longPollScreen(Waiters waiters) { return new LongPollScreen(waiters); }
    }

    @Configuration @ConditionalOnProperty(name = "lab.how", havingValue = "sse")
    static class Sse {
        @Bean Emitters emitters(LabState state) { return new Emitters(state); }
        @Bean SseScreen sseScreen(Emitters emitters) { return new SseScreen(emitters); }
    }

    @Configuration @EnableWebSocket @ConditionalOnProperty(name = "lab.how", havingValue = "ws")
    static class Ws implements WebSocketConfigurer {
        final ChatHandler chat = new ChatHandler();
        final LabState state;
        Ws(LabState state) {
            this.state = state;
            state.sinks.add(n -> chat.serverPush(new TextMessage(n.json())));
            state.wsStats = () -> "\"wsSessions\":" + chat.sessions.size() + ",\"wsReceived\":" + chat.received.get();
            state.drop = () -> { for (WebSocketSession s : chat.sessions) { try { s.close(CloseStatus.GOING_AWAY); } catch (IOException e) { throw new UncheckedIOException(e); } } };
        }
        @Bean ChatHandler chatHandler() { return chat; }
        // 화면의 ChatHandler를 /chat에 붙인다(화면에는 없는 등록 코드)
        @Override public void registerWebSocketHandlers(WebSocketHandlerRegistry registry) { registry.addHandler(chat, "/chat"); }
    }

    public static void main(String[] args) throws Exception {
        List<ConfigurableApplicationContext> all = new ArrayList<>();
        for (String a : args) {
            String[] p = a.split(":");
            SpringApplication app = new SpringApplication(RealtimeApp.class);
            all.add(app.run("--server.port=" + p[0], "--server.address=127.0.0.1", "--lab.how=" + p[1], "--lab.events=" + p[2], "--logging.level.root=OFF", "--spring.main.banner-mode=off",
                "--spring.autoconfigure.exclude=org.springframework.boot.jdbc.autoconfigure.DataSourceAutoConfiguration,org.springframework.boot.hibernate.autoconfigure.HibernateJpaAutoConfiguration,org.springframework.boot.data.jpa.autoconfigure.DataJpaRepositoriesAutoConfiguration"));
        }
        System.out.println("READY spring-boot " + SpringBootVersion.getVersion() + " spring " + SpringVersion.getVersion() + " tomcat " + org.apache.catalina.util.ServerInfo.getServerNumber());
        System.in.read();
        for (ConfigurableApplicationContext c : all) c.close();
        System.exit(0);
    }
}

// 예시로 만든 알림. createdAt은 서버가 알림을 만든 시각(밀리초)
record Notification(long id, String text, long createdAt) {
    String json() { return "{\"id\":" + id + ",\"text\":\"" + text + "\",\"createdAt\":" + createdAt + "}"; }
}

// 알림을 정해진 시각에 만들고, 받은 요청을 적어 둔다
class LabState {
    final String how;
    final double[] times;
    final List<Notification> all = new CopyOnWriteArrayList<>();
    final List<String> requests = new CopyOnWriteArrayList<>();
    final List<Consumer<Notification>> sinks = new CopyOnWriteArrayList<>();
    final AtomicInteger emptyResponses = new AtomicInteger(), messages = new AtomicInteger(), timeouts = new AtomicInteger();
    final ScheduledExecutorService timer = Executors.newSingleThreadScheduledExecutor(r -> { Thread t = new Thread(r, "lab-events"); t.setDaemon(true); return t; });
    volatile long t0;
    volatile java.util.function.Supplier<String> wsStats = () -> "\"wsSessions\":0,\"wsReceived\":0", waitStats = () -> "\"waiting\":0", sseStats = () -> "\"emitters\":0";
    volatile Runnable drop = () -> { };

    LabState(String how, String events) {
        this.how = how;
        String[] p = events.isEmpty() ? new String[0] : events.split(",");
        times = new double[p.length];
        for (int i = 0; i < p.length; i++) times[i] = Double.parseDouble(p[i]);
    }
    long since() { return t0 == 0 ? -1 : System.currentTimeMillis() - t0; }
    List<Notification> after(long id) { List<Notification> l = new ArrayList<>(); for (Notification n : all) if (n.id() > id) l.add(n); return l; }
    // 지금부터 inMs 밀리초 뒤를 0초로 삼는다(브라우저가 그 순간에 화면의 코드를 실행하게 하려고 미리 알려 준다)
    synchronized long start(long inMs) {
        if (t0 != 0) return t0;
        t0 = System.currentTimeMillis() + inMs;
        for (int i = 0; i < times.length; i++) {
            final int id = i + 1;
            timer.schedule(() -> { Notification n = new Notification(id, "notice " + id, System.currentTimeMillis()); all.add(n); for (Consumer<Notification> s : sinks) s.accept(n); }, t0 + Math.round(times[i] * 1000) - System.currentTimeMillis(), TimeUnit.MILLISECONDS);
        }
        return t0;
    }
}

// 실행을 조종하고 결과를 읽는 주소(/lab/...)와, 브라우저가 서버로 보내는 메시지를 받는 POST /messages
@RestController
class LabController {
    final LabState state;
    LabController(LabState state) { this.state = state; }
    // 브라우저가 여는 빈 페이지. 화면의 브라우저 코드가 쓰는 lastId와 show(예시로 만든 것)만 정의해 둔다
    @GetMapping(value = "/lab/page", produces = "text/html; charset=utf-8")
    String page() {
        return "<!doctype html><meta charset=\"utf-8\"><title>lab</title><script>\n"
            + "var lastId = 0, lab = { t0: 0, shows: [], got: [], chat: 0 };\n"
            + "function show(x) {\n"
            + "  var now = Date.now(), list = Array.isArray(x) ? x : [x];\n"
            + "  lab.shows.push({ n: list.length, at: now - lab.t0 });\n"
            + "  list.forEach(function (n) {\n"
            + "    if (typeof n === 'string') { try { n = JSON.parse(n); } catch (e) { lab.chat++; return; } }\n"
            + "    if (n && n.createdAt) { lab.got.push({ id: n.id, delay: now - n.createdAt, at: now - lab.t0 }); if (n.id > lastId) lastId = n.id; } else lab.chat++;\n"
            + "  });\n"
            + "}\n</script>";
    }
    @PostMapping("/lab/start") String start(@RequestParam long in) { return String.valueOf(state.start(in)); }
    // 시작하기 전에 미뤄 둔 응답과 JSON 변환을 한 번씩 돌려 둔다(JVM이 처음 실행하는 코드는 느리다)
    @GetMapping("/lab/warm") DeferredResult<List<Notification>> warm() {
        DeferredResult<List<Notification>> r = new DeferredResult<>(5_000L, List.of());
        state.timer.schedule(() -> { r.setResult(List.of(new Notification(0, "warm", System.currentTimeMillis()))); }, 5, TimeUnit.MILLISECONDS);
        return r;
    }
    @PostMapping("/lab/drop") String drop() { state.drop.run(); return "ok"; }
    @PostMapping("/messages") String message(@RequestBody String body) { state.messages.incrementAndGet(); return "ok"; }
    @GetMapping(value = "/lab/stats", produces = "application/json")
    String stats() {
        StringBuilder ev = new StringBuilder();
        for (Notification n : state.all) ev.append(ev.length() == 0 ? "" : ",").append(n.createdAt() - state.t0);
        return "{\"how\":\"" + state.how + "\",\"requests\":[" + String.join(",", state.requests) + "],\"events\":[" + ev + "],\"emptyResponses\":" + state.emptyResponses.get() + ",\"timeouts\":" + state.timeouts.get()
            + ",\"messages\":" + state.messages.get() + "," + state.waitStats.get() + "," + state.sseStats.get() + "," + state.wsStats.get() + "}";
    }
}

// 폴링: 물어본 순간까지 쌓인 알림을 바로 돌려준다(화면에는 브라우저 코드만 있어 서버 쪽은 여기서 만든다)
@RestController
class PollController {
    final LabState state;
    PollController(LabState state) { this.state = state; }
    @GetMapping("/notifications")
    List<Notification> list(@RequestParam long after) {
        List<Notification> l = state.after(after);
        if (l.isEmpty()) state.emptyResponses.incrementAndGet();
        return l;
    }
}

// 화면의 롱 폴링 코드가 쓰는 waiters(예시로 만든 것): 새 알림이 생기면 붙잡아 둔 요청에 응답한다
class Waiters {
    record Entry(long after, DeferredResult<List<Notification>> result) { }
    final LabState state;
    final List<Entry> waiting = new ArrayList<>();
    Waiters(LabState state) {
        this.state = state;
        state.sinks.add(n -> publish());
        state.waitStats = () -> { synchronized (this) { return "\"waiting\":" + waiting.size(); } };
    }
    synchronized void add(long after, DeferredResult<List<Notification>> result) {
        List<Notification> ready = state.after(after);
        if (!ready.isEmpty()) { result.setResult(ready); return; }
        Entry e = new Entry(after, result);
        waiting.add(e);
        result.onTimeout(() -> { state.timeouts.incrementAndGet(); state.emptyResponses.incrementAndGet(); });
        result.onCompletion(() -> { synchronized (this) { waiting.remove(e); } });
    }
    synchronized void publish() {
        List<Entry> now = new ArrayList<>(waiting);
        waiting.clear();
        for (Entry e : now) e.result().setResult(state.after(e.after()));
    }
}

// 화면의 SSE 코드가 쓰는 emitters(예시로 만든 것): 알림이 생기면 열려 있는 응답마다 보낸다
class Emitters {
    final List<SseEmitter> list = new CopyOnWriteArrayList<>();
    Emitters(LabState state) {
        state.sinks.add(n -> { for (SseEmitter e : list) { try { e.send(n); } catch (IOException ex) { list.remove(e); } } });
        state.sseStats = () -> "\"emitters\":" + list.size();
        state.drop = () -> { for (SseEmitter e : list) e.complete(); };
    }
    void add(SseEmitter emitter) {
        list.add(emitter);
        emitter.onCompletion(() -> list.remove(emitter));
    }
}
