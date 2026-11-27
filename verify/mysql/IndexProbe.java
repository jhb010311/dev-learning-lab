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
import java.util.regex.Matcher;
import java.util.regex.Pattern;

// "인덱스와 풀 스캔" 실습의 모든 조합(행 수 3 × 비율 6 × 인덱스 없음·있음·강제)을 실제 MySQL 8.4에서 실행해 그대로 적는다.
// 행 수마다 orders 테이블을 새로 만들어 id 순서로 넣는다. amount는 0~99,999에 고르게 흩어 놓아(id가 1 늘면 amount는 37칸 옮겨 감),
// amount < 비율 × 1000 조건에 정확히 그 비율의 행이 걸린다.
// 1) 인덱스 없이: EXPLAIN과 실행(Handler_read_% 값)  2) CREATE INDEX 뒤(인덱스와 테이블을 한 번씩 끝까지 읽어 버퍼 풀에 올려 둔 다음): 옵티마이저 트레이스에서 두 방법의 예상 비용, EXPLAIN, 실행  3) FORCE INDEX: 옵티마이저 트레이스(풀 스캔의 비용을 얼마로 보는지), EXPLAIN, 실행
// 인덱스(B-트리)의 높이는 FLUSH TABLES ... FOR EXPORT로 디스크에 쓰게 한 뒤 .ibd 파일에서 루트 페이지의 PAGE_LEVEL(페이지의 64~65번째 바이트)을 읽어 구한다.
public class IndexProbe {
    static final String URL = "jdbc:mysql://127.0.0.1:3307/?allowPublicKeyRetrieval=true&useSSL=false&characterEncoding=UTF-8";
    static final String[] SELS = { "0.1", "1", "10", "20", "30", "50" };
    static void exec(Connection c, String sql) throws Exception { try (Statement s = c.createStatement()) { s.execute(sql); } }
    static String one(Connection c, String sql) throws Exception { try (Statement s = c.createStatement(); ResultSet rs = s.executeQuery(sql)) { return rs.next() ? String.valueOf(rs.getString(1)) : "(없음)"; } }

    static int threshold(String sel) { return (int) Math.round(Double.parseDouble(sel) * 1000); }
    // 화면에 나오는 SQL과 같은 문장
    static String query(String sel, boolean force) { return "SELECT * FROM orders" + (force ? " FORCE INDEX (idx_orders_amount)" : "") + " WHERE amount < " + threshold(sel); }

    static String explain(Connection c, String sql) throws Exception {
        String r = "";
        try (Statement s = c.createStatement(); ResultSet rs = s.executeQuery("EXPLAIN " + sql)) {
            if (rs.next()) r = "type=" + rs.getString("type") + "|possible_keys=" + rs.getString("possible_keys") + "|key=" + rs.getString("key") + "|rows=" + rs.getString("rows") + "|filtered=" + rs.getString("filtered") + "|Extra=" + rs.getString("Extra");
        }
        Matcher m = Pattern.compile("\"query_cost\": \"([0-9.]+)\"").matcher(one(c, "EXPLAIN FORMAT=JSON " + sql));
        return r + "|query_cost=" + (m.find() ? m.group(1) : "?");
    }

