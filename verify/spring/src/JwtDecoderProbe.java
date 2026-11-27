import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import javax.crypto.Mac;
import javax.crypto.SecretKey;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.boot.Banner;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.SpringBootConfiguration;
import org.springframework.boot.SpringBootVersion;
import org.springframework.boot.autoconfigure.EnableAutoConfiguration;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.context.annotation.Bean;
import org.springframework.core.env.Environment;
import org.springframework.security.config.Customizer;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.core.SpringSecurityCoreVersion;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.BadJwtException;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.security.oauth2.jwt.JwtException;
import org.springframework.security.oauth2.jwt.JwtTimestampValidator;
import org.springframework.security.oauth2.jwt.JwtValidationException;
import org.springframework.security.oauth2.jwt.JwtValidators;
import org.springframework.security.oauth2.jwt.NimbusJwtDecoder;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

// "JWT의 구조와 검증" 실습의 열두 가지 경우(토큰 4 x 검증 시각 3)를 실제 NimbusJwtDecoder(Spring Security의 spring-security-oauth2-jose와
// nimbus-jose-jwt)로 decode해 결과와 예외 이름·메시지를 적는다. 대역이나 소스에서 옮긴 판단은 쓰지 않는다.
//  pinned : 화면의 토큰 글자 그대로(exp = 2026-01-01T00:00:00Z)를, JwtTimestampValidator.setClock으로 시계를 화면의 검증 시각에 고정한 디코더로 decode한다.
//           디코더는 화면의 코드 NimbusJwtDecoder.withSecretKey(key).build()에 setJwtValidator(JwtValidators.createDefaultWithValidators(시계를 고정한 JwtTimestampValidator))만 더한 것이다.
//  system : 화면의 코드 그대로(NimbusJwtDecoder.withSecretKey(key).build(), 아무것도 바꾸지 않음, 시스템 시계)인 디코더로,
//           exp를 "지금 + 10분 / 지금 - 30초 / 지금 - 5분"으로 새로 만든 토큰을 decode한다. 기본 디코더가 같은 판단을 내는지 본다.
//  http   : 같은 디코더를 빈으로 등록하고 http.oauth2ResourceServer(o -> o.jwt(Customizer.withDefaults()))를 켠 스프링 부트 서버에
//           Authorization: Bearer <토큰>으로 요청을 보내 응답 코드와 WWW-Authenticate 헤더를 적는다(pinned와 system 두 가지 모두).
//  그 밖 : 만료 여유의 경계(exp+0, +59, +60, +61초), 여유를 10초로 줄인 검증기, 예외의 상속 관계, 형식 오류·다른 알고리즘·typ·짧은 키.
// 토큰은 javax.crypto.Mac(HmacSHA256)과 java.util.Base64(url)로 만든다(화면의 글자와 같아야 한다).
// 사용: javac -encoding UTF-8 -parameters -proc:none -cp "<libs>/*;<libs-oauth2>/*" -d verify/out/jwt verify/spring/src/JwtDecoderProbe.java
//       java -cp "<libs>/*;<libs-oauth2>/*;verify/out/jwt" JwtDecoderProbe verify/spring/jwt_decoder_probe.out.txt
@SpringBootConfiguration
@EnableAutoConfiguration   // 기본 패키지라서 컴포넌트 스캔은 쓰지 않는다
@RestController
public class JwtDecoderProbe {
    static final byte[] serverKey = "shop-example-hs256-secret-key-01".getBytes(StandardCharsets.US_ASCII);   // 시험용 값 (32바이트)
    static final byte[] otherKey = "someone-elses-guessed-key-000000".getBytes(StandardCharsets.US_ASCII);    // 시험용 값
    static final long EXP = 1767225600L;                                                                       // 2026-01-01T00:00:00Z
    static final int PORT = 19601;
    static volatile long pinnedNow = EXP - 600;                                                                // http.pinned 서버의 시계 (요청 전에 바꾼다)

    static String b64u(byte[] b) { return Base64.getUrlEncoder().withoutPadding().encodeToString(b); }
    static String b64u(String s) { return b64u(s.getBytes(StandardCharsets.UTF_8)); }
    static String hmac(byte[] key, String alg, String input) throws Exception {
        Mac mac = Mac.getInstance(alg);
        mac.init(new SecretKeySpec(key, alg));
        return b64u(mac.doFinal(input.getBytes(StandardCharsets.US_ASCII)));
    }
    // 화면의 네 가지 토큰. exp만 인자로 받는다
    static String[][] tokens(long exp) throws Exception {
        String hHs = b64u("{\"alg\":\"HS256\",\"typ\":\"JWT\"}"), hNone = b64u("{\"alg\":\"none\",\"typ\":\"JWT\"}");
        String pUser = b64u("{\"sub\":\"7\",\"role\":\"USER\",\"exp\":" + exp + "}"), pAdmin = b64u("{\"sub\":\"7\",\"role\":\"ADMIN\",\"exp\":" + exp + "}");
        String sigOk = hmac(serverKey, "HmacSHA256", hHs + "." + pUser);
        return new String[][] {
            { "ok", hHs + "." + pUser + "." + sigOk },
            { "payload", hHs + "." + pAdmin + "." + sigOk },                                               // 내용을 고치고 서명은 그대로
            { "otherkey", hHs + "." + pAdmin + "." + hmac(otherKey, "HmacSHA256", hHs + "." + pAdmin) },   // 다른 키로 서명을 새로 만듦
            { "none", hNone + "." + pAdmin + "." },                                                        // alg none, 서명 비움
        };
    }

