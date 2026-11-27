import jakarta.servlet.DispatcherType;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.servlet.http.HttpServletResponseWrapper;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.EnumSet;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.boot.Banner;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.SpringBootConfiguration;
import org.springframework.boot.SpringBootVersion;
import org.springframework.boot.autoconfigure.EnableAutoConfiguration;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Import;
import org.springframework.context.event.EventListener;
import org.springframework.core.Ordered;
import org.springframework.http.HttpStatus;
import org.springframework.security.authorization.AuthorizationEventPublisher;
import org.springframework.security.authorization.SpringAuthorizationEventPublisher;
import org.springframework.security.authorization.event.AuthorizationEvent;
import org.springframework.security.config.Customizer;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.GrantedAuthority;
import org.springframework.security.core.SpringSecurityCoreVersion;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.security.oauth2.jwt.JwtException;
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationConverter;
import org.springframework.security.oauth2.server.resource.web.BearerTokenAuthenticationEntryPoint;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.www.BasicAuthenticationFilter;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.filter.OncePerRequestFilter;

// "시큐리티 필터 체인" 실습의 열두 가지 조합을 실제 스프링 부트 + 스프링 시큐리티 리소스 서버에 HTTP 요청을 보내 확인한다. 대역은 쓰지 않는다.
// 실제로 도는 것: 스프링 부트 4.1.1, 스프링 시큐리티 7.1.1(core·web·config·oauth2-resource-server·oauth2-jose), nimbus-jose-jwt 10.9.1.
//   variant std     : 화면의 설정 코드 그대로(SecurityScreenConfig.java. security_std_run.js가 실습 파일의 code()에서 만들어 함께 컴파일한다).
//                     http.oauth2ResourceServer(o -> o.jwt(Customizer.withDefaults()))가 넣는 BearerTokenAuthenticationFilter,
//                     BearerTokenAuthenticationEntryPoint, BearerTokenAccessDeniedHandler가 실제로 돈다.
//   variant custom  : 비교용. 틀린 토큰이어도 거절하지 않고 넘기는, 직접 만든 필터(요약 글 "직접 짜면 이 요청은 200"의 근거). 검증은 같은 JwtDecoder로 한다.
//   variant handlers: 비교용. oauth2ResourceServer(o -> o.authenticationEntryPoint(…).accessDeniedHandler(…))로 다른 구현을 넘긴 구성(요약 글의 근거).
// 지켜보는 방법(동작을 바꾸지 않는 것만 쓴다):
//   - 시큐리티 필터 체인보다 바깥에 둔 서블릿 필터(Watch)가 응답을 감싸, 상태 코드가 정해지는 순간의 호출 스택에서 스프링 시큐리티 클래스 이름을 적는다
//     (누가 응답을 만들었는지: BearerTokenAuthenticationEntryPoint/BearerTokenAccessDeniedHandler, 누가 불렀는지: BearerTokenAuthenticationFilter/ExceptionTranslationFilter).
//     체인이 끝난 뒤 SecurityContextHolder가 비었는지, 오류 페이지로 다시 넘어갔는지(DispatcherType.ERROR)도 적는다.
//   - AuthorizationEventPublisher 빈(스프링 시큐리티가 주는 SpringAuthorizationEventPublisher)으로 AuthorizationFilter의 판단과 그때의 인증 정보를 받는다.
//   - 컨트롤러는 실행됐는지와 그때의 인증 정보, @AuthenticationPrincipal Jwt로 받은 클레임을 적는다.
//   - @RestControllerAdvice(Advice)는 모든 예외를 418로 바꾸게 해 두었다. 401·403이 그대로 나오면 @ControllerAdvice에 닿지 않는다는 뜻이다.
// 토큰은 "JWT의 구조와 검증" 실습과 같은 모양(HS256, 회원 7, role)으로 만들고, 만료 시각만 실행 시각의 10분 뒤로 한다(디코더는 화면의 코드 그대로 시스템 시계를 쓴다).
// 사용: node verify/spring/security_std_run.js   (SecurityScreenConfig.java를 만들고, 컴파일하고, 실행해 verify/spring/security_std_probe.out.txt를 쓴다)
@SpringBootConfiguration
@EnableAutoConfiguration
@RestController
@Import(SecurityScreenConfig.class)
public class SecurityStdProbe {
    static final byte[] serverKey = "shop-example-hs256-secret-key-01".getBytes(StandardCharsets.US_ASCII);   // 시험용 값
    static final int PORT = 19602;

