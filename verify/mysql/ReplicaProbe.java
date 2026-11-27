package replicalab;

import com.zaxxer.hikari.HikariDataSource;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.Statement;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.Socket;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.atomic.AtomicLong;
import javax.sql.DataSource;
import org.springframework.boot.Banner;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.SpringBootConfiguration;
import org.springframework.boot.SpringBootVersion;
import org.springframework.boot.WebApplicationType;
import org.springframework.boot.autoconfigure.EnableAutoConfiguration;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.context.annotation.Bean;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.jdbc.datasource.LazyConnectionDataSourceProxy;
import org.springframework.jdbc.datasource.lookup.AbstractRoutingDataSource;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronizationManager;

// "복제 지연과 CAP" 실습의 모든 조합을 실제 소프트웨어로 실행한다. 컨테이너와 Docker 네트워크를 만들어 쓰고 끝나면 모두 지운다.
//  - 원본과 복제본: mysql:8.4 컨테이너 둘(labv-replica-p, labv-replica-r)을 GTID 기반 비동기 복제로 묶는다.
//    복제는 전용 네트워크 labv-replica-rnet(172.30.70.0/24)으로, 이 프로그램의 접속은 127.0.0.1:19520(원본), 19521(복제본)으로 한다.
//  - 애플리케이션: 화면의 서비스 코드(changeNickname, getMember)를 스프링 부트 + 스프링 데이터 JPA로 그대로 실행한다.
//    "readOnly 트랜잭션은 복제본으로"는 스프링의 AbstractRoutingDataSource와 LazyConnectionDataSourceProxy로 구성한다(RoutingDataSource는 예시로 만든 클래스).
//    "쓰기 직후의 조회는 원본으로"는 그 라우팅 클래스에 둔 스위치(afterWriteFromPrimary)로 켠다.
//  - 복제 지연: 저장하기 전에 다른 세션이 복제본에서 그 행을 잠가 두고(SELECT ... FOR UPDATE), 저장이 커밋된 뒤 설정한 시간(0.1초, 1초, 5초)이 지나면 잠금을 푼다.
//    변경 기록은 복제본에 곧바로 도착하지만 적용 스레드가 그 행의 락을 기다리느라 적용이 그만큼 밀린다(복제본에서 오래 걸리는 작업이 적용을 막는 경우와 같다).
//    복제본에 새 값이 실제로 보인 시각은 따로 잰다(5ms마다 복제본을 직접 조회).
//    (적용 스레드를 멈췄다 켜는 방법(STOP/START REPLICA SQL_THREAD)은 다시 켜는 데 0.1~1초가 들쭉날쭉 걸려 쓰지 않았다.)
//  - 네트워크 단절: 복제본 컨테이너를 복제용 네트워크에서 떼어 낸다(docker network disconnect). 두 서버는 그대로 살아 있고 이 프로그램과는 통신한다.
//    "계속 응답"은 MySQL 복제본과 Redis 복제본(replica-serve-stale-data yes, 기본값)에서, "응답 거부"는 Redis 복제본(replica-serve-stale-data no)에서 실행한다.
//    MySQL의 비동기 복제본에는 원본과 끊겼을 때 조회를 거부하게 하는 설정이 없다.
// 출력 한 줄: lag|복제 시간|조회 시점|조회하는 곳 => 이름=값|...   또는   cut|ap|mysql, cut|ap|redis, cut|cp|redis => 이름=값|...
// 사용: java replicalab.ReplicaProbe <출력 파일>

// 회원(예시로 만든 엔티티)
@Entity
@Table(name = "member")
class Member {
    @Id private Long id;
    private String nickname;
    protected Member() { }
    public String getNickname() { return nickname; }
    public void setNickname(String nickname) { this.nickname = nickname; }
}

interface MemberRepository extends JpaRepository<Member, Long> { }

// 화면의 서비스 코드. 메서드 두 개는 화면과 글자 그대로 같다
class MemberService {
    private final MemberRepository memberRepository;
    MemberService(MemberRepository memberRepository) { this.memberRepository = memberRepository; }

    @Transactional
    public void changeNickname(long id, String name) {     // -> 원본
        memberRepository.findById(id).orElseThrow().setNickname(name);
    }

