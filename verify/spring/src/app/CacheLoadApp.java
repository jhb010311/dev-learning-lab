package app;

import java.io.PrintWriter;
import java.io.Serializable;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.SynchronousQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import org.springframework.boot.Banner;
import org.springframework.boot.SpringBootConfiguration;
import org.springframework.boot.SpringBootVersion;
import org.springframework.boot.WebApplicationType;
import org.springframework.boot.autoconfigure.EnableAutoConfiguration;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.ComponentScan;
import org.springframework.core.SpringVersion;
import org.springframework.core.env.Environment;
import org.springframework.data.redis.connection.RedisConnection;
import org.springframework.data.redis.connection.RedisConnectionFactory;
import org.springframework.data.redis.core.RedisTemplate;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.serializer.StringRedisSerializer;
import org.springframework.jdbc.core.JdbcTemplate;

// "캐시와 TTL" 실습(cache)의 화면 코드(app/Demo.java: CacheConfig와 ProductService. cache_run.js가 실습 파일의 code()에서 만든다)를
// 스프링 부트 4.1.1, 스프링 데이터 Redis 4.1.1(Lettuce), 실제 Redis와 MySQL로 30초 동안 실행한다.
// 이 파일에 있는 것은 화면에서 선언을 생략한 것(Product, ProductRepository, RedisTemplate<String, Product> 빈)과 요청을 보내고 기록하는 부분이다.
// 한 JVM이 "세계" 여러 개를 동시에 돌린다. 세계 하나 = 설정 조합 하나(초당 요청 수, DB 조회 시간, 5초에 가격을 바꾸는지) = 스프링 컨텍스트 하나.
// 세계마다 Redis의 DB 번호와 상품 행이 달라 서로 섞이지 않는다(잠그는 writer의 잠금 키 product~lock도 DB 번호마다 따로다).
//
// 시간: 요청 i는 0초부터 i / (초당 요청 수) 초에 보낸다(모형과 같은 격자). DB 조회는 화면의 값보다 25밀리초 짧게 걸리게 한다(MySQL의 SLEEP).
//   조회가 정확히 그 시간만큼 걸리면 조회가 끝나는 순간과 다음 요청이 들어오는 순간이 겹쳐 순서가 실행마다 달라지기 때문이다(모형은 그 순간에 저장이 먼저 끝난 것으로 계산한다).
//   같은 까닭으로 가격을 바꾸는 UPDATE는 5초에 들어오는 요청보다 15밀리초 먼저 보낸다.
// 요청마다 적는 것: 캐시에 값이 있었는가(서비스를 부르기 직전에 다른 연결로 EXISTS), 메서드 본문이 실행됐는가(ProductRepository가 불렸는가), 받은 가격.
//   → 요청의 종류: d(본문을 실행해 DB를 조회), h(값이 있어서 캐시에서 받음), w(값이 없었는데 본문도 실행하지 않음 = 다른 요청의 조회가 끝나기를 기다림)
// 줄거리가 지켜졌는가(valid): 요청이 캐시를 읽은 때와 저장·만료·가격 변경이 일어난 때의 앞뒤가, 격자 시각으로 따진 앞뒤와 모두 같아야 한다(2밀리초의 틈을 두고).
//   컴퓨터가 바빠 어느 요청이나 저장이 늦어져 앞뒤가 바뀐 실행은 valid=false로 적고, cache_run.js가 그 세계만 다시 실행한다.
// 인자: Redis 호스트, MySQL 호스트, MySQL 비밀번호, 결과 파일, impl, ttl, Redis DB 번호의 시작, 상품 번호의 시작, 세계들("rps:dbt:chg")
@SpringBootConfiguration
@EnableAutoConfiguration
@ComponentScan(basePackageClasses = CacheLoadApp.class)
public class CacheLoadApp {
    static final double EARLY_MS = 25, UPDATE_EARLY_MS = 15, GAP_MS = 2;
    static final ThreadLocal<Req> CURRENT = new ThreadLocal<>();
    static long t0;
    static double now() { return (System.nanoTime() - t0) / 1e6; }

