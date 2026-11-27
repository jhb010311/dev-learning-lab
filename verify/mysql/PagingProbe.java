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

// "OFFSET과 키셋 페이징" 실습의 예순 가지 조합을 실제 MySQL 8.4에서 실행해, 실행 계획과 읽은 행 수(Handler_read_% 세션 상태 값, performance_schema의 rows_examined), 돌려준 글의 id를 그대로 적는다.
// post 테이블에 글 100만 개(id 1~1,000,000, 기본 키)를 넣고 ANALYZE TABLE을 한 뒤에 실행한다.
// "새 글 등록" 조합은 이 페이지를 읽은 뒤 다른 커넥션에서 글 하나(id 1,000,001)를 넣고 커밋한 다음, 다음 페이지를 읽어 첫 줄의 id를 본다. 끝나면 그 글을 지우고 AUTO_INCREMENT를 되돌린다.
// OFFSET 조합에서는 덧붙여 "글이 삭제되면 한 건을 건너뛴다"도 확인한다: 다른 커넥션에서 가장 최신 글(id 1,000,000)을 지우고 다음 페이지를 읽은 뒤, 같은 내용으로 그 글을 다시 넣는다.
// (읽는 쪽은 쿼리마다 새로 여는 다른 커넥션이므로, 삭제는 커밋된 것이어야 보인다.)
public class PagingProbe {
    static final String URL = "jdbc:mysql://127.0.0.1:3307/?allowPublicKeyRetrieval=true&useSSL=false&characterEncoding=UTF-8";
    static final int N = 1000000;
    static void exec(Connection c, String sql) throws Exception { try (Statement s = c.createStatement()) { s.execute(sql); } }
    static String one(Connection c, String sql) throws Exception { try (Statement s = c.createStatement(); ResultSet rs = s.executeQuery(sql)) { return rs.next() ? String.valueOf(rs.getString(1)) : "(없음)"; } }

    // 화면에 나오는 SQL과 같은 문장. last는 키셋에서 "앞 페이지에서 마지막으로 본 글의 id"(0이면 조건 없음)
    static String offsetSql(int size, long off) { return "SELECT id, title, created_at FROM post ORDER BY id DESC LIMIT " + size + " OFFSET " + off; }
    static String keysetSql(int size, long last) { return "SELECT id, title, created_at FROM post" + (last > 0 ? " WHERE id < " + last : "") + " ORDER BY id DESC LIMIT " + size; }

    static String explain(Connection c, String sql) throws Exception {
        try (Statement s = c.createStatement(); ResultSet rs = s.executeQuery("EXPLAIN " + sql)) {
            return rs.next() ? "type=" + rs.getString("type") + "|key=" + rs.getString("key") + "|rows=" + rs.getString("rows") + "|Extra=" + rs.getString("Extra") : "";
        }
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
    // 쿼리를 실행해 돌려받은 행 수, 첫 글과 마지막 글의 id, 실행 앞뒤의 Handler_read_% 차이를 얻는다.
    // FLUSH STATUS는 쓰지 않는다(MySQL 8.x에서는 다른 세션의 값까지 지운다). 대신 쿼리마다 커넥션을 새로 연다.
    static String run(String sql) throws Exception {
        try (Connection c = DriverManager.getConnection(URL, "root", "labtest")) {
            c.setCatalog("lab_paging");
            Map<String, Long> before = handlers(c);
            long n = 0, first = 0, last = 0;
            try (Statement s = c.createStatement(); ResultSet rs = s.executeQuery(sql)) { while (rs.next()) { last = rs.getLong(1); if (n++ == 0) first = last; } }
            Map<String, Long> after = handlers(c);
            StringBuilder b = new StringBuilder("out=" + n + "|firstId=" + first + "|lastId=" + last);
            after.forEach((k, v) -> b.append("|").append(k).append("=").append(v - before.get(k)));
            return b.append("|").append(examined(c, sql)).toString();
        }
    }
    static long field(String r, String name) { for (String p : r.split("\\|")) if (p.startsWith(name + "=")) return Long.parseLong(p.substring(name.length() + 1)); throw new IllegalStateException(name); }

    public static void main(String[] args) throws Exception {
        List<String> out = new ArrayList<>();
        try (Connection c = DriverManager.getConnection(URL, "root", "labtest"); Connection writer = DriverManager.getConnection(URL, "root", "labtest")) {
            exec(c, "create database if not exists lab_paging");
            c.setCatalog("lab_paging"); writer.setCatalog("lab_paging");
            exec(c, "set session cte_max_recursion_depth = 1000001");
            exec(c, "drop table if exists post");
            exec(c, "create table post(id int auto_increment primary key, title varchar(60) not null, body varchar(200) not null, created_at datetime not null) engine=InnoDB");
            exec(c, "insert into post(id, title, body, created_at) with recursive s(i) as (select 1 union all select i + 1 from s where i < " + N + ") "
                    + "select i, concat('title ', i), concat('body of post ', i), timestamp('2026-01-01') + interval i second from s");
            exec(c, "analyze table post");
            out.add("# mysql " + one(c, "select version()") + " | post " + one(c, "select count(*) from post") + "행, max(id)=" + one(c, "select max(id) from post"));
            for (String how : new String[] { "offset", "keyset" })
                for (int page : new int[] { 1, 10, 100, 1000, 10000 })
                    for (int size : new int[] { 10, 20, 50 })
                        for (boolean ins : new boolean[] { false, true }) {
                            long off = (long) (page - 1) * size, last = N - off + 1;
                            String sql = how.equals("offset") ? offsetSql(size, off) : keysetSql(size, page > 1 ? last : 0);
                            String ex = explain(c, sql), r = run(sql), next = "";
                            if (ins) {
                                // 다른 커넥션이 새 글을 등록한다(자동 커밋)
                                exec(writer, "insert into post(title, body, created_at) values ('new post', 'inserted between two page requests', now())");
                                String newId = one(c, "select max(id) from post");
                                // 다음 페이지: OFFSET은 한 페이지만큼 더 간 위치, 키셋은 이 페이지에서 마지막으로 본 글의 id가 기준
                                String sql2 = how.equals("offset") ? offsetSql(size, off + size) : keysetSql(size, field(r, "lastId"));
                                next = " || newId=" + newId + " || next: " + run(sql2);
                                exec(writer, "delete from post where id > " + N);
                                exec(writer, "alter table post auto_increment = " + (N + 1));
                                if (how.equals("offset")) {
                                    exec(writer, "delete from post where id = " + N);
                                    next += " || afterDelete: " + run(sql2);
                                    exec(writer, "insert into post(id, title, body, created_at) values (" + N + ", concat('title ', " + N + "), concat('body of post ', " + N + "), timestamp('2026-01-01') + interval " + N + " second)");
                                }
                            }
                            out.add(how + "|" + page + "|" + size + "|" + ins + " => " + ex + " :: " + r + next + " ## " + sql);
                        }
            out.add("# 끝난 뒤 post " + one(c, "select count(*) from post") + "행, max(id)=" + one(c, "select max(id) from post"));
        }
        Files.write(Path.of(args[0]), out, StandardCharsets.UTF_8);
        out.forEach(System.out::println);
    }
}
