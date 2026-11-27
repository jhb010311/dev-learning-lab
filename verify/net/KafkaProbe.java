import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.io.PrintWriter;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Properties;
import java.util.TreeMap;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.function.Consumer;
import org.apache.kafka.clients.admin.Admin;
import org.apache.kafka.clients.admin.ConsumerGroupDescription;
import org.apache.kafka.clients.admin.MemberDescription;
import org.apache.kafka.clients.admin.NewPartitions;
import org.apache.kafka.clients.admin.NewTopic;
import org.apache.kafka.clients.admin.OffsetSpec;
import org.apache.kafka.clients.consumer.ConsumerRebalanceListener;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.apache.kafka.clients.consumer.ConsumerRecords;
import org.apache.kafka.clients.consumer.KafkaConsumer;
import org.apache.kafka.clients.consumer.OffsetAndMetadata;
import org.apache.kafka.clients.producer.KafkaProducer;
import org.apache.kafka.clients.producer.ProducerRecord;
import org.apache.kafka.common.TopicPartition;

// "Kafka 파티션과 컨슈머" 실습(kafka)의 모든 조합(파티션 1·3·6 × 컨슈머 1·2·6 × 유입 30·120·300 × 처리 10·50·100 × 커밋 시점 2 × 장애 2 = 324)을
// 실제 Kafka(Docker 컨테이너 labv-kafka-broker, 이미지 apache/kafka:4.1.1, 127.0.0.1:19250)와 kafka-clients로 실행한다.
//
// 시간은 건수로 옮긴다. "초당 r건이 10초 동안 들어온다"는 토픽에 r×10건을 넣는 것으로(파티션마다 같은 수, 파티션 번호를 직접 지정),
// "컨슈머 하나가 초당 k건을 10초 동안 처리한다"는 컨슈머마다 k×10건까지만 처리하게 하는 것으로 한다. 그래야 실행할 때마다 같은 수가 나온다.
// 컨슈머의 반복문은 화면의 코드와 같은 모양이다: poll → (처리 전 커밋이면 commitSync) → 레코드마다 handle → (처리 후 커밋이면 commitSync).
// 한 번의 poll은 5건을 돌려준다(max.poll.records=5, 프로듀서도 파티션마다 5건씩 묶어 보낸다). 정해진 건수를 다 처리한 컨슈머는 반복문의 맨 앞에서 멈춰,
// 맡은 파티션을 pause한 채 poll만 부르며 그룹에 남아 있는다(하트비트와 리밸런싱은 계속된다).
//
// 조합 하나의 차례
//  1. 토픽(파티션 p개)을 만들고 컨슈머 c개(client.id c1..cN, 같은 group.id)가 구독한다. 그룹이 안정되면 브로커에게 배정을 묻는다(AdminClient.describeConsumerGroups).
//  2. 10초치(r×10건)를 넣고, 컨슈머마다 k×10건까지 처리하게 한다. 다 멈추면 컨슈머별 처리 건수와, 브로커가 가진 커밋 오프셋·끝 오프셋으로 랙을 구한다.
//  3. 장애 조합이면: 파티션마다 5건을 더 넣고, 컨슈머 c1에게 반복문을 한 번 더 돌게 한다. c1은 5건을 가져와 3건을 처리한 순간 죽는다.
//     c1은 따로 띄운 자바 프로세스이고, 세 번째 handle 직후 Runtime.halt로 프로세스를 끝낸다(close도 LeaveGroup도 없다). 브로커의 커밋 오프셋을 읽는다.
//  4. 브로커가 c1을 그룹에서 빼고(session.timeout.ms=6000) 리밸런싱이 끝나면 새 배정을 묻는다. 남은 컨슈머가 없으면 그룹이 비는 것을 확인하고,
//     10초치를 더 넣어 아무도 읽지 않아 랙이 그만큼 늘어나는지 본 뒤, 컨슈머를 다시 띄운다.
//  5. 남은(또는 다시 뜬) 컨슈머가 밀린 것을 끝까지 처리하게 한다. 그 뒤 모든 handle 기록에서 두 번 처리된 레코드(중복)와 한 번도 처리되지 않은 레코드(유실)를 센다.
//  6. 남은 컨슈머가 있으면 10초치를 더 넣고 컨슈머마다 k×10건까지 처리하게 해, 새 배정에서의 처리량과 랙을 잰다.
// 그 밖에 한 번만 보는 사실: 파티션 수를 늘리는 것과 줄이는 것, 같은 키가 가는 파티션과 파티션을 늘린 뒤의 변화.
//
// 사용: java -cp "<out>;kafka-clients.jar;slf4j-api.jar" KafkaProbe <저장소 루트> [동시에 돌릴 조합 수]   (cmp_kafka.js --run이 컴파일과 실행을 맡는다)
// 결과: verify/net/kafka_probe.out.txt
public class KafkaProbe {
    static final String BOOT = "127.0.0.1:19250";
    static final int SESSION_MS = 6000, BATCH = 5;

