import com.nimbusds.jose.jwk.JWKSet;
import com.nimbusds.jose.jwk.RSAKey;
import com.nimbusds.jose.jwk.source.ImmutableJWKSet;
import com.nimbusds.jose.jwk.source.JWKSource;
import com.nimbusds.jose.proc.SecurityContext;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.net.URI;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.interfaces.RSAPrivateKey;
import java.security.interfaces.RSAPublicKey;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.Banner;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.SpringBootConfiguration;
import org.springframework.boot.SpringBootVersion;
import org.springframework.boot.autoconfigure.EnableAutoConfiguration;
import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.context.annotation.Bean;
import org.springframework.core.Ordered;
import org.springframework.security.config.Customizer;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.core.SpringSecurityCoreVersion;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.core.userdetails.User;
import org.springframework.security.core.userdetails.UserDetailsService;
import org.springframework.security.oauth2.core.AuthorizationGrantType;
import org.springframework.security.oauth2.core.ClientAuthenticationMethod;
import org.springframework.security.oauth2.core.user.OAuth2User;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.security.oauth2.jwt.NimbusJwtDecoder;
import org.springframework.security.oauth2.server.authorization.InMemoryOAuth2AuthorizationConsentService;
import org.springframework.security.oauth2.server.authorization.OAuth2AuthorizationConsent;
import org.springframework.security.oauth2.server.authorization.OAuth2AuthorizationConsentService;
import org.springframework.security.oauth2.server.authorization.client.InMemoryRegisteredClientRepository;
import org.springframework.security.oauth2.server.authorization.client.RegisteredClient;
import org.springframework.security.oauth2.server.authorization.client.RegisteredClientRepository;
import org.springframework.security.oauth2.server.authorization.settings.AuthorizationServerSettings;
import org.springframework.security.oauth2.server.authorization.settings.ClientSettings;
import org.springframework.security.oauth2.server.authorization.settings.TokenSettings;
import org.springframework.security.provisioning.InMemoryUserDetailsManager;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.filter.OncePerRequestFilter;
import org.springframework.web.util.ContentCachingResponseWrapper;

// "OAuth 로그인 흐름" 실습(oauth)의 네 가지 상황을 실제 소프트웨어로 실행한다. 외부 서비스(카카오 등)에는 접속하지 않는다.
// 세 서버를 모두 127.0.0.1에 띄운다(한 JVM 안의 서로 다른 스프링 부트 서버. 서버끼리는 실제 HTTP로 주고받는다).
//   OauthAsApp     127.0.0.1:19650  인가 서버 (카카오 인가 서버 자리). 스프링 시큐리티 7.1.1의 OAuth 2.0 인가 서버(spring-security-oauth2-authorization-server).
//                                  로그인 화면과 동의 화면은 스프링 시큐리티가 주는 기본 화면이다. 인가 주소와 토큰 주소의 경로는 화면의 설정과 같게 /oauth/authorize, /oauth/token으로 둔다.
//   OauthApiApp    127.0.0.1:19651  API 서버 (카카오 API 서버 자리). 스프링 시큐리티의 리소스 서버. /v2/user/me가 액세스 토큰의 scope에 허용된 정보만 돌려준다(예시로 만든 컨트롤러).
//   OauthClientApp 127.0.0.1:19652  우리 서비스. 스프링 시큐리티의 OAuth2 클라이언트(oauth2Login). 설정은 화면의 application.yml에서 주소(호스트)와 가려 둔 비밀값만 바꾼 파일을 읽는다.
// 브라우저 역할은 이 Probe의 HTTP 클라이언트가 한다(리다이렉트를 따라가지 않고 한 걸음씩 보낸다. 쿠키는 서버마다 따로 들고 다닌다).
// 시험 계정, 클라이언트 비밀값은 모두 여기서 만든 시험값이다.
// 지켜보는 방법: 세 서버의 맨 앞 필터(Log)가 받은 요청마다 "어느 서버가, 누구에게서(브라우저/공격자/서버 간), 어떤 경로와 매개변수 이름을 받았는지"와
//               "사용자 비밀번호나 클라이언트 비밀값이 들어 있었는지"를 적는다(값은 적지 않는다). 토큰 응답과 사용자 정보 응답은 항목 이름만 적는다.
// 사용: node verify/spring/oauth_flow_run.js   (설정 파일을 만들고, 컴파일하고, 실행해 verify/spring/oauth_flow_probe.out.txt를 쓴다)
public class OauthFlowProbe {
    static final int AS = 19650, API = 19651, CLIENT = 19652;
    static final String CLIENT_ID = "abc123", CLIENT_SECRET = "lab-oauth-test-client-secret";        // 시험값 (화면에서는 가려 둔 값)
    static final String USER = "kakao-user", USER_PW = "lab-oauth-test-password-1";                   // 시험 계정 (사용자)
    static final String ATTACKER = "kakao-attacker", ATTACKER_PW = "lab-oauth-test-password-2";      // 시험 계정 (공격자의 카카오 계정)
    static final Map<String, Map<String, Object>> PROFILE = Map.of(
        USER, Map.of("id", 1001, "nickname", "라이언", "email", "user@shop.example"),
        ATTACKER, Map.of("id", 2002, "nickname", "공격자", "email", "attacker@shop.example"));

