import java.net.InetAddress;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.concurrent.CountDownLatch;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.SpringBootConfiguration;
import org.springframework.boot.autoconfigure.EnableAutoConfiguration;
import org.springframework.boot.availability.AvailabilityChangeEvent;
import org.springframework.boot.availability.ReadinessState;
import org.springframework.context.ApplicationContext;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RestController;

// "쿠버네티스 자가 치유" 실습(k8s)의 애플리케이션 shop(화면의 image: shop:1.0. 예시로 만든 프로그램). k8s_run.js가 labv-k8s-shop:1.0 이미지로 만들어 kind 클러스터에 넣는다.
// 스프링 부트 4.1.1 + 스프링 MVC(내장 톰캣) + 액추에이터. /actuator/health/liveness와 /actuator/health/readiness는 스프링 부트가 쿠버네티스 위에서
// 돈다는 것을 알아채고(환경 변수 KUBERNETES_SERVICE_HOST, KUBERNETES_SERVICE_PORT) 스스로 켠다. 이 프로그램은 그 주소를 따로 만들지 않는다.
// 실습의 사건을 일으키는 주소(시험용):
//   POST /lab/hang    : 요청을 처리하는 톰캣 스레드를 모두 멈춘다. 스스로에게 /lab/block 요청을 스레드 수만큼 보내고, /lab/block은 영원히 기다린다.
//                       그 뒤로는 어떤 요청(liveness 검사 포함)도 처리되지 않는다. 프로세스는 살아 있다. 톰캣 스레드 수는 실행 인자로 8개로 둔다.
//   POST /lab/db-down : DB 연결을 잃었다고 보고 스프링 부트의 ReadinessState.REFUSING_TRAFFIC을 알린다(readiness 검사가 실패하게 된다)
//   POST /lab/db-up   : 다시 연결됐다고 보고 ReadinessState.ACCEPTING_TRAFFIC을 알린다
//   GET  /            : 응답한 Pod의 이름(호스트 이름)
@SpringBootConfiguration
@EnableAutoConfiguration
public class K8sShopApp {
    public static void main(String[] args) { SpringApplication.run(K8sShopApp.class, args); }

    @RestController
    static class ShopController {
        static final CountDownLatch NEVER = new CountDownLatch(1);
        @Autowired ApplicationContext ctx;

        @GetMapping("/") String hello() throws Exception { return "pod=" + InetAddress.getLocalHost().getHostName() + "\n"; }

        @GetMapping("/lab/block") String block() throws InterruptedException { NEVER.await(); return "never\n"; }

        @PostMapping("/lab/hang") String hang() {
            int n = Integer.parseInt(ctx.getEnvironment().getProperty("server.tomcat.threads.max", "200"));
            HttpClient client = HttpClient.newHttpClient();
            for (int i = 0; i < n; i++)
                client.sendAsync(HttpRequest.newBuilder(URI.create("http://127.0.0.1:8080/lab/block")).build(), HttpResponse.BodyHandlers.discarding());
            return "hang threads=" + n + "\n";
        }

        @PostMapping("/lab/db-down") String dbDown() { AvailabilityChangeEvent.publish(ctx, ReadinessState.REFUSING_TRAFFIC); return "readiness=REFUSING_TRAFFIC\n"; }

        @PostMapping("/lab/db-up") String dbUp() { AvailabilityChangeEvent.publish(ctx, ReadinessState.ACCEPTING_TRAFFIC); return "readiness=ACCEPTING_TRAFFIC\n"; }
    }
}
