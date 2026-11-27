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

// "버퍼 풀과 페이지" 실습을 실제 MySQL 8.4(InnoDB)에서 확인한다.
// 버퍼 풀이 가득 차 밀려나는 것을 보려면 서버 설정을 바꿔야 하므로 공용 lab-mysql이 아니라 전용 컨테이너(labv-bufferpool-db, mysql:8.4, 127.0.0.1:19540)를 만들어 쓰고 끝나면 지운다.
// 버퍼 풀 크기는 기본값(128MB = 16KB 페이지 8192개)이다.
//
// [가] 실제 페이지 단위(화면의 SQL 그대로). 밀려남이 없는 여섯 조합.
//   행 16개(행 하나가 약 3.5KB라서 16KB 페이지 하나에 4개씩)짜리 item 테이블을 조합마다 하나씩 만들고, 서버를 다시 시작해 버퍼 풀을 비운 다음
//   화면과 같은 순서로 SELECT … WHERE id = n 과 UPDATE를 실행한다. 문장마다 그 테이블의 데이터 파일을 실제로 몇 번 읽고 썼는지
//   (performance_schema.file_summary_by_instance)와 버퍼 풀에 새로 올라온 잎 페이지 수(information_schema.innodb_buffer_page)를 적는다.
//   출력: 조회 순서|수정 여부 => 조회마다 디스크에서 읽었는지(M) 아닌지(H)|수정 문장의 디스크 읽기|커밋 직후 더티 페이지 수|커밋 직후 데이터 파일 쓰기|나중에 쓰였는지|문장별 기록
//
// [나] 묶음 단위(칸 수를 2, 3, 4로 맞춘 실행). 열네 조합 모두.
//   실제 버퍼 풀은 5MB(320페이지)보다 작게 만들 수 없어 "칸이 3개"인 버퍼 풀은 없다. 그래서 크기의 비율을 그대로 키운다.
//   화면의 페이지 하나(A, B, C, D) = 실제 잎 페이지 K개의 묶음(테이블 big_a ~ big_d의 앞쪽 K페이지), 화면의 칸 하나 = 페이지 K개 분량.
//   K는 "(버퍼 풀에 실제로 들어가는 페이지 수 - 150) / (칸 수 + 0.15) - 80"으로 정한다. 그러면 묶음이 칸 수만큼은 다 들어가고 하나 더는 들어가지 못한다.
//   (이 실행에서는 2칸일 때 3660, 3칸일 때 2473, 4칸일 때 1857페이지. 묶음 하나를 읽으면 인덱스의 위쪽 페이지와 미리 읽기 때문에 K보다 수십 페이지가 더 올라온다.)
//   화면의 "n번 행 조회" = 그 행이 든 묶음을 처음부터 끝까지 읽는 SELECT, "1번 행 수정" = big_a의 1번 행 UPDATE와 COMMIT.
//   조합마다 먼저 다른 큰 테이블(filler)을 끝까지 읽어 버퍼 풀에서 big_* 의 페이지를 모두 밀어낸 뒤 시작한다.
//   조회마다: 그 테이블 파일에서 읽은 페이지 수(K의 절반 이상이면 M, 5% 이하면 H), 조회 앞뒤로 묶음마다 버퍼 풀에 남은 페이지 수
//   (75% 이상 있던 묶음이 35% 이하로 줄면 "밀려남"), big_a 파일에 쓴 횟수와 더티 페이지 수를 적는다.
//   고친 페이지가 데이터 파일에 쓰였을 때는 무엇이 썼는지를 InnoDB의 계수기(innodb_metrics)로 가른다: LRU 목록의 끝에서 밀어내려고 쓴 것(buffer_LRU_batch_flush_total_pages)인가, 쉴 때 쓴 것인가.
//   설정 두 가지를 바꾼다(SET GLOBAL): innodb_old_blocks_time=0, innodb_lru_scan_depth=100. (계수기를 켜는 innodb_monitor_enable=all도 준다.)
//     innodb_old_blocks_time(기본 1000ms)은 "읽힌 지 1초가 안 된 페이지는 다시 읽혀도 목록의 앞으로 보내지 않는다"는 보호 장치다. 0으로 두면 읽힐 때마다 앞으로 간다(단순한 LRU에 가까워진다).
//     innodb_lru_scan_depth(기본 1024)는 페이지 클리너가 미리 비워 두는 빈 페이지 수다. 기본값이면 풀의 1/8이 늘 비어 묶음의 경계가 흐려지므로 가장 작은 값 100으로 둔다.
//   출력: scaled|조회 순서|칸 수|수정 여부 => 조회마다 M/H|밀려난 묶음(순서대로)|고친 페이지가 데이터 파일에 쓰인 때|문장별 기록
//
//   고친 페이지(더티 페이지)는 "버퍼 풀에서 나가기 전에 데이터 파일에 쓰였는가"를 본다(쓰이지 않은 채 나갔다면 "다름"). 묶음의 다른 페이지가 밀려난 뒤에도 그 페이지만 남아 있다가
//   나중에 쓰이는 경우도 여기에 든다. 누가 썼는지(LRU 플러시인지 백그라운드 플러시인지)는 실행마다 달라질 수 있어 적어만 둔다.
// [다] 덧붙인 확인: [나]를 innodb_old_blocks_time 기본값(1000)으로 한 번 더 실행해, 단순한 LRU와 어디가 다른지 적는다(default|… 줄. 대조에는 쓰지 않는다).
// 사용: java BufferPoolProbe <출력 파일>
public class BufferPoolProbe {
    static final String C = "labv-bufferpool-db", DB = "lab_bufferpool";
    static final String BASE = "jdbc:mysql://127.0.0.1:19540/", OPT = "?allowPublicKeyRetrieval=true&useSSL=false&connectTimeout=3000";