    @Bean World world(Environment env) { return new World(env); }
    @Bean ProductRepository productRepository(JdbcTemplate jdbc, World world) { return new ProductRepository(jdbc, world); }
    // 화면의 "RedisTemplate<String, Product> 빈은 따로 등록해야 한다(등록 코드 생략)"에 해당하는 등록 코드
    @Bean RedisTemplate<String, Product> redisTemplate(RedisConnectionFactory cf) {
        RedisTemplate<String, Product> t = new RedisTemplate<>();
        t.setConnectionFactory(cf);
        t.setKeySerializer(new StringRedisSerializer());
        return t;
    }

    public static void main(String[] args) throws Exception {
        String redisHost = args[0], mysqlHost = args[1], password = args[2], impl = args[4], ttl = args[5];
        int dbBase = Integer.parseInt(args[6]), idBase = Integer.parseInt(args[7]);
        List<World> worlds = new ArrayList<>();
        List<ConfigurableApplicationContext> ctxs = new ArrayList<>();
        int threads = 20;
        for (int i = 8; i < args.length; i++) {
            String[] p = args[i].split(":");
            int rps = Integer.parseInt(p[0]); double dbt = Double.parseDouble(p[1]);
            int pool = (int) Math.ceil(rps * dbt) + 4;
            ConfigurableApplicationContext ctx = new SpringApplicationBuilder(CacheLoadApp.class).web(WebApplicationType.NONE).bannerMode(Banner.Mode.OFF).logStartupInfo(false).run(
                "--spring.data.redis.host=" + redisHost, "--spring.data.redis.port=6379", "--spring.data.redis.database=" + (dbBase + i - 8),
                "--spring.datasource.url=jdbc:mysql://" + mysqlHost + ":3306/lab_cache", "--spring.datasource.username=root", "--spring.datasource.password=" + password,
                "--spring.datasource.hikari.maximum-pool-size=" + pool, "--spring.datasource.hikari.minimum-idle=" + pool, "--logging.level.root=OFF",
                "--lab.impl=" + impl, "--lab.ttl=" + ttl, "--lab.rps=" + p[0], "--lab.dbt=" + p[1], "--lab.chg=" + p[2], "--lab.id=" + (idBase + i - 8),
                "--spring.autoconfigure.exclude=org.springframework.boot.security.autoconfigure.SecurityAutoConfiguration,org.springframework.boot.security.autoconfigure.UserDetailsServiceAutoConfiguration,"
                    + "org.springframework.boot.hibernate.autoconfigure.HibernateJpaAutoConfiguration,org.springframework.boot.data.jpa.autoconfigure.DataJpaRepositoriesAutoConfiguration");
            ctxs.add(ctx);
            World w = ctx.getBean(World.class);
            w.init(ctx);
            worlds.add(w);
            threads += pool + 12;
        }
        ThreadPoolExecutor pool = new ThreadPoolExecutor(threads, threads, 1, TimeUnit.MINUTES, new SynchronousQueue<>());
        pool.prestartAllCoreThreads();

        // 보낼 일을 시각 순으로 늘어놓는다
        record Job(double at, Runnable run) { }
        List<Job> jobs = new ArrayList<>();
        int total = 0;
        for (World w : worlds) {
            for (Req r : w.reqs) jobs.add(new Job(r.t, () -> w.request(r)));
            if (w.chg) jobs.add(new Job(World.CHG_MS - UPDATE_EARLY_MS, w::changePrice));
            total += w.reqs.length + (w.chg ? 1 : 0);
        }
        jobs.sort(Comparator.comparingDouble(Job::at));
        CountDownLatch done = new CountDownLatch(total);
        t0 = System.nanoTime() + 1_500_000_000L;   // 1.5초 뒤가 0초
        Thread.currentThread().setPriority(Thread.MAX_PRIORITY);
        for (Job j : jobs) {
            double wait = j.at() - now();
            if (wait > 2) Thread.sleep((long) (wait - 1.5));
            while (now() < j.at()) Thread.onSpinWait();
            pool.execute(() -> { try { j.run().run(); } finally { done.countDown(); } });
        }
        if (!done.await(60, TimeUnit.SECONDS)) System.err.println("끝나지 않은 요청이 있다");
        pool.shutdownNow();

        String redisVer = "?";
        try (RedisConnection c = worlds.get(0).observer.getConnectionFactory().getConnection()) { redisVer = String.valueOf(c.serverCommands().info("server").getProperty("redis_version")); }
        String mysqlVer = worlds.get(0).jdbc.queryForObject("select version()", String.class);
        try (PrintWriter out = new PrintWriter(Files.newBufferedWriter(Path.of(args[3]), StandardCharsets.UTF_8))) {
            out.println("# spring-boot " + SpringBootVersion.getVersion() + " | spring " + SpringVersion.getVersion() + " | spring-data-redis " + jar(org.springframework.data.redis.cache.RedisCacheManager.class)
                + " | lettuce " + jar(io.lettuce.core.RedisClient.class) + " | redis " + redisVer + " | mysql " + mysqlVer + " | java " + System.getProperty("java.version"));
            for (World w : worlds) out.println(w.result());
            if (!impl.equals("none") && !impl.equals("aside")) out.println("# extra otherKey|" + impl + "|" + ttl + " => " + worlds.get(0).otherKeyWait());
        }
        for (ConfigurableApplicationContext c : ctxs) c.close();
        System.exit(0);
    }