    // 옵티마이저 트레이스: 범위 분석에서 비교한 풀 스캔의 비용과 인덱스 범위 스캔의 비용
    static String trace(Connection c, String sql) throws Exception {
        exec(c, "SET optimizer_trace = 'enabled=on'");
        one(c, "EXPLAIN " + sql);
        String ts = one(c, "select json_extract(trace, '$.steps[*].join_optimization.steps[*].rows_estimation[*].range_analysis.table_scan') from information_schema.optimizer_trace");
        String ra = one(c, "select json_extract(trace, '$.steps[*].join_optimization.steps[*].rows_estimation[*].range_analysis.analyzing_range_alternatives.range_scan_alternatives') from information_schema.optimizer_trace");
        exec(c, "SET optimizer_trace = 'enabled=off'");
        return "scan_cost=" + num(ts, "cost") + "|scan_rows=" + num(ts, "rows") + "|range_cost=" + num(ra, "cost") + "|range_rows=" + num(ra, "rows") + "|chosen=" + word(ra, "chosen") + "|using_mrr=" + word(ra, "using_mrr") + "|in_memory=" + num(ra, "in_memory") + "|dives=" + (ra.contains("skipped_due_to_force_index") ? "skipped_due_to_force_index" : "done");
    }
    static String num(String json, String key) { Matcher m = Pattern.compile("\"" + key + "\": ([0-9.e+]+)").matcher(json); return m.find() ? m.group(1) : "?"; }
    static String word(String json, String key) { Matcher m = Pattern.compile("\"" + key + "\": (true|false)").matcher(json); return m.find() ? m.group(1) : "?"; }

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
    // 쿼리를 끝까지 실행해 결과 행 수, 실행 앞뒤의 Handler_read_% 차이, 걸린 시간을 얻는다. 결과는 한 행씩 받아 버린다.
    // FLUSH STATUS는 쓰지 않는다(MySQL 8.x에서는 다른 세션의 값까지 지운다). 대신 쿼리마다 커넥션을 새로 연다.
    static String run(String sql) throws Exception {
        try (Connection c = DriverManager.getConnection(URL, "root", "labtest")) {
            c.setCatalog("lab_index");
            Map<String, Long> before = handlers(c);
            long n = 0, t0 = System.nanoTime();
            try (Statement s = c.createStatement(ResultSet.TYPE_FORWARD_ONLY, ResultSet.CONCUR_READ_ONLY)) {
                s.setFetchSize(Integer.MIN_VALUE);
                try (ResultSet rs = s.executeQuery(sql)) { while (rs.next()) n++; }
            }
            long ms = (System.nanoTime() - t0) / 1000000;
            Map<String, Long> after = handlers(c);
            StringBuilder b = new StringBuilder("out=" + n);
            after.forEach((k, v) -> b.append("|").append(k).append("=").append(v - before.get(k)));
            return b.append("|").append(examined(c, sql)).append("|ms=").append(ms).toString();
        }
    }

    // .ibd 파일에서 인덱스 루트 페이지의 PAGE_LEVEL을 읽는다(0이면 루트가 곧 잎). 높이 = PAGE_LEVEL + 1
    static int height(Connection c, String index) throws Exception {
        String pageNo = one(c, "select i.page_no from information_schema.innodb_indexes i join information_schema.innodb_tables t using (table_id) where t.name = 'lab_index/orders' and i.name = '" + index + "'");
        exec(c, "FLUSH TABLES orders FOR EXPORT");
        try {
            Process p = new ProcessBuilder("docker", "exec", "lab-mysql", "sh", "-c", "dd if=/var/lib/mysql/lab_index/orders.ibd bs=16384 skip=" + pageNo + " count=1 2>/dev/null | od -A n -t u1 -j 64 -N 2").redirectErrorStream(true).start();
            String o = new String(p.getInputStream().readAllBytes(), StandardCharsets.UTF_8).trim();
            p.waitFor();
            String[] b = o.split("\\s+");
            return Integer.parseInt(b[0]) * 256 + Integer.parseInt(b[1]) + 1;
        } finally { exec(c, "UNLOCK TABLES"); }
    }

