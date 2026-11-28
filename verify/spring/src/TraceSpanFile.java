import io.opentelemetry.api.common.AttributeKey;
import io.opentelemetry.sdk.common.CompletableResultCode;
import io.opentelemetry.sdk.trace.data.SpanData;
import io.opentelemetry.sdk.trace.export.SpanExporter;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.util.Collection;
import java.util.Map;

// 추적 수집기(Zipkin 등) 대신, OpenTelemetry SDK가 내보내는 스팬(SpanData)을 받아 파일에 한 줄씩 적는 SpanExporter 빈.
// 스프링 부트의 OpenTelemetry 자동 설정이 SpanExporter 빈을 BatchSpanProcessor에 연결한다.
@Configuration(proxyBeanMethods = false)
public class TraceSpanFile {
    static String q(Object o) { return o == null ? "null" : "\"" + String.valueOf(o).replace("\\", "\\\\").replace("\"", "\\\"") + "\""; }

    @Bean
    SpanExporter fileSpanExporter() {
        Path f = TraceProbe.OUT.resolve(TraceProbe.ROLE + "-spans.jsonl");
        return new SpanExporter() {
            public synchronized CompletableResultCode export(Collection<SpanData> spans) {
                StringBuilder sb = new StringBuilder();
                for (SpanData s : spans) {
                    StringBuilder at = new StringBuilder();
                    for (Map.Entry<AttributeKey<?>, Object> e : s.getAttributes().asMap().entrySet()) at.append(at.length() > 0 ? "," : "").append(q(e.getKey().getKey())).append(":").append(q(e.getValue()));
                    sb.append("{\"service\":").append(q(TraceProbe.ROLE)).append(",\"name\":").append(q(s.getName())).append(",\"kind\":").append(q(s.getKind()))
                      .append(",\"traceId\":").append(q(s.getTraceId())).append(",\"spanId\":").append(q(s.getSpanId())).append(",\"parent\":").append(q(s.getParentSpanId()))
                      .append(",\"sampled\":").append(s.getSpanContext().isSampled()).append(",\"start\":").append(s.getStartEpochNanos()).append(",\"end\":").append(s.getEndEpochNanos())
                      .append(",\"attrs\":{").append(at).append("}}\n");
                }
                try { Files.writeString(f, sb.toString(), StandardOpenOption.CREATE, StandardOpenOption.APPEND); } catch (Exception e) { return CompletableResultCode.ofFailure(); }
                return CompletableResultCode.ofSuccess();
            }
            public CompletableResultCode flush() { return CompletableResultCode.ofSuccess(); }
            public CompletableResultCode shutdown() { return CompletableResultCode.ofSuccess(); }
        };
    }
}