    static String jar(Class<?> c) {
        String v = c.getPackage().getImplementationVersion();
        if (v != null) return v;
        String p = c.getProtectionDomain().getCodeSource().getLocation().getPath();
        return p.substring(p.lastIndexOf('/') + 1).replaceAll("^.*?-([0-9][0-9A-Za-z.]*)\\.jar$", "$1");
    }
}

// 예시로 만든 상품(화면에서는 선언 생략). 스프링 데이터 Redis의 기본 직렬화(JDK 직렬화)로 저장되므로 Serializable이다
class Product implements Serializable {
    private static final long serialVersionUID = 1L;
    final long id; final String name; final int price;
    Product(long id, String name, int price) { this.id = id; this.name = name; this.price = price; }
}

// 예시로 만든 저장소(화면에서는 선언 생략). 상품 한 행을 읽으면서 MySQL의 SLEEP으로 조회 시간을 만든다
class ProductRepository {
    final JdbcTemplate jdbc; final World world;
    ProductRepository(JdbcTemplate jdbc, World world) { this.jdbc = jdbc; this.world = world; }
    Optional<Product> findById(long id) {
        Req r = CacheLoadApp.CURRENT.get();
        world.dbCalls.incrementAndGet();
        int n = world.inflight.incrementAndGet();
        world.peak.accumulateAndGet(n, Math::max);
        if (r != null) r.dbStart = CacheLoadApp.now();
        try {
            return jdbc.query("select id, name, price, sleep(?) from product where id = ?", rs -> rs.next() ? Optional.of(new Product(rs.getLong(1), rs.getString(2), rs.getInt(3))) : Optional.<Product>empty(), world.sleepSeconds, id);
        } finally {
            if (r != null) r.dbEnd = CacheLoadApp.now();
            world.inflight.decrementAndGet();
        }
    }
}

// 요청 하나의 기록(시각은 0초부터의 밀리초)
class Req {
    double t;                       // 보내기로 한 시각
    double x0, x1;                  // 캐시에 값이 있는지 EXISTS로 본 시작과 끝
    boolean present;                // 그때 값이 있었는가
    boolean lock;                   // (잠그는 writer에서 값이 없었을 때) 그때 잠금 키 product~lock이 있었는가
    double dbStart = -1, dbEnd = -1; // 메서드 본문의 DB 조회 시작과 끝(실행하지 않았으면 -1)
    double ret;                     // getProduct가 돌아온 시각
    int price;
    char kind() { return dbStart >= 0 ? 'd' : present ? 'h' : 'w'; }
}

class World {
    static final double CHG_MS = 5000, DUR_S = 30;
    final String impl, ttl; final int rps; final double dbt; final boolean chg; final long id, warmId;
    final AtomicInteger inflight = new AtomicInteger(), peak = new AtomicInteger(), dbCalls = new AtomicInteger();
    volatile double sleepSeconds = 0;
    Req[] reqs;
    ProductService service; StringRedisTemplate observer; JdbcTemplate jdbc; String key;
    volatile double u0 = -1, u1 = -1;
    volatile String error;