    // ---- 컨슈머 하나. 명령(GO n, DRAIN, DIE, STOP)을 받아 움직이고, 일어난 일을 한 줄씩 내보낸다
    static class Worker implements Runnable {
        final String name, topic, group; final boolean commitBefore; final boolean canHalt;
        final BlockingQueue<String> cmds = new LinkedBlockingQueue<>();
        final Consumer<String> emit;
        KafkaConsumer<String, String> consumer;
        long budget = 0; boolean gated = true, die = false, stop = false, announce = false; int dieCount = 0; long handled = 0;
        Worker(String name, String topic, String group, boolean commitBefore, boolean canHalt, Consumer<String> emit) { this.name = name; this.topic = topic; this.group = group; this.commitBefore = commitBefore; this.canHalt = canHalt; this.emit = emit; }

        static String parts(Collection<TopicPartition> ps) { List<Integer> l = new ArrayList<>(); for (TopicPartition t : ps) l.add(t.partition()); Collections.sort(l); return l.toString().replace(" ", ""); }

        void handle(ConsumerRecord<String, String> r) {
            handled++; budget--;
            emit.accept("H " + r.partition() + " " + r.offset());
            if (die && ++dieCount == 3) { emit.accept("DYING"); if (canHalt) Runtime.getRuntime().halt(0); throw new IllegalStateException("이 컨슈머는 프로세스를 끝낼 수 없음"); }
        }

        boolean drained() {
            Collection<TopicPartition> as = consumer.assignment();
            if (as.isEmpty()) return true;
            Map<TopicPartition, Long> end = consumer.endOffsets(as);
            for (TopicPartition t : as) if (consumer.position(t) < end.get(t)) return false;
            return true;
        }

        void command(String c) {
            if (c.startsWith("GO ")) { budget = Long.parseLong(c.substring(3)); gated = false; announce = true; }
            else if (c.equals("DRAIN")) { budget = Long.MAX_VALUE; gated = false; announce = true; }
            else if (c.equals("DIE")) { budget = BATCH; die = true; gated = false; }
            else if (c.equals("STOP")) stop = true;
        }

        @Override public void run() {
            Properties p = new Properties();
            p.put("bootstrap.servers", BOOT); p.put("group.id", group); p.put("client.id", name);
            p.put("key.deserializer", "org.apache.kafka.common.serialization.StringDeserializer");
            p.put("value.deserializer", "org.apache.kafka.common.serialization.StringDeserializer");
            p.put("enable.auto.commit", "false");          // 화면의 코드처럼 commitSync로만 커밋한다
            p.put("auto.offset.reset", "earliest");        // 커밋된 위치가 없는 파티션은 처음부터
            p.put("max.poll.records", String.valueOf(BATCH));
            p.put("session.timeout.ms", String.valueOf(SESSION_MS)); p.put("heartbeat.interval.ms", "1500");
            consumer = new KafkaConsumer<>(p);
            try {
                consumer.subscribe(List.of(topic), new ConsumerRebalanceListener() {
                    @Override public void onPartitionsRevoked(Collection<TopicPartition> ps) { emit.accept("R " + parts(ps)); }
                    @Override public void onPartitionsAssigned(Collection<TopicPartition> ps) { emit.accept("A " + parts(consumer.assignment())); if (gated) consumer.pause(ps); }
                });
                while (!stop) {
                    // 멈춰 있는 동안: 맡은 파티션을 pause하고 poll만 부른다
                    if (gated) {
                        String c = cmds.poll();
                        if (c != null) { command(c); continue; }
                        consumer.pause(consumer.assignment());
                        ConsumerRecords<String, String> none = consumer.poll(Duration.ofMillis(100));
                        if (!none.isEmpty()) emit.accept("X 멈춰 있는데 레코드 " + none.count() + "건을 받음");
                        continue;
                    }
                    consumer.resume(consumer.paused());
                    if (announce) { announce = false; for (TopicPartition t : consumer.assignment()) emit.accept("POS " + t.partition() + " " + consumer.position(t)); }
                    // ---- 여기부터 화면의 반복문과 같은 모양
                    ConsumerRecords<String, String> records = consumer.poll(Duration.ofMillis(500));
                    if (records.isEmpty()) {
                        if (drained()) { gated = true; budget = 0; emit.accept("DONE drained " + handled); }
                        continue;
                    }
                    if (records.count() != BATCH) emit.accept("X poll이 " + records.count() + "건을 돌려줌");
                    ConsumerRecord<String, String> first = records.iterator().next();
                    emit.accept("F " + first.partition() + " " + first.offset() + " " + records.count() + " " + records.partitions().size());
                    if (commitBefore) consumer.commitSync();                 // 먼저 "여기까지 읽었다"고 기록
                    for (var r : records) {
                        handle(r);                                           // 처리
                    }
                    if (!commitBefore) consumer.commitSync();                // 그다음 "여기까지 읽었다"고 기록
                    // ---- 여기까지
                    if (budget <= 0) { gated = true; budget = 0; emit.accept("DONE budget " + handled); }
                }
            } catch (Throwable e) { emit.accept("X 예외 " + e);
            } finally { try { consumer.close(); } catch (Throwable e) { } emit.accept("CLOSED"); }
        }
    }