    // 화면의 코드 그대로
    static NimbusJwtDecoder defaultDecoder() {
        SecretKey key = new SecretKeySpec(serverKey, "HmacSHA256");
        return NimbusJwtDecoder.withSecretKey(key).build();
    }
    // 화면의 코드에 "시계를 고정한 JwtTimestampValidator"만 더한 것 (여유는 기본값 60초 그대로)
    static NimbusJwtDecoder pinnedDecoder(Clock clock, Duration skew) {
        NimbusJwtDecoder decoder = defaultDecoder();
        JwtTimestampValidator ts = skew == null ? new JwtTimestampValidator() : new JwtTimestampValidator(skew);
        ts.setClock(clock);
        decoder.setJwtValidator(JwtValidators.createDefaultWithValidators(ts));
        return decoder;
    }
    static String decode(JwtDecoder decoder, String token) {
        try {
            Jwt jwt = decoder.decode(token);
            return "accept|sub=" + jwt.getSubject() + "|role=" + jwt.getClaimAsString("role");
        } catch (JwtException e) {
            return "reject|" + e.getClass().getSimpleName() + "|" + e.getMessage();
        } catch (RuntimeException e) {
            return "reject|" + e.getClass().getName() + "|" + e.getMessage();
        }
    }

    // ---- 리소스 서버 (http) ----
    @Bean JwtDecoder jwtDecoder(Environment env) {
        if ("system".equals(env.getProperty("lab.clock"))) return defaultDecoder();
        Clock moving = new Clock() {   // 요청마다 pinnedNow를 읽는 시계
            @Override public java.time.ZoneId getZone() { return ZoneOffset.UTC; }
            @Override public Clock withZone(java.time.ZoneId z) { return this; }
            @Override public Instant instant() { return Instant.ofEpochSecond(pinnedNow); }
        };
        return pinnedDecoder(moving, null);
    }
    @Bean SecurityFilterChain filterChain(HttpSecurity http) throws Exception {
        http.authorizeHttpRequests(a -> a.anyRequest().authenticated())
            .oauth2ResourceServer(o -> o.jwt(Customizer.withDefaults()));
        return http.build();
    }
    @GetMapping("/me") public String me(@AuthenticationPrincipal Jwt jwt) { return "sub=" + jwt.getSubject() + "|role=" + jwt.getClaimAsString("role"); }

