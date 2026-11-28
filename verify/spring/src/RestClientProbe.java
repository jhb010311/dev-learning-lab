import java.net.HttpURLConnection;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.concurrent.CompletableFuture;
import org.springframework.boot.Banner;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.SpringBootConfiguration;
import org.springframework.boot.SpringBootVersion;
import org.springframework.boot.autoconfigure.EnableAutoConfiguration;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.context.annotation.Bean;
import org.springframework.core.SpringVersion;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.client.HttpStatusCodeException;
import org.springframework.web.client.RestClient;

// "외부 API 호출과 타임아웃" 실습의 호출하는 쪽(주문 서버). restclient_run.js가 컨테이너(eclipse-temurin:21-jre)에서 조합마다 한 번씩 실행한다.
// 호출 코드는 화면의 코드 그대로다: restclient_run.js가 실습 파일의 code()에서 RestClientScreenCalls.java를 만들고, 여기서는 그 메서드를 부르고 시간을 잰다.
// 상대 서버의 상태는 컨테이너 밖에서 정한다. 이름 pay-server가 가리키는 장비를 바꾸는 방식이다(docker run --add-host).
//   정상·느림·404·500: 결제 서버(RestClientPayApp)가 떠 있는 컨테이너
//   연결 거절       : 켜져 있지만 80번 포트에서 듣는 프로그램이 없는 컨테이너
//   답이 없음       : 결제 서버가 떠 있지만 방화벽(iptables)이 80번 포트로 오는 패킷을 말없이 버리는 컨테이너
// 사용: java RestClientProbe combo <ct> <rt> <준비 호출 주소>     → RESULT 한 줄
//       java RestClientProbe extras <결제 서버 주소(IP)>           → EXTRA 여러 줄 (부가 확인)
@SpringBootConfiguration
@EnableAutoConfiguration
public class RestClientProbe {
    // 화면의 코드가 결과를 알려 주는 곳. catch 블록과 body를 받은 줄 뒤에 restclient_run.js가 호출을 끼워 넣는다.
    public static class Rec {
        String returned = "-", ex = "-", exact = "-", status = "-", cause = "-";
        public void returned(String body) { returned = body; status = "200"; }
        public void caught(String declared, Exception e) {
            ex = declared; exact = e.getClass().getName().replace("org.springframework.web.client.", "");
            if (e instanceof HttpStatusCodeException h) status = String.valueOf(h.getStatusCode().value());
            else cause = e.getCause() == null ? "-" : e.getCause().getClass().getSimpleName() + "(" + e.getCause().getMessage() + ")";
        }
        String line(long ms) { return "returned=" + returned + "|ex=" + ex + "|exact=" + exact + "|status=" + status + "|cause=" + cause + "|ms=" + ms; }
    }

    static String timed(boolean ct, boolean rt) {
        Rec r = new Rec(); long t0 = System.nanoTime();
        RestClientScreenCalls.call(ct, rt, r);
        return r.line((System.nanoTime() - t0) / 1_000_000);
    }

    // 첫 호출의 준비 시간(클래스 읽기)이 측정에 섞이지 않게, 재지 않는 호출을 먼저 몇 번 한다. 결제 서버의 /warmup은 처리한 횟수에 들어가지 않는다.
    static void warmup(String url) {
        for (int i = 0; i < 3; i++) {
            SimpleClientHttpRequestFactory f = new SimpleClientHttpRequestFactory(); f.setConnectTimeout(Duration.ofSeconds(5)); f.setReadTimeout(Duration.ofSeconds(5));
            RestClient.builder().requestFactory(f).build().get().uri(url).retrieve().body(String.class);
        }
    }

    // --- 부가 확인에 쓰는 주문 서버: 요청을 받으면 화면의 코드로 결제 서버를 호출한다. 톰캣의 작업 스레드는 2개로 줄여 띄운다.
    @Bean SecurityFilterChain open(HttpSecurity http) throws Exception { return http.csrf(c -> c.disable()).authorizeHttpRequests(a -> a.anyRequest().permitAll()).build(); }
    static volatile boolean orderRt;
    @RestController public static class OrderController {
        @GetMapping("/orders/1/pay") public String pay() { Rec r = new Rec(); RestClientScreenCalls.call(true, orderRt, r); return r.ex.equals("-") ? "paid" : "failed:" + r.ex; }
        @GetMapping("/ping") public String ping() { return "pong"; }
    }
    static long get(HttpClient hc, String url) throws Exception {
        long t0 = System.nanoTime(); hc.send(HttpRequest.newBuilder(URI.create(url)).build(), HttpResponse.BodyHandlers.ofString());
        return (System.nanoTime() - t0) / 1_000_000;
    }