    public static void main(String[] args) throws Exception {
        List<String> out = new ArrayList<>();
        int[] sizes = args.length > 1 ? java.util.Arrays.stream(args[1].split(",")).mapToInt(Integer::parseInt).toArray() : new int[] { 1000, 100000, 10000000 };
        try (Connection c = DriverManager.getConnection(URL, "root", "labtest")) {
            exec(c, "create database if not exists lab_index");
            c.setCatalog("lab_index");
            exec(c, "set session cte_max_recursion_depth = 1000001");
            out.add("# mysql " + one(c, "select version()") + " | innodb_buffer_pool_size=" + one(c, "select @@innodb_buffer_pool_size") + " | innodb_page_size=" + one(c, "select @@innodb_page_size"));
            for (int N : sizes) {
                int K = Math.min(N, 100000), step = 100000 / K;
                exec(c, "drop table if exists orders");
                exec(c, "create table orders(id int primary key, member_id int not null, status varchar(10) not null, amount int not null, created_at datetime not null) engine=InnoDB");
                // id 순서로 넣는다(100만 행씩). status는 뒤의 덧붙인 확인에서만 쓴다(짝수 id가 CANCELED, 50%).
                for (int base = 0; base < N; base += 1000000) {
                    int cnt = Math.min(1000000, N - base);
                    exec(c, "insert into orders with recursive s(i) as (select 1 union all select i + 1 from s where i < " + cnt + ") "
                            + "select " + base + " + i, 1 + ((" + base + " + i) * 13) % 5000, if((" + base + " + i) % 2 = 0, 'CANCELED', 'PAID'), (((" + base + " + i) * 37) % " + K + ") * " + step + ", timestamp('2026-01-01') + interval (" + base + " + i) second from s");
                }
                exec(c, "analyze table orders");
                StringBuilder cnt = new StringBuilder();
                for (String sel : SELS) cnt.append(cnt.length() > 0 ? "|" : "").append(sel).append("=").append(one(c, "select count(*) from orders where amount < " + threshold(sel)));
                out.add("# N=" + N + " rows=" + one(c, "select count(*) from orders") + " | matched " + cnt);
                // 1) 인덱스 없음
                for (String sel : SELS) { String sql = query(sel, false); out.add(N + "|" + sel + "|false|false => " + explain(c, sql) + " :: " + run(sql) + " ## " + sql); }
                // 2) 인덱스 있음
                exec(c, "create index idx_orders_amount on orders (amount)");
                exec(c, "analyze table orders");
                // 방금 만든 인덱스와 테이블을 한 번씩 끝까지 읽어 버퍼 풀에 올려 둔다. 옵티마이저의 비용은 데이터가 메모리에 올라와 있는 정도에 따라 달라지므로,
                // 읽어 둔 상태에서 잰다(1천만 행 테이블은 버퍼 풀보다 커서 일부만 올라온다). 그래도 MySQL이 어림하는 "메모리에 올라온 비율"은 바로 따라오지 않아, 비용 값은 실행할 때마다 조금씩 다르다.
                one(c, "select count(*) from orders force index (idx_orders_amount) where amount >= 0");
                one(c, "select sum(member_id) from orders force index (primary)");
                out.add("# N=" + N + " idx_orders_amount height=" + height(c, "idx_orders_amount") + " | PRIMARY height=" + height(c, "PRIMARY")
                        + " | stats " + one(c, "select group_concat(concat(index_name, '.', stat_name, '=', stat_value) order by index_name, stat_name separator ' ') from mysql.innodb_index_stats where database_name = 'lab_index' and table_name = 'orders'"));
                for (String sel : SELS) { String sql = query(sel, false); out.add(N + "|" + sel + "|true|false => " + explain(c, sql) + " :: " + trace(c, sql) + " :: " + run(sql) + " ## " + sql); }
                // 3) FORCE INDEX
                for (String sel : SELS) { String sql = query(sel, true); out.add(N + "|" + sel + "|true|true => " + explain(c, sql) + " :: " + trace(c, sql) + " :: " + run(sql) + " ## " + sql); }
                // 덧붙인 확인: 범위 조건이 아니라 등호 조건(값이 두 가지뿐인 컬럼, 절반이 걸림)이면 어떤 계획을 고르는가
                exec(c, "create index idx_orders_status on orders (status)");
                exec(c, "analyze table orders");
                String eq = "SELECT * FROM orders WHERE status = 'CANCELED'";
                out.add("# extra eq50 N=" + N + " => " + explain(c, eq) + " | matched=" + one(c, "select count(*) from orders where status = 'CANCELED'") + " ## " + eq);
                Files.write(Path.of(args[0]), out, StandardCharsets.UTF_8);
            }
            exec(c, "drop table if exists orders");   // 1천만 행 테이블이 디스크를 차지하므로 끝나면 지운다
        }
        Files.write(Path.of(args[0]), out, StandardCharsets.UTF_8);
        out.forEach(System.out::println);
    }
}