    public static void main(String[] args) throws Exception {
        List<String> out = new ArrayList<>();
        String nimbus = com.nimbusds.jwt.JWTParser.class.getPackage().getImplementationVersion();
        out.add("# spring security " + SpringSecurityCoreVersion.getVersion() + " (NimbusJwtDecoder 실제 실행) | nimbus-jose-jwt " + nimbus + " | spring boot " + SpringBootVersion.getVersion() + " | java " + System.getProperty("java.version"));
        String[][] times = { { "before", String.valueOf(EXP - 600) }, { "grace", String.valueOf(EXP + 30) }, { "after", String.valueOf(EXP + 300) } };
        for (String[] t : times) out.add("# time." + t[0] + " " + t[1] + " = " + Instant.ofEpochSecond(Long.parseLong(t[1])));
        out.add("# exp " + EXP + " = " + Instant.ofEpochSecond(EXP));
        String[][] fixed = tokens(EXP);
        for (String[] t : fixed) out.add("# token." + t[0] + " " + t[1]);
        out.add("# sig.serverForAdmin " + hmac(serverKey, "HmacSHA256", fixed[1][1].substring(0, fixed[1][1].lastIndexOf('.'))));

        // pinned: 화면의 토큰 글자 + 시계 고정
        for (String[] t : fixed)
            for (String[] time : times)
                out.add("pinned " + t[0] + "|" + time[0] + " => " + decode(pinnedDecoder(Clock.fixed(Instant.ofEpochSecond(Long.parseLong(time[1])), ZoneOffset.UTC), null), t[1]));
        // 경계
        for (long d : new long[] { 0, 59, 60, 61 })
            out.add("# boundary exp+" + d + "s: " + decode(pinnedDecoder(Clock.fixed(Instant.ofEpochSecond(EXP + d), ZoneOffset.UTC), null), fixed[0][1]).split("\\|")[0]);
        // 여유를 10초로 줄인 검증기 (요약 글의 근거)
        out.add("# skew10 exp+30s: " + decode(pinnedDecoder(Clock.fixed(Instant.ofEpochSecond(EXP + 30), ZoneOffset.UTC), Duration.ofSeconds(10)), fixed[0][1]));
        out.add("# skew10 exp+10s: " + decode(pinnedDecoder(Clock.fixed(Instant.ofEpochSecond(EXP + 10), ZoneOffset.UTC), Duration.ofSeconds(10)), fixed[0][1]).split("\\|")[0]);
        out.add("# skew10 exp+11s: " + decode(pinnedDecoder(Clock.fixed(Instant.ofEpochSecond(EXP + 11), ZoneOffset.UTC), Duration.ofSeconds(10)), fixed[0][1]).split("\\|")[0]);
        // 예외의 상속 관계
        out.add("# JwtValidationException extends " + JwtValidationException.class.getSuperclass().getSimpleName() + " | BadJwtException extends " + BadJwtException.class.getSuperclass().getSimpleName()
            + " | JwtException is RuntimeException: " + RuntimeException.class.isAssignableFrom(JwtException.class));

        // system: 화면의 코드 그대로인 디코더(시스템 시계) + exp를 지금 기준으로 새로 만든 토큰
        long now = Instant.now().getEpochSecond();
        long[] offs = { 600, -30, -300 };
        NimbusJwtDecoder plain = defaultDecoder();
        for (int ti = 0; ti < times.length; ti++) {
            String[][] fresh = tokens(now + offs[ti]);
            for (String[] t : fresh) out.add("system " + t[0] + "|" + times[ti][0] + " => " + decode(plain, t[1]).replaceAll("Jwt expired at \\S+", "Jwt expired at <exp>"));
        }
        out.add("# system: exp = 실행 시각 + 600초 / - 30초 / - 300초로 새로 만든 토큰 (실행 시각 " + Instant.ofEpochSecond(now) + ")");

        // 그 밖: 디코더가 맡는 다른 경우 (요약 글의 근거)
        Clock before = Clock.fixed(Instant.ofEpochSecond(EXP - 600), ZoneOffset.UTC);
        String pUser = b64u("{\"sub\":\"7\",\"role\":\"USER\",\"exp\":" + EXP + "}");
        String h384 = b64u("{\"alg\":\"HS384\",\"typ\":\"JWT\"}"), hAt = b64u("{\"alg\":\"HS256\",\"typ\":\"at+jwt\"}");
        out.add("# other malformed(점이 없는 글자): " + decode(pinnedDecoder(before, null), "not-a-jwt"));
        out.add("# other alg=HS384로 서명한 토큰: " + decode(pinnedDecoder(before, null), h384 + "." + pUser + "." + hmac(serverKey, "HmacSHA384", h384 + "." + pUser)));
        out.add("# other typ=at+jwt 토큰(서명은 맞음): " + decode(pinnedDecoder(before, null), hAt + "." + pUser + "." + hmac(serverKey, "HmacSHA256", hAt + "." + pUser)));
        String shortKey;
        try {
            NimbusJwtDecoder d = NimbusJwtDecoder.withSecretKey(new SecretKeySpec("short-key-16byte".getBytes(StandardCharsets.US_ASCII), "HmacSHA256")).build();
            shortKey = decode(d, fixed[0][1]);
        } catch (RuntimeException e) { shortKey = "build 실패|" + e.getClass().getSimpleName() + "|" + e.getMessage(); }
        out.add("# other 16바이트 키로 만든 디코더: " + shortKey);

        // http: 리소스 서버
        HttpClient client = HttpClient.newHttpClient();
        for (String clock : new String[] { "pinned", "system" }) {
            SpringApplication app = new SpringApplication(JwtDecoderProbe.class);
            app.setBannerMode(Banner.Mode.OFF); app.setLogStartupInfo(false);
            try (ConfigurableApplicationContext ctx = app.run("--server.port=" + PORT, "--server.address=127.0.0.1", "--lab.clock=" + clock, "--logging.level.root=OFF", "--spring.datasource.url=jdbc:h2:mem:jwtprobe" + System.nanoTime())) {
                SecurityFilterChain chain = ctx.getBean(SecurityFilterChain.class);
                if (clock.equals("pinned")) out.add("# chain " + String.join(" > ", chain.getFilters().stream().map(f -> f.getClass().getSimpleName()).toList()));
                long now2 = Instant.now().getEpochSecond();
                for (int ti = 0; ti < times.length; ti++) {
                    String[][] toks = clock.equals("pinned") ? fixed : tokens(now2 + offs[ti]);
                    pinnedNow = Long.parseLong(times[ti][1]);
                    for (String[] t : toks) {
                        HttpResponse<String> r = client.send(HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + PORT + "/me")).header("Authorization", "Bearer " + t[1]).GET().build(), HttpResponse.BodyHandlers.ofString());
                        out.add("http." + clock + " " + t[0] + "|" + times[ti][0] + " => " + r.statusCode() + "|body=" + r.body() + "|www=" + r.headers().firstValue("WWW-Authenticate").orElse("-").replaceAll("Jwt expired at [^\"]+", clock.equals("system") ? "Jwt expired at <exp>" : "$0"));
                    }
                }
            }
        }
        Files.write(Path.of(args[0]), out, StandardCharsets.UTF_8);
        out.forEach(System.out::println);
    }
}