    // ---- 컨슈머를 띄운 곳: 이 프로세스의 스레드이거나, 따로 띄운 자바 프로세스
    static class Handle {
        final String name; final List<String> ev = Collections.synchronizedList(new ArrayList<>());
        Worker w; Thread t; Process proc; PrintWriter in;
        Handle(String name) { this.name = name; }
        static Handle local(String name, String topic, String group, boolean before) {
            Handle h = new Handle(name);
            h.w = new Worker(name, topic, group, before, false, h.ev::add);
            h.t = new Thread(h.w, name + "@" + group); h.t.setDaemon(true); h.t.start();
            return h;
        }
        static Handle remote(String name, String topic, String group, boolean before) throws Exception {
            Handle h = new Handle(name);
            String java = Path.of(System.getProperty("java.home"), "bin", "java").toString();
            h.proc = new ProcessBuilder(java, "-Xmx96m", "-XX:TieredStopAtLevel=1", "-Dfile.encoding=UTF-8", "-Dstdout.encoding=UTF-8", "-cp", System.getProperty("java.class.path"),
                "KafkaProbe", "--worker", name, topic, group, String.valueOf(before)).redirectError(ProcessBuilder.Redirect.DISCARD).start();
            h.in = new PrintWriter(h.proc.getOutputStream(), true, StandardCharsets.UTF_8);
            Thread rd = new Thread(() -> {
                try (BufferedReader r = new BufferedReader(new InputStreamReader(h.proc.getInputStream(), StandardCharsets.UTF_8))) { String l; while ((l = r.readLine()) != null) h.ev.add(l); } catch (Exception e) { }
            }, "rd-" + name); rd.setDaemon(true); rd.start();
            return h;
        }
        void send(String c) { if (proc != null) in.println(c); else w.cmds.add(c); }
        int count(String prefix) { int n = 0; synchronized (ev) { for (String e : ev) if (e.startsWith(prefix)) n++; } return n; }
        void waitDone(int nth, long ms) throws Exception {
            long end = System.currentTimeMillis() + ms;
            while (count("DONE") < nth) { if (System.currentTimeMillis() > end) throw new IllegalStateException(name + ": DONE " + nth + "번째를 기다리다 시간이 다 됨. 마지막 사건 " + (ev.isEmpty() ? "-" : ev.get(ev.size() - 1))); Thread.sleep(20); }
        }
        void stop() { try { send("STOP"); if (proc != null) { if (!proc.waitFor(5, java.util.concurrent.TimeUnit.SECONDS)) proc.destroyForcibly(); } else t.join(8000); } catch (Exception e) { } }
    }

    static String strs(List<String> l) { List<String> o = new ArrayList<>(); for (String x : l) o.add(q(x)); return "[" + String.join(",", o) + "]"; }
    static String q(String s) { return "\"" + s.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", " ") + "\""; }

