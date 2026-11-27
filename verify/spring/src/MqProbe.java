import java.io.ByteArrayOutputStream;
import java.io.PrintStream;
import java.io.StringWriter;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.URI;
import java.net.URL;
import java.net.URLClassLoader;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.LongConsumer;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.tools.JavaCompiler;
import javax.tools.ToolProvider;
import org.springframework.boot.Banner;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.SpringBootConfiguration;
import org.springframework.boot.SpringBootVersion;
import org.springframework.boot.autoconfigure.EnableAutoConfiguration;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.core.SpringVersion;

// "메시지 큐 기본" 실습(mq)의 모든 조합(넘기는 방식 2 × 주문 수 1·3·5 × 메일 한 통 0.2초·1초·3초 × 메일 서버 상태 2 = 36)을 실제 소프트웨어로 실행한다.
// 화면의 코드(verify/out/mq_std/<방식>/screen.txt, cmp_mq.js --run이 꺼낸다)는 메서드만 보이는 조각이므로, 화면에서 생략한 선언만 더해 javac로 컴파일한다.
//   더한 선언(예시로 만든 것): Order(getId), OrderRequest, OrderDto.of, OrderService.save(메모리에 저장하고 번호를 붙임. 기다리지 않음),
//   MailSender.sendConfirm(메일 한 통을 보내는 시간만큼 기다림), 직접 호출일 때 MailClient.sendConfirm(RestClient로 메일 서버의 POST /mail을 부름)과
//   메일 서버의 @PostMapping("/mail"), 큐일 때 Queue 빈("order-created"). 화면의 메서드는 한 글자도 바꾸지 않고 컨트롤러 클래스와 리스너 클래스 안에 넣는다.
// 실행 방식 direct: 주문 서버(스프링 부트 + 내장 톰캣, 127.0.0.1:19231)와 메일 서버(스프링 부트 + 내장 톰캣, 127.0.0.1:19232).
//   메일 서버가 죽어 있는 조합에서는 메일 서버를 띄우지 않은 채 주문을 보내고, 그 뒤에 띄워(복구) 1초를 지켜본다.
// 실행 방식 queue: 주문 서버(같음. RabbitTemplate은 스프링 부트의 자동 설정이 만든 빈)와 메일 서버(@RabbitListener를 가진 스프링 부트 애플리케이션),
//   RabbitMQ는 Docker 컨테이너 labv-mq-rabbit(공식 이미지 rabbitmq:4, 127.0.0.1:19210). 큐의 메시지 수는 브로커 안에서 1ms마다 읽는다(QueueBasicProbe와 같은 방법).
// 주문은 JDK의 HttpClient로 POST /orders를 하나씩 차례로 보내고(앞 주문의 응답을 받은 뒤 다음 주문), 응답 코드와 걸린 시간을 적는다.
// 사용: java -cp "<out>;<클래스패스>" MqProbe <저장소 루트> direct|queue   (cmp_mq.js --run이 컴파일과 실행을 맡는다)
// 결과: verify/spring/mq_probe.out.txt (direct), verify/spring/mq_rabbit_probe.out.txt (queue)
public class MqProbe {
    static final String CP = System.getProperty("java.class.path");
    static final List<String> log = Collections.synchronizedList(new ArrayList<>());
    static volatile long T0, workMs;
    static final int ORDER_PORT = 19231, MAIL_PORT = 19232, RABBIT_PORT = 19210;
    static final String RABBIT = "labv-mq-rabbit", QUEUE = "order-created";

    @SpringBootConfiguration
    @EnableAutoConfiguration
    static class OrderBoot { }

    @SpringBootConfiguration
    @EnableAutoConfiguration
    static class MailBoot { }

    static void mark(String kind, String v) { log.add(kind + "\u0001" + v + "\u0001" + (System.nanoTime() - T0) / 1_000_000); }
    static int count(String kind) { int n = 0; synchronized (log) { for (String e : log) if (e.startsWith(kind + "\u0001")) n++; } return n; }

    // 메일 한 통을 보내는 일: 정해진 시간만큼 기다린다(MailSender.sendConfirm이 부른다)
    static final LongConsumer MAIL = id -> {
        mark("메일 시작", String.valueOf(id));
        try { Thread.sleep(workMs); } catch (InterruptedException e) { Thread.currentThread().interrupt(); }
        mark("메일 끝", String.valueOf(id));
    };