    // ---- 세 서버가 함께 쓰는 기록 ----
    static final List<String> LOG = Collections.synchronizedList(new ArrayList<>());
    static volatile CountDownLatch holdArrived, holdRelease;   // reuse 상황: 사용자 정보 요청을 잠깐 붙잡아 둔다
    static class Log extends OncePerRequestFilter {
        final String server;
        Log(String server) { this.server = server; }
        @Override protected void doFilterInternal(HttpServletRequest req, HttpServletResponse res, FilterChain chain) throws ServletException, IOException {
            String actor = req.getHeader("X-Lab-Actor"), path = req.getRequestURI();
            boolean userPw = false, secret = false;
            TreeSet<String> names = new TreeSet<>();
            for (Map.Entry<String, String[]> e : req.getParameterMap().entrySet()) {
                names.add(e.getKey());
                for (String v : e.getValue()) { if (v.equals(USER_PW) || v.equals(ATTACKER_PW)) userPw = true; if (v.equals(CLIENT_SECRET)) secret = true; }
            }
            String auth = req.getHeader("Authorization");
            boolean capture = path.equals("/oauth/token") || path.equals("/v2/user/me");
            ContentCachingResponseWrapper w = capture ? new ContentCachingResponseWrapper(res) : null;
            try { chain.doFilter(req, capture ? w : res); }
            finally {
                String keys = "";
                if (capture) {
                    String body = new String(w.getContentAsByteArray(), StandardCharsets.UTF_8);
                    TreeSet<String> k = new TreeSet<>(); Matcher m = Pattern.compile("\"([a-z_]+)\":").matcher(body); while (m.find()) k.add(m.group(1));
                    Matcher err = Pattern.compile("\"error\":\"([a-z_]+)\"").matcher(body);
                    keys = "|resKeys=" + k + (err.find() ? "|error=" + err.group(1) : "");
                    w.copyBodyToResponse();
                }
                LOG.add(server + "|from=" + (actor == null ? "server" : actor) + "|" + req.getMethod() + " " + path + "|params=" + names + "|userPassword=" + userPw + "|clientSecret=" + secret
                    + "|bearer=" + (auth != null && auth.startsWith("Bearer ")) + "|status=" + res.getStatus() + keys);
            }
        }
    }
    static FilterRegistrationBean<Log> logFilter(String server) {
        FilterRegistrationBean<Log> r = new FilterRegistrationBean<>(new Log(server));
        r.setOrder(Ordered.HIGHEST_PRECEDENCE);
        return r;
    }

