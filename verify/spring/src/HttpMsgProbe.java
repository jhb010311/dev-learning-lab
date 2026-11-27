import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.boot.Banner;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.SpringBootConfiguration;
import org.springframework.boot.SpringBootVersion;
import org.springframework.boot.autoconfigure.EnableAutoConfiguration;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.context.annotation.Bean;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.security.config.Customizer;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.core.SpringSecurityCoreVersion;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.security.oauth2.jwt.NimbusJwtDecoder;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

// "HTTP 메시지와 상태 코드" 실습의 서버. 화면의 코드(컨트롤러 메서드, 시큐리티 설정)를 그대로 가진 스프링 부트 서버를 띄운다.
// 요청은 verify/net/httpmsg_probe.js가 소켓으로 화면의 요청 글을 그대로 보내고, 돌아온 글을 그대로 기록한다.
// 실행 인자마다 서버를 한 번씩 띄운다. 인자의 모양: 컨트롤러(simple|owner),인증(jwt|none),버그(true|false)
//   simple : 화면의 "조회" 코드 (소유자를 확인하지 않는 get)      owner : 화면의 "남의 주문을 조회" 코드 (소유자가 아니면 AccessDeniedException)
//   jwt    : 화면의 시큐리티 설정 (Bearer 토큰, JWT)               none  : 인증 방식을 하나도 설정하지 않음
//   버그    : true면 orderService.find 안에서 NullPointerException이 난다
// 서버가 뜨면 표준 출력에 "READY <인자> <포트>"를 쓰고, 표준 입력에 한 줄이 올 때까지 기다렸다가 닫고 다음 인자로 넘어간다.
@SpringBootConfiguration
@EnableAutoConfiguration   // 기본 패키지라서 컴포넌트 스캔은 쓰지 않는다
public class HttpMsgProbe {
    static final byte[] SECRET = "lab-httpmsg-test-secret-0123456789abcdef".getBytes(StandardCharsets.UTF_8);   // 시험용 서명 키(HS256). Probe의 토큰도 이 값으로 서명한다

    @Bean OrderService orderService(org.springframework.core.env.Environment env) { return new OrderService("true".equals(env.getProperty("lab.bug"))); }
    @Bean @ConditionalOnProperty(name = "lab.controller", havingValue = "simple") SimpleGetController simpleGetController(OrderService s) { return new SimpleGetController(s); }
    @Bean @ConditionalOnProperty(name = "lab.controller", havingValue = "owner") OwnerGetController ownerGetController(OrderService s) { return new OwnerGetController(s); }
    @Bean OrderController orderController(OrderService s) { return new OrderController(s); }

    @Bean @ConditionalOnProperty(name = "lab.auth", havingValue = "jwt") JwtDecoder jwtDecoder() { return NimbusJwtDecoder.withSecretKey(new SecretKeySpec(SECRET, "HmacSHA256")).build(); }

    // 화면의 시큐리티 설정 그대로
    @Bean @ConditionalOnProperty(name = "lab.auth", havingValue = "jwt")
    SecurityFilterChain filterChain(HttpSecurity http) throws Exception {
        http.authorizeHttpRequests(a -> a.anyRequest().authenticated())
            .oauth2ResourceServer(o -> o.jwt(Customizer.withDefaults()));   // Bearer 토큰(JWT) 인증
        return http.build();
    }
    // 인증 방식을 하나도 설정하지 않은 구성
    @Bean @ConditionalOnProperty(name = "lab.auth", havingValue = "none")
    SecurityFilterChain noAuthChain(HttpSecurity http) throws Exception {
        http.authorizeHttpRequests(a -> a.anyRequest().authenticated());
        return http.build();
    }

    public static void main(String[] args) throws Exception {
        BufferedReader in = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        System.out.println("VERSION spring boot " + SpringBootVersion.getVersion() + " | spring security " + SpringSecurityCoreVersion.getVersion() + " | " + org.apache.catalina.util.ServerInfo.getServerInfo() + " | java " + System.getProperty("java.version"));
        for (String v : args) {
            String[] p = v.split(",");
            SpringApplication app = new SpringApplication(HttpMsgProbe.class);
            app.setBannerMode(Banner.Mode.OFF);
            try (ConfigurableApplicationContext ctx = app.run("--server.port=0", "--server.address=127.0.0.1", "--lab.controller=" + p[0], "--lab.auth=" + p[1], "--lab.bug=" + p[2], "--logging.level.root=OFF", "--spring.datasource.url=jdbc:h2:mem:httpmsg" + System.nanoTime())) {
                System.out.println("READY " + v + " " + ctx.getEnvironment().getProperty("local.server.port"));
                System.out.flush();
                in.readLine();
            }
        }
        System.out.println("DONE");
    }
}

