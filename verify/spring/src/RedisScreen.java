import java.util.List;
import java.util.Set;
import org.springframework.data.redis.core.Cursor;
import org.springframework.data.redis.core.ScanOptions;
import org.springframework.data.redis.core.StringRedisTemplate;

// redis_run.js가 실습 파일(src/lessons/63_redis.js)의 code()에서 만든 파일이다. 손으로 고치지 않는다.
class RedisScreen {
    final StringRedisTemplate redis;
    long handled;
    RedisScreen(StringRedisTemplate redis) { this.redis = redis; }
    void handle(String key) { handled++; }   // 예시로 만든 메서드

    void none_0() {
        // 필요한 부분만 남김. redis는 스프링의 StringRedisTemplate

        // 서비스 A, B: 평범한 캐시 조회
        String v = redis.opsForValue().get("product:1");

    }

    void none_1() {
        // 필요한 부분만 남김. redis는 스프링의 StringRedisTemplate

        // 서비스 A, B: 평범한 캐시 조회
        String v = redis.opsForValue().get("product:1");

        // 서비스 A, B가 동시에
        redis.opsForValue().increment("view:1");           // 읽기+더하기+쓰기가 명령 하나

    }

    void keys_0() {
        // 필요한 부분만 남김. redis는 스프링의 StringRedisTemplate

        // 서비스 A, B: 평범한 캐시 조회
        String v = redis.opsForValue().get("product:1");

        // 관리자 스크립트
        Set<String> keys = redis.keys("user:*");          // 전체 키를 한 번에 훑는다
    }

    void keys_1() {
        // 필요한 부분만 남김. redis는 스프링의 StringRedisTemplate

        // 서비스 A, B: 평범한 캐시 조회
        String v = redis.opsForValue().get("product:1");

        // 서비스 A, B가 동시에
        redis.opsForValue().increment("view:1");           // 읽기+더하기+쓰기가 명령 하나

        // 관리자 스크립트
        Set<String> keys = redis.keys("user:*");          // 전체 키를 한 번에 훑는다
    }

    void scan_0() {
        // 필요한 부분만 남김. redis는 스프링의 StringRedisTemplate

        // 서비스 A, B: 평범한 캐시 조회
        String v = redis.opsForValue().get("product:1");

        // 관리자 스크립트
        ScanOptions opt = ScanOptions.scanOptions().match("user:*").count(1000).build();
        try (Cursor<String> cur = redis.scan(opt)) {       // 조금씩 나눠 훑는다. count(1000)은 한 번에 훑을 양의 힌트
            cur.forEachRemaining(this::handle);            // handle은 예시로 만든 메서드
        }
    }

    void scan_1() {
        // 필요한 부분만 남김. redis는 스프링의 StringRedisTemplate

        // 서비스 A, B: 평범한 캐시 조회
        String v = redis.opsForValue().get("product:1");

        // 서비스 A, B가 동시에
        redis.opsForValue().increment("view:1");           // 읽기+더하기+쓰기가 명령 하나

        // 관리자 스크립트
        ScanOptions opt = ScanOptions.scanOptions().match("user:*").count(1000).build();
        try (Cursor<String> cur = redis.scan(opt)) {       // 조금씩 나눠 훑는다. count(1000)은 한 번에 훑을 양의 힌트
            cur.forEachRemaining(this::handle);            // handle은 예시로 만든 메서드
        }
    }

    void big_0() {
        // 필요한 부분만 남김. redis는 스프링의 StringRedisTemplate

        // 서비스 A, B: 평범한 캐시 조회
        String v = redis.opsForValue().get("product:1");

        // 배치 작업
        List<String> all = redis.opsForList().range("events", 0, -1);   // 50만 개 전부
    }

    void big_1() {
        // 필요한 부분만 남김. redis는 스프링의 StringRedisTemplate

        // 서비스 A, B: 평범한 캐시 조회
        String v = redis.opsForValue().get("product:1");

        // 서비스 A, B가 동시에
        redis.opsForValue().increment("view:1");           // 읽기+더하기+쓰기가 명령 하나

        // 배치 작업
        List<String> all = redis.opsForList().range("events", 0, -1);   // 50만 개 전부
    }
}