    World(Environment env) {
        impl = env.getProperty("lab.impl"); ttl = env.getProperty("lab.ttl");
        rps = Integer.parseInt(env.getProperty("lab.rps")); dbt = Double.parseDouble(env.getProperty("lab.dbt")); chg = Boolean.parseBoolean(env.getProperty("lab.chg"));
        id = Long.parseLong(env.getProperty("lab.id")); warmId = id + 100000;
    }

    void init(ConfigurableApplicationContext ctx) {
        service = ctx.getBean(ProductService.class); observer = ctx.getBean(StringRedisTemplate.class); jdbc = ctx.getBean(JdbcTemplate.class);
        // RedisCache의 키는 "캐시 이름::키", 직접 짠 Cache-Aside의 키는 화면의 코드대로 "product:번호"
        key = impl.equals("none") ? null : impl.equals("aside") ? "product:" + id : "product::" + id;
        jdbc.update("insert into product(id, name, price) values (?, 'product', 1000), (?, 'warm', 1000) on duplicate key update price = 1000", id, warmId);
        for (int i = 0; i < 3; i++) service.getProduct(warmId);   // 연결과 JIT을 한 번씩 돌려 둔다(조회 시간 0초)
        try (RedisConnection c = observer.getConnectionFactory().getConnection()) { c.serverCommands().flushDb(); }
        peak.set(0);
        sleepSeconds = Math.round((dbt * 1000 - CacheLoadApp.EARLY_MS)) / 1000.0;
        int total = (int) (DUR_S * rps);
        reqs = new Req[total];
        for (int i = 0; i < total; i++) { reqs[i] = new Req(); reqs[i].t = Math.round(i * 1000.0 / rps); }
    }

    void request(Req r) {
        try {
            CacheLoadApp.CURRENT.set(r);
            r.x0 = CacheLoadApp.now();
            r.present = key != null && Boolean.TRUE.equals(observer.hasKey(key));
            if (impl.equals("lockw") && !r.present) r.lock = Boolean.TRUE.equals(observer.hasKey("product~lock"));   // 잠그는 writer의 잠금 키가 있는가
            r.x1 = CacheLoadApp.now();
            Product p = service.getProduct(id);
            r.ret = CacheLoadApp.now();
            r.price = p.price;
        } catch (RuntimeException e) {
            error = String.valueOf(e);
        } finally {
            CacheLoadApp.CURRENT.remove();
        }
    }

    void changePrice() {
        u0 = CacheLoadApp.now();
        jdbc.update("update product set price = 2000 where id = ?", id);
        u1 = CacheLoadApp.now();
    }

    // 줄거리가 지켜졌는가: 실제로 일어난 앞뒤가 격자 시각으로 따진 앞뒤와 같은가. 어긋난 첫 번째 까닭을 돌려준다(없으면 null)
    String disturbed() {
        if (error != null) return "오류 " + error;
        final double gap = CacheLoadApp.GAP_MS, dbtMs = dbt * 1000;
        for (Req r : reqs) if (r.ret == 0 || r.x0 < r.t) return "끝나지 않았거나 일찍 보낸 요청";
        if (chg) {
            if (u1 < 0 || u1 > CHG_MS - gap) return "가격 변경이 5초 전에 끝나지 않음(" + fmt(u1) + ")";
            for (Req r : reqs) if (r.dbStart >= 0 && (r.t < CHG_MS ? r.dbStart + 8 > u0 : r.dbStart < u1 + gap)) return "가격 변경과 겹친 DB 조회(요청 " + fmt(r.t) + ")";
        }
        if (impl.equals("none")) return null;
        double ttlMs = ttl.equals("inf") ? -1 : Double.parseDouble(ttl) * 1000;
        List<Req> sets = new ArrayList<>();
        for (Req r : reqs) if (r.dbStart >= 0) sets.add(r);
        for (int k = 0; k < sets.size(); k++) {
            Req s = sets.get(k);
            double ideal = s.t + dbtMs - CacheLoadApp.EARLY_MS;     // 격자로 따진 저장 시각
            boolean last = k == sets.size() - 1 || sets.get(k + 1).t - s.t > 3000;   // 이 저장 뒤로 한동안 저장이 없다 = TTL이 이 저장부터 흐른다
            for (Req r : reqs) {
                if (r == s) continue;
                double end = r.dbStart >= 0 ? r.dbStart : r.present ? r.ret : r.x1 + 3;   // 이 요청이 캐시를 읽은 구간은 [x0, end]
                if (r.t < ideal ? end > s.dbEnd - gap : r.x0 < s.ret + gap) return "요청 " + fmt(r.t) + "의 읽기와 요청 " + fmt(s.t) + "의 저장(" + fmt(s.dbEnd) + "~" + fmt(s.ret) + ")의 앞뒤가 바뀜";
                if (last && ttlMs > 0 && (r.t < ideal + ttlMs ? end > s.dbEnd + ttlMs - gap : r.x0 < s.ret + ttlMs + gap)) return "요청 " + fmt(r.t) + "의 읽기와 만료(" + fmt(s.dbEnd + ttlMs) + "~" + fmt(s.ret + ttlMs) + ")의 앞뒤가 바뀜";
            }
        }
        return null;
    }