// 아래의 Order, OrderDto, OrderRequest, OrderNotFoundException, OrderService는 화면에서 "예시로 만든 타입"이라고 밝힌 것들이다
record OrderDto(long id, String item, int quantity) {
    static OrderDto of(Order o) { return new OrderDto(o.id, o.item, o.quantity); }
}
record OrderRequest(@NotBlank String item, @NotNull Integer quantity) { }
class Order {
    final long id; final String item; final int quantity; final String ownerId;
    Order(long id, String item, int quantity, String ownerId) { this.id = id; this.item = item; this.quantity = quantity; this.ownerId = ownerId; }
    boolean isOwnedBy(Jwt me) { return ownerId.equals(me.getSubject()); }
}
class OrderNotFoundException extends RuntimeException {
    OrderNotFoundException(long id) { super("order " + id); }
}
class OrderRepository {
    final Map<Long, Order> orders = new ConcurrentHashMap<>();
    Optional<Order> findById(long id) { return Optional.ofNullable(orders.get(id)); }
}
class OrderService {
    private final OrderRepository orderRepository = new OrderRepository();
    private final String note;       // 버그 구성에서는 null이다
    private long next = 7;
    OrderService(boolean bug) {
        note = bug ? null : "";
        orderRepository.orders.put(1L, new Order(1, "키보드", 2, "7"));       // 회원 7의 주문
        orderRepository.orders.put(55L, new Order(55, "마우스", 1, "8"));     // 다른 회원의 주문
    }
    Order find(long id) {
        note.length();                                        // 버그 구성: 여기서 NullPointerException
        return orderRepository.findById(id)
            .orElseThrow(() -> new OrderNotFoundException(id));
    }
    synchronized OrderDto create(OrderRequest req) { Order o = new Order(next++, req.item(), req.quantity(), "7"); orderRepository.orders.put(o.id, o); return OrderDto.of(o); }
    void delete(long id) { orderRepository.orders.remove(id); }
}

// 화면의 "조회" 코드와 예외 처리 메서드(없는 주문 → 404)
@RestController
class SimpleGetController {
    private final OrderService orderService;
    SimpleGetController(OrderService orderService) { this.orderService = orderService; }

    @GetMapping("/orders/{id}")
    OrderDto get(@PathVariable long id) {
        return OrderDto.of(orderService.find(id));    // 200 OK + JSON 본문
    }

    @ExceptionHandler(OrderNotFoundException.class)
    @ResponseStatus(HttpStatus.NOT_FOUND)             // 404
    Map<String, String> notFound(OrderNotFoundException e) {
        return Map.of("message", "주문을 찾을 수 없습니다");
    }
}

// 화면의 "남의 주문을 조회" 코드와 예외 처리 메서드
@RestController
class OwnerGetController {
    private final OrderService orderService;
    OwnerGetController(OrderService orderService) { this.orderService = orderService; }

    @GetMapping("/orders/{id}")
    OrderDto get(@PathVariable long id, @AuthenticationPrincipal Jwt me) {
        Order order = orderService.find(id);
        if (!order.isOwnedBy(me)) throw new AccessDeniedException("남의 주문");   // 403
        return OrderDto.of(order);
    }

    @ExceptionHandler(OrderNotFoundException.class)
    @ResponseStatus(HttpStatus.NOT_FOUND)             // 404
    Map<String, String> notFound(OrderNotFoundException e) {
        return Map.of("message", "주문을 찾을 수 없습니다");
    }
}

// 화면의 나머지 컨트롤러 메서드
@RestController
class OrderController {
    private final OrderService orderService;
    OrderController(OrderService orderService) { this.orderService = orderService; }

    @PostMapping("/orders")
    ResponseEntity<OrderDto> create(@RequestBody @Valid OrderRequest req) {
        OrderDto saved = orderService.create(req);
        return ResponseEntity.created(URI.create("/orders/" + saved.id()))   // 201 + Location
                             .body(saved);
    }

    @DeleteMapping("/orders/{id}")
    @ResponseStatus(HttpStatus.NO_CONTENT)            // 204, 본문 없음
    void delete(@PathVariable long id) {
        orderService.delete(id);
    }

    @GetMapping("/order-list")
    ResponseEntity<Void> old() {
        return ResponseEntity.status(HttpStatus.MOVED_PERMANENTLY)   // 301
                             .location(URI.create("/orders")).build();
    }
}
