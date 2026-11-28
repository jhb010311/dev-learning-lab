package sagaprobe.saga;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.SpringBootConfiguration;
import org.springframework.boot.autoconfigure.EnableAutoConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.kafka.annotation.KafkaListener;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

// saga 실습의 "Saga: 중간 단계가 실패하면" 부분을 실제로 돌리는 서비스 네 개.
// 같은 jar(클래스)에서 첫 인자로 역할을 고른다: order | payment | stock | ship. 역할마다 따로 자바 프로세스(컨테이너)로 뜨고,
// 자기 DB(MySQL 8.4의 order_db, payment_db, stock_db, ship_db)에만 접속한다. 서비스끼리는 Kafka 토픽으로만 이야기한다(코레오그래피, 중앙 조정자 없음).
//
// 정방향:  주문 생성(PENDING) → order-created → 결제 승인 → payment-approved → 재고 차감 → stock-reserved → 배송 요청 → shipment-requested → 주문 확정
// 실패:    단계의 로컬 트랜잭션이 예외로 롤백되고, 그 서비스가 "실패" 이벤트(payment-failed, stock-failed, shipment-failed)를 발행한다.
// 보상:    바로 앞 단계가 실패 이벤트를 받아 자기 보상을 커밋하고 "보상 완료" 이벤트를 다시 발행해 그 앞 단계로 이어진다.
//          shipment-failed → 재고 복구 → stock-restored → 결제 취소(환불) → payment-refunded → 주문 취소
//          stock-failed → 결제 취소(환불) → payment-refunded → 주문 취소,   payment-failed → 주문 취소
// 실패는 데이터로 만든다: 결제는 잔액 부족, 재고는 수량 0, 배송은 배송하지 않는 지역. 각 단계는 먼저 자기 행을 INSERT한 뒤 조건을 검사하므로,
// 실패하면 그 INSERT가 롤백돼 행이 남지 않는 것으로 "로컬 트랜잭션 롤백"을 확인한다.
// 이벤트의 값은 "주문번호;고객;금액;상품;지역" 문자열이다. 시각은 MySQL의 now(6)(같은 서버라 시계가 하나)로 남겨 보상의 순서를 본다.
@SpringBootConfiguration
@EnableAutoConfiguration
public class SagaService {
    public static void main(String[] args) {
        String role = args[0];
        Class<?> r = switch (role) { case "order" -> OrderRole.class; case "payment" -> PaymentRole.class; case "stock" -> StockRole.class; default -> ShipRole.class; };
        SpringApplication app = new SpringApplication(SagaService.class, r);
        app.run(java.util.Arrays.copyOfRange(args, 1, args.length));
    }


    static String f(String ev, int i) { return ev.split(";")[i]; }
}

// ---------- 1. 주문 서비스 ----------
@Configuration
class OrderRole {
    @Bean SecurityFilterChain open(HttpSecurity http) throws Exception { return http.csrf(c -> c.disable()).authorizeHttpRequests(a -> a.anyRequest().permitAll()).build(); }
    @Bean OrderTx orderTx(JdbcTemplate db) { return new OrderTx(db); }
    @Bean OrderController orderController(OrderTx tx, KafkaTemplate<String, String> kafka) { return new OrderController(tx, kafka); }
    @Bean OrderEvents orderEvents(OrderTx tx) { return new OrderEvents(tx); }
}
class OrderTx {
    final JdbcTemplate db; OrderTx(JdbcTemplate db) { this.db = db; }
    @Transactional public void create(long id) { db.update("insert into orders(id, status, created_at) values (?, 'PENDING', now(6))", id); }
    @Transactional public void cancel(long id) { db.update("update orders set status = 'CANCELLED', compensated_at = now(6) where id = ? and status = 'PENDING'", id); }
    @Transactional public void confirm(long id) { db.update("update orders set status = 'CONFIRMED', confirmed_at = now(6) where id = ? and status = 'PENDING'", id); }
}
@RestController
class OrderController {
    final OrderTx tx; final KafkaTemplate<String, String> kafka;
    OrderController(OrderTx tx, KafkaTemplate<String, String> kafka) { this.tx = tx; this.kafka = kafka; }
    @PostMapping("/orders")
    public String place(@RequestParam long id, @RequestParam String customer, @RequestParam int amount, @RequestParam String product, @RequestParam String region) {
        tx.create(id);                                                   // 주문 DB에 커밋
        kafka.send("order-created", id + ";" + customer + ";" + amount + ";" + product + ";" + region);   // 커밋 뒤에 다음 단계로 알림
        return "PENDING";
    }
}
class OrderEvents {
    final OrderTx tx; OrderEvents(OrderTx tx) { this.tx = tx; }
    @KafkaListener(topics = { "payment-failed", "payment-refunded" }, groupId = "order-service")
    public void onCancel(String ev) { tx.cancel(Long.parseLong(SagaService.f(ev, 0))); }          // 보상: 주문 취소
    @KafkaListener(topics = "shipment-requested", groupId = "order-service")
    public void onShipped(String ev) { tx.confirm(Long.parseLong(SagaService.f(ev, 0))); }        // 네 단계가 끝나면 주문 확정
}

