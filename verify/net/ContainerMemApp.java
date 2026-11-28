import java.nio.file.*;
import java.util.*;

// "컨테이너와 가상 머신" 실습(container)의 애플리케이션 역할(예시로 만든 프로그램). container_run.js가 app.jar로 만들어 화면의 Dockerfile로 이미지에 넣는다.
// 실행 중 약 400MB를 쓰는 애플리케이션: 1MB짜리 byte 배열 345개를 만들어 쪽(4KB)마다 값을 써서 실제로 메모리를 차지하게 하고, 끝까지 쥐고 있는다.
// 시작할 때 이 프로세스가 보는 것을 한 줄로 적는다: 커널 버전, 자기 PID, 보이는 프로세스 수, 호스트 이름, JVM이 정한 최대 힙.
public class ContainerMemApp {
    public static void main(String[] args) throws Exception {
        String kernel = Files.readString(Path.of("/proc/sys/kernel/osrelease")).trim();
        long procs;
        try (var s = Files.list(Path.of("/proc"))) { procs = s.filter(p -> p.getFileName().toString().matches("\\d+")).count(); }
        System.out.println("START kernel=" + kernel + " pid=" + ProcessHandle.current().pid() + " procs=" + procs
                + " host=" + Files.readString(Path.of("/etc/hostname")).trim() + " maxHeapMB=" + Runtime.getRuntime().maxMemory() / 1048576);
        System.out.flush();
        List<byte[]> keep = new ArrayList<>();
        for (int i = 0; i < 345; i++) { byte[] b = new byte[1 << 20]; for (int j = 0; j < b.length; j += 4096) b[j] = 1; keep.add(b); }
        System.out.println("READY heldMB=" + keep.size());
        System.out.flush();
        Thread.sleep(Long.MAX_VALUE);
    }
}
