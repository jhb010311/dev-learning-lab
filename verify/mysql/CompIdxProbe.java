import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

// "복합·커버링 인덱스" 실습의 서른두 가지 조합을 실제 MySQL 8.4에서 실행해, 실행 계획(EXPLAIN)과 읽은 양(Handler_read_% 세션 상태 값, performance_schema의 rows_examined)을 그대로 적는다.
// orders 100만 행: 회원 1,000명이 1,000행씩(member_id = 7은 0.1%), 그 안에서 status = 'PAID'가 절반, created_at >= '2026-09-01'이 10%이고 두 조건은 서로 독립이다.
// 인덱스 컬럼 순서마다 인덱스를 새로 만들고 ANALYZE TABLE을 한 뒤에 실행한다.
public class CompIdxProbe {
    static final String URL = "jdbc:mysql://127.0.0.1:3307/?allowPublicKeyRetrieval=true&useSSL=false&characterEncoding=UTF-8";
    static final int N = 1000000;
    static void exec(Connection c, String sql) throws Exception { try (Statement s = c.createStatement()) { s.execute(sql); } }
    static String one(Connection c, String sql) throws Exception { try (Statement s = c.createStatement(); ResultSet rs = s.executeQuery(sql)) { return rs.next() ? String.valueOf(rs.getString(1)) : "(없음)"; } }

    // 화면에 나오는 SQL과 같은 문장
    static String query(boolean m, boolean st, boolean d, String sel) {
        List<String> w = new ArrayList<>();
        if (m) w.add("member_id = 7");
        if (st) w.add("status = 'PAID'");
        if (d) w.add("created_at >= '2026-09-01'");
        return "SELECT " + (sel.equals("star") ? "*" : "member_id, status, created_at") + " FROM orders" + (w.isEmpty() ? "" : " WHERE " + String.join(" AND ", w));
    }

    static String explain(Connection c, String sql) throws Exception {
        List<String> rows = new ArrayList<>();
        try (Statement s = c.createStatement(); ResultSet rs = s.executeQuery("EXPLAIN " + sql)) {
            while (rs.next())
                rows.add("type=" + rs.getString("type") + "|possible_keys=" + rs.getString("possible_keys") + "|key=" + rs.getString("key") + "|key_len=" + rs.getString("key_len")
                        + "|ref=" + rs.getString("ref") + "|rows=" + rs.getString("rows") + "|filtered=" + rs.getString("filtered") + "|Extra=" + rs.getString("Extra"));
        }
        return String.join(" ;; ", rows);
    }

    // 세션 상태 값 Handler_read_%를 읽는다
    static Map<String, Long> handlers(Connection c) throws Exception {
        Map<String, Long> h = new LinkedHashMap<>();
        try (Statement s = c.createStatement(); ResultSet rs = s.executeQuery("SHOW SESSION STATUS LIKE 'Handler_read%'")) { while (rs.next()) h.put(rs.getString(1).substring("Handler_read_".length()), rs.getLong(2)); }
        return h;
    }
    // 그 커넥션에서 방금 끝난 문장의 rows_examined(서버가 스토리지 엔진에서 받아 살펴본 행 수)와 rows_sent를 performance_schema에서 읽는다
    static String examined(Connection c, String sql) throws Exception {
        return one(c, "select concat('examined=', rows_examined, '|sent=', rows_sent) from performance_schema.events_statements_history where thread_id = ps_current_thread_id() and sql_text = '" + sql.replace("'", "''") + "' order by event_id desc limit 1");
    }
    // 쿼리를 끝까지 실행해 결과 행 수와, 실행 앞뒤의 Handler_read_% 차이를 얻는다. 결과는 한 행씩 받아 버린다.
    // FLUSH STATUS는 쓰지 않는다(MySQL 8.x에서는 다른 세션의 값까지 지운다). 대신 쿼리마다 커넥션을 새로 연다. setup은 그 커넥션에만 적용할 설정(없으면 null).
    static String run(String sql, String setup) throws Exception {
        try (Connection c = DriverManager.getConnection(URL, "root", "labtest")) {
            c.setCatalog("lab_compidx");
            if (setup != null) exec(c, setup);
            Map<String, Long> before = handlers(c);
            long n = 0;
            try (Statement s = c.createStatement(ResultSet.TYPE_FORWARD_ONLY, ResultSet.CONCUR_READ_ONLY)) {
                s.setFetchSize(Integer.MIN_VALUE);
                try (ResultSet rs = s.executeQuery(sql)) { while (rs.next()) n++; }
            }
            Map<String, Long> after = handlers(c);
            StringBuilder b = new StringBuilder("out=" + n);
            after.forEach((k, v) -> b.append("|").append(k).append("=").append(v - before.get(k)));
            return b.append("|").append(examined(c, sql)).toString();
        }
    }

