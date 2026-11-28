package sagaprobe.outbox;

import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.util.List;
import org.springframework.boot.ApplicationRunner;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.SpringBootConfiguration;
import org.springframework.boot.autoconfigure.EnableAutoConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.env.Environment;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.kafka.annotation.KafkaListener;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.transaction.annotation.Transactional;

// saga 실습의 "Outbox: 저장과 메시지 발행 사이에 서버가 죽으면" 부분을 실제로 돌리는 주문 서비스와, 메시지를 받는 다른 서비스.
//   java ... sagaprobe.outbox.OutboxApp app   --app.mode=after|before|outbox [--app.place=상품] [--app.crash=지점]
//   java ... sagaprobe.outbox.OutboxApp other                                (topic orders를 받아 other_db.received에 적음)
// 주문 서비스의 코드는 화면의 code()와 같은 모양이다(JPA 리포지토리, @Transactional, KafkaTemplate, @Scheduled 릴레이).
// 화면에 없는 것은 Crash.point(...) 한 줄뿐이다. app.crash가 그 지점 이름이면 거기서 프로세스를 Runtime.halt로 끝낸다(close도, 커밋도, 종료 훅도 없음).
//   after-commit        : placeOrder가 돌아온 뒤(커밋 끝), kafka.send 전
//   before-commit       : placeOrder 안에서 kafka.send 뒤, 메서드가 끝나 커밋하기 전. 죽기 전에 kafka.flush()로 브로커가 받을 때까지 기다린다
//                         (KafkaTemplate.send는 비동기라, 기다리지 않으면 메시지가 프로듀서의 버퍼에만 있다가 함께 사라질 수 있다. before-commit-nowait로 따로 확인)
//   outbox-after-commit : placeOrder(주문 + outbox 행 한 트랜잭션)가 돌아온 뒤, 릴레이가 읽기 전
//   relay-after-send    : 릴레이가 kafka.send를 한 뒤, markSent를 저장하기 전(flush로 브로커 도달을 기다린 뒤 halt)
// findUnsent는 스프링 데이터가 메서드 이름으로 만들 수 없는 이름이라 @Query로 적었다(화면의 code()에도 같은 줄을 둔다).
@SpringBootConfiguration
@EnableAutoConfiguration
public class OutboxApp {
    public static void main(String[] args) {
        String role = args[0];
        String mode = "";
        for (String a : args) if (a.startsWith("--app.mode=")) mode = a.substring(11);
        Class<?> r = role.equals("other") ? OtherRole.class : mode.equals("outbox") ? OutboxRole.class : mode.equals("before") ? BeforeRole.class : AfterRole.class;
        new SpringApplication(OutboxApp.class, r).run(java.util.Arrays.copyOfRange(args, 1, args.length));
    }
}

class Crash {
    static Environment env;
    static void point(String name, KafkaTemplate<?, ?> kafka) {
        String want = env.getProperty("app.crash", "none");
        if (want.equals(name + "-nowait")) { System.out.println("CRASHPOINT " + name + " nowait " + dirty()); System.out.flush(); Runtime.getRuntime().halt(99); }
        if (!want.equals(name)) return;
        if (kafka != null) kafka.flush();          // 메시지가 브로커에 도달한 뒤에 죽는다
        System.out.println("CRASHPOINT " + name + " " + dirty()); System.out.flush();
        Runtime.getRuntime().halt(99);
    }
    // 커밋되지 않은 행까지 보는 별도 커넥션(READ UNCOMMITTED)으로 orders 행 수를 센다: "커밋 전에 INSERT는 이미 나갔는가"
    static String dirty() {
        try (Connection c = DriverManager.getConnection(env.getProperty("spring.datasource.url"), env.getProperty("spring.datasource.username"), env.getProperty("spring.datasource.password"))) {
            c.setTransactionIsolation(Connection.TRANSACTION_READ_UNCOMMITTED);
            try (ResultSet rs = c.createStatement().executeQuery("select count(*) from orders")) { rs.next(); return "uncommittedOrders=" + rs.getInt(1); }
        } catch (Exception e) { return "uncommittedOrders=?" + e; }
    }
}

@Entity
@Table(name = "orders")
class Order {
    @Id @GeneratedValue(strategy = GenerationType.IDENTITY) Long id;
    String item;
    protected Order() { }
    Order(String item) { this.item = item; }
    Long getId() { return id; }
    String getItem() { return item; }
}

record OrderCreated(Long orderId, String item) {
    OrderCreated(Order o) { this(o.getId(), o.getItem()); }
}

@Entity
@Table(name = "outbox_message")
class OutboxMessage {
    @Id @GeneratedValue(strategy = GenerationType.IDENTITY) Long id;
    String type;
    String topic;
    String payload;
    boolean sent;
    protected OutboxMessage() { }
    OutboxMessage(String type, Order order) {
        this.type = type; this.topic = "orders";
        this.payload = "{\"type\":\"" + type + "\",\"orderId\":" + order.getId() + ",\"item\":\"" + order.getItem() + "\"}";
    }
    String topic() { return topic; }
    String payload() { return payload; }
    void markSent() { sent = true; }
}