    public static void main(String[] args) throws Exception {
        if (args[0].equals("combo")) {
            warmup(args[3]);
            System.out.println("RESULT " + timed(Boolean.parseBoolean(args[1]), Boolean.parseBoolean(args[2])));
            System.out.println("META spring boot " + SpringBootVersion.getVersion() + " | spring framework " + SpringVersion.getVersion() + " | java " + System.getProperty("java.version") + " | " + System.getProperty("os.name") + " " + System.getProperty("os.version"));
            return;
        }
        String pay = args[1];
        warmup(pay + "/warmup");
        // 1. 타임아웃을 정하지 않은 요청 팩토리가 만드는 연결의 타임아웃 값. java.net.URLConnection에서 0은 "제한 없음"이다.
        StringBuilder sb = new StringBuilder();
        for (boolean set : new boolean[] { false, true }) {
            int[] seen = new int[2];
            SimpleClientHttpRequestFactory f = new SimpleClientHttpRequestFactory() {
                @Override protected void prepareConnection(HttpURLConnection c, String method) throws java.io.IOException { super.prepareConnection(c, method); seen[0] = c.getConnectTimeout(); seen[1] = c.getReadTimeout(); }
            };
            if (set) { f.setConnectTimeout(Duration.ofSeconds(2)); f.setReadTimeout(Duration.ofSeconds(3)); }
            RestClient.builder().requestFactory(f).build().get().uri(pay + "/warmup").retrieve().body(String.class);
            sb.append(set ? "|set=" : "unset=").append("connect:").append(seen[0]).append(",read:").append(seen[1]);
        }
        System.out.println("EXTRA timeouts => " + sb);
        // 2. 1초마다 한 글자씩 6초 동안 오는 응답을 읽기 타임아웃 3초로 받는다
        {
            SimpleClientHttpRequestFactory f = new SimpleClientHttpRequestFactory(); f.setConnectTimeout(Duration.ofSeconds(2)); f.setReadTimeout(Duration.ofSeconds(3));
            long t0 = System.nanoTime(); String res;
            try { res = "returned=" + RestClient.builder().requestFactory(f).build().get().uri(pay + "/drip").retrieve().body(String.class); }
            catch (Exception e) { res = "ex=" + e.getClass().getSimpleName() + "(" + (e.getCause() == null ? "" : e.getCause().getMessage()) + ")"; }
            System.out.println("EXTRA drip => " + res + "|ms=" + (System.nanoTime() - t0) / 1_000_000);
        }
        // 3. 작업 스레드가 2개인 주문 서버에 결제 요청 2건이 먼저 들어와 느린 결제 서버(10초)를 기다리는 동안, 결제와 관계없는 /ping이 얼마 만에 답을 받는가
        SpringApplication app = new SpringApplication(RestClientProbe.class);
        app.setBannerMode(Banner.Mode.OFF); app.setLogStartupInfo(false);
        try (ConfigurableApplicationContext ctx = app.run("--server.port=8080", "--server.tomcat.threads.max=2", "--logging.level.root=OFF")) {
            HttpClient hc = HttpClient.newHttpClient(); String me = "http://127.0.0.1:8080";
            get(hc, me + "/ping"); long idle = get(hc, me + "/ping");
            for (boolean rt : new boolean[] { false, true }) {
                orderRt = rt;
                CompletableFuture<HttpResponse<String>> a = hc.sendAsync(HttpRequest.newBuilder(URI.create(me + "/orders/1/pay")).build(), HttpResponse.BodyHandlers.ofString());
                CompletableFuture<HttpResponse<String>> b = hc.sendAsync(HttpRequest.newBuilder(URI.create(me + "/orders/1/pay")).build(), HttpResponse.BodyHandlers.ofString());
                Thread.sleep(500);
                long ping = get(hc, me + "/ping");
                System.out.println("EXTRA starve|rt=" + rt + " => threads=2|idlePingMs=" + idle + "|pingMs=" + ping + "|pay1=" + a.get().body() + "|pay2=" + b.get().body());
                Thread.sleep(11_000);   // 결제 서버가 앞의 느린 요청을 다 끝낼 때까지 기다린다
            }
        }
    }
}