    static final String IMPORTS = String.join("\n",
        "package app;", "",
        "import org.springframework.beans.factory.annotation.Autowired;",
        "import org.springframework.context.annotation.Bean;",
        "import org.springframework.context.annotation.Configuration;",
        "import org.springframework.stereotype.Component;",
        "import org.springframework.stereotype.Service;",
        "import org.springframework.web.bind.annotation.PostMapping;",
        "import org.springframework.web.bind.annotation.RequestBody;",
        "import org.springframework.web.bind.annotation.RestController;",
        "import org.springframework.web.client.RestClient;", "");
    static final String AMQP = String.join("\n",
        "import org.springframework.amqp.core.Queue;",
        "import org.springframework.amqp.rabbit.annotation.RabbitListener;",
        "import org.springframework.amqp.rabbit.core.RabbitTemplate;", "");
    // 화면에서 생략한 선언(예시로 만든 타입들)
    static final String DECL = String.join("\n", "",
        "class Order { private final Long id; Order(Long id) { this.id = id; } Long getId() { return id; } }",
        "class OrderRequest { public String item; }",
        "class OrderDto { public Long id; static OrderDto of(Order order) { OrderDto d = new OrderDto(); d.id = order.getId(); return d; } }",
        "@Service class OrderService {",
        "    public static final java.util.concurrent.atomic.AtomicLong seq = new java.util.concurrent.atomic.AtomicLong();",
        "    public static final java.util.List<Long> saved = java.util.Collections.synchronizedList(new java.util.ArrayList<>());",
        "    Order save(OrderRequest req) { Order o = new Order(seq.incrementAndGet()); saved.add(o.getId()); return o; }",
        "}",
        "@Component class MailSender {",
        "    public static volatile java.util.function.LongConsumer hook;",
        "    void sendConfirm(long orderId) { hook.accept(orderId); }",
        "}",
        "@Component class ErrSpy implements org.springframework.web.servlet.HandlerExceptionResolver, org.springframework.core.Ordered {",
        "    public static final java.util.List<String> seen = java.util.Collections.synchronizedList(new java.util.ArrayList<>());",
        "    public org.springframework.web.servlet.ModelAndView resolveException(jakarta.servlet.http.HttpServletRequest q, jakarta.servlet.http.HttpServletResponse s, Object h, Exception e) {",
        "        seen.add(e.getClass().getName() + \" / \" + (e.getCause() == null ? \"-\" : e.getCause().getClass().getName())); return null;",
        "    }",
        "    public int getOrder() { return HIGHEST_PRECEDENCE; }",
        "}", "");
    static final String DECL_DIRECT = String.join("\n",
        "@Component class MailClient {",
        "    RestClient restClient = RestClient.create();",
        "    void sendConfirm(Order order) { restClient.post().uri(\"http://localhost:" + MAIL_PORT + "/mail\").body(order.getId()).retrieve().toBodilessEntity(); }",
        "}",
        "@RestController class MailController {",
        "    @Autowired MailSender mailSender;",
        "    @PostMapping(\"/mail\") void mail(@RequestBody long orderId) { mailSender.sendConfirm(orderId); }",
        "}", "");
    static final String DECL_QUEUE = String.join("\n",
        "@Configuration class QueueConfig { @Bean Queue orderCreatedQueue() { return new Queue(\"order-created\"); } }", "");

    static ClassLoader compile(String src, Path dir) throws Exception {
        Path f = dir.resolve("app").resolve("Screen.java");
        Files.createDirectories(f.getParent());
        Files.writeString(f, src, StandardCharsets.UTF_8);
        JavaCompiler javac = ToolProvider.getSystemJavaCompiler();
        StringWriter err = new StringWriter();
        int rc = javac.run(null, null, new PrintStream(new ByteArrayOutputStream() {
            @Override public synchronized void write(byte[] b, int o, int l) { err.write(new String(b, o, l, StandardCharsets.UTF_8)); }
        }, true, StandardCharsets.UTF_8), "-encoding", "UTF-8", "-parameters", "-proc:none", "-cp", CP, "-d", dir.resolve("classes").toString(), f.toString());
        if (rc != 0) throw new IllegalStateException("컴파일 실패: " + err);
        return new URLClassLoader(new URL[]{dir.resolve("classes").toUri().toURL()}, MqProbe.class.getClassLoader());
    }

