import org.springframework.boot.SpringApplication;
import org.springframework.boot.SpringBootConfiguration;
import org.springframework.boot.autoconfigure.EnableAutoConfiguration;

// gateway 실습의 게이트웨이. 코드는 이것뿐이고, 라우팅과 토큰 검증은 모두 화면의 application.yml(실습의 code())로 정한다.
// 클래스패스: libs(웹 MVC·톰캣·JPA 등은 뺌) + libs-gateway(Spring Cloud Gateway 5.0.5, WebFlux, Reactor Netty, 리소스 서버)
@SpringBootConfiguration
@EnableAutoConfiguration
public class GatewayLabApp {
    public static void main(String[] args) {
        SpringApplication.run(GatewayLabApp.class, args);
    }
}