    // ---- 요청 하나를 지켜본 기록 (요청은 하나씩 차례로 보낸다) ----
    static final AtomicInteger controllerRuns = new AtomicInteger();
    static volatile String seenAuth, seenPrincipal, authz, statusBy, afterChain;
    static final List<String> dispatches = java.util.Collections.synchronizedList(new ArrayList<>());
    static void reset() { seenAuth = "-"; seenPrincipal = "-"; authz = "-"; statusBy = "-"; afterChain = "-"; dispatches.clear(); }
    static String show(Authentication a) {
        return a == null ? "null" : a.getClass().getSimpleName() + ":" + a.getName() + ":" + a.getAuthorities().stream().map(GrantedAuthority::getAuthority).sorted().toList();
    }

    @GetMapping("/public/notice") public String notice(@AuthenticationPrincipal Jwt jwt) { record(jwt); return "notice"; }
    @GetMapping("/orders") public String orders(@AuthenticationPrincipal Jwt jwt) { record(jwt); return "orders"; }
    @GetMapping("/admin/users") public String users(@AuthenticationPrincipal Jwt jwt) { record(jwt); return "users"; }
    static void record(Jwt jwt) {
        controllerRuns.incrementAndGet();
        seenAuth = show(SecurityContextHolder.getContext().getAuthentication());
        seenPrincipal = jwt == null ? "null" : "sub=" + jwt.getSubject() + ",role=" + jwt.getClaimAsString("role");
    }

    // 모든 예외를 418로 바꾸는 @RestControllerAdvice. 시큐리티의 401·403이 여기에 닿는지 본다
    @RestControllerAdvice
    static class Advice {
        @ExceptionHandler(Exception.class) @ResponseStatus(HttpStatus.I_AM_A_TEAPOT)
        String any(Exception e) { return "advice:" + e.getClass().getSimpleName(); }
    }

    // AuthorizationFilter의 판단을 받는다 (허용도 알리게 한다)
    @Bean AuthorizationEventPublisher authorizationEventPublisher(ApplicationEventPublisher publisher) {
        SpringAuthorizationEventPublisher p = new SpringAuthorizationEventPublisher(publisher);
        p.setShouldPublishResult(result -> true);
        return p;
    }
    @EventListener public void onAuthorization(AuthorizationEvent e) {
        if (!(e.getObject() instanceof HttpServletRequest req) || req.getDispatcherType() != DispatcherType.REQUEST) return;
        authz = (e.getAuthorizationResult().isGranted() ? "granted" : "denied") + "@" + show(e.getAuthentication().get());
    }

    // 시큐리티 필터 체인보다 바깥에서 응답을 지켜보는 필터
    static class Watch extends OncePerRequestFilter {
        @Override protected boolean shouldNotFilterErrorDispatch() { return false; }
        @Override protected void doFilterInternal(HttpServletRequest req, HttpServletResponse res, FilterChain chain) throws ServletException, IOException {
            dispatches.add(req.getDispatcherType().name());
            if (req.getDispatcherType() != DispatcherType.REQUEST) { chain.doFilter(req, res); return; }
            HttpServletResponse w = new HttpServletResponseWrapper(res) {
                void note(int sc) {
                    if (sc < 400) return;
                    List<String> who = new ArrayList<>();
                    for (StackTraceElement el : new Throwable().getStackTrace()) {
                        String c = el.getClassName();
                        if (!c.startsWith("org.springframework.security.") && !c.startsWith("SecurityStdProbe")) continue;
                        String simple = c.substring(c.lastIndexOf('.') + 1).replaceAll("\\$.*", "");
                        if (simple.equals("SecurityStdProbe") || simple.endsWith("FilterChainProxy") || simple.equals("VirtualFilterChain") || simple.endsWith("DecoratedFilter")) continue;
                        if (who.isEmpty() || !who.get(who.size() - 1).equals(simple)) who.add(simple);
                    }
                    statusBy = sc + " " + String.join(" < ", who);
                }
                @Override public void setStatus(int sc) { note(sc); super.setStatus(sc); }
                @Override public void sendError(int sc) throws IOException { note(sc); super.sendError(sc); }
                @Override public void sendError(int sc, String msg) throws IOException { note(sc); super.sendError(sc, msg); }
            };
            try { chain.doFilter(req, w); }
            finally { afterChain = show(SecurityContextHolder.getContext().getAuthentication()); }
        }
    }
    @Bean FilterRegistrationBean<Watch> watch() {
        FilterRegistrationBean<Watch> r = new FilterRegistrationBean<>(new Watch());
        r.setOrder(Ordered.HIGHEST_PRECEDENCE);
        r.setDispatcherTypes(EnumSet.of(DispatcherType.REQUEST, DispatcherType.ERROR));
        return r;
    }

