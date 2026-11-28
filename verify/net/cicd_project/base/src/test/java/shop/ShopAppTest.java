package shop;

import static org.junit.jupiter.api.Assertions.assertEquals;
import com.sun.net.httpserver.HttpServer;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import org.junit.jupiter.api.Test;

// 애플리케이션을 실제로 띄워 보는 테스트
class ShopAppTest {
    @Test
    void startsAndAnswers() throws Exception {
        HttpServer s = ShopApp.start(0);
        try {
            String body = HttpClient.newHttpClient().send(HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + s.getAddress().getPort() + "/price?amount=20000")).build(), HttpResponse.BodyHandlers.ofString()).body();
            assertEquals("18000", body);
        } finally { s.stop(0); }
    }
}
