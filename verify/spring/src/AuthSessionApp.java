import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.servlet.http.HttpSession;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.Banner;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.SpringBootConfiguration;
import org.springframework.boot.SpringBootVersion;
import org.springframework.boot.autoconfigure.EnableAutoConfiguration;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.context.annotation.Bean;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.filter.OncePerRequestFilter;
import org.springframework.web.server.ResponseStatusException;

// "세션과 JWT" 실습(auth)의 세션 쪽 서버. 화면의 세션 코드를 그대로 가진 스프링 부트 서버를 포트마다 한 대씩(서로 다른 내장 톰캣) 띄운다.
//   mode local : 세션이 각 서버(톰캣)의 메모리에 있다. 클래스패스에는 libs만 준다.
//   mode redis : 클래스패스에 스프링 세션(spring-session-data-redis)과 스프링 부트의 세션·Redis 모듈을 더한다. 같은 코드인데 세션이 Redis에 저장된다.
//                이때는 AuthSessionRedisAdmin(저장소에서 세션을 지우는 관리자 기능)을 함께 등록한다.
// 요청은 verify/spring/auth_flow_run.js가 실제 nginx(라운드 로빈)를 거쳐 보낸다. 이 파일은 서버만 띄운다.
// 사용: java -cp ... AuthSessionApp <local|redis|redis-nostarter> <Redis 포트> <포트1> [포트2] [포트3]   → 표준 출력에 "READY ...", 표준 입력에 한 줄이 오면 닫는다
@SpringBootConfiguration
@EnableAutoConfiguration   // 기본 패키지라서 컴포넌트 스캔은 쓰지 않는다
public class AuthSessionApp {
    // 시험 계정 (이 Probe 안에서만 쓰는 값)
    static final Map<String, String> USERS = Map.of("user7", "lab-test-password-7");
    static class Member {
        private final String id;
        Member(String id) { this.id = id; }
        String getId() { return id; }
    }

    @RestController
    static class Ctl {
        // 각 서버의 메모리 세션을 관리자가 지울 수 있게, 세션 ID로 세션을 찾아 둔다(예시로 만든 관리자 기능에 쓰는 것)
        private final Map<String, HttpSession> sessions = new ConcurrentHashMap<>();

        @PostMapping("/login")
        String login(HttpServletRequest request, @RequestParam String id, @RequestParam String password) {
            if (!password.equals(USERS.get(id))) throw new ResponseStatusException(HttpStatus.UNAUTHORIZED);
            Member member = new Member("7");
            // 로그인 성공 시 (화면 코드와 같은 줄)
            HttpSession session = request.getSession();
            session.setAttribute("memberId", member.getId());
            sessions.put(session.getId(), session);
            return "sessionId=" + session.getId();
        }

        @GetMapping("/me")
        String me(HttpServletRequest request) {
            // 이후 요청마다: 쿠키의 세션 ID로 세션을 찾는다 (화면 코드와 같은 줄)
            HttpSession session = request.getSession(false);
            if (session == null) {
                throw new ResponseStatusException(HttpStatus.UNAUTHORIZED);   // 스프링이 주는 예외 -> 401 응답
            }
            return "회원 " + session.getAttribute("memberId");
        }

        // 관리자의 강제 로그아웃 (mode local): 이 서버의 메모리에 있는 세션을 지운다
        @PostMapping("/lab/admin/logout")
        String kick(@RequestParam String sessionId) {
            HttpSession s = sessions.remove(sessionId);
            if (s == null) return "이 서버에는 그 세션이 없음";
            s.invalidate();
            return "세션을 지움";
        }

        @GetMapping("/lab/version")
        String version() {
            String session = "없음";
            try { session = Class.forName("org.springframework.session.Session").getPackage().getImplementationVersion(); } catch (ClassNotFoundException e) { /* local */ }
            return "spring boot " + SpringBootVersion.getVersion() + " | " + org.apache.catalina.util.ServerInfo.getServerInfo() + " | spring session " + session + " | java " + System.getProperty("java.version");
        }
    }

    // 어느 서버가 받았는지 응답 헤더로 알린다
    @Bean OncePerRequestFilter serverTag(@Value("${lab.server}") String n) {
        return new OncePerRequestFilter() {
            @Override protected void doFilterInternal(HttpServletRequest req, HttpServletResponse res, FilterChain chain) throws ServletException, IOException {
                res.setHeader("X-Lab-Server", n);
                chain.doFilter(req, res);
            }
        };
    }

    public static void main(String[] args) throws Exception {
        String mode = args[0], redisPort = args[1];
        List<ConfigurableApplicationContext> all = new ArrayList<>();
        for (int i = 2; i < args.length; i++) {
            SpringApplication app = new SpringApplication(AuthSessionApp.class);
            if (mode.equals("redis")) app.addPrimarySources(List.of(Class.forName("AuthSessionRedisAdmin")));
            app.setBannerMode(Banner.Mode.OFF); app.setLogStartupInfo(false);
            all.add(app.run("--server.port=" + args[i], "--server.address=127.0.0.1", "--lab.server=" + (i - 1), "--logging.level.root=OFF",
                "--server.servlet.session.timeout=60m",                       // 실습의 가정: 세션 유효 시간은 이 50분 안에 닿지 않는다
                "--spring.data.redis.host=127.0.0.1", "--spring.data.redis.port=" + redisPort, "--spring.data.redis.timeout=3s",
                // 클래스패스에 함께 있는 스프링 시큐리티와 JPA는 이 확인과 관계없으므로 끈다(켜 두면 시큐리티가 모든 요청을 먼저 막는다)
                "--spring.autoconfigure.exclude="
                    + "org.springframework.boot.security.autoconfigure.SecurityAutoConfiguration,"
                    + "org.springframework.boot.security.autoconfigure.UserDetailsServiceAutoConfiguration,"
                    + "org.springframework.boot.security.autoconfigure.web.servlet.ServletWebSecurityAutoConfiguration,"
                    + "org.springframework.boot.security.autoconfigure.web.servlet.SecurityFilterAutoConfiguration,"
                    + "org.springframework.boot.jdbc.autoconfigure.DataSourceAutoConfiguration,"
                    + "org.springframework.boot.hibernate.autoconfigure.HibernateJpaAutoConfiguration,"
                    + "org.springframework.boot.data.jpa.autoconfigure.DataJpaRepositoriesAutoConfiguration"));
        }
        System.out.println("READY " + mode);
        System.out.flush();
        new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8)).readLine();
        for (ConfigurableApplicationContext c : all) c.close();
        System.out.println("DONE");
    }
}
