import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.concurrent.atomic.AtomicLong;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.SpringBootConfiguration;
import org.springframework.boot.autoconfigure.EnableAutoConfiguration;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import io.github.bucket4j.Bandwidth;
import io.github.bucket4j.Bucket;
import redis.clients.jedis.RedisClient;

// "로드밸런서와 스케일 아웃" 실습(scale)의 애플리케이션 서버(예시로 만든 프로그램). scale_run.js가 컨테이너 labv-scale-s1~s8로 띄운다.
// 스프링 부트 4.1.1(스프링 MVC, 내장 톰캣). 요청 1건마다 DB 역할의 Redis 8에 명령을 1번 보낸다(실습의 "요청 1건에 쿼리 1번").
// 처리 능력(실습의 설정)은 이렇게 정한다:
//   서버 1대 : Bucket4j 8.23의 토큰 버킷. 매 정각 1초마다 cap개를 채우고(refillIntervallyAligned), 토큰이 없으면 그 요청은 처리하지 않고 503(app)
//   DB      : Redis 안의 Lua 스크립트가 정각 1초 단위로 받은 쿼리 수를 세어(INCR), 그 초에 dbcap건을 넘으면 처리하지 않고 0을 돌려준다 → 503(db)
// 시험용 주소: POST /lab/config?cap=400 (버킷과 수를 새로 만든다), GET /lab/stats (받은 요청, 서버가 거절, DB가 거절, 처리 완료)
@SpringBootConfiguration
@EnableAutoConfiguration
public class ScaleApp {
    public static void main(String[] args) { SpringApplication.run(ScaleApp.class, args); }

    @RestController
    static class Api {
        static final String QUERY = "local n = redis.call('INCR', KEYS[1]) if n == 1 then redis.call('EXPIRE', KEYS[1], 10) end "
                + "if n > tonumber(redis.call('GET', 'dbcap') or '0') then return 0 end return 1";
        final RedisClient redis = RedisClient.create(System.getProperty("lab.redis", "172.30.124.3"), 6379);
        volatile Bucket bucket;
        final AtomicLong received = new AtomicLong(), appRejected = new AtomicLong(), dbRejected = new AtomicLong(), ok = new AtomicLong();

        @PostMapping("/lab/config") String config(@RequestParam("cap") long cap) {
            Instant next = Instant.ofEpochSecond(Instant.now().getEpochSecond() + 1);
            bucket = Bucket.builder().addLimit(Bandwidth.builder().capacity(cap).refillIntervallyAligned(cap, Duration.ofSeconds(1), next).initialTokens(cap).build()).build();
            received.set(0); appRejected.set(0); dbRejected.set(0); ok.set(0);
            return "cap=" + cap + "\n";
        }

        @GetMapping("/") ResponseEntity<String> handle() {
            received.incrementAndGet();
            if (!bucket.tryConsume(1)) { appRejected.incrementAndGet(); return ResponseEntity.status(503).header("X-Reject", "app").body("busy app\n"); }
            Object r = redis.eval(QUERY, List.of("q:" + Instant.now().getEpochSecond()), List.of());
            if (((Long) r) == 0L) { dbRejected.incrementAndGet(); return ResponseEntity.status(503).header("X-Reject", "db").body("busy db\n"); }
            ok.incrementAndGet();
            return ResponseEntity.ok("ok\n");
        }

        @GetMapping("/lab/stats") String stats() { return "received=" + received + " appRejected=" + appRejected + " dbRejected=" + dbRejected + " ok=" + ok + "\n"; }
    }
}