    static boolean portFree(int port) {
        try (ServerSocket t = new ServerSocket(port, 50, InetAddress.getByName("127.0.0.1"))) { return true; } catch (Exception e) { return false; }
    }

    static ConfigurableApplicationContext startWeb(int port, boolean rabbit, Class<?>... sources) {
        SpringApplication app = new SpringApplication(sources);
        app.setBannerMode(Banner.Mode.OFF); app.setLogStartupInfo(false);
        List<String> a = new ArrayList<>(List.of("--server.port=" + port, "--server.address=127.0.0.1", "--logging.level.root=OFF"));
        if (rabbit) { a.add("--spring.rabbitmq.host=127.0.0.1"); a.add("--spring.rabbitmq.port=" + RABBIT_PORT); }
        return app.run(a.toArray(new String[0]));
    }

    static ConfigurableApplicationContext startAmqpApp(Class<?>... sources) {
        SpringApplication app = new SpringApplication(sources);
        app.setBannerMode(Banner.Mode.OFF); app.setLogStartupInfo(false);
        return app.run("--spring.main.web-application-type=none", "--spring.rabbitmq.host=127.0.0.1", "--spring.rabbitmq.port=" + RABBIT_PORT, "--logging.level.root=OFF");
    }

    static String esc(String s) { return s.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", "\\n").replace("\r", "").replace("\t", " "); }
    static String q(String s) { return "\"" + esc(s) + "\""; }

    static String logJson() {
        List<String> lg = new ArrayList<>();
        synchronized (log) { for (String e : log) { String[] p = e.split("\u0001", -1); lg.add("[" + q(p[0]) + "," + q(p[1]) + "," + p[2] + "]"); } }
        return "[" + String.join(",", lg) + "]";
    }

    static final HttpClient HTTP = HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1).connectTimeout(Duration.ofSeconds(10)).build();