    // ---- 브라우저 역할 ----
    static class Browser {
        final String actor; final HttpClient http = HttpClient.newBuilder().followRedirects(HttpClient.Redirect.NEVER).build();
        final Map<Integer, Map<String, String>> jar = new TreeMap<>();
        Browser(String actor) { this.actor = actor; }
        HttpResponse<String> send(String method, String url, String form) throws Exception {
            URI u = URI.create(url);
            HttpRequest.Builder b = HttpRequest.newBuilder(u).header("X-Lab-Actor", actor).header("Accept", "text/html");
            Map<String, String> c = jar.computeIfAbsent(u.getPort(), k -> new LinkedHashMap<>());
            if (!c.isEmpty()) b.header("Cookie", String.join("; ", c.entrySet().stream().map(e -> e.getKey() + "=" + e.getValue()).toList()));
            if (form != null) b.header("Content-Type", "application/x-www-form-urlencoded").method(method, HttpRequest.BodyPublishers.ofString(form)); else b.method(method, HttpRequest.BodyPublishers.noBody());
            HttpResponse<String> r = http.send(b.build(), HttpResponse.BodyHandlers.ofString());
            for (String sc : r.headers().allValues("Set-Cookie")) { String[] kv = sc.split(";")[0].split("=", 2); if (kv[1].isEmpty()) c.remove(kv[0]); else c.put(kv[0], kv[1]); }
            return r;
        }
        HttpResponse<String> get(String url) throws Exception { return send("GET", url, null); }
        String cookie(int port, String name) { return jar.getOrDefault(port, Map.of()).get(name); }
    }
    static String enc(String s) { return URLEncoder.encode(s, StandardCharsets.UTF_8); }
    static Map<String, String> query(String url) {
        Map<String, String> m = new TreeMap<>(); int i = url.indexOf('?'); if (i < 0) return m;
        for (String kv : url.substring(i + 1).split("&")) { String[] p = kv.split("=", 2); m.put(URLDecoder.decode(p[0], StandardCharsets.UTF_8), p.length > 1 ? URLDecoder.decode(p[1], StandardCharsets.UTF_8) : ""); }
        return m;
    }
    static String loc(HttpResponse<String> r) { return r.headers().firstValue("Location").orElse("-"); }
    static String hidden(String html, String name) {
        Matcher m = Pattern.compile("<input[^>]*name=\"" + name + "\"[^>]*value=\"([^\"]*)\"").matcher(html);
        if (m.find()) return m.group(1);
        m = Pattern.compile("<input[^>]*value=\"([^\"]*)\"[^>]*name=\"" + name + "\"").matcher(html);
        return m.find() ? m.group(1) : null;
    }
    static String noValue(String url) { int i = url.indexOf('?'); return i < 0 ? url : url.substring(0, i) + "?" + String.join("&", query(url).keySet()); }

    static List<String> out = new ArrayList<>();
    static void put(String sc, String key, Object v) { out.add(sc + " " + key + " => " + v); }