    @Transactional(readOnly = true)
    public Member getMember(long id) {                      // -> 복제본
        return memberRepository.findById(id).orElseThrow();
    }
}

// readOnly 트랜잭션이면 복제본, 아니면 원본의 커넥션을 준다. afterWriteFromPrimary가 켜져 있으면 쓰기 뒤 30초 동안은 readOnly여도 원본으로 보낸다.
class RoutingDataSource extends AbstractRoutingDataSource {
    static volatile boolean afterWriteFromPrimary = false;
    static volatile long lastWriteNanos = Long.MIN_VALUE;
    static final List<String> ROUTED = java.util.Collections.synchronizedList(new ArrayList<>());
    @Override protected Object determineCurrentLookupKey() {
        boolean readOnly = TransactionSynchronizationManager.isCurrentTransactionReadOnly();
        boolean recent = lastWriteNanos != Long.MIN_VALUE && System.nanoTime() - lastWriteNanos < 30_000_000_000L;
        String key = readOnly && !(afterWriteFromPrimary && recent) ? "replica" : "primary";
        if (!readOnly && TransactionSynchronizationManager.isActualTransactionActive()) lastWriteNanos = System.nanoTime();
        ROUTED.add(key + (readOnly ? "(readOnly)" : ""));
        return key;
    }
}

@SpringBootConfiguration
@EnableAutoConfiguration
class App {
    static HikariDataSource pool(int port) {
        HikariDataSource ds = new HikariDataSource();
        ds.setJdbcUrl(ReplicaProbe.url(port, "lab_replica")); ds.setUsername("root"); ds.setPassword("labtest"); ds.setMaximumPoolSize(4);
        return ds;
    }
    @Bean DataSource dataSource() {
        RoutingDataSource r = new RoutingDataSource();
        Map<Object, Object> targets = new HashMap<>();
        targets.put("primary", pool(ReplicaProbe.PPORT)); targets.put("replica", pool(ReplicaProbe.RPORT));
        r.setTargetDataSources(targets); r.setDefaultTargetDataSource(targets.get("primary")); r.afterPropertiesSet();
        // 커넥션을 실제로 쓰는 순간까지 고르지 않게 한다. 트랜잭션이 시작되는 순간에는 readOnly 표시가 아직 없기 때문이다
        return new LazyConnectionDataSourceProxy(r);
    }
    @Bean MemberService memberService(MemberRepository memberRepository) { return new MemberService(memberRepository); }
}

public class ReplicaProbe {
    static final String P = "labv-replica-p", R = "labv-replica-r", RP = "labv-replica-redis-p", RR = "labv-replica-redis-r", RNET = "labv-replica-rnet", CNET = "labv-replica-cnet";
    static final int PPORT = 19520, RPORT = 19521;
    static final String OLD = "철수", NEW = "민수";

