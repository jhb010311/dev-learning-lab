// "TCP 연결과 재전송" 대조에서 리눅스 컨테이너 안에서 도는 한쪽 프로그램(화면의 code(c)와 같은 구조). JDK 21.
// 사용: java TcpProbe server tcp|udp 포트          받는 쪽: 받은 바이트를 모아 "GOT <UTF-8 글>"을 한 줄 찍고 끝난다
//       java TcpProbe client tcp|udp 주소 포트     보내는 쪽: "안녕", "하세", "요"를 0.05초 간격으로 보낸다
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.*;
import java.nio.charset.StandardCharsets;

public class TcpProbe {
    static final String[] PARTS = { "안녕", "하세", "요" };

    public static void main(String[] args) throws Exception {
        String role = args[0], proto = args[1];
        if (role.equals("server") && proto.equals("tcp")) {
            try (ServerSocket server = new ServerSocket(Integer.parseInt(args[2]))) {
                System.out.println("LISTEN");
                try (Socket conn = server.accept(); InputStream in = conn.getInputStream()) {
                    ByteArrayOutputStream all = new ByteArrayOutputStream();
                    in.transferTo(all);                                       // 연결이 닫힐 때까지 받은 것 전부
                    System.out.println("GOT " + all.toString(StandardCharsets.UTF_8));
                }
            }
        } else if (role.equals("server") && proto.equals("udp")) {
            try (DatagramSocket socket = new DatagramSocket(Integer.parseInt(args[2]))) {
                System.out.println("LISTEN");
                StringBuilder got = new StringBuilder();
                byte[] buf = new byte[1500];
                socket.setSoTimeout(8000);                                    // 첫 데이터그램은 오래 기다린다
                try {
                    while (true) {
                        DatagramPacket p = new DatagramPacket(buf, buf.length);
                        socket.receive(p);
                        got.append(new String(p.getData(), 0, p.getLength(), StandardCharsets.UTF_8));
                        socket.setSoTimeout(1500);                            // 그다음은 1.5초 동안 더 오지 않으면 끝
                    }
                } catch (SocketTimeoutException e) { }
                System.out.println("GOT " + got);
            }
        } else if (role.equals("client") && proto.equals("tcp")) {
            InetAddress address = InetAddress.getByName(args[2]);
            int port = Integer.parseInt(args[3]);
            long t0 = System.nanoTime();
            Socket socket = new Socket(address, port);                        // 여기서 3-way handshake
            System.out.println("CONNECTED " + (System.nanoTime() - t0) / 1_000_000 + "ms");
            socket.setTcpNoDelay(true);                                       // 조각을 모으지 않고 바로 보낸다
            OutputStream out = socket.getOutputStream();
            for (String s : PARTS) {
                byte[] part = s.getBytes(StandardCharsets.UTF_8);
                out.write(part);
                Thread.sleep(50);
            }
            Thread.sleep(600);
            socket.close();                                                   // 연결 종료
        } else if (role.equals("client") && proto.equals("udp")) {
            InetAddress address = InetAddress.getByName(args[2]);
            int port = Integer.parseInt(args[3]);
            DatagramSocket socket = new DatagramSocket();
            for (String s : PARTS) {
                byte[] part = s.getBytes(StandardCharsets.UTF_8);
                socket.send(new DatagramPacket(part, part.length, address, port));
                Thread.sleep(50);
            }
            socket.close();
            System.out.println("SENT");
        }
    }
}