    // 로그인 버튼을 누르고 인가 서버에서 로그인한 뒤 동의 화면이 뜰 때까지. 돌려주는 것: {state, 동의 화면 HTML, 인가 주소}
    static String[] untilConsent(String sc, Browser b, String user, String pw, boolean note) throws Exception {
        HttpResponse<String> r1 = b.get("http://127.0.0.1:" + CLIENT + "/oauth2/authorization/kakao");                       // "카카오로 로그인" 클릭
        String authz = loc(r1); Map<String, String> q = query(authz);
        if (note) {
            put(sc, "1.click", r1.statusCode() + " Location " + noValue(authz) + " | 우리 서비스가 준 세션 쿠키: " + (b.cookie(CLIENT, "JSESSIONID") != null));
            put(sc, "2.authorize.params", "response_type=" + q.get("response_type") + " client_id=" + q.get("client_id") + " redirect_uri=" + q.get("redirect_uri") + " scope=" + q.get("scope")
                + " state=<임의의 값 " + q.getOrDefault("state", "").length() + "자>" + (q.containsKey("code_challenge") ? " code_challenge=<" + q.get("code_challenge").length() + "자> code_challenge_method=" + q.get("code_challenge_method") : ""));
        }
        HttpResponse<String> r2 = b.get(authz);                                                                                // 인가 서버: 로그인 안 됨 → 로그인 화면으로
        HttpResponse<String> r3 = b.get(loc(r2).startsWith("http") ? loc(r2) : "http://127.0.0.1:" + AS + loc(r2));
        String csrf = hidden(r3.body(), "_csrf");
        HttpResponse<String> r4 = b.send("POST", "http://127.0.0.1:" + AS + "/login", "username=" + enc(user) + "&password=" + enc(pw) + "&_csrf=" + enc(csrf == null ? "" : csrf));   // 카카오 아이디·비밀번호 입력
        String back = loc(r4).startsWith("http") ? loc(r4) : "http://127.0.0.1:" + AS + loc(r4);
        HttpResponse<String> r5 = b.get(back);                                                                                 // 동의 화면
        if (System.getenv("LAB_DEBUG") != null) System.err.println(String.join(System.lineSeparator(), "DEBUG r1 " + r1.statusCode() + " " + authz, "r2 " + r2.statusCode() + " " + loc(r2), "r3 " + r3.statusCode() + " csrf=" + (csrf != null), "r4 " + r4.statusCode() + " " + loc(r4), "r5 " + r5.statusCode() + " " + loc(r5), r5.body()));
        if (note) {
            put(sc, "3.as.login", "인가 서버로 갔더니 " + r2.statusCode() + " Location " + noValue(loc(r2)) + " | 로그인 화면 " + r3.statusCode() + " | 아이디·비밀번호 제출 " + r4.statusCode() + " Location " + noValue(loc(r4)));
            List<String> scopes = new ArrayList<>(); Matcher m = Pattern.compile("name=\"scope\"[^>]*value=\"([^\"]+)\"|value=\"([^\"]+)\"[^>]*name=\"scope\"").matcher(r5.body()); while (m.find()) scopes.add(m.group(1) != null ? m.group(1) : m.group(2));
            put(sc, "3.as.consent.page", r5.statusCode() + " 동의를 묻는 scope " + scopes);
        }
        return new String[] { q.get("state"), r5.body(), authz };
    }
    // 동의 화면에서 동의(approve) 또는 취소. 돌려주는 것: 인가 서버가 브라우저를 돌려보내는 주소
    static String consent(Browser b, String html, boolean approve) throws Exception {
        String form = "client_id=" + enc(hidden(html, "client_id")) + "&state=" + enc(hidden(html, "state"));
        if (approve) form += "&scope=profile_nickname&scope=account_email";   // 취소는 기본 동의 화면의 Cancel 단추처럼 scope를 하나도 고르지 않고 제출한다
        String csrf = hidden(html, "_csrf"); if (csrf != null) form += "&_csrf=" + enc(csrf);
        return loc(b.send("POST", "http://127.0.0.1:" + AS + "/oauth/authorize", form));
    }
    static String me(Browser b) throws Exception { HttpResponse<String> r = b.get("http://127.0.0.1:" + CLIENT + "/me"); return r.statusCode() + (r.statusCode() == 200 ? " " + r.body() : " Location " + noValue(loc(r))); }
    static void dumpLog(String sc) { int i = 0; synchronized (LOG) { for (String l : LOG) out.add(sc + " log." + (i++) + " => " + l); } LOG.clear(); }
    static HttpResponse<String> attackerToken(String form) throws Exception {
        return HttpClient.newHttpClient().send(HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + AS + "/oauth/token")).header("X-Lab-Actor", "attacker")
            .header("Content-Type", "application/x-www-form-urlencoded").POST(HttpRequest.BodyPublishers.ofString(form)).build(), HttpResponse.BodyHandlers.ofString());
    }

    public static void main(String[] args) throws Exception {
        String clientConfig = args[1], redirect = "http://127.0.0.1:" + CLIENT + "/login/oauth2/code/kakao";
        out.add("# spring boot " + SpringBootVersion.getVersion() + " | spring security " + SpringSecurityCoreVersion.getVersion() + " (oauth2-authorization-server, oauth2-client, oauth2-resource-server) | nimbus-jose-jwt "
            + com.nimbusds.jwt.JWTParser.class.getPackage().getImplementationVersion() + " | java " + System.getProperty("java.version"));
        out.add("# screen.sha256 " + args[2]);
        List<ConfigurableApplicationContext> all = new ArrayList<>();
        try {
            all.add(run(OauthAsApp.class, AS)); all.add(run(OauthApiApp.class, API)); all.add(run(OauthClientApp.class, CLIENT, "--spring.config.additional-location=file:" + clientConfig));

            OAuth2AuthorizationConsentService consents = all.get(0).getBean(OAuth2AuthorizationConsentService.class);
            String registeredId = all.get(0).getBean(RegisteredClientRepository.class).findByClientId(CLIENT_ID).getId();
            for (String sc : new String[] { "ok", "deny", "state", "reuse" }) {
                // 인가 서버는 한 번 받은 동의를 기억해 다음에는 동의 화면을 건너뛴다. 상황마다 처음 로그인하는 것으로 만들려고 기억한 동의를 지운다
                for (String u : new String[] { USER, ATTACKER }) { OAuth2AuthorizationConsent old = consents.findById(registeredId, u); if (old != null) consents.remove(old); }
                LOG.clear();
                Browser b = new Browser("browser");
                String[] c = untilConsent(sc, b, USER, USER_PW, true);
                String state = c[0];
                if (sc.equals("deny")) {
                    String back = consent(b, c[1], false); Map<String, String> q = query(back);
                    put(sc, "4.as.redirect", noValue(back) + " | error=" + q.get("error") + " | state가 보낸 값과 같음: " + state.equals(q.get("state")) + " | code 있음: " + q.containsKey("code"));
                    HttpResponse<String> r = b.get(back);
                    put(sc, "5.callback", r.statusCode() + " Location " + noValue(loc(r)));
                    put(sc, "9.me", me(b));
                } else if (sc.equals("state")) {
                    // 공격자가 자기 카카오 계정으로 로그인해 인가 코드를 받아 두고(자기 브라우저), 그 코드가 붙은 주소를 피해자가 열게 한다
                    Map<String, String> vq = query(consent(b, c[1], true));   // 사용자는 동의까지 했다(돌아갈 주소는 받았지만 아직 따라가지 않았다)
                    put(sc, "3.victim.consented", "사용자가 받은 code 있음: " + vq.containsKey("code") + " | state가 보낸 값과 같음: " + state.equals(vq.get("state")));
                    Browser a = new Browser("attacker-browser");
                    String[] ac = untilConsent(sc, a, ATTACKER, ATTACKER_PW, false);
                    Map<String, String> aq = query(consent(a, ac[1], true));
                    put(sc, "4.forged.link", "공격자의 code 있음: " + aq.containsKey("code") + " | 공격자의 state가 피해자의 state와 다름: " + !state.equals(aq.get("state")));
                    HttpResponse<String> r1 = b.get(redirect + "?code=" + enc(aq.get("code")) + "&state=" + enc(aq.get("state")));   // state가 다른 값
                    put(sc, "5.callback.otherState", r1.statusCode() + " Location " + noValue(loc(r1)));
                    HttpResponse<String> r2 = b.get(redirect + "?code=" + enc(aq.get("code")));                                         // state가 없음
                    put(sc, "5.callback.noState", r2.statusCode() + " Location " + noValue(loc(r2)));
                    put(sc, "9.me", me(b));
                } else {
                    String back = consent(b, c[1], true); Map<String, String> q = query(back);
                    put(sc, "4.as.redirect", noValue(back) + " | code=<임의의 값 " + q.getOrDefault("code", "").length() + "자> | state가 보낸 값과 같음: " + state.equals(q.get("state")));
                    String before = b.cookie(CLIENT, "JSESSIONID");
                    HttpResponse<String> r;
                    if (sc.equals("reuse")) {
                        // 우리 서비스가 토큰을 받은 뒤 사용자 정보를 요청하는 순간을 붙잡아 두고, 그 사이에 공격자가 가로챈 코드를 써 본다
                        holdArrived = new CountDownLatch(1); holdRelease = new CountDownLatch(1);
                        HttpResponse<String>[] box = new HttpResponse[1]; Exception[] err = new Exception[1];
                        Thread t = new Thread(() -> { try { box[0] = b.get(back); } catch (Exception e) { err[0] = e; } });
                        t.start();
                        if (!holdArrived.await(30, TimeUnit.SECONDS)) throw new IllegalStateException("사용자 정보 요청이 오지 않음");
                        HttpResponse<String> ar = attackerToken("grant_type=authorization_code&code=" + enc(q.get("code")) + "&redirect_uri=" + enc(redirect) + "&client_id=" + CLIENT_ID);   // client_secret 없음
                        put(sc, "7.attacker", ar.statusCode() + " body=" + (ar.body().isEmpty() ? "(없음)" : ar.body()) + " | WWW-Authenticate=" + ar.headers().firstValue("WWW-Authenticate").orElse("(없음)"));
                        holdRelease.countDown(); t.join(); holdArrived = null; holdRelease = null;
                        if (err[0] != null) throw err[0];
                        r = box[0];
                    } else r = b.get(back);
                    put(sc, "8.callback", r.statusCode() + " Location " + noValue(loc(r)) + " | 우리 서비스의 세션 쿠키가 새로 내려옴: " + (b.cookie(CLIENT, "JSESSIONID") != null && !b.cookie(CLIENT, "JSESSIONID").equals(before)));
                    put(sc, "9.me", me(b));
                    if (sc.equals("reuse")) {
                        dumpLog(sc);
                        // 참고: 틀린 비밀값을 지어내 보내면
                        HttpResponse<String> wrong = attackerToken("grant_type=authorization_code&code=" + enc(q.get("code")) + "&redirect_uri=" + enc(redirect) + "&client_id=" + CLIENT_ID + "&client_secret=guessed-secret");
                        out.add("# extra 틀린 client_secret을 지어내 보냄 => " + wrong.statusCode() + " " + wrong.body().replaceAll("\"error_description\":\"[^\"]*\",?", "").replaceAll("\"error_uri\":\"[^\"]*\",?", ""));
                        // 참고: 비밀값까지 아는 쪽이 이미 쓴 코드를 다시 보내면
                        HttpResponse<String> again = attackerToken("grant_type=authorization_code&code=" + enc(q.get("code")) + "&redirect_uri=" + enc(redirect) + "&client_id=" + CLIENT_ID + "&client_secret=" + enc(CLIENT_SECRET));
                        out.add("# extra 이미 쓴 코드를 client_secret과 함께 다시 보냄 => " + again.statusCode() + " " + again.body().replaceAll("\"error_description\":\"[^\"]*\",?", "").replaceAll("\"error_uri\":\"[^\"]*\",?", ""));
                        LOG.clear();
                    }
                }
                dumpLog(sc);
            }
            // 참고: 인가 코드는 한 번만 쓸 수 있는가. PKCE 없이 Probe가 직접 클라이언트 노릇을 해서(비밀값을 아는 쪽) 같은 코드를 두 번 토큰으로 바꿔 본다
            {
                Browser m = new Browser("manual");
                String verifier = "lab-manual-code-verifier-0123456789-0123456789-0123456789";   // 시험값 (43자 이상)
                String challenge = java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(java.security.MessageDigest.getInstance("SHA-256").digest(verifier.getBytes(StandardCharsets.US_ASCII)));
                String plain = "http://127.0.0.1:" + AS + "/oauth/authorize?response_type=code&client_id=" + CLIENT_ID + "&scope=" + enc("profile_nickname account_email") + "&state=manual-state&redirect_uri=" + enc(redirect);
                String authz = plain + "&code_challenge=" + challenge + "&code_challenge_method=S256";
                HttpResponse<String> r2 = m.get(authz), r3 = m.get(loc(r2));
                HttpResponse<String> r4 = m.send("POST", "http://127.0.0.1:" + AS + "/login", "username=" + enc(USER) + "&password=" + enc(USER_PW) + "&_csrf=" + enc(hidden(r3.body(), "_csrf")));
                HttpResponse<String> r5 = m.get(loc(r4));
                String back = r5.statusCode() == 200 ? consent(m, r5.body(), true) : loc(r5);
                String form = "grant_type=authorization_code&code=" + enc(query(back).get("code")) + "&redirect_uri=" + enc(redirect) + "&client_id=" + CLIENT_ID + "&client_secret=" + enc(CLIENT_SECRET);
                // client_secret은 맞지만 code_verifier가 없는 요청 (코드는 아직 쓰이지 않았다)
                HttpResponse<String> noVerifier = attackerToken(form);
                out.add("# extra 쓰지 않은 코드를 맞는 client_secret과 함께 보내되 code_verifier를 뺌 => " + noVerifier.statusCode() + " " + noVerifier.body().replaceAll("\"error_description\":\"[^\"]*\",?", "").replaceAll("\"error_uri\":\"[^\"]*\",?", ""));
                // 새 코드를 받아(동의는 기억되어 있다) client_secret과 code_verifier를 갖춰 두 번 보낸다
                HttpResponse<String> r6 = m.get(authz);
                form = form.replaceAll("code=[^&]*", "code=" + enc(query(loc(r6)).get("code"))) + "&code_verifier=" + verifier;
                HttpResponse<String> first = attackerToken(form), second = attackerToken(form);
                Matcher k = Pattern.compile("\"([a-z_]+)\":").matcher(first.body()); TreeSet<String> keys = new TreeSet<>(); while (k.find()) keys.add(k.group(1));
                // 인가 코드의 수명: 기본값과, 수명을 2초로 줄인 클라이언트의 코드를 3초 뒤에 바꾸려 할 때
                HttpResponse<String> r8 = m.get(authz.replace("client_id=" + CLIENT_ID, "client_id=ttl-client").replace(enc("profile_nickname account_email"), "profile_nickname"));
                String ttlForm = "grant_type=authorization_code&code=" + enc(query(loc(r8)).get("code")) + "&redirect_uri=" + enc(redirect) + "&client_id=ttl-client&client_secret=lab-oauth-test-ttl-secret&code_verifier=" + verifier;
                Thread.sleep(3000);
                HttpResponse<String> late = attackerToken(ttlForm);
                out.add("# extra 인가 코드의 수명: 스프링 인가 서버의 기본값 " + TokenSettings.builder().build().getAuthorizationCodeTimeToLive() + " | 수명 2초인 코드를 3초 뒤에 보냄 => " + late.statusCode() + " " + late.body().replaceAll("\"error_description\":\"[^\"]*\",?", "").replaceAll("\"error_uri\":\"[^\"]*\",?", ""));
                // code_challenge 없이 인가를 요청하면
                HttpResponse<String> r7 = m.get(plain);
                out.add("# extra code_challenge 없이 인가 요청 => " + r7.statusCode() + " Location " + noValue(loc(r7)) + (query(loc(r7)).containsKey("error") ? " error=" + query(loc(r7)).get("error") : ""));
                out.add("# extra 같은 인가 코드를 client_secret, code_verifier와 함께 두 번 보냄 => 첫 번째 " + first.statusCode() + " " + keys + " | 두 번째 " + second.statusCode() + " " + second.body().replaceAll("\"error_description\":\"[^\"]*\",?", "").replaceAll("\"error_uri\":\"[^\"]*\",?", ""));
            }
        } finally { for (ConfigurableApplicationContext c : all) c.close(); }
        Files.write(Path.of(args[0]), out, StandardCharsets.UTF_8);
        out.forEach(System.out::println);
    }
    static ConfigurableApplicationContext run(Class<?> app, int port, String... more) {
        SpringApplication a = new SpringApplication(app);
        a.setBannerMode(Banner.Mode.OFF); a.setLogStartupInfo(false);
        List<String> args = new ArrayList<>(List.of("--server.port=" + port, "--server.address=127.0.0.1", "--logging.level.root=OFF", "--spring.datasource.url=jdbc:h2:mem:oauth" + UUID.randomUUID()));
        args.addAll(List.of(more));
        return a.run(args.toArray(new String[0]));
    }
}

