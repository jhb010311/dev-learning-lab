import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicLong;
import javax.crypto.SecretKey;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.Banner;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.SpringBootConfiguration;
import org.springframework.boot.SpringBootVersion;
import org.springframework.boot.autoconfigure.EnableAutoConfiguration;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.context.annotation.Bean;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.core.Ordered;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.config.Customizer;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.core.SpringSecurityCoreVersion;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jose.jws.MacAlgorithm;
import org.springframework.security.oauth2.jwt.JwsHeader;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.jwt.JwtClaimsSet;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.security.oauth2.jwt.JwtEncoder;
import org.springframework.security.oauth2.jwt.JwtEncoderParameters;
import org.springframework.security.oauth2.jwt.JwtTimestampValidator;
import org.springframework.security.oauth2.jwt.JwtValidators;
import org.springframework.security.oauth2.jwt.NimbusJwtDecoder;
import org.springframework.security.oauth2.jwt.NimbusJwtEncoder;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.filter.OncePerRequestFilter;
import org.springframework.web.server.ResponseStatusException;

// "세션과 JWT" 실습(auth)의 JWT 쪽 서버. 화면의 JWT 코드(NimbusJwtEncoder로 발급, NimbusJwtDecoder로 검증)를 가진 스프링 부트 리소스 서버를 포트마다 한 대씩 띄운다.
// 서버는 서명 검증용 키만 갖고, 로그인 상태를 저장하지 않는다. 리프레시 토큰 구성에서만 리프레시 토큰을 공용 저장소(실제 Redis, StringRedisTemplate)에 둔다.
// 시간: 실제로 50분을 기다리지 않는다. 발급 코드(Instant.now(clock))와 디코더의 JwtTimestampValidator(setClock)에 같은 시계를 주고,
//       /lab/clock으로 그 시계를 분 단위로 앞으로 돌린다. 만료 여유는 기본값 60초 그대로다.
// createRefreshToken, 재발급(/token/refresh), 관리자의 강제 로그아웃(/lab/admin/logout)은 화면에서 "예시로 만든 것"이라고 밝힌 부분이다.
// 요청은 verify/spring/auth_flow_run.js가 실제 nginx(라운드 로빈)를 거쳐 보낸다.
// 사용: java -cp ... AuthJwtApp jwt <Redis 포트> <포트1> [포트2] [포트3]
@SpringBootConfiguration
@EnableAutoConfiguration   // 기본 패키지라서 컴포넌트 스캔은 쓰지 않는다
public class AuthJwtApp {
    static final byte[] serverKey = "lab-auth-test-hs256-secret-key-0123456789".getBytes(StandardCharsets.US_ASCII);   // 시험용 서명 키
    static final Map<String, String> USERS = Map.of("user7", "lab-test-password-7");                                    // 시험 계정 (이 Probe 안에서만 쓰는 값)
    // 가상 시계: 서버를 띄운 시각 + offsetMin분 (서버 세 대가 같은 시계를 본다)
    static final Instant BASE = Instant.now().truncatedTo(ChronoUnit.SECONDS);
    static final AtomicLong offsetMin = new AtomicLong();
    static final Clock clock = new Clock() {
        @Override public ZoneId getZone() { return ZoneOffset.UTC; }
        @Override public Clock withZone(ZoneId zone) { return this; }
        @Override public Instant instant() { return BASE.plus(Duration.ofMinutes(offsetMin.get())); }
    };

    // 화면 코드와 같은 줄
    static final SecretKey key = new SecretKeySpec(serverKey, "HmacSHA256");      // 서버만 아는 키 (서명과 검증에 같은 키)
    @Bean JwtEncoder jwtEncoder() { return NimbusJwtEncoder.withSecretKey(key).build(); }
    @Bean JwtDecoder jwtDecoder() {
        NimbusJwtDecoder decoder = NimbusJwtDecoder.withSecretKey(key).build();
        JwtTimestampValidator ts = new JwtTimestampValidator();   // 여유 60초(기본값), 시계만 가상 시계로
        ts.setClock(clock);
        decoder.setJwtValidator(JwtValidators.createDefaultWithValidators(ts));
        return decoder;
    }

