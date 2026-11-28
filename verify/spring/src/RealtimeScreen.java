import static org.springframework.http.MediaType.TEXT_EVENT_STREAM_VALUE;

import java.util.List;
import org.springframework.stereotype.Component;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.context.request.async.DeferredResult;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;
import org.springframework.web.socket.handler.TextWebSocketHandler;

// realtime_run.js가 실습 파일(src/lessons/53_realtime.js)의 code()에서 만든 파일이다. 손으로 고치지 않는다.
// 화면의 코드는 "메서드만 보임"이므로 클래스 선언과 필드(waiters, emitters: 예시로 만든 객체. RealtimeApp.java에 있다)를 붙였다.

@RestController
class LongPollScreen {
    final Waiters waiters;
    LongPollScreen(Waiters waiters) { this.waiters = waiters; }

    @GetMapping("/notifications")
    DeferredResult<List<Notification>> waitForNew(@RequestParam long after) {
        var result = new DeferredResult<List<Notification>>(30_000L, List.of());
        waiters.add(after, result);          // 알림이 생기면 result.setResult(...)
        return result;
    }
}

@RestController
class SseScreen {
    final Emitters emitters;
    SseScreen(Emitters emitters) { this.emitters = emitters; }

    @GetMapping(value = "/notifications/stream", produces = TEXT_EVENT_STREAM_VALUE)
    SseEmitter stream() {
        SseEmitter emitter = new SseEmitter(0L);
        emitters.add(emitter);               // 알림이 생기면 emitter.send(...)
        return emitter;
    }
}

@Component
class ChatHandler extends TextWebSocketHandler {
    protected void handleTextMessage(WebSocketSession s, TextMessage m) {
        broadcast(m);                    // 받은 메시지를 연결된 사람 모두에게 전달
    }

    // 여기부터는 화면에서 생략한 선언이다: 연결을 기억하는 일과 예시 메서드 broadcast. serverPush는 서버가 만든 알림을 보낼 때 쓴다
    final java.util.Set<WebSocketSession> sessions = java.util.concurrent.ConcurrentHashMap.newKeySet();
    final java.util.concurrent.atomic.AtomicInteger received = new java.util.concurrent.atomic.AtomicInteger();
    @Override public void afterConnectionEstablished(WebSocketSession s) { sessions.add(s); }
    @Override public void afterConnectionClosed(WebSocketSession s, CloseStatus status) { sessions.remove(s); }
    void broadcast(TextMessage m) { received.incrementAndGet(); serverPush(m); }
    void serverPush(TextMessage m) { for (WebSocketSession x : sessions) { try { synchronized (x) { x.sendMessage(m); } } catch (java.io.IOException e) { throw new java.io.UncheckedIOException(e); } } }
}
