import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.Statement;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.security.config.Customizer;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

// webattack_run.js가 실습 파일(src/lessons/37_webattack.js)의 code()에서 만든 파일이다. 손으로 고치지 않는다.
// 화면에 생략된 것(클래스·메서드 선언, import, 매개변수)만 붙였고, 메서드 안의 줄은 화면 그대로다.
class WebattackScreen {
    // 화면: SQL Injection · 방어 없음
    static ResultSet concat(Statement statement, String email, String password) throws Exception {
        // 입력을 문자열로 이어 붙인다 (메서드 안의 줄만 보임. 클래스·메서드 선언, import, email·password·statement의 선언은 생략)
        String sql = "SELECT * FROM member WHERE email = '" + email
                   + "' AND password = '" + password + "'";
        ResultSet rs = statement.executeQuery(sql);
        return rs;
    }

    // 화면: SQL Injection · 파라미터 바인딩
    static ResultSet bind(Connection connection, String email, String password) throws Exception {
        // 자리 표시자(?)를 쓰고 값은 따로 넘긴다 (메서드 안의 줄만 보임. 클래스·메서드 선언, import, email·password·connection의 선언은 생략)
        String sql = "SELECT * FROM member WHERE email = ? AND password = ?";
        PreparedStatement ps = connection.prepareStatement(sql);
        ps.setString(1, email);
        ps.setString(2, password);
        ResultSet rs = ps.executeQuery();

        // JPA의 파라미터 바인딩, MyBatis의 #{}도 내부적으로 이 방식이다
        return rs;
    }

    // 화면: CSRF · CSRF 토큰
    static class TokenChain {
        // 보안 설정 클래스의 본문만 보임 (클래스 선언과 import는 생략)
        @Bean
        SecurityFilterChain filterChain(HttpSecurity http) throws Exception {
            http.authorizeHttpRequests(auth -> auth.anyRequest().authenticated())
                .formLogin(Customizer.withDefaults());
            // csrf(...)를 따로 적지 않으면 CSRF 보호가 켜진 채다(스프링 시큐리티 기본).
            // POST 같은 요청에 _csrf 값이 없거나 틀리면 CsrfFilter가 403으로 거절한다.
            return http.build();
        }
    }

    // 화면: CSRF · 방어 없음, SameSite=Lax만 (화면의 filterChain에 화면의 csrf.disable()을 더한 것)
    static class DisableChain {
        // 보안 설정 클래스의 본문만 보임 (클래스 선언과 import는 생략)
        @Bean
        SecurityFilterChain filterChain(HttpSecurity http) throws Exception {
            http.authorizeHttpRequests(auth -> auth.anyRequest().authenticated())
                .formLogin(Customizer.withDefaults());
            http.csrf(csrf -> csrf.disable());   // 화면의 "CSRF 검증 없음"과 "CSRF 보호를 끈 상태" 줄
            return http.build();
        }
    }

    // 화면: CSRF의 이체 컨트롤러
    @RestController @ConditionalOnProperty(name = "lab.csrf", havingValue = "true")
    static class TransferController {
        // 컨트롤러 클래스의 본문만 보임 (클래스 선언과 import는 생략)
        @PostMapping("/transfer")
        void transfer(@RequestParam String to, @RequestParam long amount) {
            // 세션 쿠키로 로그인 사용자를 확인하고 이체한다
            WebattackServer.transfer(to, amount);   // 시험용 기록 (화면에 없는 줄)
        }
    }

    // 시험용: 지금 세션이 누구로 로그인돼 있는지 (화면에 없음)
    @RestController @ConditionalOnProperty(name = "lab.csrf", havingValue = "true")
    static class MeController {
        @GetMapping(value = "/me", produces = "text/plain;charset=UTF-8")
        String me() { return WebattackServer.user(); }
    }
}
