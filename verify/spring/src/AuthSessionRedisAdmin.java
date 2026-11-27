import org.springframework.session.Session;
import org.springframework.session.SessionRepository;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

// "세션과 JWT" 실습(auth)의 Redis 세션 구성에서 쓰는 관리자 기능(예시로 만든 것): 공용 저장소(Redis)에서 세션을 지운다.
// SessionRepository는 스프링 세션(spring-session-core)이 주는 것이고, 스프링 부트가 Redis용 구현을 빈으로 등록한다.
// 스프링 세션이 클래스패스에 있을 때만 읽히도록 AuthSessionApp과 다른 파일에 둔다.
@RestController
public class AuthSessionRedisAdmin {
    private final SessionRepository<? extends Session> sessionRepository;
    AuthSessionRedisAdmin(SessionRepository<? extends Session> sessionRepository) { this.sessionRepository = sessionRepository; }

    @PostMapping("/lab/admin/logout-store")
    String kick(@RequestParam String sessionId) {
        sessionRepository.deleteById(sessionId);
        return "저장소에서 세션을 지움 (" + sessionRepository.getClass().getSimpleName() + ")";
    }
}
