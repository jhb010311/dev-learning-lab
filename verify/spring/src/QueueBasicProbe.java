import java.io.ByteArrayOutputStream;
import java.io.OutputStream;
import java.io.PrintStream;
import java.io.StringWriter;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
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
import org.springframework.context.annotation.AnnotationConfigApplicationContext;
import org.springframework.core.SpringVersion;

// 기초개념 "메시지 큐" 실습의 네 조합을 실제 소프트웨어로 실행한다.
// 화면에 보이는 글(verify/out/queue_basic_std/<조합>/screen.txt, queue_basic_probe_src.js가 만든다)에 package와 import 줄만 붙여
// 임시 폴더에서 javac로 컴파일한다. 직접 부르는 조합은 "localhost:8081"의 8081만 이 대조에 쓰는 번호(19201)로 바꾼다.
//
// 실행 방식 direct (큐를 지우고 직접 부르는 두 조합. 클래스패스에 스프링 AMQP를 넣지 않는다)
//  - 알림 서버: 화면의 Notifier(@RestController, @PostMapping("/notify"))를 스프링 부트 4(내장 톰캣)로 127.0.0.1:19201에 띄운다.
//  - 주문 서버: 화면의 OrderService(@Service, RestClient.create())를 AnnotationConfigApplicationContext에 등록하고 order(1), order(2), order(3)을 차례로 부른다.
//  - direct-up: 알림 서버를 먼저 띄운 뒤 주문 3건. direct-late: 아무도 듣지 않는 번호로 주문 3건을 보낸 뒤 같은 번호에 알림 서버를 띄우고 1초를 지켜본다.
//
// 실행 방식 queue (큐를 쓰는 두 조합. 클래스패스에 libs-amqp의 spring-boot-amqp, spring-rabbit, spring-amqp, amqp-client를 더한다)
//  - RabbitMQ: Docker 컨테이너 labv-queue_basic-rabbit(공식 이미지 rabbitmq:4, 127.0.0.1:19200 → 5672). cmp_queue_basic.js --run이 띄우고 지운다.
//  - 주문 서버: 화면의 QueueConfig와 OrderService를 스프링 부트(웹 서버 없이)로 띄운다. RabbitTemplate은 스프링 부트의 자동 설정이 만든 빈이다.
//  - 알림 서버: 화면의 Notifier(@RabbitListener)를 또 하나의 스프링 부트 애플리케이션(다른 컨텍스트, 다른 연결)으로 띄운다.
//  - queue-up: 주문 서버를 띄워 RabbitMQ에 한 번 연결하게 해 큐를 만든 뒤(AmqpAdmin.initialize) 알림 서버를 띄우고, 주문 3건.
//    queue-late: 주문 서버만 띄우고 주문 3건(첫 convertAndSend가 연결하면서 큐가 만들어진다). 그 뒤 알림 서버를 띄운다.
//  - 큐 안의 메시지 수는 RabbitMQ에게 직접 묻는다. (1) 정해진 때마다 AMQP의 queue.declare(passive)로 준비된 메시지 수와 받는 쪽 수를 읽고,
//    (2) 실행 내내 브로커 안에서 rabbitmqctl eval로 1ms마다 큐의 (준비된 메시지, 넘겨주고 확인을 기다리는 메시지, 받는 쪽 수)를 읽어 바뀔 때마다 적는다.
//
// 두 방식 모두, handle이 알림을 "보내는" 일(System.out.println)이 0.3초 걸리도록 표준 출력을 느린 출력으로 바꿔 둔다("… 알림 보냄" 줄이 끝날 때 0.3초를 기다린다).
// 적는 것: 주문마다 결과(성공 / 던진 예외 클래스와 원인 클래스), 걸린 ms, 사건 순서 기록(주문 시작·끝, handle이 찍기 시작한 때와 다 찍은 때).
// 사용: java -cp "<out>;<클래스패스>" QueueBasicProbe <저장소 루트> direct|queue|nolistenerqueue   (cmp_queue_basic.js --run이 컴파일과 실행을 맡는다)
// 결과: verify/spring/queue_basic_probe.out.txt (direct), verify/spring/queue_basic_rabbit_probe.out.txt (queue)
public class QueueBasicProbe {
    static final String CP = System.getProperty("java.class.path");
    static final List<String> log = Collections.synchronizedList(new ArrayList<>());
    static volatile long T0;
    static final int ALERT_PORT = 19201, RABBIT_PORT = 19200;
    static final String RABBIT = "labv-queue_basic-rabbit", QUEUE = "order-created";
    static final long WORK_MS = 300;

