import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.Cookie;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.boot.Banner;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.SpringBootConfiguration;
import org.springframework.boot.SpringBootVersion;
import org.springframework.boot.autoconfigure.EnableAutoConfiguration;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.env.Environment;
import org.springframework.security.config.Customizer;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.SpringSecurityCoreVersion;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.core.userdetails.User;
import org.springframework.security.core.userdetails.UserDetailsService;
import org.springframework.security.provisioning.InMemoryUserDetailsManager;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.stereotype.Controller;
import org.springframework.ui.Model;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseBody;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.filter.OncePerRequestFilter;

// "웹 공격 세 가지" 실습의 시험 서버(스프링 부트 4.1.1, 스프링 시큐리티 7.1.1, Thymeleaf 3.1.5). webattack_run.js가 구성마다 하나씩 띄운다.
// 화면의 코드는 WebattackScreen.java(실습 파일의 code()에서 만든 파일)와 templates/*.html에 있고, 이 파일은 그것을 부르는 틀이다.
//   lab.variant=sqli          로그인 폼의 POST를 화면의 두 코드(문자열 연결, PreparedStatement)로 MySQL에서 처리한다.
//   lab.variant=xss           게시글 화면(templates/post.html: 화면의 th:utext 또는 th:text 줄)과 댓글 저장. 세션 쿠키 설정은 실행 인자로.
//   lab.variant=csrf-token    화면의 filterChain(CSRF 보호를 끄지 않음)과 이체 화면(templates/transfer-form.html)
//   lab.variant=csrf-disable  화면의 filterChain에 화면의 http.csrf(csrf -> csrf.disable())를 더한 것
// 모든 요청(REQUEST 디스패치)을 스프링 시큐리티보다 앞에서 기록한다: 메서드, 경로, 세션 쿠키가 붙었는지, _csrf 값이 있는지, 응답 상태.
@SpringBootConfiguration
@EnableAutoConfiguration
public class WebattackServer {
    static Path logFile;
    static synchronized void log(String line) {
        try { Files.writeString(logFile, line + "\n", StandardCharsets.UTF_8, StandardOpenOption.CREATE, StandardOpenOption.APPEND); } catch (IOException e) { throw new RuntimeException(e); }
    }
    // 화면의 이체 메서드 안에서 부르는 시험용 기록: 누가(세션의 로그인 사용자) 어디로 얼마를 보냈는가
    static void transfer(String to, long amount) { log("TRANSFER|by=" + user() + "|to=" + to + "|amount=" + amount); }
    static String user() { Authentication a = SecurityContextHolder.getContext().getAuthentication(); return a == null ? "(없음)" : a.getName(); }

    @Bean
    UserDetailsService users() {
        return new InMemoryUserDetailsManager(User.withUsername("kim").password("{noop}victim-pass").roles("USER").build(),
            User.withUsername("lee").password("{noop}attacker-pass").roles("USER").build());
    }

    @Bean
    FilterRegistrationBean<OncePerRequestFilter> requestLog(Environment env) {
        logFile = Path.of(env.getProperty("lab.log"));
        FilterRegistrationBean<OncePerRequestFilter> b = new FilterRegistrationBean<>(new OncePerRequestFilter() {
            @Override
            protected void doFilterInternal(HttpServletRequest req, HttpServletResponse res, FilterChain chain) throws ServletException, IOException {
                String sid = "-";
                if (req.getCookies() != null) for (Cookie c : req.getCookies()) if (c.getName().equals("JSESSIONID")) sid = c.getValue();
                // 이 필터는 스프링 부트의 문자 인코딩 필터보다 앞에 있으므로, 폼 값을 읽기 전에 UTF-8로 정해 둔다(그러지 않으면 뒤의 컨트롤러가 깨진 글자를 받는다)
                if (req.getCharacterEncoding() == null) req.setCharacterEncoding("UTF-8");
                String csrf = req.getMethod().equals("POST") ? (req.getParameter("_csrf") == null ? "없음" : "있음") : "-";
                chain.doFilter(req, res);
                String loc = res.getHeader("Location");
                log("REQ|" + req.getMethod() + "|" + req.getRequestURI() + "|cookie=" + sid + "|_csrf=" + csrf + "|status=" + res.getStatus() + "|location=" + (loc == null ? "-" : loc.replaceAll("https://[^/]+", "")));
            }
        });
        b.setOrder(Integer.MIN_VALUE);
        return b;
    }

    // ---------- SQL Injection ----------
    @Configuration @ConditionalOnProperty(name = "lab.variant", havingValue = "sqli")
    static class Sqli {
        @Bean
        SecurityFilterChain sqliChain(HttpSecurity http) throws Exception {
            // SQL Injection 구성은 로그인 폼의 SQL만 본다(스프링 시큐리티의 로그인을 쓰지 않고, 공격자가 보내는 폼 POST를 그대로 받는다)
            http.authorizeHttpRequests(a -> a.anyRequest().permitAll()).csrf(c -> c.disable());
            return http.build();
        }
    }

    // 접속 설정: default(MySQL Connector/J 기본), multi(allowMultiQueries=true), server(useServerPrepStmts=true)
    static Connection open(Environment env, String opt) throws Exception {
        String url = env.getProperty("lab.mysql") + switch (opt) { case "multi" -> "&allowMultiQueries=true"; case "server" -> "&useServerPrepStmts=true"; default -> ""; };
        return DriverManager.getConnection(url, "root", env.getProperty("lab.mysql-pass"));
    }

    @RestController @ConditionalOnProperty(name = "lab.variant", havingValue = "sqli")
    static class SqliController {
        final Environment env;
        SqliController(Environment env) { this.env = env; }