    // 옵티마이저 트레이스에서 스킵 스캔을 따져 본 부분(쓸 수 있었는지, 못 썼다면 까닭, 건너뛸 값의 묶음 수와 비용)
    static String skipTrace(Connection c, String sql) throws Exception {
        exec(c, "SET optimizer_trace = 'enabled=on'");
        one(c, "EXPLAIN " + sql);
        String ss = one(c, "select json_extract(trace, '$.steps[*].join_optimization.steps[*].rows_estimation[*].range_analysis.skip_scan_range.potential_skip_scan_indexes[0]') from information_schema.optimizer_trace");
        exec(c, "SET optimizer_trace = 'enabled=off'");
        return ss == null || ss.equals("null") ? "(따져 보지 않음)" : ss.replace("|", "/");
    }

    public static void main(String[] args) throws Exception {
        List<String> out = new ArrayList<>();
        try (Connection c = DriverManager.getConnection(URL, "root", "labtest")) {
            exec(c, "create database if not exists lab_compidx");
            c.setCatalog("lab_compidx");
            exec(c, "drop table if exists orders");
            exec(c, "drop table if exists d10");
            exec(c, "create table d10(d int primary key)");
            exec(c, "insert into d10 values (0),(1),(2),(3),(4),(5),(6),(7),(8),(9)");
            exec(c, "create table orders(id int primary key, member_id int not null, status varchar(10) not null, created_at datetime not null, amount int not null, memo varchar(40) not null) engine=InnoDB");
            // k = 회원 한 명 안에서의 순번(0~999). 짝수 k는 PAID, k를 2로 나눈 몫이 10의 배수이면 2026-09-01 이후
            exec(c, "insert into orders select n, 1 + (n - 1) % 1000, "
                    + "if(k % 2 = 0, 'PAID', if((k div 20) % 5 < 3, 'READY', 'CANCELED')), "
                    + "if((k div 2) % 10 = 0, timestamp('2026-09-01 00:00:00') + interval (k * 37 + (n - 1) % 1000) minute, timestamp('2026-01-01 00:00:00') + interval (k * 301 + (n - 1) % 1000) minute), "
                    + "1000 + (n * 37) % 9000, concat('memo-', n) "
                    + "from (select n, (n - 1) div 1000 as k from (select 1 + a.d + 10 * b.d + 100 * c.d + 1000 * d.d + 10000 * e.d + 100000 * f.d as n from d10 a, d10 b, d10 c, d10 d, d10 e, d10 f) x) y");
            out.add("# mysql " + one(c, "select version()") + " | orders " + one(c, "select count(*) from orders") + "행");
            // 조건마다 실제로 맞는 행 수(인덱스 없이 센다)
            StringBuilder cnt = new StringBuilder("# counts");
            for (int i = 1; i < 8; i++) {
                boolean m = (i & 4) != 0, st = (i & 2) != 0, d = (i & 1) != 0;
                cnt.append(i > 1 ? "|" : " ").append(m ? "m" : "").append(st ? "s" : "").append(d ? "d" : "").append("=").append(one(c, query(m, st, d, "star").replace("SELECT *", "SELECT COUNT(*)")));
            }
            out.add(cnt.toString());
            out.add("# distinct member_id=" + one(c, "select count(distinct member_id) from orders") + "|status=" + one(c, "select count(distinct status) from orders") + "|created_at=" + one(c, "select count(distinct created_at) from orders"));
            for (String ord : new String[] { "msc", "mcs" }) {
                try { exec(c, "drop index idx_orders on orders"); } catch (Exception e) { /* 처음에는 없다 */ }
                exec(c, "create index idx_orders on orders (" + (ord.equals("msc") ? "member_id, status, created_at" : "member_id, created_at, status") + ")");
                exec(c, "analyze table orders");
                for (boolean m : new boolean[] { true, false })
                    for (boolean st : new boolean[] { true, false })
                        for (boolean d : new boolean[] { true, false })
                            for (String sel : new String[] { "star", "cov" }) {
                                String sql = query(m, st, d, sel), ex = explain(c, sql), r = run(sql, null), extra = "";
                                // 인덱스 컨디션 푸시다운(ICP)이 쓰인 조합은 ICP를 끄고 한 번 더 실행해, 같은 범위에서 인덱스 항목을 몇 개 읽는지 잰다
                                if (ex.contains("Using index condition")) {
                                    exec(c, "set session optimizer_switch = 'index_condition_pushdown=off'");
                                    extra = " || icpoff: " + explain(c, sql) + " :: " + run(sql, "set session optimizer_switch = 'index_condition_pushdown=off'");
                                    exec(c, "set session optimizer_switch = 'index_condition_pushdown=on'");
                                }
                                // 스킵 스캔이 고른 계획이면 스킵 스캔을 끄고 한 번 더 실행해 본다
                                if (ex.contains("skip scan")) {
                                    exec(c, "set session optimizer_switch = 'skip_scan=off'");
                                    extra += " || skipoff: " + explain(c, sql) + " :: " + run(sql, "set session optimizer_switch = 'skip_scan=off'");
                                    exec(c, "set session optimizer_switch = 'skip_scan=on'");
                                }
                                out.add(ord + "|" + m + "|" + st + "|" + d + "|" + sel + " => " + ex + " :: " + r + extra + " || skiptrace: " + skipTrace(c, sql) + " ## " + sql);
                            }
            }
        }
        Files.write(Path.of(args[0]), out, StandardCharsets.UTF_8);
        out.forEach(System.out::println);
    }
}
