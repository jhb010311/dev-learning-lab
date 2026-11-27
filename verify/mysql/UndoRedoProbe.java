import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.Statement;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

// "Undo와 Redo 로그" 실습의 네 조합을 실제 MySQL 8.4(InnoDB)에서 실행한다.
// 서버를 강제로 꺼야 하므로 공용 lab-mysql이 아니라 전용 컨테이너(labv-undoredo-db, mysql:8.4, 127.0.0.1:19510)를 만들어 쓰고 끝나면 지운다.
// 서버 설정은 기본값 그대로다(innodb_flush_log_at_trx_commit=1, 바이너리 로그 켜짐). 오류 로그를 자세히 남기고(--log-error-verbosity=3)
// InnoDB의 계수기를 켠 것(--innodb-monitor-enable=all)만 다르다.
//  - "서버가 꺼짐"은 mysqld 프로세스를 SIGKILL로 죽이는 것이다. 컨테이너 안에서 미리 기다리던 셸이, SQL이 만든 신호 파일을 보는 즉시 죽인다
//    (docker kill은 수백 ms가 걸려 그 사이에 더티 페이지가 데이터 파일에 쓰일 수 있다). 전원을 끊은 것은 아니다.
//  - 데이터 파일에 지금 무엇이 써 있는지는 account.ibd를 컨테이너 밖으로 복사해 1번 행의 balance 칸(4바이트)을 직접 읽어 확인한다.
//  - 복구가 Redo 로그와 Undo 로그 가운데 무엇을 썼는지는 재시작한 서버의 오류 로그로 확인한다
//    ("Applying a batch of N redo log records", "Rolling back trx with id X, N rows to undo").
//  - Redo 로그가 어디까지 만들어졌고(log_lsn_current) 어디까지 디스크에 확실히 쓰였는지(log_lsn_last_flush)는 information_schema.innodb_metrics로 본다.
// 출력 한 줄: 일어나는 일 => 이름=값|이름=값|...
// 사용: java UndoRedoProbe <출력 파일> <임시 폴더>
public class UndoRedoProbe {
    static final String C = "labv-undoredo-db", URL = "jdbc:mysql://127.0.0.1:19510/", OPT = "?allowPublicKeyRetrieval=true&useSSL=false&connectTimeout=3000";
    static Path tmp;