        @PostMapping(value = "/member/login", produces = "text/plain;charset=UTF-8")
        String login(@RequestParam String way, @RequestParam(defaultValue = "default") String opt, @RequestParam String email, @RequestParam String password) throws Exception {
            List<String> rows = new ArrayList<>();
            String error = "-", sent;
            try (Connection connection = open(env, opt); Statement statement = connection.createStatement()) {
                try {
                    ResultSet rs = way.equals("concat") ? WebattackScreen.concat(statement, email, password) : WebattackScreen.bind(connection, email, password);
                    while (rs.next()) rows.add(rs.getString("email") + "/" + rs.getString("name"));
                } catch (java.sql.SQLException e) { error = e.getClass().getSimpleName() + ": " + e.getMessage().split("\n")[0]; }
                // 이 연결에서 MySQL 서버가 실제로 받은 문장 (performance_schema, 읽기만 한다)
                List<String> got = new ArrayList<>();
                // 서버 쪽 준비문(COM_STMT_PREPARE/EXECUTE)은 sql_text가 비어 있으므로 사건 이름만 남기고, 준비해 둔 문장의 틀은 prepared_statements_instances에서 읽는다
                try (Statement s = connection.createStatement(); ResultSet r = s.executeQuery("select event_name, sql_text from performance_schema.events_statements_history where thread_id = ps_current_thread_id() order by event_id")) {
                    while (r.next()) { String t = r.getString(2); if (t == null ? r.getString(1).startsWith("statement/com/") : t.contains("member") && !t.contains("performance_schema")) got.add(r.getString(1) + (t == null ? "" : "=" + t)); }
                }
                try (Statement s = connection.createStatement(); ResultSet r = s.executeQuery("select sql_text, count_execute from performance_schema.prepared_statements_instances where owner_thread_id = ps_current_thread_id()")) {
                    while (r.next()) got.add("prepared-statement=" + r.getString(1) + " (실행 " + r.getString(2) + "번)");
                }
                sent = String.join(" ;; ", got);
            }
            String result = rows.isEmpty() ? "로그인 실패" : "로그인 성공";
            return result + "|rows=" + rows.size() + "|first=" + (rows.isEmpty() ? "-" : rows.get(0)) + "|all=" + String.join(",", rows) + "|error=" + error + "|server-received=" + sent;
        }

        @GetMapping(value = "/member/count", produces = "text/plain;charset=UTF-8")
        String count() throws Exception {
            try (Connection c = open(env, "default"); Statement s = c.createStatement(); ResultSet r = s.executeQuery("select count(*) from member")) { r.next(); return String.valueOf(r.getInt(1)); }
        }
    }

    // ---------- XSS ----------
    public static class Comment {
        final String author, content;
        Comment(String author, String content) { this.author = author; this.content = content; }
        public String getAuthor() { return author; }
        public String getContent() { return content; }
    }

    @Configuration @ConditionalOnProperty(name = "lab.variant", havingValue = "xss")
    static class Xss {
        @Bean
        SecurityFilterChain xssChain(HttpSecurity http) throws Exception {
            // 게시판: 로그인한 사용자만. CSRF 보호는 스프링 시큐리티 기본(켜짐)
            http.authorizeHttpRequests(a -> a.anyRequest().authenticated()).formLogin(Customizer.withDefaults());
            return http.build();
        }
    }

    @Controller @ConditionalOnProperty(name = "lab.variant", havingValue = "xss")
    static class XssController {
        final Environment env;
        XssController(Environment env) { this.env = env; }

        @GetMapping("/post")
        String post(Model model) throws Exception {
            List<Comment> list = new ArrayList<>();
            try (Connection c = open(env, "default"); Statement s = c.createStatement(); ResultSet r = s.executeQuery("select author, content from comment order by id")) {
                while (r.next()) list.add(new Comment(r.getString(1), r.getString(2)));
            }
            model.addAttribute("comments", list);
            return "post";
        }

        @PostMapping("/comments")
        String add(@RequestParam String content) throws Exception {
            try (Connection c = open(env, "default"); PreparedStatement p = c.prepareStatement("insert into comment(author, content) values (?, ?)")) {
                p.setString(1, user()); p.setString(2, content); p.executeUpdate();
            }
            log("COMMENT|author=" + user() + "|length=" + content.length());
            return "redirect:/post";
        }

        // 세션 ID로 누구인지 확인하는 주소 (훔친 세션 ID로 계정을 쓸 수 있는지 본다)
        @GetMapping(value = "/me", produces = "text/plain;charset=UTF-8")
        @ResponseBody
        String me() { return user(); }
    }

    // ---------- CSRF ----------
    @Configuration @ConditionalOnProperty(name = "lab.variant", havingValue = "csrf-token")
    static class CsrfToken extends WebattackScreen.TokenChain {}

    @Configuration @ConditionalOnProperty(name = "lab.variant", havingValue = "csrf-disable")
    static class CsrfDisable extends WebattackScreen.DisableChain {}

    @Controller @ConditionalOnProperty(name = "lab.variant", havingValue = "csrf-token")
    static class TransferForm {
        @GetMapping("/transfer-form")
        String form() { return "transfer-form"; }
    }

    public static void main(String[] args) throws Exception {
        SpringApplication app = new SpringApplication(WebattackServer.class, WebattackScreen.TransferController.class, WebattackScreen.MeController.class);
        app.setBannerMode(Banner.Mode.OFF); app.setLogStartupInfo(false);
        var ctx = app.run(args);
        log("READY|spring boot " + SpringBootVersion.getVersion() + "|spring security " + SpringSecurityCoreVersion.getVersion() + "|java " + System.getProperty("java.version") + "|variant=" + ctx.getEnvironment().getProperty("lab.variant"));
    }
}
