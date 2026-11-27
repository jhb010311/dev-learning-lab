import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.function.Predicate;

// "GC와 메모리 누수" 실습의 프로그램. gc_probe.js가 조합마다 JVM을 새로 띄워 이 프로그램을 돌리고 GC 로그(-Xlog:gc*)를 읽는다.
//   java <힙 옵션> -Xlog:... GcProbe run <한 틱에 만드는 수> <오래 쓰는 비율 %> <누수 true|false> <틱 수>
//   java -XX:+UseSerialGC -Xmx64m -Xlog:gc GcProbe pause        (작은 객체 여러 개로 멈춤 시간만 보는 보조 실행)
// EventLoop와 Event는 화면의 코드와 같다. 화면에서는 숫자로 적힌 값(틱당 개수, 비율, 누수 여부)이 여기서는 필드다.
public class GcProbe {
    static int ticks;

    public static void main(String[] a) {
        if (a[0].equals("pause")) { pause(); return; }
        int rate = Integer.parseInt(a[1]), live = Integer.parseInt(a[2]), n = Integer.parseInt(a[4]); boolean leak = a[3].equals("true");
        // 틱이 바뀌는 곳(removeIf가 불리는 곳)에서 "T<틱>"을 찍어, 어느 GC가 몇 틱에 일어났는지 로그에서 알 수 있게 한다
        EventLoop.held = new ArrayList<>(1000) { @Override public boolean removeIf(Predicate<? super Event> f) { System.out.println("T" + (++ticks)); return super.removeIf(f); } };
        // 준비: 같은 코드를 16바이트짜리 객체로 한 번 돌려 클래스 로딩과 람다 연결을 끝내 두고, JVM이 시작하며 만든 객체까지
        // System.gc()로 Old에 정리해 둔다. 이렇게 해야 측정 구간의 GC 로그에 이 프로그램의 객체만 남는다.
        new EventLoop(rate, live, leak, 16, n).run();
        EventLoop.held.clear();
        ticks = 0;
        EventLoop loop = new EventLoop(rate, live, leak, EventLoop.CELL, n);
        System.out.println("START " + Runtime.version());
        System.gc();
        try { Thread.sleep(200); } catch (InterruptedException e) { }
        System.gc();
        System.out.println("RUN");
        try { loop.run(); System.out.println("END 정상"); }
        catch (OutOfMemoryError e) { EventLoop.held = null; System.out.println("END OutOfMemoryError: " + e.getMessage()); }
    }

    // 보조 실행: 10KB짜리 객체를 계속 만들고 세 개 중 하나를 한동안(3,000개) 붙잡았다가 놓는다
    static void pause() {
        Deque<byte[]> recent = new ArrayDeque<>();
        for (int i = 0; i < 200_000; i++) {
            byte[] b = new byte[10_000];
            if (i % 3 == 0) { recent.add(b); if (recent.size() > 3000) recent.poll(); }
        }
        System.out.println("END 정상 " + recent.size());
    }
}

class EventLoop {
    static final int CELL = 4 * 1024 * 1024 - 16;         // 객체 하나가 힙의 한 칸(4MB)을 차지하게 하는 배열 길이
    static List<Event> held = new ArrayList<>(1000);      // 쓰는 동안 객체를 붙잡아 두는 목록
    final int rate, live, cell, ticks; final boolean leak;
    EventLoop(int rate, int live, boolean leak, int cell, int ticks) { this.rate = rate; this.live = live; this.leak = leak; this.cell = cell; this.ticks = ticks; }

    void run() {
        long nextId = 0;
        for (long tick = 1; tick <= ticks; tick++) {       // 한 바퀴 = 한 틱
            long now = tick;
            held.removeIf(x -> x.until() <= now);         // 쓸 기간이 지난 것은 참조를 끊음
            for (int i = 0; i < rate; i++) create(nextId++, now);
        }
    }

    void create(long id, long now) {
        byte[] body = new byte[cell];                     // Eden에 생성 (한 칸)
        long kind = id % 10;                              // 0부터 9까지가 차례로 돌아온다
        if (kind < live / 10) held.add(new Event(id, now + 10, body));                          // 10틱 동안 참조됨
        else if (leak && kind < live / 10 + 4) held.add(new Event(id, Long.MAX_VALUE, body));   // 40%: 기한 없이 담겨 지워지지 않음
    }                                                     // 목록에 담지 않은 것은 여기서 버려짐
}

record Event(long id, long until, byte[] body) {}