    // 주문 n건을 하나씩 차례로 보낸다
    static List<String> orders(int n) throws Exception {
        List<String> results = new ArrayList<>();
        for (int no = 1; no <= n; no++) {
            HttpRequest req = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + ORDER_PORT + "/orders")).timeout(Duration.ofSeconds(60))
                .header("Content-Type", "application/json").POST(HttpRequest.BodyPublishers.ofString("{\"item\":\"book\"}")).build();
            mark("주문 시작", String.valueOf(no));
            long t = System.nanoTime();
            HttpResponse<String> res = HTTP.send(req, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
            double ms = (System.nanoTime() - t) / 1_000_000.0;
            mark("주문 끝", no + " " + res.statusCode());
            results.add("{\"no\":" + no + ",\"status\":" + res.statusCode() + ",\"ms\":" + String.format(java.util.Locale.ROOT, "%.1f", ms) + ",\"body\":" + q(res.body().length() > 200 ? res.body().substring(0, 200) : res.body()) + "}");
        }
        return results;
    }

    static java.lang.reflect.Field fld(ClassLoader cl, String cls, String name) throws Exception { java.lang.reflect.Field f = cl.loadClass(cls).getDeclaredField(name); f.setAccessible(true); return f; }

    @SuppressWarnings("unchecked")
    static void reset(ClassLoader cl, long work) throws Exception {
        ((AtomicLong) fld(cl, "app.OrderService", "seq").get(null)).set(0);
        ((List<Long>) fld(cl, "app.OrderService", "saved").get(null)).clear();
        ((List<String>) fld(cl, "app.ErrSpy", "seen").get(null)).clear();
        fld(cl, "app.MailSender", "hook").set(null, MAIL);
        workMs = work;
        log.clear(); T0 = System.nanoTime();
    }
    static String tail(ClassLoader cl) throws Exception {
        return "\"saved\":" + fld(cl, "app.OrderService", "saved").get(null) + ",\"errors\":[" + String.join(",", ((List<?>) fld(cl, "app.ErrSpy", "seen").get(null)).stream().map(x -> q(String.valueOf(x))).toList()) + "],\"log\":" + logJson() + "}";
    }

    static void runDirect(Path root, String screen, Path work, List<String> lines, PrintStream out) throws Exception {
        if (screen.contains("\n\n")) throw new IllegalStateException("직접 호출 화면에 메서드가 둘 이상");
        String src = IMPORTS + DECL + DECL_DIRECT
            + "@RestController class OrderController {\n    @Autowired OrderService orderService;\n    @Autowired MailClient mailClient;\n\n" + screen + "\n}\n";
        ClassLoader cl = compile(src, work.resolve("direct"));
        Class<?>[] orderSrc = { OrderBoot.class, cl.loadClass("app.OrderController"), cl.loadClass("app.OrderService"), cl.loadClass("app.MailClient"), cl.loadClass("app.ErrSpy") };
        Class<?>[] mailSrc = { MailBoot.class, cl.loadClass("app.MailController"), cl.loadClass("app.MailSender") };
        if (!portFree(ORDER_PORT) || !portFree(MAIL_PORT)) throw new IllegalStateException("포트가 이미 쓰이고 있음");
        ConfigurableApplicationContext order = startWeb(ORDER_PORT, false, orderSrc);
        try {
            for (int n : new int[]{1, 3, 5}) for (long wk : new long[]{200, 1000, 3000}) for (String state : new String[]{"ok", "down"}) {
                boolean down = state.equals("down");
                reset(cl, wk);
                ConfigurableApplicationContext mail = null;
                if (!down) { mail = startWeb(MAIL_PORT, false, mailSrc); mark("메일 서버 켜짐", ""); }
                List<String> results = orders(n);
                if (down) {
                    Thread.sleep(100);
                    mark("메일 서버 켜는 중", "");
                    mail = startWeb(MAIL_PORT, false, mailSrc);
                    mark("메일 서버 켜짐", "");
                    Thread.sleep(1000);
                    mark("지켜보기 끝", "1000");
                }
                mail.close();
                lines.add("direct|" + n + "|" + wk + "|" + state + " => {\"text\":" + q(screen) + ",\"results\":[" + String.join(",", results) + "]," + tail(cl));
                out.println("direct " + n + " " + wk + " " + state);
            }
        } finally { order.close(); }
    }

    // RabbitMQ와 스프링 AMQP를 쓰는 부분(direct 방식에서는 로드되지 않는다)
    static class Rabbit {
        static com.rabbitmq.client.Connection conn;
        static com.rabbitmq.client.Connection conn() throws Exception {
            if (conn == null || !conn.isOpen()) {
                com.rabbitmq.client.ConnectionFactory f = new com.rabbitmq.client.ConnectionFactory();
                f.setHost("127.0.0.1"); f.setPort(RABBIT_PORT);
                conn = f.newConnection("labv-probe");
            }
            return conn;
        }
        // RabbitMQ에게 묻는다: 준비된(아직 넘겨주지 않은) 메시지 수와 받는 쪽 수
        static String state() throws Exception {
            com.rabbitmq.client.Channel ch = conn().createChannel();
            com.rabbitmq.client.AMQP.Queue.DeclareOk ok = ch.queueDeclarePassive(QUEUE);
            String s = "준비 " + ok.getMessageCount() + " 받는쪽 " + ok.getConsumerCount();
            ch.close(); return s;
        }
        static void purge() throws Exception { com.rabbitmq.client.Channel ch = conn().createChannel(); ch.queuePurge(QUEUE); ch.close(); }
        static void deleteQueue(String name) throws Exception { com.rabbitmq.client.Channel ch = conn().createChannel(); ch.queueDelete(name); ch.close(); }
        static void declareStop() throws Exception { com.rabbitmq.client.Channel ch = conn().createChannel(); ch.queueDeclare("labv-stop", true, false, false, null); ch.close(); }
        static String ctl(String... args) throws Exception {
            List<String> cmd = new ArrayList<>(List.of("docker", "exec", "-u", "rabbitmq", RABBIT, "rabbitmqctl"));
            cmd.addAll(List.of(args));
            Process p = new ProcessBuilder(cmd).redirectErrorStream(true).start();
            String out = new String(p.getInputStream().readAllBytes(), StandardCharsets.UTF_8); p.waitFor();
            return out.trim();
        }
        // 브로커 안에서 도는 관찰자: 1ms마다 큐의 (준비된 메시지, 넘겨주고 확인을 기다리는 메시지, 받는 쪽 수)를 읽어 바뀔 때만 적는다. 큐 labv-stop이 생기면 끝낸다(최대 90초)
        static Process startSampler() throws Exception {
            String code = "R = rabbit_misc:r(<<$/>>, queue, atom_to_binary('" + QUEUE + "')), S = rabbit_misc:r(<<$/>>, queue, atom_to_binary('labv-stop')), "
                + "End = erlang:monotonic_time(millisecond) + 90000, "
                + "Get = fun() -> case rabbit_amqqueue:lookup(R) of {ok, Q} -> case catch rabbit_amqqueue:info(Q, [messages_ready, messages_unacknowledged, consumers]) of [{_, A}, {_, B}, {_, C}] -> {A, B, C}; _ -> err end; _ -> none end end, "
                + "Stop = fun() -> case rabbit_amqqueue:lookup(S) of {ok, _} -> true; _ -> erlang:monotonic_time(millisecond) > End end end, "
                + "Loop = fun L(Prev, Acc) -> case Stop() of true -> lists:reverse(Acc); false -> V = Get(), case V =:= Prev of true -> timer:sleep(1), L(Prev, Acc); false -> L(V, [{erlang:system_time(millisecond), V} | Acc]) end end end, "
                + "Loop(start, []).";
            return new ProcessBuilder("docker", "exec", "-u", "rabbitmq", RABBIT, "rabbitmqctl", "eval", code).redirectErrorStream(true).start();
        }
        static String samplerJson(Process p) throws Exception {
            declareStop();
            String out = new String(p.getInputStream().readAllBytes(), StandardCharsets.UTF_8); p.waitFor();
            deleteQueue("labv-stop");
            List<String> items = new ArrayList<>();
            Matcher m = Pattern.compile("\\{(\\d+),(none|err|\\{(\\d+),(\\d+),(\\d+)\\})\\}").matcher(out);
            while (m.find()) items.add("[" + m.group(1) + "," + (m.group(3) == null ? q(m.group(2)) : "[" + m.group(3) + "," + m.group(4) + "," + m.group(5) + "]") + "]");
            if (items.isEmpty()) throw new IllegalStateException("관찰자의 출력을 읽지 못함: " + out);
            return "[" + String.join(",", items) + "]";
        }
        static void waitConsumers(int n) throws Exception {
            for (int i = 0; i < 200; i++) { if (state().endsWith("받는쪽 " + n)) return; Thread.sleep(50); }
            throw new IllegalStateException("받는 쪽이 " + n + "이 되지 않음: " + state());
        }
        static String versions() throws Exception {
            return " | " + ctl("version").lines().reduce((a, b) -> b).map(v -> "RabbitMQ " + v).orElse("?") + " (Docker rabbitmq:4, 127.0.0.1:" + RABBIT_PORT + ")"
                + " | spring-rabbit " + org.springframework.amqp.rabbit.core.RabbitTemplate.class.getPackage().getImplementationVersion()
                + " | amqp-client " + com.rabbitmq.client.ConnectionFactory.class.getPackage().getImplementationVersion();
        }
        static void runQueue(Path root, String screen, Path work, List<String> lines, PrintStream out) throws Exception {
            int cut = screen.indexOf("\n\n");
            if (cut < 0 || screen.indexOf("\n\n", cut + 2) >= 0) throw new IllegalStateException("큐 화면이 두 덩어리(주문 서버 쪽, 메일 서버 쪽)가 아님");
            String partA = screen.substring(0, cut), partB = screen.substring(cut + 2);
            if (!partA.contains("rabbitTemplate.convertAndSend(") || !partB.contains("@RabbitListener(")) throw new IllegalStateException("큐 화면의 두 덩어리가 예상과 다름");
            String src = IMPORTS + AMQP + DECL + DECL_QUEUE
                + "@RestController class OrderController {\n    @Autowired OrderService orderService;\n    @Autowired RabbitTemplate rabbitTemplate;\n\n" + partA + "\n}\n"
                + "@Component class MailListener {\n    @Autowired MailSender mailSender;\n\n" + partB + "\n}\n";
            ClassLoader cl = compile(src, work.resolve("queue"));
            Class<?>[] orderSrc = { OrderBoot.class, cl.loadClass("app.OrderController"), cl.loadClass("app.OrderService"), cl.loadClass("app.QueueConfig"), cl.loadClass("app.ErrSpy") };
            Class<?>[] mailSrc = { MailBoot.class, cl.loadClass("app.MailListener"), cl.loadClass("app.MailSender") };
            if (!portFree(ORDER_PORT)) throw new IllegalStateException("포트가 이미 쓰이고 있음");
            deleteQueue(QUEUE);
            ConfigurableApplicationContext order = startWeb(ORDER_PORT, true, orderSrc);
            try {
                // 주문 서버가 RabbitMQ에 연결하면서 Queue 빈의 큐를 만든다
                order.getBean(org.springframework.amqp.core.AmqpAdmin.class).initialize();
                String props = ctl("-q", "list_queues", "name", "durable", "auto_delete", "exclusive");
                for (int n : new int[]{1, 3, 5}) for (long wk : new long[]{200, 1000, 3000}) for (String state : new String[]{"ok", "down"}) {
                    boolean down = state.equals("down");
                    purge();
                    Process sampler = startSampler();
                    Thread.sleep(3000);   // 관찰자가 돌기 시작할 때까지
                    reset(cl, wk);
                    mark("처음 큐", state());
                    ConfigurableApplicationContext mail = null; String consumers;
                    if (!down) { mail = startAmqpApp(mailSrc); waitConsumers(1); mark("메일 서버 켜짐", state()); }
                    List<String> results = orders(n);
                    mark("주문 뒤 큐", state());
                    if (down) {
                        Thread.sleep(300);
                        mark("메일 서버 켜는 중", state());
                        mail = startAmqpApp(mailSrc);
                        mark("메일 서버 켜짐", "");
                    }
                    consumers = ctl("-q", "list_consumers", "queue_name", "ack_required", "prefetch_count", "active");
                    long deadline = System.currentTimeMillis() + n * wk + 20000;
                    while (count("메일 끝") < n && System.currentTimeMillis() < deadline) Thread.sleep(20);
                    Thread.sleep(300);
                    mark("메일 뒤 큐", state());
                    mail.close();
                    Thread.sleep(200);
                    lines.add("queue|" + n + "|" + wk + "|" + state + " => {\"text\":" + q(screen) + ",\"results\":[" + String.join(",", results) + "],\"consumers\":" + q(consumers) + ",\"queueProps\":" + q(props)
                        + ",\"queue\":" + samplerJson(sampler) + "," + tail(cl));
                    out.println("queue " + n + " " + wk + " " + state);
                }
            } finally { order.close(); }
        }
    }

    public static void main(String[] args) throws Exception {
        Path root = Path.of(args.length > 0 ? args[0] : ".");
        boolean direct = !(args.length > 1 && args[1].equals("queue"));
        Path work = Files.createTempDirectory("mq_probe");
        List<String> lines = new ArrayList<>();
        try {
            String head = "# spring boot " + SpringBootVersion.getVersion() + " | spring framework " + SpringVersion.getVersion() + " | java " + System.getProperty("java.version") + " | " + System.getProperty("os.name") + " | 127.0.0.1 안에서만";
            if (!direct) head += Rabbit.versions();
            lines.add(head + " | 형식: 방식|주문 수|메일 한 통 ms|메일 서버 상태 => JSON (results: 주문마다 응답 코드와 걸린 ms, saved: 저장된 주문 번호, errors: 주문 서버에서 난 예외 / 원인, log: [사건, 값, ms]"
                + (direct ? ")" : ", queue: 브로커 안에서 읽은 [시각, [준비된 메시지, 확인을 기다리는 메시지, 받는 쪽 수]], 바뀔 때마다)"));
            String screen = Files.readString(root.resolve("verify/out/mq_std").resolve(direct ? "direct" : "queue").resolve("screen.txt"), StandardCharsets.UTF_8);
            if (direct) runDirect(root, screen, work, lines, System.out); else Rabbit.runQueue(root, screen, work, lines, System.out);
            String outName = direct ? "verify/spring/mq_probe.out.txt" : "verify/spring/mq_rabbit_probe.out.txt";
            Files.write(root.resolve(outName), lines, StandardCharsets.UTF_8);
            System.out.println("wrote " + outName);
            System.exit(0);
        } catch (Throwable e) { e.printStackTrace(System.out); System.exit(1); }
    }
}