    String result() {
        StringBuilder kinds = new StringBuilder(), old = new StringBuilder();
        double late = 0, setMin = 1e9, setMax = -1e9;
        for (Req r : reqs) {
            kinds.append(impl.equals("none") ? 'd' : r.kind());
            old.append(r.price == 1000 ? '1' : '0');
            late = Math.max(late, r.x0 - r.t);
            if (r.dbStart >= 0) { setMin = Math.min(setMin, r.ret - r.t - dbt * 1000); setMax = Math.max(setMax, r.ret - r.t - dbt * 1000); }
        }
        // 잠그는 writer: 기다린 요청이 본 잠금 키, 그리고 조회한 요청이 돌아온 뒤 기다리던 요청이 돌아오기까지 걸린 시간
        int waits = 0, lockSeen = 0; double afterMin = 1e9, afterMax = -1e9; Req loader = null;
        for (Req r : reqs) {
            if (r.dbStart >= 0) loader = r;
            else if (!r.present && !impl.equals("none")) { waits++; if (r.lock) lockSeen++; if (loader != null) { afterMin = Math.min(afterMin, r.ret - loader.ret); afterMax = Math.max(afterMax, r.ret - loader.ret); } }
        }
        Long pttl = key == null ? null : observer.getExpire(key, TimeUnit.MILLISECONDS);   // 끝난 뒤 키에 남은 수명(밀리초). -1은 만료 없음, -2는 키 없음
        String why = disturbed();
        return (impl.equals("none") ? "none|-" : impl + "|" + ttl) + "|" + rps + "|" + (dbt == Math.rint(dbt) ? String.valueOf((int) dbt) : String.valueOf(dbt)) + "|" + chg
            + " => valid=" + (why == null) + "|why=" + (why == null ? "" : why) + "|kinds=" + kinds + "|old=" + old + "|peak=" + peak.get()
            + "|waits=" + waits + "|lockSeen=" + lockSeen + "|after=" + (waits > 0 ? fmt(afterMin) + "~" + fmt(afterMax) : "-") + "|pttl=" + (pttl == null ? "-" : String.valueOf(pttl))
            + "|late=" + fmt(late) + "|done=" + fmt(setMin) + "~" + fmt(setMax) + "|upd=" + (chg ? fmt(u0) + "~" + fmt(u1) : "-");
    }
    // 덧붙여 보는 것: 이 상품의 조회(1초)가 도는 동안, 값이 캐시에 있는 다른 상품을 찾으면 얼마나 걸리는가
    String otherKeyWait() throws InterruptedException {
        try (RedisConnection c = observer.getConnectionFactory().getConnection()) { c.serverCommands().flushDb(); }
        sleepSeconds = 0;
        service.getProduct(warmId);                 // 다른 상품의 값을 캐시에 넣어 둔다
        sleepSeconds = 1.0;
        Thread t = new Thread(() -> service.getProduct(id));   // 이 상품은 캐시에 없으므로 본문이 1초 동안 DB를 조회한다
        t.start();
        Thread.sleep(300);
        int before = dbCalls.get();
        double a = CacheLoadApp.now();
        service.getProduct(warmId);
        double took = CacheLoadApp.now() - a;
        boolean hit = dbCalls.get() == before;
        t.join();
        return "ms=" + fmt(took) + "|hit=" + hit;
    }
    static String fmt(double x) { return String.format(Locale.ROOT, "%.1f", x); }
}
