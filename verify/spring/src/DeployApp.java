import org.springframework.boot.SpringApplication;
import org.springframework.boot.SpringBootConfiguration;
import org.springframework.boot.autoconfigure.EnableAutoConfiguration;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

// "배포 전략" 실습(deploy)의 서버(예시로 만든 프로그램). deploy_run.js가 컨테이너 labv-deploy-s1~s8로 띄운다.
// 스프링 부트 4.1.1 + 스프링 MVC(내장 톰캣) + 액추에이터. 버전과 버그는 실행 인자로 준다: --lab.version=v1|v2 --lab.bug=true|false
// 종료 방식(server.shutdown, spring.lifecycle.timeout-per-shutdown-phase)은 deploy_run.js가 화면의 application.yml에서 뽑아 실행 인자로 준다.
//   GET /api       : 사용자 요청. 버그가 있는 버전은 500을 돌려준다(헬스 체크는 통과하고 실제 요청에서만 드러나는 버그)
//   POST /api/slow : 처리하는 데 ms만큼 걸리는 사용자 요청(서버를 내릴 때 "처리 중이던 요청"으로 쓴다). 버그와 상관없이 200
//   /actuator/health/readiness : 준비 상태 확인(쿠버네티스 밖이라 management.endpoint.health.probes.enabled=true로 켠다)
@SpringBootConfiguration
@EnableAutoConfiguration
public class DeployApp {
    public static void main(String[] args) { SpringApplication.run(DeployApp.class, args); }

    @RestController
    static class Api {
        final String version; final boolean bug;
        Api(org.springframework.core.env.Environment env) { version = env.getProperty("lab.version", "v1"); bug = Boolean.parseBoolean(env.getProperty("lab.bug", "false")); }

        @GetMapping("/api") ResponseEntity<String> api() {
            return ResponseEntity.status(bug ? 500 : 200).header("X-Lab-Version", version).body(bug ? "error " + version + "\n" : "ok " + version + "\n");
        }

        @org.springframework.web.bind.annotation.PostMapping("/api/slow") ResponseEntity<String> slow(@RequestParam("ms") long ms) throws InterruptedException {
            Thread.sleep(ms);
            return ResponseEntity.ok().header("X-Lab-Version", version).body("done " + version + "\n");
        }
    }
}