// ---------- 2. 결제 서비스 ----------
@Configuration
class PaymentRole {
    @Bean PaymentTx paymentTx(JdbcTemplate db) { return new PaymentTx(db); }
    @Bean PaymentEvents paymentEvents(PaymentTx tx, KafkaTemplate<String, String> kafka) { return new PaymentEvents(tx, kafka); }
}
class PaymentTx {
    final JdbcTemplate db; PaymentTx(JdbcTemplate db) { this.db = db; }
    @Transactional public void approve(String ev) {
        long id = Long.parseLong(SagaService.f(ev, 0)); String customer = SagaService.f(ev, 1); int amount = Integer.parseInt(SagaService.f(ev, 2));
        db.update("insert into payment(order_id, customer, amount, status, approved_at) values (?, ?, ?, 'APPROVED', now(6))", id, customer, amount);
        int n = db.update("update balance set amount = amount - ? where customer = ? and amount >= ?", amount, customer, amount);
        if (n == 0) throw new IllegalStateException("잔액 부족");        // 이 트랜잭션의 INSERT도 함께 롤백된다
    }
    @Transactional public void refund(String ev) {
        long id = Long.parseLong(SagaService.f(ev, 0));
        int n = db.update("update payment set status = 'REFUNDED', compensated_at = now(6) where order_id = ? and status = 'APPROVED'", id);
        if (n == 1) db.update("update balance b join payment p on p.customer = b.customer set b.amount = b.amount + p.amount where p.order_id = ?", id);
    }
}
class PaymentEvents {
    final PaymentTx tx; final KafkaTemplate<String, String> kafka;
    PaymentEvents(PaymentTx tx, KafkaTemplate<String, String> kafka) { this.tx = tx; this.kafka = kafka; }
    @KafkaListener(topics = "order-created", groupId = "payment-service")
    public void onOrderCreated(String ev) {
        try { tx.approve(ev); } catch (RuntimeException e) { kafka.send("payment-failed", ev); return; }
        kafka.send("payment-approved", ev);
    }
    @KafkaListener(topics = { "stock-failed", "stock-restored" }, groupId = "payment-service")
    public void onCompensate(String ev) { tx.refund(ev); kafka.send("payment-refunded", ev); }   // 보상: 결제 취소(환불)
}

// ---------- 3. 재고 서비스 ----------
@Configuration
class StockRole {
    @Bean StockTx stockTx(JdbcTemplate db) { return new StockTx(db); }
    @Bean StockEvents stockEvents(StockTx tx, KafkaTemplate<String, String> kafka) { return new StockEvents(tx, kafka); }
}
class StockTx {
    final JdbcTemplate db; StockTx(JdbcTemplate db) { this.db = db; }
    @Transactional public void reserve(String ev) {
        long id = Long.parseLong(SagaService.f(ev, 0)); String product = SagaService.f(ev, 3);
        db.update("insert into stock_log(order_id, product, status, reserved_at) values (?, ?, 'RESERVED', now(6))", id, product);
        int n = db.update("update stock set qty = qty - 1 where product = ? and qty >= 1", product);
        if (n == 0) throw new IllegalStateException("재고 부족");
    }
    @Transactional public void restore(String ev) {
        long id = Long.parseLong(SagaService.f(ev, 0));
        int n = db.update("update stock_log set status = 'RESTORED', compensated_at = now(6) where order_id = ? and status = 'RESERVED'", id);
        if (n == 1) db.update("update stock s join stock_log l on l.product = s.product set s.qty = s.qty + 1 where l.order_id = ?", id);
    }
}
class StockEvents {
    final StockTx tx; final KafkaTemplate<String, String> kafka;
    StockEvents(StockTx tx, KafkaTemplate<String, String> kafka) { this.tx = tx; this.kafka = kafka; }
    @KafkaListener(topics = "payment-approved", groupId = "stock-service")
    public void onPaid(String ev) {
        try { tx.reserve(ev); } catch (RuntimeException e) { kafka.send("stock-failed", ev); return; }
        kafka.send("stock-reserved", ev);
    }
    @KafkaListener(topics = "shipment-failed", groupId = "stock-service")
    public void onCompensate(String ev) { tx.restore(ev); kafka.send("stock-restored", ev); }      // 보상: 재고 복구
}

// ---------- 4. 배송 서비스 ----------
@Configuration
class ShipRole {
    @Bean ShipTx shipTx(JdbcTemplate db) { return new ShipTx(db); }
    @Bean ShipEvents shipEvents(ShipTx tx, KafkaTemplate<String, String> kafka) { return new ShipEvents(tx, kafka); }
}
class ShipTx {
    final JdbcTemplate db; ShipTx(JdbcTemplate db) { this.db = db; }
    @Transactional public void request(String ev) {
        long id = Long.parseLong(SagaService.f(ev, 0)); String region = SagaService.f(ev, 4);
        db.update("insert into shipment(order_id, region, status, requested_at) values (?, ?, 'REQUESTED', now(6))", id, region);
        Integer ok = db.queryForObject("select count(*) from region where name = ?", Integer.class, region);
        if (ok == 0) throw new IllegalStateException("배송하지 않는 지역");
    }
}
class ShipEvents {
    final ShipTx tx; final KafkaTemplate<String, String> kafka;
    ShipEvents(ShipTx tx, KafkaTemplate<String, String> kafka) { this.tx = tx; this.kafka = kafka; }
    @KafkaListener(topics = "stock-reserved", groupId = "ship-service")
    public void onReserved(String ev) {
        try { tx.request(ev); } catch (RuntimeException e) { kafka.send("shipment-failed", ev); return; }
        kafka.send("shipment-requested", ev);
    }
}