    static String sh(String... cmd) throws Exception {
        Process p = new ProcessBuilder(cmd).redirectErrorStream(true).start();
        String out = new String(p.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        p.waitFor();
        return out.trim();
    }
    static Connection open(String db) throws Exception { return DriverManager.getConnection(BASE + db + OPT, "root", "labtest"); }
    static Connection waitReady(String db) throws Exception {
        for (int i = 0; i < 240; i++) { try { Connection c = open(db); exec(c, "select 1"); return c; } catch (Exception e) { Thread.sleep(500); } }
        throw new IllegalStateException("MySQL이 뜨지 않음");
    }
    static void exec(Connection c, String sql) throws Exception { try (Statement s = c.createStatement()) { s.execute(sql); } }
    static String one(Connection c, String sql) throws Exception { try (Statement s = c.createStatement(); ResultSet r = s.executeQuery(sql)) { return r.next() && r.getString(1) != null ? r.getString(1) : ""; } }
    static long num(Connection c, String sql) throws Exception { String v = one(c, sql); return v.isEmpty() ? 0 : Long.parseLong(v); }
    static long status(Connection c, String name) throws Exception { try (Statement s = c.createStatement(); ResultSet r = s.executeQuery("show global status like '" + name + "'")) { r.next(); return Long.parseLong(r.getString(2)); } }

    static final String COLS = "(id int primary key, name varchar(20) not null, pad varchar(3500) not null) engine=InnoDB";
    static void load(Connection c, String t, int from, int to) throws Exception { load(c, t, from, to, "concat('item', n)"); }
    static void load(Connection c, String t, int from, int to, String name) throws Exception {
        exec(c, "insert into " + t + " with recursive s(n) as (select " + from + " union all select n + 1 from s where n < " + to + ") select n, " + name + ", repeat('x', 3500) from s");
    }
    // 큰 테이블(big_*)의 이름은 모두 7글자다(1번 행은 item001). 'changed'도 7글자라서 고쳐도 행의 크기가 그대로이고, 더티가 되는 페이지는 그 행이 든 잎 페이지 하나뿐이다.
    // (길이가 달라지면 꽉 찬 페이지가 둘로 갈라져 여러 페이지가 한꺼번에 더티가 된다. 처음 실행에서 그랬다.)
    static final String BIG_NAME = "concat('item', lpad(n, 3, '0'))", FIRST = "item001";
    // 더티 페이지를 누가 디스크에 썼는지 가르는 InnoDB 계수기: LRU 목록의 끝에서 밀어내려고 쓴 수, 쉴 때 쓴 수, 평소에 조금씩 쓴 수, 급하게 한꺼번에 쓴 수
    static final String[] FLUSH = { "buffer_LRU_batch_flush_total_pages", "buffer_flush_background_total_pages", "buffer_flush_adaptive_total_pages", "buffer_flush_sync_total_pages" };
    static long[] flushed(Connection c) throws Exception { long[] v = new long[FLUSH.length]; for (int i = 0; i < v.length; i++) v[i] = num(c, "select count from information_schema.innodb_metrics where name = '" + FLUSH[i] + "'"); return v; }
    static String flushDelta(long[] a, long[] b) { return "LRU 플러시+" + (b[0] - a[0]) + ",쉴 때 플러시+" + (b[1] - a[1]) + ",평소 플러시+" + (b[2] - a[2]) + ",급한 플러시+" + (b[3] - a[3]); }
    static void small(Connection admin, String t) throws Exception {
        exec(admin, "drop table if exists " + t);
        exec(admin, "create table " + t + COLS);
        load(admin, t, 1, 16);
        exec(admin, "alter table " + t + " engine=InnoDB");   // 다시 지어 잎 페이지마다 4행씩 차게 한다
    }
    static String space(Connection admin, String t) throws Exception { return one(admin, "select space from information_schema.innodb_tablespaces where name = '" + DB + "/" + t + "'"); }
    static String root(Connection admin, String t) throws Exception { return one(admin, "select i.page_no from information_schema.innodb_indexes i join information_schema.innodb_tables t on t.table_id = i.table_id where t.name = '" + DB + "/" + t + "' and i.name = 'PRIMARY'"); }
    // 버퍼 풀에 올라와 있는 그 테이블의 잎 페이지(행이 든 페이지) 번호들. 루트 페이지는 뺀다.
    static String leaves(Connection admin, String t) throws Exception { return one(admin, "select group_concat(page_number order by page_number) from information_schema.innodb_buffer_page where space = " + space(admin, t) + " and page_type = 'INDEX' and page_number <> " + root(admin, t) + " and data_size > 1000"); }
    static int count(String list) { return list.isEmpty() ? 0 : list.split(",").length; }
    static long dirty(Connection admin, String t) throws Exception { return num(admin, "select count(*) from information_schema.innodb_buffer_page where space = " + space(admin, t) + " and page_type = 'INDEX' and oldest_modification > 0"); }
    static long[] file(Connection admin, String t) throws Exception { try (Statement s = admin.createStatement(); ResultSet r = s.executeQuery("select count_read, count_write, sum_number_of_bytes_read from performance_schema.file_summary_by_instance where file_name like '%/" + DB + "/" + t + ".ibd'")) { if (!r.next()) return new long[] { 0, 0, 0 }; return new long[] { r.getLong(1), r.getLong(2), r.getLong(3) }; } }
    // 더티 페이지가 저절로 데이터 파일에 쓰이기를 기다린다. 2초에 한 번만 들여다본다(자주 조회하면 서버가 쉬지 않는 것으로 보여 쉴 때 하는 플러시가 미뤄진다).
    static String waitFlush(Connection admin, String t, int maxSec) throws Exception {
        long start = System.nanoTime(); String how = "저절로";
        do { Thread.sleep(2000); } while (dirty(admin, t) > 0 && System.nanoTime() - start < maxSec * 1_000_000_000L);
        if (dirty(admin, t) > 0) { how = maxSec + "초 안에는 쓰이지 않아 FLUSH TABLES로 강제"; exec(admin, "flush tables " + t + " for export"); exec(admin, "unlock tables"); }
        return how + "(" + ((System.nanoTime() - start) / 100_000_000L / 10.0) + "초 안에)";
    }

    static final String[] SEQS = { "same", "spread", "hot" }, U = { "A", "B", "C", "D" };
    static int[] ids(String q) { return q.equals("same") ? new int[] { 1, 2, 1 } : q.equals("spread") ? new int[] { 1, 5, 9, 13, 1 } : new int[] { 1, 5, 1, 9, 13, 1 }; }

    // [가] 실제 페이지 단위. 조합 하나를 실행해 출력 줄을 돌려준다. UPDATE와 COMMIT 직후에 이미 데이터 파일에 쓰여 있었으면 줄 앞에 RACE를 붙인다.
    static String exactOne(Connection admin, Connection user, String q, String u) throws Exception {
        String t = "item_" + q + "_" + u;
        int[] ids = ids(q);
        StringBuilder pat = new StringBuilder(), log = new StringBuilder();
        String updRead = "-", dirtyNow = "-", writesNow = "-", later = "-";
        int before = count(leaves(admin, t)); boolean race = false;
        long gr0 = status(admin, "Innodb_buffer_pool_reads");
        for (int i = 0; i < ids.length; i++) {
            long[] f0 = file(admin, t); int l0 = count(leaves(admin, t)); long g0 = status(admin, "Innodb_buffer_pool_reads");
            String got = one(user, "select name from " + t + " where id = " + ids[i]);
            long[] f1 = file(admin, t); int l1 = count(leaves(admin, t)); long g1 = status(admin, "Innodb_buffer_pool_reads");
            pat.append(l1 > l0 ? "M" : "H");
            log.append("SELECT id=").append(ids[i]).append("(").append(got).append("):파일 읽기+").append(f1[0] - f0[0]).append(",새 잎 페이지+").append(l1 - l0).append(",Innodb_buffer_pool_reads+").append(g1 - g0).append(" ");
            if (i == 0 && u.equals("u")) {
                long[] w0 = file(admin, t);
                user.setAutoCommit(false); exec(user, "update " + t + " set name = 'changed' where id = 1"); user.commit(); user.setAutoCommit(true);
                long[] w1 = file(admin, t); long d = dirty(admin, t);
                updRead = String.valueOf(w1[0] - w0[0]); dirtyNow = String.valueOf(d); writesNow = String.valueOf(w1[1] - w0[1]);
                log.append("UPDATE id=1+COMMIT:파일 읽기+").append(w1[0] - w0[0]).append(",파일 쓰기+").append(w1[1] - w0[1]).append(",더티 페이지=").append(d).append(" ");
                if (w1[1] - w0[1] > 0 || d != 1) race = true;
            }
        }
        if (u.equals("u") && !race) {
            long[] w0 = file(admin, t); String how = waitFlush(admin, t, 60); long[] w1 = file(admin, t);
            later = how + ",파일 쓰기+" + (w1[1] - w0[1]) + ",더티 페이지=" + dirty(admin, t) + ",버퍼 풀 안 잎 페이지=" + count(leaves(admin, t));
        }
        log.append("| 시작할 때 버퍼 풀 안 잎 페이지=").append(before).append(",전체 Innodb_buffer_pool_reads+").append(status(admin, "Innodb_buffer_pool_reads") - gr0);
        return (race ? "RACE " : "") + q + "|" + (u.equals("u")) + " => " + pat + "|" + updRead + "|" + dirtyNow + "|" + writesNow + "|" + later + "|" + log.toString().trim();
    }

    static void exact(List<String> out) throws Exception {
        for (String q : SEQS) for (String u : new String[] { "r", "u" }) {
            String line = null;
            for (int attempt = 1; attempt <= 4; attempt++) {
                try (Connection admin = waitReady(DB); Connection user = open(DB)) {
                    line = exactOne(admin, user, q, u);
                    if (line.startsWith("RACE")) {   // 고친 값을 되돌리고 데이터 파일에 쓴 뒤, 서버를 다시 시작해 버퍼 풀을 비우고 다시 한다
                        out.add("# 다시 함(커밋 직후에 백그라운드 플러시가 먼저 씀): " + line);
                        exec(admin, "update item_" + q + "_" + u + " set name = 'item1' where id = 1"); exec(admin, "flush tables item_" + q + "_" + u + " for export"); exec(admin, "unlock tables");
                    }
                }
                if (!line.startsWith("RACE")) break;
                sh("docker", "restart", C);
            }
            out.add(line); System.out.println(line);
        }
    }

    // 버퍼 풀 안에 있는 페이지 수를 테이블(공간)마다 센다
    static Map<String, String> SPACE = new LinkedHashMap<>();
    static Map<String, Long> resident(Connection admin) throws Exception {
        Map<String, Long> m = new LinkedHashMap<>(); for (String t : SPACE.keySet()) m.put(t, 0L);
        try (Statement s = admin.createStatement(); ResultSet r = s.executeQuery("select space, count(*) from information_schema.innodb_buffer_page where space in (" + String.join(",", SPACE.values()) + ") group by space")) {
            while (r.next()) for (Map.Entry<String, String> e : SPACE.entrySet()) if (e.getValue().equals(r.getString(1))) m.put(e.getKey(), r.getLong(2));
        }
        return m;
    }
    static void scanFiller(Connection user) throws Exception { one(user, "select sum(length(pad)) from filler"); }

    // [나] 묶음 단위. prefix는 출력 줄의 앞머리(scaled 또는 default)
    static long PAGE_A = -1;   // big_a의 1번 행이 든 잎 페이지의 번호(고치면 더티가 되는 페이지)
    static void scaled(Connection admin, Connection user, List<String> out, String prefix, long capacity, boolean withSame, int oldBlocksTime) throws Exception {
        for (String q : SEQS) for (int size : q.equals("same") ? new int[] { 3 } : new int[] { 2, 3, 4 }) for (boolean upd : new boolean[] { false, true }) {
            if (q.equals("same") && !withSame) continue;
            String line = null;
            // UPDATE와 COMMIT 직후에 재 보니 그 사이에 이미 백그라운드 플러시가 데이터 파일에 쓴 실행은 화면의 상황(커밋 뒤에도 더티 페이지로 남음)이 아니므로 다시 한다
            for (int attempt = 1; attempt <= 4; attempt++) {
                line = scaledOne(admin, user, prefix, capacity, q, size, upd, oldBlocksTime) + (upd ? " [시도 " + attempt + "번째]" : "");
                if (!line.contains("RACE")) break;
                out.add("# 다시 함(커밋 직후에 백그라운드 플러시가 먼저 씀): " + line);
            }
            out.add(line); System.out.println(line);
        }
    }

    static String scaledOne(Connection admin, Connection user, String prefix, long capacity, String q, int size, boolean upd, int oldBlocksTime) throws Exception {
        // 묶음 하나를 읽으면 잎 페이지 K개 말고도 인덱스의 위쪽 페이지와 미리 읽기로 수십 페이지가 더 올라오므로 80을 뺀다
        long K = (long) Math.floor((capacity - 150) / (size + 0.15)) - 80, m = 4 * K;
        // 처음 상태로: 1번 행의 이름을 되돌리고 데이터 파일에 써 둔 뒤, filler를 끝까지 읽어 big_* 의 페이지를 버퍼 풀에서 밀어낸다
        if (!one(admin, "select name from big_a where id = 1").equals(FIRST)) exec(admin, "update big_a set name = '" + FIRST + "' where id = 1");
        exec(admin, "flush tables big_a for export"); exec(admin, "unlock tables");
        exec(admin, "set global innodb_old_blocks_time = 0");   // 밀어낼 때는 늘 0으로 둔다(기본값이면 한 번 훑는 것으로는 목록 앞쪽의 페이지가 밀려나지 않는다)
        scanFiller(user); Thread.sleep(1200);
        exec(admin, "set global innodb_old_blocks_time = " + oldBlocksTime);
        Map<String, Long> res = resident(admin);
        long startMax = 0; for (String x : U) startMax = Math.max(startMax, res.get("big_" + x.toLowerCase()));
        int[] ids = ids(q);
        StringBuilder pat = new StringBuilder(), log = new StringBuilder(); List<String> evicted = new ArrayList<>();
        String when = upd ? "?" : "고치지 않음", lastA = "", writtenBy = "";
        long wBase = 0; boolean aWentOut = false, goneUnwritten = false, race = false; int goneAt = -1;
        String pageHere = "select count(*) from information_schema.innodb_buffer_page where space = " + SPACE.get("big_a") + " and page_number = " + PAGE_A;
        for (int i = 0; i < ids.length; i++) {
            String x = U[(ids[i] - 1) / 4], t = "big_" + x.toLowerCase();
            long[] f0 = file(admin, t); Map<String, Long> r0 = resident(admin); long[] fl0 = upd ? flushed(admin) : null;
            String got;
            try (Statement st = user.createStatement(); ResultSet rs = st.executeQuery("select count(*), max(case when id = 1 then name end) from " + t + " where id <= " + m)) { rs.next(); got = rs.getString(1) + "행," + rs.getString(2); }
            long[] f1 = file(admin, t); long pages = (f1[2] - f0[2]) / 16384;
            Map<String, Long> r1 = resident(admin);
            String mh = pages >= K / 2 ? "M" : pages <= K / 20 ? "H" : "?";
            pat.append(mh);
            StringBuilder ev = new StringBuilder(); boolean aOut = false;
            for (String y : U) { if (y.equals(x)) continue; long b = r0.get("big_" + y.toLowerCase()), a = r1.get("big_" + y.toLowerCase()); if (b >= K * 3 / 4 && a <= K * 35 / 100) { evicted.add(y); ev.append(y); if (y.equals("A")) aOut = true; } else if (b >= K * 3 / 4 && a < K * 3 / 4) ev.append("(").append(y).append(" 일부만:").append(a).append(")"); }
            if (x.equals("A")) lastA = got;
            log.append(x).append(":").append(mh).append("(읽은 페이지 ").append(pages).append(",").append(got).append(",뒤에 남은 페이지 A=").append(r1.get("big_a")).append(" B=").append(r1.get("big_b")).append(" C=").append(r1.get("big_c")).append(" D=").append(r1.get("big_d")).append(ev.length() > 0 ? ",밀려남 " + ev : "").append(")");
            // 고친 뒤: 고친 페이지가 데이터 파일에 쓰였는지, 버퍼 풀에 남아 있는지를 조회마다 적는다. 중간에 기다리지 않는다(기다리면 서버가 쉬는 것으로 보여 백그라운드 플러시가 끼어든다).
            if (upd && i > 0) {
                long wCum = file(admin, "big_a")[1] - wBase, still = num(admin, pageHere);
                if (aOut) aWentOut = true;
                if (wCum >= 1 && writtenBy.isEmpty()) {
                    long[] fl1 = flushed(admin);
                    writtenBy = fl1[0] - fl0[0] >= 1 && fl1[1] == fl0[1] && fl1[2] == fl0[2] && fl1[3] == fl0[3] ? "LRU 플러시" : fl1[0] == fl0[0] ? "백그라운드 플러시" : "가릴 수 없음";
                    log.append("[고친 페이지 ").append(PAGE_A).append("번이 이 조회 동안 데이터 파일에 쓰임(").append(writtenBy).append("): 파일 쓰기+").append(wCum).append(",").append(flushDelta(fl0, fl1)).append(",쓰인 뒤 버퍼 풀에 남았는가=").append(still).append("]");
                }
                if (still == 0 && wCum == 0) goneUnwritten = true;   // 쓰이지 않은 채 버퍼 풀에서 사라졌다면 있어서는 안 되는 일이다
                if (still == 0 && goneAt < 0) { goneAt = i; log.append("[고친 페이지가 버퍼 풀에서 나감: 그때까지 파일 쓰기 ").append(wCum).append("번]"); }
            }
            log.append(" ");
            if (i == 0 && upd) {
                long[] w0 = file(admin, "big_a");
                user.setAutoCommit(false); exec(user, "update big_a set name = 'changed' where id = 1"); user.commit(); user.setAutoCommit(true);
                long[] w1 = file(admin, "big_a"); long d = dirty(admin, "big_a");
                wBase = w0[1];   // 고치기 직전의 값. 그 뒤의 쓰기는 모두 고친 페이지를 쓴 것이다
                log.append("UPDATE+COMMIT(파일 읽기+").append((w1[2] - w0[2]) / 16384).append(",파일 쓰기+").append(w1[1] - w0[1]).append(",더티 페이지=").append(d).append(") ");
                if (w1[1] - w0[1] > 0 || d != 1) { race = true; break; }
            }
        }
        if (race) return "RACE " + prefix + "|" + q + "|" + size + "|" + upd + " => " + log.toString().trim();
        if (upd) {
            if (file(admin, "big_a")[1] - wBase == 0) {   // 아직 쓰이지 않았다: 나중에 쓰이는지 기다린다
                long[] fl0 = flushed(admin);
                long w0 = file(admin, "big_a")[1]; String how = waitFlush(admin, "big_a", 60); long w1 = file(admin, "big_a")[1]; long[] fl1 = flushed(admin);
                long still = num(admin, pageHere);
                writtenBy = (fl1[0] == fl0[0] ? "백그라운드 플러시" : fl1[1] == fl0[1] && fl1[2] == fl0[2] && fl1[3] == fl0[3] ? "LRU 플러시" : "가릴 수 없음") + ", 조회가 끝난 뒤";
                log.append("[끝난 뒤 ").append(how).append(",파일 쓰기+").append(w1 - w0).append(",").append(flushDelta(fl0, fl1)).append(",그 페이지가 버퍼 풀에 남았는가=").append(still).append("]");
            }
            long wAll = file(admin, "big_a")[1] - wBase;
            when = goneUnwritten || wAll == 0 ? "다름(쓰이지 않음)" : aWentOut ? "밀려나기 전에" : goneAt < 0 ? "커밋 뒤 나중에 (백그라운드)" : "다름(밀려나지 않았는데 페이지가 나감)";
            log.append("[쓴 것: ").append(writtenBy).append("]");
        }
        return prefix + "|" + q + "|" + size + "|" + upd + " => " + pat + "|" + (evicted.isEmpty() ? "-" : String.join(",", evicted)) + "|" + when + "|K=" + K + ",시작할 때 버퍼 풀에 남은 big_* 페이지(가장 많은 묶음)=" + startMax + (upd ? ",마지막에 읽은 A의 1번 행=" + lastA : "") + " " + log.toString().trim();
    }

    // big_a의 1번 행이 든 잎 페이지의 번호를 알아낸다: 그 행을 고친 직후 더티가 된 페이지를 본다(백그라운드 플러시가 먼저 써 버렸으면 다시 한다)
    static long findPageA(Connection admin) throws Exception {
        for (int i = 0; i < 20; i++) {
            exec(admin, "update big_a set name = '" + (i % 2 == 0 ? "changed" : FIRST) + "' where id = 1");
            String p = one(admin, "select page_number from information_schema.innodb_buffer_page where space = " + SPACE.get("big_a") + " and page_type = 'INDEX' and oldest_modification > 0");
            if (!p.isEmpty()) return Long.parseLong(p);
        }
        throw new IllegalStateException("big_a의 1번 행이 든 페이지를 찾지 못함");
    }

    public static void main(String[] args) throws Exception {
        List<String> out = new ArrayList<>();
        sh("docker", "rm", "-f", "-v", C);
        String id = sh("docker", "run", "-d", "--name", C, "-p", "127.0.0.1:19540:3306", "-e", "MYSQL_ROOT_PASSWORD=labtest", "mysql:8.4", "--innodb-buffer-pool-load-at-startup=OFF", "--innodb-buffer-pool-dump-at-shutdown=OFF");
        if (!sh("docker", "inspect", "-f", "{{.State.Running}}", C).equals("true")) throw new IllegalStateException("컨테이너를 만들지 못함: " + id);
        try {
            List<String> tables = new ArrayList<>();
            try (Connection r = waitReady("")) { exec(r, "create database if not exists " + DB); }
            try (Connection admin = open(DB)) {
                exec(admin, "set session cte_max_recursion_depth = 1000000"); exec(admin, "set session sql_log_bin = 0");   // 시험 데이터를 넣는 동안만 바이너리 로그를 쓰지 않는다
                for (String q : SEQS) for (String u : new String[] { "r", "u" }) { String t = "item_" + q + "_" + u; small(admin, t); tables.add(t); }
                for (String x : U) { String t = "big_" + x.toLowerCase(); exec(admin, "create table " + t + COLS); load(admin, t, 1, 15600, BIG_NAME); tables.add(t); }
                exec(admin, "create table filler (id int primary key, pad varchar(3500) not null) engine=InnoDB");
                for (int k = 0; k < 4; k++) exec(admin, "insert into filler with recursive s(n) as (select " + (k * 10240 + 1) + " union all select n + 1 from s where n < " + ((k + 1) * 10240) + ") select n, repeat('y', 3500) from s");
                for (String t : tables) exec(admin, "analyze table " + t);
                exec(admin, "analyze table filler");
                exec(admin, "flush tables " + String.join(", ", tables) + ", filler for export"); exec(admin, "unlock tables");   // 만든 내용을 디스크에 써 둔다
            }
            sh("docker", "restart", C);   // 버퍼 풀을 비운다(시작할 때 예전 내용을 다시 올리지 않게 해 두었다)
            try (Connection admin = waitReady(DB); Connection user = open(DB)) {
                long total = status(admin, "Innodb_buffer_pool_pages_total");
                out.add("# mysql " + one(admin, "select version()") + " (mysql:8.4 이미지, 전용 컨테이너 " + C + ") | innodb_page_size=" + one(admin, "select @@innodb_page_size") + " | innodb_buffer_pool_size=" + one(admin, "select @@innodb_buffer_pool_size") + " | Innodb_buffer_pool_pages_total=" + total + " | 페이지 수 x 페이지 크기=" + (total * Long.parseLong(one(admin, "select @@innodb_page_size"))));
                // [가]
                StringBuilder lay = new StringBuilder();
                for (String t : tables) if (t.startsWith("item_")) {
                    one(admin, "select count(*) from " + t + " where pad is not null");   // 잎 페이지마다 든 행 수를 보려고 한 번 올린다
                    lay.append(t).append("=").append(one(admin, "select group_concat(number_records order by page_number) from information_schema.innodb_buffer_page where space = " + space(admin, t) + " and page_type = 'INDEX' and page_number <> " + root(admin, t) + " and data_size > 1000")).append(" ");
                }
                out.add("# 잎 페이지마다 든 행 수: " + lay.toString().trim());
                StringBuilder big = new StringBuilder();
                for (String x : U) { String t = "big_" + x.toLowerCase(); big.append(t).append("=").append(one(admin, "select concat(n_rows, '행/잎 페이지 ', (select stat_value from mysql.innodb_index_stats where database_name = '" + DB + "' and table_name = '" + t + "' and stat_name = 'n_leaf_pages')) from mysql.innodb_table_stats where database_name = '" + DB + "' and table_name = '" + t + "'")).append(" "); }
                out.add("# 큰 테이블(통계의 어림값): " + big.toString().trim() + " | 실제 행 수 " + one(admin, "select count(*) from big_a where id > 0") + ", filler " + one(admin, "select count(*) from filler where id > 0") + "행");
            }
            sh("docker", "restart", C);
            exact(out);
            try (Connection admin = waitReady(DB); Connection user = open(DB)) {
                // [나]
                for (String x : U) SPACE.put("big_" + x.toLowerCase(), space(admin, "big_" + x.toLowerCase()));
                SPACE.put("filler", space(admin, "filler"));
                exec(admin, "set global innodb_old_blocks_time = 0"); exec(admin, "set global innodb_lru_scan_depth = 100"); exec(admin, "set global innodb_monitor_enable = 'all'");
                scanFiller(user); scanFiller(user); Thread.sleep(1500);
                long cap = resident(admin).get("filler");
                // 묶음 하나에 든 행이 정말 4행씩인지: 앞쪽 400행을 읽으면 100페이지 안팎이 올라와야 한다
                one(user, "select count(*) from big_a where id <= 400"); long first = resident(admin).get("big_a");
                out.add("# 묶음 단위: filler를 끝까지 읽은 뒤 버퍼 풀에 남은 filler 페이지=" + cap + " (전체 " + status(admin, "Innodb_buffer_pool_pages_total") + ", 빈 페이지 " + status(admin, "Innodb_buffer_pool_pages_free") + ") | big_a의 앞 400행을 읽으면 올라오는 페이지=" + first
                    + " | innodb_old_blocks_time=" + one(admin, "select @@innodb_old_blocks_time") + ", innodb_old_blocks_pct=" + one(admin, "select @@innodb_old_blocks_pct") + ", innodb_lru_scan_depth=" + one(admin, "select @@innodb_lru_scan_depth"));
                PAGE_A = findPageA(admin);
                out.add("# big_a의 1번 행이 든 잎 페이지=" + PAGE_A + "번 (고치면 이 페이지 하나가 더티가 된다)");
                scaled(admin, user, out, "scaled", cap, true, 0);
                // [다]
                out.add("# 덧붙인 확인: innodb_old_blocks_time=1000(기본값)으로 같은 순서를 실행");
                scaled(admin, user, out, "default", cap, false, 1000);
            }
        } finally {
            sh("docker", "rm", "-f", "-v", C);
        }
        Files.write(Path.of(args[0]), out, StandardCharsets.UTF_8);
    }
}