    // ---- variant custom: 틀린 토큰을 거절하지 않고 넘기는, 직접 만든 필터 ----
    static class LenientJwtFilter extends OncePerRequestFilter {
        final JwtDecoder decoder; final JwtAuthenticationConverter converter;
        LenientJwtFilter(JwtDecoder decoder, JwtAuthenticationConverter converter) { this.decoder = decoder; this.converter = converter; }
        @Override protected void doFilterInternal(HttpServletRequest req, HttpServletResponse res, FilterChain chain) throws ServletException, IOException {
            String h = req.getHeader("Authorization");
            if (h != null && h.startsWith("Bearer ")) {
                try { SecurityContextHolder.getContext().setAuthentication(converter.convert(decoder.decode(h.substring(7)))); }
                catch (JwtException e) { /* 틀린 토큰: 거절하지 않고 그냥 넘긴다 */ }
            }
            chain.doFilter(req, res);
        }
    }
    @Configuration @ConditionalOnProperty(name = "lab.variant", havingValue = "custom")
    static class CustomConfig {
        @Bean JwtDecoder jwtDecoder() { return new SecurityScreenConfig().jwtDecoder(new String(serverKey, StandardCharsets.US_ASCII)); }
        @Bean JwtAuthenticationConverter jwtAuthenticationConverter() { return new SecurityScreenConfig().jwtAuthenticationConverter(); }
        @Bean SecurityFilterChain filterChain(HttpSecurity http, JwtDecoder decoder, JwtAuthenticationConverter converter) throws Exception {
            return http
                .sessionManagement(s -> s.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
                .authorizeHttpRequests(auth -> auth
                    .requestMatchers("/public/**").permitAll()
                    .requestMatchers("/admin/**").hasRole("ADMIN")
                    .anyRequest().authenticated())
                .addFilterBefore(new LenientJwtFilter(decoder, converter), BasicAuthenticationFilter.class)
                .exceptionHandling(e -> e.authenticationEntryPoint(new BearerTokenAuthenticationEntryPoint()))
                .build();
        }
    }
    // ---- variant handlers: 401·403 응답을 만드는 구현을 oauth2ResourceServer에 넘긴다 ----
    @Configuration @ConditionalOnProperty(name = "lab.variant", havingValue = "handlers")
    static class HandlersConfig {
        @Bean JwtDecoder jwtDecoder() { return new SecurityScreenConfig().jwtDecoder(new String(serverKey, StandardCharsets.US_ASCII)); }
        @Bean JwtAuthenticationConverter jwtAuthenticationConverter() { return new SecurityScreenConfig().jwtAuthenticationConverter(); }
        @Bean SecurityFilterChain filterChain(HttpSecurity http) throws Exception {
            return http
                .sessionManagement(s -> s.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
                .authorizeHttpRequests(auth -> auth
                    .requestMatchers("/public/**").permitAll()
                    .requestMatchers("/admin/**").hasRole("ADMIN")
                    .anyRequest().authenticated())
                .oauth2ResourceServer(o -> o.jwt(Customizer.withDefaults())
                    .authenticationEntryPoint((req, res, ex) -> { res.setStatus(401); res.setContentType("application/json"); res.getWriter().write("{\"error\":\"login required\"}"); })
                    .accessDeniedHandler((req, res, ex) -> { res.setStatus(403); res.setContentType("application/json"); res.getWriter().write("{\"error\":\"forbidden\"}"); }))
                .build();
        }
    }

    static String b64u(String s) { return Base64.getUrlEncoder().withoutPadding().encodeToString(s.getBytes(StandardCharsets.UTF_8)); }
    static String sign(String hp) throws Exception {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(serverKey, "HmacSHA256"));
        return Base64.getUrlEncoder().withoutPadding().encodeToString(mac.doFinal(hp.getBytes(StandardCharsets.US_ASCII)));
    }