    @SpringBootConfiguration
    @EnableAutoConfiguration
    static class NotifyBoot { }

    @SpringBootConfiguration
    @EnableAutoConfiguration
    static class OrderBoot { }

    static void mark(String kind, String v) { log.add(kind + "\u0001" + v + "\u0001" + (System.nanoTime() - T0) / 1_000_000); }

    // System.out에 찍히는 줄을 사건 기록에 넣는다. "… 알림 보냄" 줄은 다 찍기 전에 0.3초를 기다린다(알림을 보내는 데 걸리는 시간).
    static class LineTap extends OutputStream {
        final ByteArrayOutputStream cur = new ByteArrayOutputStream();
        @Override public synchronized void write(int b) {
            if (b == '\r') return;
            if (b == '\n') {
                String s = cur.toString(StandardCharsets.UTF_8); cur.reset();
                if (s.isBlank()) return;
                if (s.endsWith("알림 보냄")) { try { Thread.sleep(WORK_MS); } catch (InterruptedException e) { Thread.currentThread().interrupt(); } }
                mark("찍힌 줄", s);
            } else {
                if (cur.size() == 0) mark("찍기 시작", Thread.currentThread().getName());
                cur.write(b);
            }
        }
    }

    static boolean portFree(int port) {
        try (ServerSocket t = new ServerSocket(port, 50, InetAddress.getByName("127.0.0.1"))) { return true; } catch (Exception e) { return false; }
    }