    static String url(int port, String db) { return "jdbc:mysql://127.0.0.1:" + port + "/" + db + "?allowPublicKeyRetrieval=true&useSSL=false&characterEncoding=UTF-8&connectTimeout=3000"; }
    static String sh(String... cmd) throws Exception {
        Process p = new ProcessBuilder(cmd).redirectErrorStream(true).start();
        String out = new String(p.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        p.waitFor();
        return out.trim();
    }
    static Connection open(int port, String db) throws Exception { return DriverManager.getConnection(url(port, db), "root", "labtest"); }
    static Connection waitReady(int port) throws Exception {
        for (int i = 0; i < 240; i++) { try { Connection c = open(port, ""); exec(c, "select 1"); return c; } catch (Exception e) { Thread.sleep(500); } }
        throw new IllegalStateException("MySQL이 뜨지 않음: " + port);
    }
    static void exec(Connection c, String sql) throws Exception { try (Statement s = c.createStatement()) { s.execute(sql); } }
    static String one(Connection c, String sql) throws Exception { try (Statement s = c.createStatement(); ResultSet r = s.executeQuery(sql)) { return r.next() && r.getString(1) != null ? r.getString(1) : ""; } }
    static String nick(Connection c) throws Exception { return one(c, "select nickname from lab_replica.member where id = 1"); }
    static String ioState(Connection r) throws Exception { return one(r, "select service_state from performance_schema.replication_connection_status"); }
    static void waitFor(Connection c, String want, int sec) throws Exception { for (int i = 0; i < sec * 50 && !nick(c).equals(want); i++) Thread.sleep(20); if (!nick(c).equals(want)) throw new IllegalStateException("기다린 값 " + want + "가 오지 않음"); }
    static String sec(long nanos) { return String.format(Locale.ROOT, "%.3f", nanos / 1e9); }

    static Connection pAdmin, rAdmin, rPoll;
    static MemberService service;

    // 처음 상태로: 원본과 복제본이 모두 "철수"이고 복제가 돌고 있다
    static void reset() throws Exception {
        exec(pAdmin, "update lab_replica.member set nickname = '" + OLD + "' where id = 1");
        waitFor(rAdmin, OLD, 30);
        RoutingDataSource.lastWriteNanos = Long.MIN_VALUE; RoutingDataSource.ROUTED.clear();
    }

    // 복제 지연: lagSec 뒤에 복제본의 적용 스레드를 다시 켠다. whenSec 뒤에 화면의 getMember로 조회한다.
    static String lagCombo(String lag, String when, String from) throws Exception {
        long lagNs = (long) (Double.parseDouble(lag) * 1e9), whenNs = (long) (Double.parseDouble(when) * 1e9);
        reset();
        RoutingDataSource.afterWriteFromPrimary = from.equals("primary");
        String p0 = nick(pAdmin), r0 = nick(rAdmin);
        Connection lock = open(RPORT, "lab_replica"); lock.setAutoCommit(false);
        exec(lock, "select nickname from member where id = 1 for update");   // 복제본에서 그 행을 잠가 둔다
        service.changeNickname(1, NEW);                       // 0초: 원본에 저장하고 커밋
        long t0 = System.nanoTime();
        String p1 = nick(pAdmin), r1 = nick(rAdmin), routeW = String.join(",", RoutingDataSource.ROUTED);
        RoutingDataSource.ROUTED.clear();
        // 복제본에 새 값이 처음 보인 시각을 잰다
        AtomicLong seenAt = new AtomicLong(-1);
        Thread poll = new Thread(() -> { try { while (seenAt.get() < 0) { if (nick(rPoll).equals(NEW)) seenAt.set(System.nanoTime() - t0); else Thread.sleep(5); } } catch (Exception e) { seenAt.compareAndSet(-1, -2); } });
        poll.setDaemon(true); poll.start();
        AtomicLong startedAt = new AtomicLong(-1);
        Thread resume = new Thread(() -> { try { long w = t0 + lagNs - System.nanoTime(); if (w > 0) Thread.sleep(w / 1_000_000, (int) (w % 1_000_000)); lock.commit(); startedAt.set(System.nanoTime() - t0); lock.close(); } catch (Exception e) { startedAt.set(-2); } });
        resume.start();
        String waiting = "-";   // 적용 스레드가 락을 기다리고 있는가(지연이 1초 이상일 때만 0.15초에 본다)
        if (lagNs >= 1_000_000_000L && whenNs >= 300_000_000L) { Thread.sleep(Math.max(0, (t0 + 150_000_000L - System.nanoTime()) / 1_000_000)); waiting = one(rAdmin, "select count(*) from performance_schema.data_lock_waits"); }
        long w = t0 + whenNs - System.nanoTime(); if (w > 0) Thread.sleep(w / 1_000_000, (int) (w % 1_000_000));
        long readAt = System.nanoTime() - t0;
        String got = service.getMember(1).getNickname();      // 조회
        long readDone = System.nanoTime() - t0;
        String pAtRead; try (Connection c = open(PPORT, "")) { pAtRead = nick(c); }
        String routeR = String.join(",", RoutingDataSource.ROUTED);
        resume.join(); poll.join(15000);
        waitFor(rAdmin, NEW, 30);
        return "lag|" + lag + "|" + when + "|" + from + " => before=" + p0 + "/" + r0 + "|afterWrite=" + p1 + "/" + r1 + "|writeRoute=" + routeW + "|applierLockWaits=" + waiting + "|lockReleasedAt=" + sec(startedAt.get()) + "|replicaShowedNewAt=" + sec(seenAt.get())
            + "|readAt=" + sec(readAt) + "|readDoneAt=" + sec(readDone) + "|readRoute=" + routeR + "|got=" + got + "|primaryAtRead=" + pAtRead + "|end=" + nick(pAdmin) + "/" + nick(rAdmin);
    }

    // 네트워크 단절(MySQL): 복제본을 복제용 네트워크에서 떼고, 원본에 저장한 뒤, 복제본으로 조회한다. 그다음 네트워크를 되돌린다.
    static String cutMysql() throws Exception {
        reset();
        RoutingDataSource.afterWriteFromPrimary = false;
        String io0 = ioState(rAdmin);
        sh("docker", "network", "disconnect", RNET, R);
        String reach = sh("docker", "exec", R, "bash", "-c", "timeout 3 bash -c 'exec 3<>/dev/tcp/172.30.70.2/3306' && echo reachable || echo unreachable");
        service.changeNickname(1, NEW);
        long t0 = System.nanoTime();
        String io1 = io0; for (int i = 0; i < 400 && (io1 = ioState(rAdmin)).equals("ON"); i++) Thread.sleep(50);   // 복제본이 끊긴 것을 알아챌 때까지(replica_net_timeout)
        long noticed = System.nanoTime() - t0;
        RoutingDataSource.ROUTED.clear();
        String got, err = "0";
        try { got = service.getMember(1).getNickname(); } catch (Exception e) { got = "-"; err = e.getClass().getSimpleName() + ":" + e.getMessage(); }
        String pNow = nick(pAdmin), routeR = String.join(",", RoutingDataSource.ROUTED);
        String lastErr = one(rAdmin, "select concat(last_error_number, ' ', left(last_error_message, 90)) from performance_schema.replication_connection_status");
        sh("docker", "network", "connect", "--ip", "172.30.70.3", RNET, R);
        long t1 = System.nanoTime(); waitFor(rAdmin, NEW, 120);
        return "cut|ap|mysql => linkBefore=" + io0 + "|primaryReachableFromReplica=" + reach + "|linkAfterCut=" + io1 + "|noticedAfterSec=" + sec(noticed) + "|replicaLastError=" + lastErr + "|readRoute=" + routeR + "|got=" + got + "|error=" + err + "|primaryAtRead=" + pNow
            + "|afterReconnect=" + nick(pAdmin) + "/" + nick(rAdmin) + "|caughtUpAfterSec=" + sec(System.nanoTime() - t1) + "|linkEnd=" + ioState(rAdmin);
    }

    // Redis에는 이 프로그램이 소켓으로 직접 붙어 명령을 보낸다(RESP). 답이 오류면 오류 글을 그대로 돌려준다.
    static final Map<String, Integer> RPORTS = Map.of(RP, 19530, RR, 19531);
    static String redis(String c, String... args) throws Exception {
        try (Socket so = new Socket("127.0.0.1", RPORTS.get(c))) {
            so.setSoTimeout(5000);
            StringBuilder q = new StringBuilder("*" + args.length + "\r\n");
            for (String a : args) q.append("$").append(a.getBytes(StandardCharsets.UTF_8).length).append("\r\n").append(a).append("\r\n");
            OutputStream o = so.getOutputStream(); o.write(q.toString().getBytes(StandardCharsets.UTF_8)); o.flush();
            InputStream in = so.getInputStream(); String head = line(in);
            if (head.startsWith("$")) { int n = Integer.parseInt(head.substring(1)); if (n < 0) return "(nil)"; byte[] b = in.readNBytes(n + 2); return new String(b, 0, n, StandardCharsets.UTF_8); }
            return head.substring(1);
        }
    }
    static String line(InputStream in) throws Exception { java.io.ByteArrayOutputStream b = new java.io.ByteArrayOutputStream(); int ch; while ((ch = in.read()) >= 0 && ch != 10) if (ch != 13) b.write(ch); return b.toString(StandardCharsets.UTF_8); }
    static String link() throws Exception { String info = redis(RR, "info", "replication"); java.util.regex.Matcher m = java.util.regex.Pattern.compile("master_link_status:(\\w+)").matcher(info); return m.find() ? m.group(1) : "?"; }

    // 네트워크 단절(Redis): 복제본의 replica-serve-stale-data 설정에 따라 가진 값으로 응답하는지, 오류로 거부하는지 본다.
    static String cutRedis(String choice) throws Exception {
        String stale = choice.equals("ap") ? "yes" : "no";
        redis(RR, "config", "set", "replica-serve-stale-data", stale);
        redis(RP, "set", "nickname", OLD);
        for (int i = 0; i < 100 && !(redis(RR, "get", "nickname").equals(OLD) && link().equals("up")); i++) Thread.sleep(100);
        String r0 = redis(RR, "get", "nickname"), l0 = link();
        sh("docker", "network", "disconnect", RNET, RR);
        String w = redis(RP, "set", "nickname", NEW);
        long t0 = System.nanoTime();
        String rightAfter = redis(RR, "get", "nickname");     // 복제본이 끊긴 것을 아직 모를 때
        String l1 = l0; for (int i = 0; i < 600 && (l1 = link()).equals("up"); i++) Thread.sleep(50);   // 복제본이 끊긴 것을 알아챌 때까지(repl-timeout)
        long noticed = System.nanoTime() - t0;
        String got = redis(RR, "get", "nickname"), pNow = redis(RP, "get", "nickname");
        sh("docker", "network", "connect", "--ip", "172.30.70.13", RNET, RR);
        long t1 = System.nanoTime();
        for (int i = 0; i < 600 && !(link().equals("up") && redis(RR, "get", "nickname").equals(NEW)); i++) Thread.sleep(100);
        return "cut|" + choice + "|redis => replica-serve-stale-data=" + stale + "|before=" + r0 + "|linkBefore=" + l0 + "|primaryWrite=" + w + "|gotBeforeNoticing=" + rightAfter + "|linkAfterCut=" + l1 + "|noticedAfterSec=" + sec(noticed)
            + "|got=" + got + "|primaryAtRead=" + pNow + "|afterReconnect=" + redis(RP, "get", "nickname") + "/" + redis(RR, "get", "nickname") + "|caughtUpAfterSec=" + sec(System.nanoTime() - t1) + "|linkEnd=" + link();
    }

    static void cleanup() throws Exception {
        sh("docker", "rm", "-f", "-v", P, R, RP, RR);
        sh("docker", "network", "rm", RNET); sh("docker", "network", "rm", CNET);
    }

    public static void main(String[] args) throws Exception {
        List<String> out = new ArrayList<>();
        cleanup();
        ConfigurableApplicationContext ctx = null;
        try {
            sh("docker", "network", "create", "--subnet", "172.30.70.0/24", RNET);
            sh("docker", "network", "create", "--subnet", "172.30.71.0/24", CNET);
            String[][] my = { { P, "172.30.71.2", "172.30.70.2", "" + PPORT, "1" }, { R, "172.30.71.3", "172.30.70.3", "" + RPORT, "2" } };
            for (String[] m : my) {
                sh("docker", "run", "-d", "--name", m[0], "--network", CNET, "--ip", m[1], "-p", "127.0.0.1:" + m[3] + ":3306", "-e", "MYSQL_ROOT_PASSWORD=labtest", "mysql:8.4",
                    "--server-id=" + m[4], "--gtid-mode=ON", "--enforce-gtid-consistency=ON", "--replica-net-timeout=3");
                sh("docker", "network", "connect", "--ip", m[2], RNET, m[0]);
            }
            sh("docker", "run", "-d", "--name", RP, "--network", CNET, "--ip", "172.30.71.12", "-p", "127.0.0.1:19530:6379", "redis:8-alpine");
            sh("docker", "network", "connect", "--ip", "172.30.70.12", RNET, RP);
            sh("docker", "run", "-d", "--name", RR, "--network", CNET, "--ip", "172.30.71.13", "-p", "127.0.0.1:19531:6379", "redis:8-alpine", "redis-server", "--replicaof", "172.30.70.12", "6379", "--repl-timeout", "3", "--repl-ping-replica-period", "1");
            sh("docker", "network", "connect", "--ip", "172.30.70.13", RNET, RR);

            pAdmin = waitReady(PPORT); rAdmin = waitReady(RPORT);
            // 컨테이너가 처음 만들어질 때 생긴 트랜잭션 기록을 지우고 시작한다(서로의 초기화 기록을 복제하지 않게)
            exec(pAdmin, "RESET BINARY LOGS AND GTIDS"); exec(rAdmin, "RESET BINARY LOGS AND GTIDS");
            exec(pAdmin, "CREATE USER 'repl'@'%' IDENTIFIED BY 'labtest'"); exec(pAdmin, "GRANT REPLICATION SLAVE ON *.* TO 'repl'@'%'");
            exec(pAdmin, "CREATE DATABASE lab_replica CHARACTER SET utf8mb4");
            exec(pAdmin, "CREATE TABLE lab_replica.member (id BIGINT PRIMARY KEY, nickname VARCHAR(20) NOT NULL)");
            exec(pAdmin, "INSERT INTO lab_replica.member VALUES (1, '" + OLD + "')");
            exec(rAdmin, "CHANGE REPLICATION SOURCE TO SOURCE_HOST='172.30.70.2', SOURCE_PORT=3306, SOURCE_USER='repl', SOURCE_PASSWORD='labtest', SOURCE_AUTO_POSITION=1, GET_SOURCE_PUBLIC_KEY=1, SOURCE_CONNECT_RETRY=1, SOURCE_RETRY_COUNT=100000, SOURCE_HEARTBEAT_PERIOD=1");
            exec(rAdmin, "START REPLICA");
            for (int i = 0; i < 300; i++) { try { if (nick(rAdmin).equals(OLD)) break; } catch (Exception e) { } Thread.sleep(100); }
            rPoll = open(RPORT, "");

            SpringApplication app = new SpringApplication(App.class);
            app.setWebApplicationType(WebApplicationType.NONE); app.setBannerMode(Banner.Mode.OFF);
            ctx = app.run("--logging.level.root=OFF", "--spring.jpa.hibernate.ddl-auto=none", "--spring.jpa.open-in-view=false");
            service = ctx.getBean(MemberService.class);

            String semi = one(pAdmin, "select count(*) from information_schema.plugins where plugin_name like 'rpl_semi_sync%'");
            out.add("# mysql " + one(pAdmin, "select version()") + " (mysql:8.4 이미지) 원본 server_id=" + one(pAdmin, "select @@server_id") + ", 복제본 server_id=" + one(rAdmin, "select @@server_id") + " | 비동기 복제(반동기 플러그인 수 " + semi + "), gtid_mode=" + one(rAdmin, "select @@gtid_mode")
                + ", replica_parallel_workers=" + one(rAdmin, "select @@replica_parallel_workers") + ", replica_net_timeout=" + one(rAdmin, "select @@replica_net_timeout") + " | spring boot " + SpringBootVersion.getVersion() + ", " + org.hibernate.Version.getVersionString()
                + " | redis " + redis(RP, "info", "server").lines().filter(l -> l.startsWith("redis_version:")).findFirst().orElse("?").trim() + " (redis:8-alpine 이미지, repl-timeout 3)");

            // 지연을 만들지 않았을 때 이 컴퓨터에서 복제본에 반영되기까지 걸린 시간(20번)
            List<Long> natural = new ArrayList<>();
            for (int i = 0; i < 20; i++) {
                String v = "n" + i; exec(pAdmin, "update lab_replica.member set nickname = '" + v + "' where id = 1"); long t = System.nanoTime();
                while (!nick(rPoll).equals(v)) Thread.sleep(1);
                natural.add((System.nanoTime() - t) / 1_000_000); Thread.sleep(50);
            }
            natural.sort(null);
            out.add("extra natural => 지연을 만들지 않고 잰 반영 시간(ms, 20번): 가장 짧게 " + natural.get(0) + ", 가운데 " + natural.get(10) + ", 가장 길게 " + natural.get(19));

            for (String lag : new String[] { "0.1", "1", "5" }) for (String when : new String[] { "0.3", "2", "10" }) for (String from : new String[] { "replica", "primary" }) {
                String line = lagCombo(lag, when, from); out.add(line); System.out.println(line);
            }
            String line = cutMysql(); out.add(line); System.out.println(line);
            for (String choice : new String[] { "ap", "cp" }) { line = cutRedis(choice); out.add(line); System.out.println(line); }
        } finally {
            if (ctx != null) try { ctx.close(); } catch (Exception e) { }
            for (Connection c : new Connection[] { pAdmin, rAdmin, rPoll }) if (c != null) try { c.close(); } catch (Exception e) { }
            cleanup();
        }
        Files.write(Path.of(args[0]), out, StandardCharsets.UTF_8);
        System.exit(0);
    }
}