    record Snap(String state, String assignor, TreeMap<String, List<Integer>> assign) {
        int assigned() { int n = 0; for (List<Integer> l : assign.values()) n += l.size(); return n; }
        String json() { StringBuilder b = new StringBuilder("{"); for (var e : assign.entrySet()) { if (b.length() > 1) b.append(","); b.append(q(e.getKey())).append(":").append(e.getValue().toString().replace(" ", "")); } return b.append("}").toString(); }
    }
    static Snap snap(Admin admin, String group, String topic) throws Exception {
        ConsumerGroupDescription d;
        // 아직 아무도 들어오지 않은 그룹을 물으면 브로커는 그런 그룹이 없다고 답한다(GroupIdNotFoundException)
        try { d = admin.describeConsumerGroups(List.of(group)).all().get().get(group); }
        catch (java.util.concurrent.ExecutionException e) { if (e.getCause() instanceof org.apache.kafka.common.errors.GroupIdNotFoundException) return new Snap("GroupIdNotFound", "", new TreeMap<>()); throw e; }
        TreeMap<String, List<Integer>> a = new TreeMap<>();
        for (MemberDescription m : d.members()) {
            List<Integer> l = new ArrayList<>(); for (TopicPartition t : m.assignment().topicPartitions()) if (t.topic().equals(topic)) l.add(t.partition());
            Collections.sort(l); a.put(m.clientId(), l);
        }
        return new Snap(String.valueOf(d.groupState()), d.partitionAssignor(), a);
    }
    static Snap waitGroup(Admin admin, String group, String topic, int members, int partitions, long ms) throws Exception {
        long end = System.currentTimeMillis() + ms; Snap s = null;
        while (System.currentTimeMillis() < end) {
            s = snap(admin, group, topic);
            if (members == 0 ? (s.assign.isEmpty() && !s.state.equals("GroupIdNotFound")) : (s.assign.size() == members && s.state.equalsIgnoreCase("Stable") && s.assigned() == partitions)) return s;
            Thread.sleep(200);
        }
        throw new IllegalStateException(group + ": 그룹이 " + members + "명으로 안정되지 않음. 마지막 " + (s == null ? "-" : s.state + " " + s.json()));
    }
    // 브로커가 가진 커밋 오프셋과 끝 오프셋. 돌려주는 것: [파티션마다 커밋(없으면 0), 파티션마다 끝]
    static long[][] offsets(Admin admin, String group, String topic, int p) throws Exception {
        Map<TopicPartition, OffsetAndMetadata> c = admin.listConsumerGroupOffsets(group).partitionsToOffsetAndMetadata().get();
        Map<TopicPartition, OffsetSpec> ask = new HashMap<>(); for (int i = 0; i < p; i++) ask.put(new TopicPartition(topic, i), OffsetSpec.latest());
        var end = admin.listOffsets(ask).all().get();
        long[][] r = new long[2][p];
        for (int i = 0; i < p; i++) { TopicPartition t = new TopicPartition(topic, i); OffsetAndMetadata m = c.get(t); r[0][i] = m == null ? 0 : m.offset(); r[1][i] = end.get(t).offset(); }
        return r;
    }
    static long lag(long[][] o) { long s = 0; for (int i = 0; i < o[0].length; i++) s += o[1][i] - o[0][i]; return s; }
    static String arr(long[] a) { StringBuilder b = new StringBuilder("["); for (int i = 0; i < a.length; i++) { if (i > 0) b.append(","); b.append(a[i]); } return b.append("]").toString(); }

    static KafkaProducer<String, String> producer() {
        Properties p = new Properties();
        p.put("bootstrap.servers", BOOT);
        p.put("key.serializer", "org.apache.kafka.common.serialization.StringSerializer");
        p.put("value.serializer", "org.apache.kafka.common.serialization.StringSerializer");
        p.put("linger.ms", "600000");   // flush를 부를 때만 보낸다(파티션마다 5건이 한 묶음이 되게)
        return new KafkaProducer<>(p);
    }
    // 파티션마다 perPartition건을 넣는다. 5건씩 묶어서
    static void produce(KafkaProducer<String, String> prod, String topic, int p, int perPartition) {
        if (perPartition % BATCH != 0) throw new IllegalStateException("파티션마다 넣는 수가 5의 배수가 아님: " + perPartition);
        for (int round = 0; round < perPartition / BATCH; round++) {
            for (int part = 0; part < p; part++) for (int i = 0; i < BATCH; i++) prod.send(new ProducerRecord<>(topic, part, null, "order"));
            prod.flush();
        }
    }
    static String handledJson(Map<String, Handle> hs, Map<String, Integer> from) {
        StringBuilder b = new StringBuilder("{");
        for (var e : hs.entrySet()) { int n = 0; List<String> ev = e.getValue().ev; synchronized (ev) { for (int i = from.getOrDefault(e.getKey(), 0); i < ev.size(); i++) if (ev.get(i).startsWith("H ")) n++; } if (b.length() > 1) b.append(","); b.append(q(e.getKey())).append(":").append(n); }
        return b.append("}").toString();
    }
    static Map<String, Integer> marks(Map<String, Handle> hs) { Map<String, Integer> m = new HashMap<>(); for (var e : hs.entrySet()) m.put(e.getKey(), e.getValue().ev.size()); return m; }