    public static void main(String[] args) throws Exception {
        long exp = Instant.now().getEpochSecond() + 600;   // 실행 시각의 10분 뒤
        String h = b64u("{\"alg\":\"HS256\",\"typ\":\"JWT\"}");
        String pUser = b64u("{\"sub\":\"7\",\"role\":\"USER\",\"exp\":" + exp + "}"), pAdmin = b64u("{\"sub\":\"7\",\"role\":\"ADMIN\",\"exp\":" + exp + "}");
        String user = h + "." + pUser + "." + sign(h + "." + pUser), admin = h + "." + pAdmin + "." + sign(h + "." + pAdmin);
        String bad = h + "." + pAdmin + "." + sign(h + "." + pUser);   // 내용을 고치고 서명은 그대로 둔 토큰
        List<String> out = new ArrayList<>();
        out.add("# spring boot " + SpringBootVersion.getVersion() + " | spring security " + SpringSecurityCoreVersion.getVersion() + " (oauth2ResourceServer 실제 실행) | nimbus-jose-jwt "
            + com.nimbusds.jwt.JWTParser.class.getPackage().getImplementationVersion() + " | java " + System.getProperty("java.version"));
        out.add("# screen.sha256 " + args[1]);
        out.add("# token: HS256, sub=7, role=USER/ADMIN, exp=실행 시각+600초(" + Instant.ofEpochSecond(exp) + "), bad=ADMIN으로 고친 내용에 USER 토큰의 서명");
        HttpClient client = HttpClient.newHttpClient();
        for (String variant : new String[] { "std", "custom", "handlers" }) {
            SpringApplication app = new SpringApplication(SecurityStdProbe.class);
            app.setBannerMode(Banner.Mode.OFF); app.setLogStartupInfo(false);
            try (ConfigurableApplicationContext ctx = app.run("--server.port=" + PORT, "--server.address=127.0.0.1", "--lab.variant=" + variant, "--app.jwt.secret=" + new String(serverKey, StandardCharsets.US_ASCII),
                    "--logging.level.root=OFF", "--spring.datasource.url=jdbc:h2:mem:securitystd" + System.nanoTime())) {
                SecurityFilterChain chain = ctx.getBean(SecurityFilterChain.class);
                out.add("# chain." + variant + " " + String.join(" > ", chain.getFilters().stream().map(f -> f.getClass().getSimpleName()).toList()));
                out.add("# beans." + variant + " JwtDecoder=" + ctx.getBean(JwtDecoder.class).getClass().getSimpleName() + " JwtAuthenticationConverter=" + Arrays.asList(ctx.getBeanNamesForType(JwtAuthenticationConverter.class)));
                for (String who : new String[] { "none", "bad", "user", "admin" })
                    for (String p : new String[] { "public", "orders", "admin" }) {
                        String url = "http://127.0.0.1:" + PORT + (p.equals("public") ? "/public/notice" : p.equals("orders") ? "/orders" : "/admin/users");
                        HttpRequest.Builder rb = HttpRequest.newBuilder(URI.create(url)).GET();
                        if (!who.equals("none")) rb.header("Authorization", "Bearer " + (who.equals("bad") ? bad : who.equals("user") ? user : admin));
                        int before = controllerRuns.get(); reset();
                        HttpResponse<String> r = client.send(rb.build(), HttpResponse.BodyHandlers.ofString());
                        Thread.sleep(30);   // 응답이 나간 뒤 Watch의 finally가 끝나기를 기다린다
                        out.add(variant + "|" + who + "|" + p + " => " + r.statusCode() + "|controller=" + (controllerRuns.get() > before) + "|auth=" + seenAuth + "|principal=" + seenPrincipal
                            + "|authz=" + authz + "|statusBy=" + statusBy + "|afterChain=" + afterChain + "|dispatch=" + String.join("+", dispatches)
                            + "|body=" + r.body() + "|www=" + r.headers().firstValue("WWW-Authenticate").orElse("-"));
                    }
            }
        }
        Files.write(Path.of(args[0]), out, StandardCharsets.UTF_8);
        out.forEach(System.out::println);
    }
}