    static String sh(String... cmd) throws Exception {
        Process p = new ProcessBuilder(cmd).redirectErrorStream(true).start();
        String out = new String(p.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        p.waitFor();
        return out;
    }
    static Connection open(String db) throws Exception { return DriverManager.getConnection(URL + db + OPT, "root", "labtest"); }
    static Connection waitReady() throws Exception {
        for (int i = 0; i < 240; i++) {
            try { Connection c = open(""); try (Statement s = c.createStatement()) { s.execute("select 1"); } return c; } catch (Exception e) { Thread.sleep(500); }
        }
        throw new IllegalStateException("MySQL이 뜨지 않음");
    }
    static void exec(Connection c, String sql) throws Exception { try (Statement s = c.createStatement()) { s.execute(sql); } }
    static String one(Connection c, String sql) throws Exception { try (Statement s = c.createStatement(); ResultSet r = s.executeQuery(sql)) { return r.next() && r.getString(1) != null ? r.getString(1) : ""; } }
    static long status(Connection c, String name) throws Exception { try (Statement s = c.createStatement(); ResultSet r = s.executeQuery("show global status like '" + name + "'")) { r.next(); return Long.parseLong(r.getString(2)); } }
    static long metric(Connection c, String name) throws Exception { return Long.parseLong(one(c, "select count from information_schema.innodb_metrics where name = '" + name + "'")); }
    static long fileWrites(Connection c) throws Exception { String v = one(c, "select count_write from performance_schema.file_summary_by_instance where file_name like '%/lab_undoredo/account.ibd'"); return v.isEmpty() ? 0 : Long.parseLong(v); }
    static long dirty(Connection c) throws Exception { return Long.parseLong(one(c, "select count(*) from information_schema.innodb_buffer_page where space = (select space from information_schema.innodb_tablespaces where name = 'lab_undoredo/account') and oldest_modification > 0")); }
    static int undoEntries(Connection c) throws Exception {
        try (Statement s = c.createStatement(); ResultSet r = s.executeQuery("show engine innodb status")) {
            r.next(); Matcher m = Pattern.compile("undo log entries (\\d+)").matcher(r.getString(3)); return m.find() ? Integer.parseInt(m.group(1)) : 0;
        }
    }
    static boolean running() throws Exception { return sh("docker", "inspect", "-f", "{{.State.Running}}", C).trim().equals("true"); }

    // 데이터 파일(account.ibd)을 복사해 1번 행의 balance를 읽는다. 레코드는 id(4바이트) + 트랜잭션 번호(6) + 롤백 포인터(7) + balance(4) 순서다.
    static String fileBalance() throws Exception {
        Path f = tmp.resolve("account.ibd"); Files.deleteIfExists(f);
        sh("docker", "cp", C + ":/var/lib/mysql/lab_undoredo/account.ibd", f.toString());
        byte[] b = Files.readAllBytes(f); List<String> found = new ArrayList<>();
        for (int i = 0; i + 21 <= b.length; i++) {
            if ((b[i] & 0xff) == 0x80 && b[i + 1] == 0 && b[i + 2] == 0 && b[i + 3] == 1 && (b[i + 17] & 0xff) == 0x80 && b[i + 18] == 0) {
                int v = ((b[i + 19] & 0xff) << 8) | (b[i + 20] & 0xff);
                if (v == 1000 || v == 500) found.add(String.valueOf(v));
            }
        }
        Files.deleteIfExists(f);
        return found.size() == 1 ? found.get(0) : "?" + found;
    }

    static String setup(Connection admin) throws Exception {
        exec(admin, "drop table if exists account");
        exec(admin, "create table account (id int primary key, balance int not null) engine=InnoDB");
        exec(admin, "insert into account values (1, 1000)");
        exec(admin, "flush tables account for export"); exec(admin, "unlock tables");   // 처음 상태를 데이터 파일에 써 둔다
        for (int i = 0; i < 40 && dirty(admin) > 0; i++) Thread.sleep(250);
        return fileBalance();
    }

    // 컨테이너 안에서 신호 파일을 기다리다가 mysqld를 SIGKILL로 죽이는 셸을 미리 띄워 둔다. (Windows에서 인자가 깨지지 않게 큰따옴표를 쓰지 않는다)
    static void armKiller(String tag) throws Exception {
        sh("docker", "exec", "-d", C, "bash", "-c", "until [ -e /var/lib/mysql-files/" + tag + " ]; do sleep 0.002; done; for p in /proc/[0-9]*; do c=$(cat $p/comm 2>/dev/null); if [ x$c = xmysqld ]; then kill -9 ${p#/proc/}; fi; done");
        Thread.sleep(700);
    }
    // 신호 파일을 만들고(SELECT ... INTO OUTFILE) 서버가 죽을 때까지 기다린다. 신호를 보낸 뒤 연결이 끊기기까지 걸린 ms를 돌려준다.
    static long pullTrigger(Connection other, String tag) throws Exception {
        long t0 = System.nanoTime();
        exec(other, "select 1 into outfile '/var/lib/mysql-files/" + tag + "'");
        try { exec(other, "select sleep(20)"); } catch (Exception e) { /* 서버가 죽어 연결이 끊김 */ }
        long ms = (System.nanoTime() - t0) / 1_000_000;
        for (int i = 0; i < 100 && running(); i++) Thread.sleep(100);
        if (running()) throw new IllegalStateException("서버가 죽지 않음");
        return ms;
    }

    // 죽은 컨테이너를 다시 켜고, 재시작한 서버의 오류 로그에서 복구가 한 일을 읽는다.
    static void restartAndReadLog(StringBuilder kv) throws Exception {
        Instant since = Instant.now().minusSeconds(1);
        sh("docker", "start", C);
        Connection c = waitReady(); c.close();
        Thread.sleep(1500);   // 되돌리기는 서버가 뜬 뒤 백그라운드에서 끝난다
        String log = sh("docker", "logs", "--since", since.toString(), C);
        boolean crash = log.contains("Starting crash recovery");
        Matcher m = Pattern.compile("Starting to parse redo log at lsn = (\\d+), whereas checkpoint_lsn = (\\d+)").matcher(log);
        String parse = m.find() ? m.group(1) + "/" + m.group(2) : "-";
        long applied = 0; int firstApply = -1; m = Pattern.compile("Applying a batch of (\\d+) redo log records").matcher(log);
        while (m.find()) { applied += Long.parseLong(m.group(1)); if (firstApply < 0) firstApply = m.start(); }
        m = Pattern.compile("(\\d+) transaction\\(s\\) which must be rolled back or cleaned up in total (\\d+) row operations to undo").matcher(log);
        String must = m.find() ? m.group(1) + "/" + m.group(2) : "0/0";
        int rolled = 0, rows = 0, firstRoll = -1; m = Pattern.compile("Rolling back trx with id \\d+, (\\d+) rows to undo").matcher(log);
        while (m.find()) { rolled++; rows += Integer.parseInt(m.group(1)); if (firstRoll < 0) firstRoll = m.start(); }
        boolean done = log.contains("Rollback of non-prepared transactions completed");
        m = Pattern.compile("Crash recovery finished in InnoDB engine\\. ([^\\r\\n]*)").matcher(log);   // 바이너리 로그와 맞추는 단계(XA 복구)가 한 일
        String xa = m.find() ? m.group(1).trim() : "-";
        kv.append("|crashRecovery=").append(crash).append("|redoParseFrom/checkpoint=").append(parse).append("|redoRecordsApplied=").append(applied)
          .append("|trxToRollBack/rows=").append(must).append("|rolledBackTrx=").append(rolled).append("|rowsUndone=").append(rows)
          .append("|redoBeforeUndo=").append(firstApply >= 0 && (firstRoll < 0 || firstApply < firstRoll)).append("|rollbackCompleted=").append(done).append("|binlogStage=").append(xa);
    }

    static String run(String what, int n) throws Exception {
        StringBuilder kv = new StringBuilder();
        Connection admin = open("lab_undoredo"), user = open("lab_undoredo"), other = open("lab_undoredo");
        String file0 = setup(admin);
        String mem0 = one(user, "select balance from account where id = 1");
        boolean crash = what.startsWith("crash"), late = what.equals("extraLate");
        String tag = "kill_" + what + "_" + n + "_" + System.nanoTime();
        if (crash || late) armKiller(tag);
        long w0 = fileWrites(admin), lsn0 = metric(admin, "log_lsn_current"), rb0 = metric(admin, "trx_rollbacks");
        user.setAutoCommit(false);
        exec(user, "UPDATE account SET balance = 500 WHERE id = 1");
        long lsnU = metric(admin, "log_lsn_current"), flU = metric(admin, "log_lsn_last_flush");
        String own = one(user, "select balance from account where id = 1"), oth = one(other, "select balance from account where id = 1");
        int undo = undoEntries(admin);
        long wU = fileWrites(admin) - w0;
        kv.append("file0=").append(file0).append("|mem0=").append(mem0).append("|undoEntries=").append(undo).append("|ownRead=").append(own).append("|otherRead=").append(oth)
          .append("|redoBytesByUpdate=").append(lsnU - lsn0).append("|redoNotYetOnDiskRightAfterUpdate=").append(Math.max(0, lsnU - flU)).append("|dataFileWritesAtUpdate=").append(wU);
        String fin;
        if (what.equals("rollback")) {
            user.rollback();
            fin = one(user, "select balance from account where id = 1");
            kv.append("|committed=false|undoEntriesAfter=").append(undoEntries(admin)).append("|trx_rollbacks+").append(metric(admin, "trx_rollbacks") - rb0)
              .append("|dataFileWritesAtRollback=").append(fileWrites(admin) - w0).append("|otherReadAfter=").append(one(other, "select balance from account where id = 1"));
        } else if (what.equals("crashBefore") || late) {
            String fileLive = "-";
            if (late) {   // 덧붙인 확인: 커밋하지 않은 채로 기다린다. Redo 로그가 커밋 없이도 디스크에 쓰이는지, 더티 페이지가 데이터 파일에 쓰이는지 본 다음에 죽인다
                long t = System.nanoTime(); while (metric(admin, "log_lsn_last_flush") < lsnU && System.nanoTime() - t < 10_000_000_000L) Thread.sleep(2);
                kv.append("|uncommittedRedoOnDiskWithinMs=").append((System.nanoTime() - t) / 1_000_000).append("|uncommittedRedoOnDisk=").append(metric(admin, "log_lsn_last_flush") >= lsnU);
                while (dirty(admin) > 0 && System.nanoTime() - t < 60_000_000_000L) Thread.sleep(100);
                kv.append("|waitedSec=").append((System.nanoTime() - t) / 100_000_000L / 10.0).append("|dirtyBeforeKill=").append(dirty(admin)).append("|dataFileWritesBeforeKill=").append(fileWrites(admin) - w0);
                fileLive = fileBalance();
            }
            long ms = pullTrigger(other, tag);
            kv.append("|committed=false|killMs=").append(ms).append("|fileWhileUncommitted=").append(fileLive).append("|fileAtKill=").append(fileBalance());
            restartAndReadLog(kv);
            try (Connection c2 = open("lab_undoredo")) { fin = one(c2, "select balance from account where id = 1"); }
        } else {
            long fs0 = status(admin, "Innodb_os_log_fsyncs"), lw0 = status(admin, "Innodb_os_log_written");
            user.commit();
            if (what.equals("crashAfter")) {
                long ms = pullTrigger(other, tag);   // 커밋 응답을 받은 바로 다음 문장으로 죽인다(사이에 다른 조회를 넣지 않는다)
                kv.append("|committed=true|killMs=").append(ms).append("|fileAtKill=").append(fileBalance());
                restartAndReadLog(kv);
                try (Connection c2 = open("lab_undoredo")) {
                    fin = one(c2, "select balance from account where id = 1");
                    String fileNow = fileBalance(); long t = System.nanoTime();
                    while (dirty(c2) > 0 && System.nanoTime() - t < 60_000_000_000L) Thread.sleep(200);
                    kv.append("|fileRightAfterRestart=").append(fileNow).append("|fileLater=").append(fileBalance());
                }
            } else {
                long lsnC = metric(admin, "log_lsn_current"), flC = metric(admin, "log_lsn_last_flush");
                long fsync = status(admin, "Innodb_os_log_fsyncs") - fs0, lw = status(admin, "Innodb_os_log_written") - lw0, wC = fileWrites(admin) - w0, dC = dirty(admin);
                String othC = one(other, "select balance from account where id = 1");
                long t = System.nanoTime(); String how = "저절로";
                // 2초에 한 번만 들여다본다. 자주 조회하면 서버가 쉬지 않는 것으로 보여, 쉴 때 하는 플러시가 미뤄진다
                do { Thread.sleep(2000); } while (dirty(admin) > 0 && System.nanoTime() - t < 120_000_000_000L);
                double sec = (System.nanoTime() - t) / 100_000_000L / 10.0;
                if (dirty(admin) > 0) { how = "120초 안에 쓰이지 않아 FLUSH TABLES로 강제"; exec(admin, "flush tables account for export"); exec(admin, "unlock tables"); }
                long ck = 0; for (int i = 0; i < 150 && (ck = metric(admin, "log_lsn_last_checkpoint")) < lsnC; i++) Thread.sleep(200);
                fin = one(user, "select balance from account where id = 1");
                kv.append("|committed=true|redoNotYetOnDiskRightAfterCommit=").append(Math.max(0, lsnC - flC)).append("|redoFsyncsAtCommit=").append(fsync).append("|redoBytesWrittenAtCommit=").append(lw)
                  .append("|dataFileWritesAtCommit=").append(wC).append("|dirtyPagesAtCommit=").append(dC).append("|otherReadAfterCommit=").append(othC)
                  .append("|flushedLater=").append(how).append("(").append(sec).append("초 안에)|dataFileWritesLater=").append(fileWrites(admin) - w0).append("|fileLater=").append(fileBalance())
                  .append("|checkpointPassedCommit=").append(ck >= lsnC);
            }
        }
        for (Connection c : new Connection[] { admin, user, other }) try { c.close(); } catch (Exception e) { }
        return what + " => fin=" + fin + "|" + kv;
    }

    public static void main(String[] args) throws Exception {
        tmp = Path.of(args[1]); Files.createDirectories(tmp);
        List<String> out = new ArrayList<>();
        sh("docker", "rm", "-f", "-v", C);
        // --init: 컨테이너의 1번 프로세스를 docker-init으로 두어, 안에서 mysqld(자식 프로세스)를 SIGKILL로 죽일 수 있게 한다
        String id = sh("docker", "run", "-d", "--init", "--name", C, "-p", "127.0.0.1:19510:3306", "-e", "MYSQL_ROOT_PASSWORD=labtest", "mysql:8.4", "--log-error-verbosity=3", "--innodb-monitor-enable=all");
        if (!running()) throw new IllegalStateException("컨테이너를 만들지 못함: " + id);
        try {
            try (Connection c = waitReady()) {
                exec(c, "create database if not exists lab_undoredo");
                out.add("# mysql " + one(c, "select version()") + " (mysql:8.4 이미지, 전용 컨테이너 " + C + ") | innodb_flush_log_at_trx_commit=" + one(c, "select @@innodb_flush_log_at_trx_commit") + " | log_bin=" + one(c, "select @@log_bin") + " | sync_binlog=" + one(c, "select @@sync_binlog")
                    + " | innodb_flush_method=" + one(c, "select @@innodb_flush_method") + " | innodb_doublewrite=" + one(c, "select @@innodb_doublewrite") + " | transaction_isolation=" + one(c, "select @@transaction_isolation") + " | 서버 끄기 = mysqld에 SIGKILL");
            }
            int n = 0;
            for (String what : new String[] { "commit", "rollback", "crashAfter", "crashBefore", "extraLate" }) {
                String line = null;
                // 커밋 직후(또는 UPDATE 직후)에 죽였는데도 그 사이에 더티 페이지가 데이터 파일에 쓰였다면 화면의 상황이 아니므로 다시 한다(몇 번째에 됐는지 적는다)
                for (int attempt = 1; attempt <= 5; attempt++) {
                    line = run(what, ++n) + "|attempt=" + attempt;
                    if (!what.startsWith("crash") || line.contains("|fileAtKill=1000|")) break;
                    out.add("# 다시 함: " + line);
                }
                out.add(line); System.out.println(line);
            }
        } finally {
            sh("docker", "rm", "-f", "-v", C);
        }
        Files.write(Path.of(args[0]), out, StandardCharsets.UTF_8);
    }
}