    static String combo(Admin admin, int idx, int p, int c, int r, int k, boolean before, boolean crash) throws Exception {
        String topic = "orders-" + idx, group = "order-service-" + idx;
        int N = r * 10 / p; long B = k * 10L;
        if (r * 10 % p != 0) throw new IllegalStateException("파티션마다 같은 수로 나뉘지 않음");
        admin.createTopics(List.of(new NewTopic(topic, p, (short) 1))).all().get();
        TreeMap<String, Handle> hs = new TreeMap<>(); List<Handle> all = new ArrayList<>();
        StringBuilder out = new StringBuilder("{");
        try (KafkaProducer<String, String> prod = producer()) {
            for (int i = 1; i <= c; i++) { Handle h = (crash && i == 1) ? Handle.remote("c" + i, topic, group, before) : Handle.local("c" + i, topic, group, before); hs.put("c" + i, h); all.add(h); }
            Snap a1 = waitGroup(admin, group, topic, c, p, 120000);
            out.append("\"assignor\":").append(q(a1.assignor)).append(",\"a1\":").append(a1.json());
            // 10초치
            produce(prod, topic, p, N);
            for (Handle h : hs.values()) h.send("GO " + B);
            for (Handle h : hs.values()) h.waitDone(1, 120000);
            long[][] o1 = offsets(admin, group, topic, p);
            out.append(",\"w1\":{\"handled\":").append(handledJson(hs, Map.of())).append(",\"committed\":").append(arr(o1[0])).append(",\"end\":").append(arr(o1[1])).append(",\"lag\":").append(lag(o1)).append("}");
            if (crash) {
                Handle dead = hs.get("c1");
                produce(prod, topic, p, BATCH);
                int mark = dead.ev.size();
                long[][] ob = offsets(admin, group, topic, p);
                dead.send("DIE");
                if (!dead.proc.waitFor(60, java.util.concurrent.TimeUnit.SECONDS)) throw new IllegalStateException("c1이 죽지 않음");
                long tDead = System.currentTimeMillis();
                Map<String, Integer> marksAtDeath = marks(hs);
                Thread.sleep(200);
                String f = null; List<Long> hd = new ArrayList<>();
                synchronized (dead.ev) { for (int i = mark; i < dead.ev.size(); i++) { String e = dead.ev.get(i); if (e.startsWith("F ")) f = e; if (e.startsWith("H ")) hd.add(Long.parseLong(e.split(" ")[2])); } }
                if (f == null) throw new IllegalStateException("c1이 가져온 기록이 없음");
                int fp = Integer.parseInt(f.split(" ")[1]); long fo = Long.parseLong(f.split(" ")[2]);
                long[][] od = offsets(admin, group, topic, p);
                out.append(",\"crash\":{\"partition\":").append(fp).append(",\"fetchedFrom\":").append(fo).append(",\"fetchedCount\":").append(f.split(" ")[3]).append(",\"handledByDead\":").append(hd)
                    .append(",\"committedBefore\":").append(ob[0][fp]).append(",\"committedAfterDeath\":").append(od[0][fp]).append(",\"exit\":").append(dead.proc.exitValue());
                // 브로커가 c1을 그룹에서 뺄 때까지
                Snap a2 = waitGroup(admin, group, topic, c - 1, p, 60000);
                out.append(",\"detectMs\":").append(System.currentTimeMillis() - tDead).append(",\"state2\":").append(q(a2.state)).append(",\"a2\":").append(a2.json());
                TreeMap<String, Handle> live = new TreeMap<>(hs); live.remove("c1");
                // 남은 컨슈머가 리밸런싱 때 내려놓은 파티션(리스너의 onPartitionsRevoked)
                StringBuilder rv = new StringBuilder("{");
                for (var e : live.entrySet()) { String last = null; synchronized (e.getValue().ev) { for (String x : e.getValue().ev) if (x.startsWith("R ")) last = x.substring(2); } if (rv.length() > 1) rv.append(","); rv.append(q(e.getKey())).append(":").append(last == null ? "null" : last); }
                out.append(",\"revoked\":").append(rv).append("}");   // revoked 객체를 닫는다
                Map<String, Integer> done = new HashMap<>(); for (String n : live.keySet()) done.put(n, 1);
                if (c == 1) {
                    // 아무도 읽지 않는 동안 10초치가 더 들어온다
                    long[][] e0 = offsets(admin, group, topic, p);
                    produce(prod, topic, p, N);
                    long[][] e1 = offsets(admin, group, topic, p);
                    out.append(",\"empty\":{\"lagBefore\":").append(lag(e0)).append(",\"lagAfter\":").append(lag(e1)).append("}");
                    // 컨슈머가 다시 뜬다
                    Handle again = Handle.local("c1", topic, group, before); all.add(again);
                    live.put("c1again", again); done.put("c1again", 0);
                    waitGroup(admin, group, topic, 1, p, 60000);
                }
                // 밀린 것을 끝까지 처리한다
                for (var e : live.entrySet()) { e.getValue().send("DRAIN"); done.merge(e.getKey(), 1, Integer::sum); }
                for (var e : live.entrySet()) e.getValue().waitDone(done.get(e.getKey()), 180000);
                long[][] o3 = offsets(admin, group, topic, p);
                String posBy = null; long posAt = -1;
                for (var e : live.entrySet()) synchronized (e.getValue().ev) {
                    List<String> ev = e.getValue().ev; int from = e.getKey().equals("c1again") ? 0 : marksAtDeath.getOrDefault(e.getKey(), 0);
                    for (int i = from; i < ev.size() && posBy == null; i++) if (ev.get(i).startsWith("POS " + fp + " ")) { posBy = e.getValue().name; posAt = Long.parseLong(ev.get(i).split(" ")[2]); }
                }
                // 모든 handle 기록에서 중복과 유실을 센다
                Map<String, Integer> seen = new HashMap<>(); long calls = 0; String firstTaker = null; long firstOff = -1;
                List<Handle> order = new ArrayList<>(); order.add(dead); order.addAll(live.values());
                for (Handle h : order) synchronized (h.ev) { for (String e : h.ev) if (e.startsWith("H ")) { calls++; seen.merge(e.substring(2), 1, Integer::sum); if (h != dead && firstTaker == null && e.startsWith("H " + fp + " ")) { firstTaker = h.name; firstOff = Long.parseLong(e.split(" ")[2]); } } }
                // 죽은 뒤 그 파티션에서 처음 처리된 오프셋: 죽기 전에 남이 처리한 것은 없으므로(c1의 파티션) 남은 컨슈머의 첫 기록이 그것이다
                List<String> dups = new ArrayList<>(); for (var e : seen.entrySet()) if (e.getValue() > 1) dups.add(e.getKey().replace(" ", ":"));
                Collections.sort(dups);
                List<String> lost = new ArrayList<>(); long total = 0;
                for (int i = 0; i < p; i++) { total += o3[1][i]; for (long o = 0; o < o3[1][i]; o++) if (!seen.containsKey(i + " " + o)) lost.add(i + ":" + o); }
                out.append(",\"after\":{\"produced\":").append(total).append(",\"handleCalls\":").append(calls).append(",\"distinct\":").append(seen.size()).append(",\"dup\":").append(calls - seen.size()).append(",\"dupRecords\":").append(strs(dups))
                    .append(",\"lost\":").append(lost.size()).append(",\"lostRecords\":").append(strs(lost))
                    .append(",\"takeoverBy\":").append(q(String.valueOf(posBy))).append(",\"takeoverPosition\":").append(posAt).append(",\"firstHandledBy\":").append(q(String.valueOf(firstTaker))).append(",\"firstHandledOffset\":").append(firstOff).append(",\"lagAfterDrain\":").append(lag(o3)).append("}");
                if (c > 1) {
                    // 새 배정으로 10초치
                    Map<String, Integer> m2 = marks(live);
                    produce(prod, topic, p, N);
                    for (var e : live.entrySet()) { e.getValue().send("GO " + B); done.merge(e.getKey(), 1, Integer::sum); }
                    for (var e : live.entrySet()) e.getValue().waitDone(done.get(e.getKey()), 120000);
                    long[][] o4 = offsets(admin, group, topic, p);
                    out.append(",\"w2\":{\"handled\":").append(handledJson(live, m2)).append(",\"lag\":").append(lag(o4)).append("}");
                }
                out.append("}");   // crash 객체를 닫는다
            }
            // 이상한 일(멈춰 있는데 레코드를 받음, poll이 5건이 아님, 예외)
            List<String> xs = new ArrayList<>(); for (Handle h : all) synchronized (h.ev) { for (String e : h.ev) if (e.startsWith("X ")) xs.add(q(h.name + ": " + e.substring(2))); }
            // 파티션 안에서 처리 순서가 오프셋 순서인가(컨슈머마다, 파티션마다)
            boolean ordered = true;
            for (Handle h : all) { Map<String, Long> last = new HashMap<>(); synchronized (h.ev) { for (String e : h.ev) { if (e.startsWith("A ") || e.startsWith("R ")) last.clear(); if (e.startsWith("H ")) { String[] s = e.split(" "); long o = Long.parseLong(s[2]); Long pv = last.put(s[1], o); if (pv != null && o != pv + 1) ordered = false; } } } }
            out.append(",\"ordered\":").append(ordered).append(",\"anomalies\":").append(xs).append("}");
            return out.toString();
        } finally {
            for (Handle h : all) h.stop();
            try { admin.deleteTopics(List.of(topic)).all().get(); } catch (Exception e) { }
        }
    }