    @Bean SecurityFilterChain filterChain(HttpSecurity http) throws Exception {
        return http
            .csrf(c -> c.disable())
            .sessionManagement(s -> s.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
            .authorizeHttpRequests(a -> a.requestMatchers("/login", "/token/refresh", "/lab/**").permitAll().anyRequest().authenticated())
            .oauth2ResourceServer(o -> o.jwt(Customizer.withDefaults()))   // BearerTokenAuthenticationFilter가 요청마다 decode를 부른다
            .build();
    }

    @RestController
    static class Ctl {
        private final JwtEncoder encoder; private final StringRedisTemplate redis;
        Ctl(JwtEncoder encoder, StringRedisTemplate redis) { this.encoder = encoder; this.redis = redis; }

        String issue(String memberId, long exp) {
            // 로그인 성공 시: 서명한 토큰을 만들어 응답으로 준다 (화면 코드와 같은 줄. Instant.now()만 가상 시계로 잰다)
            Instant now = Instant.now(clock);
            JwtClaimsSet claims = JwtClaimsSet.builder()
                .subject(memberId)
                .issuedAt(now)
                .expiresAt(now.plus(Duration.ofMinutes(exp)))
                .build();
            JwsHeader header = JwsHeader.with(MacAlgorithm.HS256).build();
            String access = encoder.encode(JwtEncoderParameters.from(header, claims)).getTokenValue();
            return access;
        }
        // 예시로 만든 메서드: 14일짜리 리프레시 토큰을 만들고 서버 저장소(Redis)에도 저장한다
        String createRefreshToken(String memberId) {
            String refresh = "r-" + UUID.randomUUID();
            redis.execute((org.springframework.data.redis.core.RedisCallback<Object>) con -> {   // 한 번의 접근(MULTI 없이 두 명령)
                con.stringCommands().setEx(("refresh:" + refresh).getBytes(StandardCharsets.UTF_8), Duration.ofDays(14).toSeconds(), memberId.getBytes(StandardCharsets.UTF_8));
                con.setCommands().sAdd(("refresh-of:" + memberId).getBytes(StandardCharsets.UTF_8), refresh.getBytes(StandardCharsets.UTF_8));
                return null;
            });
            return refresh;
        }

        @PostMapping("/login")
        String login(@RequestParam String id, @RequestParam String password, @RequestParam long exp, @RequestParam(defaultValue = "false") boolean refresh) {
            if (!password.equals(USERS.get(id))) throw new ResponseStatusException(HttpStatus.UNAUTHORIZED);
            String memberId = "7";
            String access = issue(memberId, exp);
            return "access=" + access + (refresh ? "\nrefresh=" + createRefreshToken(memberId) : "");
        }

        // 이후 요청마다: BearerTokenAuthenticationFilter가 decoder.decode(token)을 부른 뒤에야 여기에 닿는다
        @GetMapping("/me")
        String me(@AuthenticationPrincipal Jwt jwt) {
            String userId = jwt.getSubject();
            return "회원 " + userId;
        }

        // 예시로 만든 재발급: 서버는 저장소에서 리프레시 토큰이 유효한지 확인한다
        @PostMapping("/token/refresh")
        ResponseEntity<String> refresh(@RequestParam String refreshToken, @RequestParam long exp) {
            String memberId = redis.opsForValue().get("refresh:" + refreshToken);
            if (memberId == null) return ResponseEntity.status(HttpStatus.UNAUTHORIZED).body("리프레시 토큰이 저장소에 없음");   // 다시 로그인해야 한다
            return ResponseEntity.ok("access=" + issue(memberId, exp));
        }

        // 예시로 만든 관리자 기능: 저장소에서 이 회원의 리프레시 토큰을 지운다
        @PostMapping("/lab/admin/logout")
        String kick(@RequestParam String memberId) {
            Set<String> tokens = redis.opsForSet().members("refresh-of:" + memberId);
            List<String> keys = new ArrayList<>(List.of("refresh-of:" + memberId));
            if (tokens != null) tokens.forEach(t -> keys.add("refresh:" + t));
            redis.delete(keys);
            return "리프레시 토큰 " + (keys.size() - 1) + "개를 지움";
        }

        @PostMapping("/lab/clock")
        String setClock(@RequestParam long min) { offsetMin.set(min); return Instant.now(clock).toString(); }

        @GetMapping("/lab/version")
        String version() {
            return "spring boot " + SpringBootVersion.getVersion() + " | spring security " + SpringSecurityCoreVersion.getVersion() + " | nimbus-jose-jwt " + com.nimbusds.jwt.JWTParser.class.getPackage().getImplementationVersion()
                + " | spring data redis " + StringRedisTemplate.class.getPackage().getImplementationVersion() + " | lettuce " + io.lettuce.core.RedisClient.class.getPackage().getImplementationVersion() + " | java " + System.getProperty("java.version");
        }
    }

    // 어느 서버가 받았는지 응답 헤더로 알린다
    @Bean FilterRegistrationBean<OncePerRequestFilter> serverTag(@Value("${lab.server}") String n) {
        FilterRegistrationBean<OncePerRequestFilter> r = new FilterRegistrationBean<>(new OncePerRequestFilter() {
            @Override protected void doFilterInternal(HttpServletRequest req, HttpServletResponse res, FilterChain chain) throws ServletException, IOException {
                res.setHeader("X-Lab-Server", n);
                chain.doFilter(req, res);
            }
        });
        r.setOrder(Ordered.HIGHEST_PRECEDENCE);   // 시큐리티 필터 체인보다 앞: 401 응답에도 붙는다
        return r;
    }

    public static void main(String[] args) throws Exception {
        String redisPort = args[1];
        List<ConfigurableApplicationContext> all = new ArrayList<>();
        for (int i = 2; i < args.length; i++) {
            SpringApplication app = new SpringApplication(AuthJwtApp.class);
            app.setBannerMode(Banner.Mode.OFF); app.setLogStartupInfo(false);
            all.add(app.run("--server.port=" + args[i], "--server.address=127.0.0.1", "--lab.server=" + (i - 1), "--logging.level.root=OFF",
                "--spring.data.redis.host=127.0.0.1", "--spring.data.redis.port=" + redisPort, "--spring.data.redis.timeout=3s",
                "--spring.datasource.url=jdbc:h2:mem:authjwt" + System.nanoTime()));
        }
        System.out.println("READY jwt");
        System.out.flush();
        new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8)).readLine();
        for (ConfigurableApplicationContext c : all) c.close();
        System.out.println("DONE");
    }
}
