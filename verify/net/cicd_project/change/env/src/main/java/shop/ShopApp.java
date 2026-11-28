package shop;

import com.sun.net.httpserver.HttpServer;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;

// 예시로 만든 쇼핑 서버. GET /price?amount=10000 → 할인 가격, GET /health → UP(배포 도구의 준비 상태 확인용)
public class ShopApp {
    public static void main(String[] args) throws Exception {
        start(8080);
        System.out.println("STARTED");
    }

    public static HttpServer start(int port) throws Exception {
        // 가격표를 개발자 PC의 홈 폴더에서 읽는다(그 PC에만 있는 파일)
        String table = java.nio.file.Files.readString(java.nio.file.Path.of(System.getProperty("user.home"), ".shop", "price-table.txt"));
        HttpServer server = HttpServer.create(new InetSocketAddress(port), 0);
        server.createContext("/price", ex -> {
            long amount = Long.parseLong(ex.getRequestURI().getQuery().replace("amount=", ""));
            reply(ex, String.valueOf(Price.discounted(amount)));
        });
        server.createContext("/health", ex -> reply(ex, "UP"));
        server.start();
        return server;
    }

    static void reply(com.sun.net.httpserver.HttpExchange ex, String body) throws java.io.IOException {
        byte[] b = body.getBytes(StandardCharsets.UTF_8);
        ex.sendResponseHeaders(200, b.length);
        try (OutputStream o = ex.getResponseBody()) { o.write(b); }
    }
}
