import java.time.Duration;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.client.HttpServerErrorException;
import org.springframework.web.client.ResourceAccessException;
import org.springframework.web.client.RestClient;

// restclient_run.js가 실습 파일(src/lessons/113_restclient.js)의 code()에서 만든 파일이다. 손으로 고치지 않는다.
public class RestClientScreenCalls {
    public static void call(boolean ct, boolean rt, RestClientProbe.Rec rec) { if (ct && rt) ct1rt1(rec); else if (ct) ct1rt0(rec); else if (rt) ct0rt1(rec); else ct0rt0(rec); }
    static void ct0rt0(RestClientProbe.Rec rec) {
        // main 메서드 안의 줄만 보임 (클래스·main 선언과 import는 생략)
        SimpleClientHttpRequestFactory factory = new SimpleClientHttpRequestFactory();
        // 연결 타임아웃을 정하지 않음 (운영체제가 포기할 때까지 기다림)
        // 읽기 타임아웃을 정하지 않음 (제한 없이 기다림)

        RestClient client = RestClient.builder()
                .requestFactory(factory)
                .build();

        try {
            String body = client.get()
                    .uri("http://pay-server/payments/1")
                    .retrieve()
                    .body(String.class);            // 결과가 올 때까지 이 스레드는 여기서 기다린다
            rec.returned(body);
        } catch (HttpClientErrorException e) {      // 4xx 응답
            rec.caught("HttpClientErrorException", e);
        } catch (HttpServerErrorException e) {      // 5xx 응답
            rec.caught("HttpServerErrorException", e);
        } catch (ResourceAccessException e) {       // 연결 실패, 타임아웃
            rec.caught("ResourceAccessException", e);
        }
    }

    static void ct0rt1(RestClientProbe.Rec rec) {
        // main 메서드 안의 줄만 보임 (클래스·main 선언과 import는 생략)
        SimpleClientHttpRequestFactory factory = new SimpleClientHttpRequestFactory();
        // 연결 타임아웃을 정하지 않음 (운영체제가 포기할 때까지 기다림)
        factory.setReadTimeout(Duration.ofSeconds(3));      // 읽기 타임아웃

        RestClient client = RestClient.builder()
                .requestFactory(factory)
                .build();

        try {
            String body = client.get()
                    .uri("http://pay-server/payments/1")
                    .retrieve()
                    .body(String.class);            // 결과가 올 때까지 이 스레드는 여기서 기다린다
            rec.returned(body);
        } catch (HttpClientErrorException e) {      // 4xx 응답
            rec.caught("HttpClientErrorException", e);
        } catch (HttpServerErrorException e) {      // 5xx 응답
            rec.caught("HttpServerErrorException", e);
        } catch (ResourceAccessException e) {       // 연결 실패, 타임아웃
            rec.caught("ResourceAccessException", e);
        }
    }

    static void ct1rt0(RestClientProbe.Rec rec) {
        // main 메서드 안의 줄만 보임 (클래스·main 선언과 import는 생략)
        SimpleClientHttpRequestFactory factory = new SimpleClientHttpRequestFactory();
        factory.setConnectTimeout(Duration.ofSeconds(2));   // 연결 타임아웃
        // 읽기 타임아웃을 정하지 않음 (제한 없이 기다림)

        RestClient client = RestClient.builder()
                .requestFactory(factory)
                .build();

        try {
            String body = client.get()
                    .uri("http://pay-server/payments/1")
                    .retrieve()
                    .body(String.class);            // 결과가 올 때까지 이 스레드는 여기서 기다린다
            rec.returned(body);
        } catch (HttpClientErrorException e) {      // 4xx 응답
            rec.caught("HttpClientErrorException", e);
        } catch (HttpServerErrorException e) {      // 5xx 응답
            rec.caught("HttpServerErrorException", e);
        } catch (ResourceAccessException e) {       // 연결 실패, 타임아웃
            rec.caught("ResourceAccessException", e);
        }
    }

    static void ct1rt1(RestClientProbe.Rec rec) {
        // main 메서드 안의 줄만 보임 (클래스·main 선언과 import는 생략)
        SimpleClientHttpRequestFactory factory = new SimpleClientHttpRequestFactory();
        factory.setConnectTimeout(Duration.ofSeconds(2));   // 연결 타임아웃
        factory.setReadTimeout(Duration.ofSeconds(3));      // 읽기 타임아웃

        RestClient client = RestClient.builder()
                .requestFactory(factory)
                .build();

        try {
            String body = client.get()
                    .uri("http://pay-server/payments/1")
                    .retrieve()
                    .body(String.class);            // 결과가 올 때까지 이 스레드는 여기서 기다린다
            rec.returned(body);
        } catch (HttpClientErrorException e) {      // 4xx 응답
            rec.caught("HttpClientErrorException", e);
        } catch (HttpServerErrorException e) {      // 5xx 응답
            rec.caught("HttpServerErrorException", e);
        } catch (ResourceAccessException e) {       // 연결 실패, 타임아웃
            rec.caught("ResourceAccessException", e);
        }
    }

}