// ---- 인가 서버 (카카오 인가 서버 자리) ----
@SpringBootConfiguration
@EnableAutoConfiguration
class OauthAsApp {
    @Bean FilterRegistrationBean<OauthFlowProbe.Log> log() { return OauthFlowProbe.logFilter("as"); }

    @Bean SecurityFilterChain asChain(HttpSecurity http) throws Exception {
        http.oauth2AuthorizationServer(Customizer.withDefaults())           // 인가 주소, 토큰 주소, 동의 화면
            .authorizeHttpRequests(a -> a.anyRequest().authenticated())
            .formLogin(Customizer.withDefaults());                         // 로그인 화면
        return http.build();
    }
    @Bean RegisteredClientRepository registeredClientRepository() {       // 우리 서비스를 클라이언트로 등록해 둔 것
        RegisteredClient shop = RegisteredClient.withId(UUID.randomUUID().toString())
            .clientId(OauthFlowProbe.CLIENT_ID).clientSecret("{noop}" + OauthFlowProbe.CLIENT_SECRET)
            .clientAuthenticationMethod(ClientAuthenticationMethod.CLIENT_SECRET_POST)
            .authorizationGrantType(AuthorizationGrantType.AUTHORIZATION_CODE).authorizationGrantType(AuthorizationGrantType.REFRESH_TOKEN)
            .redirectUri("http://127.0.0.1:" + OauthFlowProbe.CLIENT + "/login/oauth2/code/kakao")
            .scope("profile_nickname").scope("account_email")
            .clientSettings(ClientSettings.builder().requireAuthorizationConsent(true).build())   // 동의 화면을 띄운다
            .build();
        // 참고용: 인가 코드의 수명을 2초로 줄인 클라이언트 (코드가 만료되면 거절되는지 보는 데만 쓴다)
        RegisteredClient ttl = RegisteredClient.withId(UUID.randomUUID().toString())
            .clientId("ttl-client").clientSecret("{noop}lab-oauth-test-ttl-secret")
            .clientAuthenticationMethod(ClientAuthenticationMethod.CLIENT_SECRET_POST)
            .authorizationGrantType(AuthorizationGrantType.AUTHORIZATION_CODE)
            .redirectUri("http://127.0.0.1:" + OauthFlowProbe.CLIENT + "/login/oauth2/code/kakao")
            .scope("profile_nickname")
            .tokenSettings(TokenSettings.builder().authorizationCodeTimeToLive(java.time.Duration.ofSeconds(2)).build())
            .build();
        return new InMemoryRegisteredClientRepository(shop, ttl);
    }
    @Bean UserDetailsService users() {
        return new InMemoryUserDetailsManager(
            User.withUsername(OauthFlowProbe.USER).password("{noop}" + OauthFlowProbe.USER_PW).roles("USER").build(),
            User.withUsername(OauthFlowProbe.ATTACKER).password("{noop}" + OauthFlowProbe.ATTACKER_PW).roles("USER").build());
    }
    @Bean JWKSource<SecurityContext> jwkSource() throws Exception {       // 액세스 토큰(JWT)에 서명할 키
        KeyPairGenerator g = KeyPairGenerator.getInstance("RSA"); g.initialize(2048); KeyPair kp = g.generateKeyPair();
        RSAKey key = new RSAKey.Builder((RSAPublicKey) kp.getPublic()).privateKey((RSAPrivateKey) kp.getPrivate()).keyID(UUID.randomUUID().toString()).build();
        return new ImmutableJWKSet<>(new JWKSet(key));
    }
    @Bean OAuth2AuthorizationConsentService authorizationConsentService() { return new InMemoryOAuth2AuthorizationConsentService(); }   // 받은 동의를 기억하는 곳
    @Bean AuthorizationServerSettings authorizationServerSettings() {     // 경로를 화면의 설정(카카오의 주소)과 같게
        return AuthorizationServerSettings.builder().authorizationEndpoint("/oauth/authorize").tokenEndpoint("/oauth/token").build();
    }
}

