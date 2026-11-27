import java.nio.charset.StandardCharsets;
import javax.crypto.SecretKey;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.security.config.Customizer;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.security.oauth2.jwt.NimbusJwtDecoder;
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationConverter;
import org.springframework.security.oauth2.server.resource.authentication.JwtGrantedAuthoritiesConverter;
import org.springframework.security.web.SecurityFilterChain;

// security_std_run.js가 실습 파일(src/lessons/30_security.js)의 code()에서 만든 파일이다. 손으로 고치지 않는다.
@Configuration
class SecurityScreenConfig {
    // 화면의 filterChain은 std 구성에서만 빈이 되게, 같은 본문을 가진 안쪽 설정 클래스에 둔다
    @Configuration @ConditionalOnProperty(name = "lab.variant", havingValue = "std")
    static class Chain {
        // 설정 클래스 본문만 보임 (@Configuration 클래스 선언과 import는 생략)
        // oauth2ResourceServer, JwtDecoder, NimbusJwtDecoder, JwtAuthenticationConverter,
        // JwtGrantedAuthoritiesConverter는 Spring Security(spring-boot-starter-oauth2-resource-server)가 주는 것이다.
        @Bean
        SecurityFilterChain filterChain(HttpSecurity http) throws Exception {
            return http
                .sessionManagement(s -> s.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
                .authorizeHttpRequests(auth -> auth
                    .requestMatchers("/public/**").permitAll()
                    .requestMatchers("/admin/**").hasRole("ADMIN")
                    .anyRequest().authenticated())
                .oauth2ResourceServer(o -> o.jwt(Customizer.withDefaults()))   // BearerTokenAuthenticationFilter를 넣는다
                .build();
        }
    }

    @Bean @ConditionalOnProperty(name = "lab.variant", havingValue = "std")   // 토큰의 서명을 확인할 디코더 (HS256, 키는 32바이트 이상)
    JwtDecoder jwtDecoder(@Value("${app.jwt.secret}") String secret) {   // app.jwt.secret은 예시로 정한 설정 이름
        SecretKey key = new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256");
        return NimbusJwtDecoder.withSecretKey(key).build();
    }

    @Bean @ConditionalOnProperty(name = "lab.variant", havingValue = "std")   // 토큰의 role 클레임("USER")을 권한 ROLE_USER로 바꾼다 (기본은 scope 클레임을 SCOPE_ 권한으로)
    JwtAuthenticationConverter jwtAuthenticationConverter() {
        JwtGrantedAuthoritiesConverter roles = new JwtGrantedAuthoritiesConverter();
        roles.setAuthoritiesClaimName("role");
        roles.setAuthorityPrefix("ROLE_");
        JwtAuthenticationConverter converter = new JwtAuthenticationConverter();
        converter.setJwtGrantedAuthoritiesConverter(roles);
        return converter;
    }

    // 401·403 응답은 oauth2ResourceServer가 기본으로 등록하는 BearerTokenAuthenticationEntryPoint와
    // BearerTokenAccessDeniedHandler가 만든다(exceptionHandling을 따로 적지 않아도 된다).
}