    public static void main(String[] args) throws Exception {
        if (args.length > 0 && args[0].equals("--worker")) {
            PrintStream out = new PrintStream(System.out, true, StandardCharsets.UTF_8);
            Worker w = new Worker(args[1], args[2], args[3], Boolean.parseBoolean(args[4]), true, s -> { synchronized (out) { out.println(s); out.flush(); } });
            Thread rd = new Thread(() -> { try (BufferedReader r = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8))) { String l; while ((l = r.readLine()) != null) w.cmds.add(l); } catch (Exception e) { } w.cmds.add("STOP"); });
            rd.setDaemon(true); rd.start();
            w.run();
            System.exit(0);
        }
        Path root = Path.of(args.length > 0 ? args[0] : ".");
        int par = args.length > 1 ? Integer.parseInt(args[1]) : 6;
        String only = args.length > 2 ? args[2] : null;
        Properties ap = new Properties(); ap.put("bootstrap.servers", BOOT);
        try (Admin admin = Admin.create(ap)) {
            List<String> lines = Collections.synchronizedList(new ArrayList<>());
            String broker = "?";
            try { broker = new String(new ProcessBuilder("docker", "exec", "labv-kafka-broker", "/opt/kafka/bin/kafka-broker-api-versions.sh", "--version").redirectErrorStream(true).start().getInputStream().readAllBytes(), StandardCharsets.UTF_8).trim().lines().reduce((a, b) -> b).orElse("?"); } catch (Exception e) { }
            String head = "# Kafka 브로커 " + broker + " (Docker apache/kafka:4.1.1, " + BOOT + ") | kafka-clients " + org.apache.kafka.common.utils.AppInfoParser.getVersion() + " | java " + System.getProperty("java.version") + " | " + System.getProperty("os.name")
                + " | 컨슈머 설정: enable.auto.commit=false, auto.offset.reset=earliest, max.poll.records=5, session.timeout.ms=" + SESSION_MS + ", heartbeat.interval.ms=1500, 나머지 기본값(group.protocol과 partition.assignment.strategy 포함)"
                + " | kafka-clients의 기본값: group.protocol=" + org.apache.kafka.clients.consumer.ConsumerConfig.configDef().defaultValues().get("group.protocol") + ", partition.assignment.strategy=" + org.apache.kafka.clients.consumer.ConsumerConfig.configDef().defaultValues().get("partition.assignment.strategy")
                + " | 형식: 파티션|컨슈머|초당 유입|초당 처리|커밋 시점|장애 => JSON";
            String fx = Facts.run(admin);
            ExecutorService pool = Executors.newFixedThreadPool(par);
            List<Future<?>> fs = new ArrayList<>(); int idx = 0;
            for (int p : new int[]{1, 3, 6}) for (int c : new int[]{1, 2, 6}) for (int r : new int[]{30, 120, 300}) for (int k : new int[]{10, 50, 100}) for (String commit : new String[]{"after", "before"}) for (boolean crash : new boolean[]{false, true}) {
                final int id = ++idx; final String key = p + "|" + c + "|" + r + "|" + k + "|" + commit + "|" + crash;
                if (only != null && !key.matches(only)) continue;
                fs.add(pool.submit(() -> {
                    try { lines.add(id + "\u0001" + key + " => " + combo(admin, id, p, c, r, k, commit.equals("before"), crash)); System.out.println(key + " ok"); }
                    catch (Throwable first) {
                      System.out.println(key + " RETRY " + first);
                      try { String j = combo(admin, id + 1000, p, c, r, k, commit.equals("before"), crash); lines.add(id + "\u0001" + key + " => " + j.substring(0, j.length() - 1) + ",\"retriedAfter\":" + q(String.valueOf(first)) + "}"); System.out.println(key + " ok"); }
                    catch (Throwable e) { lines.add(id + "\u0001" + key + " => {\"error\":" + q(String.valueOf(e)) + "}"); System.out.println(key + " ERROR " + e); } }
                }));
            }
            for (Future<?> f : fs) f.get();
            pool.shutdown();
            List<String> sorted = new ArrayList<>(lines); sorted.sort((a, b) -> Integer.compare(Integer.parseInt(a.substring(0, a.indexOf('\u0001'))), Integer.parseInt(b.substring(0, b.indexOf('\u0001')))));
            List<String> outLines = new ArrayList<>(); outLines.add(head); outLines.add("facts => " + fx);
            for (String s : sorted) outLines.add(s.substring(s.indexOf('\u0001') + 1));
            Files.write(root.resolve(only == null ? "verify/net/kafka_probe.out.txt" : "verify/net/kafka_probe.part.txt"), outLines, StandardCharsets.UTF_8);
            System.out.println("wrote " + outLines.size() + " lines");
        }
        System.exit(0);
    }

    static class Facts {
        static String run(Admin admin) throws Exception {
            String topic = "orders-facts-" + System.currentTimeMillis();
            admin.createTopics(List.of(new NewTopic(topic, 3, (short) 1))).all().get();
            Properties p = new Properties();
            p.put("bootstrap.servers", BOOT);
            p.put("key.serializer", "org.apache.kafka.common.serialization.StringSerializer");
            p.put("value.serializer", "org.apache.kafka.common.serialization.StringSerializer");
            List<Integer> first = new ArrayList<>(), second = new ArrayList<>(), after = new ArrayList<>();
            String shrink, grow; int n;
            try (KafkaProducer<String, String> prod = new KafkaProducer<>(p)) {
                for (int i = 1; i <= 10; i++) first.add(prod.send(new ProducerRecord<>(topic, "order-" + i, "a")).get().partition());
                for (int i = 1; i <= 10; i++) second.add(prod.send(new ProducerRecord<>(topic, "order-" + i, "b")).get().partition());
            }
            try { admin.createPartitions(Map.of(topic, NewPartitions.increaseTo(2))).all().get(); shrink = "됨"; }
            catch (Exception e) { Throwable x = e.getCause() == null ? e : e.getCause(); shrink = x.getClass().getName() + ": " + x.getMessage(); }
            try { admin.createPartitions(Map.of(topic, NewPartitions.increaseTo(6))).all().get(); grow = "됨"; }
            catch (Exception e) { Throwable x = e.getCause() == null ? e : e.getCause(); grow = x.getClass().getName() + ": " + x.getMessage(); }
            Thread.sleep(1500);
            n = admin.describeTopics(List.of(topic)).allTopicNames().get().get(topic).partitions().size();
            // 파티션 수가 바뀐 것을 알도록 프로듀서를 새로 만든다
            try (KafkaProducer<String, String> prod = new KafkaProducer<>(p)) {
                for (int i = 1; i <= 10; i++) after.add(prod.send(new ProducerRecord<>(topic, "order-" + i, "c")).get().partition());
            }
            try { admin.deleteTopics(List.of(topic)).all().get(); } catch (Exception e) { }
            return "{\"keys\":\"order-1..order-10\",\"partitionsWith3\":" + first.toString().replace(" ", "") + ",\"sameKeyAgain\":" + second.toString().replace(" ", "") + ",\"shrinkTo2\":" + q(shrink) + ",\"growTo6\":" + q(grow)
                + ",\"partitionCountAfter\":" + n + ",\"partitionsWith6\":" + after.toString().replace(" ", "") + "}";
        }
    }
}