interface OrderRepository extends JpaRepository<Order, Long> { }

interface OutboxRepository extends JpaRepository<OutboxMessage, Long> {
    @Query("select m from OutboxMessage m where m.sent = false order by m.id")
    List<OutboxMessage> findUnsent();
}

// ---------- DB 커밋 후에 메시지 발행 ----------
@Configuration
class AfterRole {
    @Bean AfterOrderService orderService(OrderRepository r) { return new AfterOrderService(r); }
    @Bean AfterCaller caller(AfterOrderService s, KafkaTemplate<String, Object> kafka) { return new AfterCaller(s, kafka); }
    @Bean ApplicationRunner place(AfterCaller c, Environment env) { Crash.env = env; return a -> { String it = env.getProperty("app.place"); if (it != null) { c.order(new Order(it)); System.out.println("PLACED"); } }; }
}
class AfterOrderService {
    final OrderRepository orderRepository;
    AfterOrderService(OrderRepository r) { this.orderRepository = r; }
    @Transactional
    public void placeOrder(Order order) {
        orderRepository.save(order);
    }                                        // 여기서 DB 커밋
}
class AfterCaller {
    final AfterOrderService orderService; final KafkaTemplate<String, Object> kafka;
    AfterCaller(AfterOrderService s, KafkaTemplate<String, Object> kafka) { this.orderService = s; this.kafka = kafka; }
    public void order(Order order) {
        orderService.placeOrder(order);      // 돌아오면 이미 커밋됨
        Crash.point("after-commit", null);
        kafka.send("orders", new OrderCreated(order));   // 커밋이 끝난 뒤 발행
    }
}

// ---------- 메시지 발행 후에 DB 커밋 ----------
@Configuration
class BeforeRole {
    @Bean BeforeOrderService orderService(OrderRepository r, KafkaTemplate<String, Object> kafka) { return new BeforeOrderService(r, kafka); }
    @Bean ApplicationRunner place(BeforeOrderService s, Environment env) { Crash.env = env; return a -> { String it = env.getProperty("app.place"); if (it != null) { s.placeOrder(new Order(it)); System.out.println("PLACED"); } }; }
}
class BeforeOrderService {
    final OrderRepository orderRepository; final KafkaTemplate<String, Object> kafka;
    BeforeOrderService(OrderRepository r, KafkaTemplate<String, Object> kafka) { this.orderRepository = r; this.kafka = kafka; }
    @Transactional
    public void placeOrder(Order order) {
        orderRepository.save(order);
        kafka.send("orders", new OrderCreated(order));   // 커밋 전에 발행
        Crash.point("before-commit", kafka);
    }                                        // 여기서 DB 커밋
}

// ---------- Outbox 테이블에 함께 저장 ----------
@Configuration
@EnableScheduling
class OutboxRole {
    @Bean OutboxOrderService orderService(OrderRepository o, OutboxRepository b) { return new OutboxOrderService(o, b); }
    @Bean OutboxRelay relay(OutboxRepository b, KafkaTemplate<String, String> kafka) { return new OutboxRelay(b, kafka); }
    @Bean ApplicationRunner place(OutboxOrderService s, Environment env) { Crash.env = env; return a -> { String it = env.getProperty("app.place"); if (it != null) { s.placeOrder(new Order(it)); System.out.println("PLACED"); Crash.point("outbox-after-commit", null); } }; }
}
class OutboxOrderService {
    final OrderRepository orderRepository; final OutboxRepository outboxRepository;
    OutboxOrderService(OrderRepository o, OutboxRepository b) { this.orderRepository = o; this.outboxRepository = b; }
    @Transactional
    public void placeOrder(Order order) {
        orderRepository.save(order);
        outboxRepository.save(new OutboxMessage("OrderCreated", order));   // 같은 트랜잭션
    }
}
class OutboxRelay {
    final OutboxRepository outboxRepository; final KafkaTemplate<String, String> kafka;
    OutboxRelay(OutboxRepository b, KafkaTemplate<String, String> kafka) { this.outboxRepository = b; this.kafka = kafka; }
    // 별도의 릴레이가 주기적으로 실행
    @Scheduled(fixedDelay = 1000)
    void relay() {
        for (OutboxMessage m : outboxRepository.findUnsent()) {
            kafka.send(m.topic(), m.payload());
            Crash.point("relay-after-send", kafka);
            m.markSent();                    // 보낸 뒤 표시하고
            outboxRepository.save(m);        // 그 표시를 저장한다
        }
    }
}

// ---------- 메시지를 받는 다른 서비스 ----------
@Configuration
class OtherRole {
    @Bean OtherService other(JdbcTemplate db) { return new OtherService(db); }
}
class OtherService {
    final JdbcTemplate db; OtherService(JdbcTemplate db) { this.db = db; }
    @KafkaListener(topics = "orders", groupId = "other-service")
    public void on(String payload) { db.update("insert into received(payload, received_at) values (?, now(6))", payload); }
}