    static final String HEAD = String.join("\n",
        "package app;", "",
        "import org.springframework.context.annotation.Bean;",
        "import org.springframework.context.annotation.Configuration;",
        "import org.springframework.stereotype.Component;",
        "import org.springframework.stereotype.Service;",
        "import org.springframework.beans.factory.annotation.Autowired;",
        "import org.springframework.web.bind.annotation.PostMapping;",
        "import org.springframework.web.bind.annotation.RequestBody;",
        "import org.springframework.web.bind.annotation.RestController;",
        "import org.springframework.web.client.RestClient;", "", "");
    static final String AMQP = String.join("\n",
        "import org.springframework.amqp.core.Queue;",
        "import org.springframework.amqp.rabbit.annotation.RabbitListener;",
        "import org.springframework.amqp.rabbit.core.RabbitTemplate;", "", "");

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
        return new URLClassLoader(new URL[]{dir.resolve("classes").toUri().toURL()}, QueueBasicProbe.class.getClassLoader());
    }

    static ConfigurableApplicationContext startNotifyWeb(Class<?> notifier, int port) {
        SpringApplication app = new SpringApplication(NotifyBoot.class, notifier);
        app.setBannerMode(Banner.Mode.OFF); app.setLogStartupInfo(false);
        return app.run("--server.port=" + port, "--server.address=127.0.0.1", "--logging.level.root=OFF");
    }

    // 웹 서버 없이 띄우는 스프링 부트 애플리케이션(큐를 쓰는 조합의 두 서버). RabbitMQ의 주소는 127.0.0.1:19200, 계정은 스프링 부트의 기본값 그대로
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

    static int printed() { int n = 0; synchronized (log) { for (String e : log) if (e.startsWith("찍힌 줄\u0001")) n++; } return n; }

    static List<String> orders(Object bean, Class<?> orderService) throws Exception {
        List<String> results = new ArrayList<>();
        Method order = orderService.getDeclaredMethod("order", int.class); order.setAccessible(true);
        for (int no = 1; no <= 3; no++) {
            mark("주문 시작", String.valueOf(no));
            long t = System.nanoTime(); String r;
            try { order.invoke(bean, no); r = "{\"no\":" + no + ",\"ok\":true"; }
            catch (InvocationTargetException e) {
                Throwable x = e.getCause();
                r = "{\"no\":" + no + ",\"ok\":false,\"ex\":" + q(x.getClass().getName()) + ",\"cause\":" + q(x.getCause() == null ? "-" : x.getCause().getClass().getName()) + ",\"msg\":" + q(String.valueOf(x.getMessage()));
            }
            long ms = (System.nanoTime() - t) / 1_000_000;
            mark("주문 끝", no + (r.contains("\"ok\":true") ? " 성공" : " 실패"));
            results.add(r + ",\"ms\":" + ms + "}");
        }
        return results;
    }

    // ---- 직접 부르는 두 조합
    static String runDirect(String key, String screen, Path work) throws Exception {
        boolean late = key.endsWith("-late");
        if (!screen.contains("localhost:8081")) throw new IllegalStateException("화면에 localhost:8081이 없음");
        if (!portFree(ALERT_PORT)) throw new IllegalStateException(ALERT_PORT + "번이 이미 쓰이고 있음");
        ClassLoader cl = compile(HEAD + screen.replace("localhost:8081", "localhost:" + ALERT_PORT) + "\n", work.resolve(key));
        Class<?> orderService = cl.loadClass("app.OrderService"), notifier = cl.loadClass("app.Notifier");
        log.clear(); T0 = System.nanoTime();
        ConfigurableApplicationContext notify = null;
        if (!late) { notify = startNotifyWeb(notifier, ALERT_PORT); mark("알림 서버 켜짐", String.valueOf(ALERT_PORT)); }
        List<String> results;
        try (AnnotationConfigApplicationContext orderCtx = new AnnotationConfigApplicationContext(orderService)) {
            results = orders(orderCtx.getBean(orderService), orderService);
        }
        if (late) { Thread.sleep(100); mark("알림 서버 켜는 중", ""); notify = startNotifyWeb(notifier, ALERT_PORT); mark("알림 서버 켜짐", String.valueOf(ALERT_PORT)); }
        Thread.sleep(1000);
        mark("지켜보기 끝", "1000");
        if (notify != null) notify.close();
        return key.replace('-', '|') + " => {\"text\":" + q(screen) + ",\"workMs\":" + WORK_MS + ",\"results\":[" + String.join(",", results) + "],\"log\":" + logJson() + "}";
    }

    // ---- 큐를 쓰는 두 조합 (RabbitMQ와 스프링 AMQP를 쓰는 부분은 이 클래스 안에만 둔다. direct 방식에서는 이 클래스가 로드되지 않는다)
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
        // RabbitMQ에게 묻는다: 큐가 있는가, 준비된 메시지 수, 받는 쪽 수. 큐가 없으면 "없음"
        static String state() throws Exception {
            com.rabbitmq.client.Channel ch = conn().createChannel();
            try {
                com.rabbitmq.client.AMQP.Queue.DeclareOk ok = ch.queueDeclarePassive(QUEUE);
                String s = "준비 " + ok.getMessageCount() + " 받는쪽 " + ok.getConsumerCount();
                ch.close(); return s;
            } catch (java.io.IOException e) {
                Throwable c = e.getCause();
                if (c instanceof com.rabbitmq.client.ShutdownSignalException s && String.valueOf(s.getReason()).contains("reply-code=404")) return "없음";
                throw e;
            }
        }
        static void deleteQueue(String name) throws Exception { com.rabbitmq.client.Channel ch = conn().createChannel(); ch.queueDelete(name); ch.close(); }
        static void declareTemp(String name) throws Exception { com.rabbitmq.client.Channel ch = conn().createChannel(); ch.queueDeclare(name, true, false, false, null); ch.close(); }
        static String ctl(String... args) throws Exception {
            List<String> cmd = new ArrayList<>(List.of("docker", "exec", "-u", "rabbitmq", RABBIT, "rabbitmqctl"));
            cmd.addAll(List.of(args));
            Process p = new ProcessBuilder(cmd).redirectErrorStream(true).start();
            String out = new String(p.getInputStream().readAllBytes(), StandardCharsets.UTF_8); p.waitFor();
            return out.trim();
        }
        // 브로커 안에서 도는 관찰자: 1ms마다 큐 order-created의 (준비된 메시지, 넘겨주고 확인을 기다리는 메시지, 받는 쪽 수)를 읽어 바뀔 때만 적는다.
        // 큐 labv-stop이 생기면 끝낸다(최대 60초). 큐가 없을 때는 none.
        static Process startSampler() throws Exception {
            String code = "R = rabbit_misc:r(<<$/>>, queue, atom_to_binary('" + QUEUE + "')), S = rabbit_misc:r(<<$/>>, queue, atom_to_binary('labv-stop')), "
                + "End = erlang:monotonic_time(millisecond) + 60000, "
                + "Get = fun() -> case rabbit_amqqueue:lookup(R) of {ok, Q} -> case catch rabbit_amqqueue:info(Q, [messages_ready, messages_unacknowledged, consumers]) of [{_, A}, {_, B}, {_, C}] -> {A, B, C}; _ -> err end; _ -> none end end, "
                + "Stop = fun() -> case rabbit_amqqueue:lookup(S) of {ok, _} -> true; _ -> erlang:monotonic_time(millisecond) > End end end, "
                + "Loop = fun L(Prev, Acc) -> case Stop() of true -> lists:reverse(Acc); false -> V = Get(), case V =:= Prev of true -> timer:sleep(1), L(Prev, Acc); false -> L(V, [{erlang:system_time(millisecond), V} | Acc]) end end end, "
                + "Loop(start, []).";
            return new ProcessBuilder("docker", "exec", "-u", "rabbitmq", RABBIT, "rabbitmqctl", "eval", code).redirectErrorStream(true).start();
        }
        static String samplerJson(Process p) throws Exception {
            declareTemp("labv-stop");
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
        static String info(ConfigurableApplicationContext order) {
            org.springframework.amqp.rabbit.core.RabbitTemplate t = order.getBean(org.springframework.amqp.rabbit.core.RabbitTemplate.class);
            return t.getClass().getName() + " / " + t.getMessageConverter().getClass().getName();
        }
        static String listenerInfo(ConfigurableApplicationContext notify) {
            StringBuilder b = new StringBuilder();
            for (org.springframework.amqp.core.MessageListenerContainer c : notify.getBean(org.springframework.amqp.rabbit.listener.RabbitListenerEndpointRegistry.class).getListenerContainers()) {
                b.append(c.getClass().getName());
                if (c instanceof org.springframework.amqp.rabbit.listener.AbstractMessageListenerContainer a) b.append(" ack=").append(a.getAcknowledgeMode()).append(" queues=").append(String.join(",", a.getQueueNames()));
            }
            return b.toString();
        }
        static String runQueue(String key, String screen, Path work) throws Exception {
            boolean late = key.endsWith("-late");
            ClassLoader cl = compile(HEAD + AMQP + screen + "\n", work.resolve(key));
            Class<?> queueConfig = cl.loadClass("app.QueueConfig"), orderService = cl.loadClass("app.OrderService"), notifier = cl.loadClass("app.Notifier");
            deleteQueue(QUEUE);
            Process sampler = startSampler();
            Thread.sleep(3000);   // 관찰자가 돌기 시작할 때까지(rabbitmqctl이 뜨는 데 1초쯤 걸린다)
            log.clear(); T0 = System.nanoTime();
            mark("처음 큐", state());
            ConfigurableApplicationContext order = startAmqpApp(OrderBoot.class, queueConfig, orderService), notify = null;
            mark("주문 서버 켜짐", state());
            String consumers = "";
            if (!late) {
                order.getBean(org.springframework.amqp.core.AmqpAdmin.class).initialize();
                mark("주문 서버가 RabbitMQ에 연결해 큐를 만듦", state());
                mark("알림 서버 켜는 중", "");
                notify = startAmqpApp(NotifyBoot.class, notifier);
                waitConsumers(1);
                mark("알림 서버 켜짐", state());
                consumers = ctl("-q", "list_consumers", "queue_name", "ack_required", "prefetch_count", "active");
            }
            List<String> results = orders(order.getBean(orderService), orderService);
            mark("주문 3건 뒤 큐", state());
            if (late) {
                Thread.sleep(100);
                mark("알림 서버 켜는 중", state());
                notify = startAmqpApp(NotifyBoot.class, notifier);
                mark("알림 서버 켜짐", "");
                consumers = ctl("-q", "list_consumers", "queue_name", "ack_required", "prefetch_count", "active");
            }
            for (int i = 0; i < 200 && printed() < 3; i++) Thread.sleep(50);
            Thread.sleep(300);
            mark("알림 3건 뒤 큐", state());
            String tmpl = info(order), lst = listenerInfo(notify), props = ctl("-q", "list_queues", "name", "durable", "auto_delete", "exclusive");
            notify.close(); order.close();
            Thread.sleep(200);
            mark("두 서버를 끈 뒤 큐", state());
            String samples = samplerJson(sampler);
            return key.replace('-', '|') + " => {\"text\":" + q(screen) + ",\"workMs\":" + WORK_MS + ",\"results\":[" + String.join(",", results) + "],\"template\":" + q(tmpl) + ",\"listener\":" + q(lst)
                + ",\"consumers\":" + q(consumers) + ",\"queueProps\":" + q(props) + ",\"queue\":" + samples + ",\"log\":" + logJson() + "}";
        }
        static String versions() throws Exception {
            return " | " + ctl("version").lines().reduce((a, b) -> b).map(v -> "RabbitMQ " + v).orElse("?") + " (Docker rabbitmq:4, 127.0.0.1:" + RABBIT_PORT + ")"
                + " | spring-rabbit " + org.springframework.amqp.rabbit.core.RabbitTemplate.class.getPackage().getImplementationVersion()
                + " | amqp-client " + com.rabbitmq.client.ConnectionFactory.class.getPackage().getImplementationVersion();
        }
        // 덧붙인 관찰: 큐가 없는 채로 알림 서버(@RabbitListener)만 띄우면 무슨 일이 일어나는가
        static String runNoQueue(String screen, Path work) throws Exception {
            ClassLoader cl = compile(HEAD + AMQP + screen + "\n", work.resolve("noqueue"));
            Class<?> notifier = cl.loadClass("app.Notifier");
            deleteQueue(QUEUE);
            log.clear(); T0 = System.nanoTime();
            mark("처음 큐", state());
            String outcome; ConfigurableApplicationContext notify = null;
            long t = System.nanoTime();
            try { notify = startAmqpApp(NotifyBoot.class, notifier); outcome = "기동함"; }
            catch (Throwable e) { Throwable r = e; while (r.getCause() != null && r.getCause() != r) r = r.getCause(); outcome = "기동 실패: " + e.getClass().getName() + " / 원인 " + r.getClass().getName() + ": " + r.getMessage(); }
            long ms = (System.nanoTime() - t) / 1_000_000;
            mark("알림 서버 기동 끝", outcome);
            String running = "-";
            if (notify != null) {
                StringBuilder b = new StringBuilder();
                for (org.springframework.amqp.core.MessageListenerContainer c : notify.getBean(org.springframework.amqp.rabbit.listener.RabbitListenerEndpointRegistry.class).getListenerContainers()) b.append("isRunning=").append(c.isRunning());
                running = b.toString();
            }
            mark("기동 뒤 큐", state());
            if (notify != null) notify.close();
            return "extra|listener_without_queue => {\"outcome\":" + q(outcome) + ",\"startMs\":" + ms + ",\"container\":" + q(running) + ",\"log\":" + logJson() + "}";
        }
    }

    public static void main(String[] args) throws Exception {
        Path root = Path.of(args.length > 0 ? args[0] : ".");
        String mode = args.length > 1 ? args[1] : "direct";
        Path std = root.resolve("verify/out/queue_basic_std");
        Path work = Files.createTempDirectory("queue_basic_probe");
        PrintStream realOut = System.out;
        List<String> lines = new ArrayList<>();
        String head = "# spring boot " + SpringBootVersion.getVersion() + " | spring framework " + SpringVersion.getVersion() + " | java " + System.getProperty("java.version") + " | " + System.getProperty("os.name") + " | 127.0.0.1 안에서만";
        boolean direct = mode.equals("direct");
        if (!direct) {
            head += Rabbit.versions();
        }
        lines.add(head + " | 알림 하나 " + WORK_MS + "ms | 형식: 보내는 방식|알림 서버 상태 => JSON (results: 주문마다 결과, log: [사건, 값, ms]"
            + (direct ? ")" : ", queue: 브로커 안에서 읽은 [시각, [준비된 메시지, 확인을 기다리는 메시지, 받는 쪽 수] 또는 none(큐 없음)], 바뀔 때마다)"));
        System.setOut(new PrintStream(new LineTap(), true, StandardCharsets.UTF_8));
        try {
            if (mode.equals("nolistenerqueue")) {
                String screen = Files.readString(std.resolve("queue-up").resolve("screen.txt"), StandardCharsets.UTF_8);
                String line = Rabbit.runNoQueue(screen, work);
                Files.write(root.resolve("verify/spring/queue_basic_rabbit_noqueue.out.txt"), List.of(lines.get(0), line), StandardCharsets.UTF_8);
                realOut.println(line);
                System.exit(0);
            }
            for (String key : Files.readAllLines(std.resolve("keys.txt"))) {
                if (key.startsWith("direct-") != direct) continue;
                String screen = Files.readString(std.resolve(key).resolve("screen.txt"), StandardCharsets.UTF_8);
                String line = direct ? runDirect(key, screen, work) : Rabbit.runQueue(key, screen, work);
                lines.add(line);
                realOut.println(key + " 끝");
            }
        } catch (Throwable e) { System.setOut(realOut); e.printStackTrace(realOut); System.exit(1); } finally { System.setOut(realOut); }
        String outName = direct ? "verify/spring/queue_basic_probe.out.txt" : "verify/spring/queue_basic_rabbit_probe.out.txt";
        Files.write(root.resolve(outName), lines, StandardCharsets.UTF_8);
        realOut.println("썼음: " + outName);
        System.exit(0);
    }
}