// ---- API 서버 (카카오 API 서버 자리) ----
@SpringBootConfiguration
@EnableAutoConfiguration
@RestController
class OauthApiApp {
    @Bean FilterRegistrationBean<OauthFlowProbe.Log> log() { return OauthFlowProbe.logFilter("api"); }

    @Bean SecurityFilterChain apiChain(HttpSecurity http) throws Exception {
        http.authorizeHttpRequests(a -> a.anyRequest().authenticated())
            .oauth2ResourceServer(o -> o.jwt(Customizer.withDefaults()));
        return http.build();
    }
    @Bean JwtDecoder jwtDecoder() { return NimbusJwtDecoder.withJwkSetUri("http://127.0.0.1:" + OauthFlowProbe.AS + "/oauth2/jwks").build(); }   // 인가 서버의 공개키로 액세스 토큰을 검증

    // 예시로 만든 사용자 정보 API: 토큰에 허용된 범위(scope)의 정보만 돌려준다
    @GetMapping("/v2/user/me")
    Map<String, Object> me(@AuthenticationPrincipal Jwt jwt) throws InterruptedException {
        CountDownLatch arrived = OauthFlowProbe.holdArrived, release = OauthFlowProbe.holdRelease;
        if (arrived != null) { arrived.countDown(); release.await(30, TimeUnit.SECONDS); }
        Map<String, Object> p = OauthFlowProbe.PROFILE.get(jwt.getSubject()), res = new LinkedHashMap<>();
        List<String> scope = jwt.getClaimAsStringList("scope");
        res.put("id", p.get("id"));
        if (scope.contains("profile_nickname")) res.put("nickname", p.get("nickname"));
        if (scope.contains("account_email")) res.put("email", p.get("email"));
        return res;
    }
}

// ---- 우리 서비스 (OAuth2 클라이언트) ----
@SpringBootConfiguration
@EnableAutoConfiguration
@RestController
class OauthClientApp {
    @Bean FilterRegistrationBean<OauthFlowProbe.Log> log() { return OauthFlowProbe.logFilter("client"); }

    @Bean SecurityFilterChain clientChain(HttpSecurity http) throws Exception {
        http.authorizeHttpRequests(a -> a.anyRequest().authenticated())
            .oauth2Login(Customizer.withDefaults());                       // "아래 과정은 스프링 시큐리티가 대신 처리한다"
        return http.build();
    }
    // 로그인한 사용자만 볼 수 있는 화면
    @GetMapping("/me")
    String me(@AuthenticationPrincipal OAuth2User user, @Value("${spring.security.oauth2.client.registration.kakao.client-id}") String clientId) {
        return "name=" + user.getName() + " attributes=" + new TreeSet<>(user.getAttributes().keySet()) + " authorities=" + new TreeSet<>(user.getAuthorities().stream().map(a -> a.getAuthority()).toList());
    }
}
