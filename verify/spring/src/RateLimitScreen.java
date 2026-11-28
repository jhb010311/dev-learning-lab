import java.time.Duration;
import java.util.List;
import io.github.bucket4j.Bucket;
import io.github.bucket4j.TimeMeter;
import redis.clients.jedis.Jedis;

// ratelimit_run.js가 실습 파일(src/lessons/40_ratelimit.js)의 codeBody()에서 만든 파일이다. 손으로 고치지 않는다.
class RateLimitScreen {
    static String tooManyRequests() { return "429"; }   // 예시로 만든 메서드

    static String fixed(Jedis redis, String userId, long now) {
        // redis는 Redis 서버에 명령을 보내는 Jedis 클라이언트 객체 (메서드 이름이 Redis 명령 INCR·EXPIRE와 같다)
        // 고정 윈도: 키 = 사용자 + 현재 초
        String key = "rate:" + userId + ":" + (now / 1000);
        long count = redis.incr(key);            // 이번 초의 요청 수 +1
        if (count == 1) redis.expire(key, 1);    // 1초 뒤 사라짐
        if (count > 5) return tooManyRequests(); // 429
        return "200";
    }

    static String sliding(Jedis redis, String userId, long now, String requestId) {
        // redis는 Redis 서버에 명령을 보내는 Jedis 클라이언트 객체 (eval은 Redis 명령 EVAL을 보낸다)
        // 슬라이딩 윈도: 최근 1초 안에 통과한 요청의 시각을 모두 기록
        // 지우기, 세기, 기록하기를 Lua 스크립트 하나로 보낸다. Redis는 스크립트 하나를 실행하는 동안 다른 명령을 끼워 넣지 않는다
        String script =
            "redis.call('ZREMRANGEBYSCORE', KEYS[1], 0, ARGV[1] - 1000) "   // 1초보다 오래된 기록 삭제
            + "if redis.call('ZCARD', KEYS[1]) >= 5 then return 0 end "     // 이미 5건이면 0을 돌려줌
            + "redis.call('ZADD', KEYS[1], ARGV[1], ARGV[2]) return 1";     // 이번 요청을 기록하고 1을 돌려줌
        String key = "rate:" + userId;
        Object passed = redis.eval(script, List.of(key), List.of(String.valueOf(now), requestId));
        if ((Long) passed == 0) return tooManyRequests();   // 429
        return "200";
    }

    static Bucket newBucket() {
        // 토큰 버킷: 용량 5, 초당 5개 보충
        Bucket bucket = Bucket.builder()
            .addLimit(limit -> limit.capacity(5)
                .refillGreedy(5, Duration.ofSeconds(1)))
            .build();
        return bucket;
    }

    // 위와 같은 문장에 시계를 바꾸는 한 줄(.withCustomTimePrecision)만 끼워 넣은 것. logical 실행에서만 쓴다
    static Bucket newBucket(TimeMeter clock) {
        // 토큰 버킷: 용량 5, 초당 5개 보충
        Bucket bucket = Bucket.builder()
            .addLimit(limit -> limit.capacity(5)
                .refillGreedy(5, Duration.ofSeconds(1)))
            .withCustomTimePrecision(clock)
            .build();
        return bucket;
    }

    static String bucket(Bucket bucket) {
        if (!bucket.tryConsume(1)) return tooManyRequests();   // 토큰이 없으면 429
        return "200";
    }
}
