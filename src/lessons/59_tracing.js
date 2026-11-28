Lab.register({
  id: 'trace', nav: '분산 추적', cat: '모니터링', mode: 'step',
  title: '요청 하나가 느린데 어느 서비스 탓인가',
  why: '서버 하나에서 처리되던 요청은 그 서버의 로그만 따라가면 됐지만, 서비스가 나뉘어 서로 네트워크로 호출하게 되면서 요청 하나가 여러 서버를 지나가고 걸린 시간도 서버마다 나뉘게 됐다. 분산 추적은 서비스마다 남긴 구간 기록을 같은 번호로 엮어 시간 축 위에 펼쳐서, 어느 구간이 느린지 서비스 경계를 넘어 볼 수 있게 한다.',
  use: '서비스가 여러 개로 나뉜 시스템(MSA)에서 느린 요청이나 오류를 일으킨 서비스를 찾을 때 쓴다. 스프링 부트에서는 Micrometer Tracing으로 추적 번호를 자동으로 넘기고 로그에도 찍으며, 모은 기록은 Zipkin, Jaeger, Grafana Tempo 같은 도구로 본다. 모든 요청을 기록하면 저장량이 커서 보통 일부만 표본으로 모은다.',
  intro: '주문 요청 하나가 게이트웨이, 주문 서비스, 결제 서비스, 외부 결제사를 차례로 거칩니다. 로그는 서비스마다 따로 쌓이므로, 같은 요청의 로그를 묶을 공통 번호가 없으면 어디서 시간이 걸렸는지 찾기 어렵습니다.',
  terms: ['분산 추적(Trace ID, Span)', '관측성(로그, 지표, 추적)', 'MDC', 'APM', '모놀리식과 MSA(마이크로서비스)'], ranks: ['monitor', 'msa'],
  controls: [
    { id: 'slow', label: '느린 구간', type: 'select', value: 'pg', options: [['none', '없음'], ['db', '주문 서비스의 DB 조회'], ['pay', '결제 서비스 내부 처리'], ['pg', '외부 결제사 API']] },
    { id: 'prop', label: '추적 번호(Trace ID)를 서비스 사이에 전달한다', type: 'check', value: true },
  ],
  presets: [
    { t: '처음 설정으로', q: '느린 구간이 외부 결제사 API이고 추적 번호(Trace ID)를 서비스 사이에 전달하면 원인을 어떻게 찾나', d: '외부 결제사가 느립니다. 추적 화면에서 한눈에 보입니다.', v: { slow: 'pg', prop: true } },
    { t: '추적 번호가 없다면', q: '추적 번호(Trace ID)를 서비스 사이에 전달하지 않으면', d: '서비스마다 로그는 있지만 같은 요청끼리 이을 수 없습니다.', v: { slow: 'pg', prop: false } },
    { t: 'DB 조회가 느릴 때', q: '느린 구간을 주문 서비스의 DB 조회로 바꾸면', d: '느린 구간이 주문 서비스 안쪽으로 옮겨집니다.', v: { slow: 'db', prop: true } },
    { t: '결제 서비스 내부가 느릴 때', q: '느린 구간을 결제 서비스 내부 처리로 바꾸면', d: '결제 서비스의 시간에서 외부 호출 시간을 뺀 부분이 깁니다.', v: { slow: 'pay', prop: true } },
  ],
  code: function (c) {
    return c.prop ? '// build.gradle (스프링 부트 4.1.1. 버전은 부트가 정함)\nimplementation \'org.springframework.boot:spring-boot-micrometer-tracing-opentelemetry\'\nimplementation \'io.micrometer:micrometer-tracing-bridge-otel\'\nimplementation \'org.springframework.boot:spring-boot-restclient\'   // RestClient 호출을 스팬으로 남김\n\n# application.yml\nmanagement.tracing.sampling.probability: 1.0   # 기본값 0.1 (요청 10개 중 1개 꼴로만 스팬을 내보냄)\n\n// 주문 서비스: DB 조회를 스팬 하나로 남긴다 (필드 선언 생략, 스팬 이름 order.db.query는 예시로 지음)\nObservation.createNotStarted("order.db.query", observationRegistry)\n        .observe(() -> jdbcTemplate.queryForObject(sql, Integer.class));\n\n# 서비스끼리 호출할 때 자동으로 붙는 헤더 (W3C Trace Context, 값은 예시)\n# 형식: 버전-trace-id-parent-id-trace-flags\ntraceparent: 00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-03\n#   trace-id (32자리): 요청 전체에서 같음\n#   parent-id (16자리): 보낸 쪽 호출 구간(클라이언트 스팬)의 id. 받는 쪽 서버 스팬의 부모가 됨\n#   trace-flags 03: 표본으로 뽑힘(01) + trace-id를 무작위로 만듦(02)\n\n# 로그 줄에는 [traceId-spanId]가 자동으로 붙는다 (MDC에서 꺼냄)\n# INFO 1 --- [order] [nio-8080-exec-3] [4bf92f3577b34da6a3ce929d0e0e4736-5b8aa5a2d2c872e8] ... : 주문 처리 시작 orderId=1024' : '// 추적 설정 없음 (추적 라이브러리를 넣지 않음)\n// 각 서비스는 자기 로그만 남긴다\nlog.info("주문 처리 시작 orderId={}", orderId);\n\n# 로그 줄: INFO 1 --- [order] [nio-8080-exec-3] ... : 주문 처리 시작 orderId=1024';
  },
  label: function (c) { return '느린 구간: ' + { none: '없음', db: '주문 DB', pay: '결제 서비스 내부', pg: '외부 결제사' }[c.slow] + (c.prop ? '' : ' · 추적 번호 없음'); },
  columns: ['전체 응답 시간', '가장 오래 걸린 구간', '원인을 찾는 방법'],
  simulate: function (c) {
    var d = { gw: 5, order: 20, db: c.slow === 'db' ? 1800 : 30, pay: c.slow === 'pay' ? 1500 : 40, pg: c.slow === 'pg' ? 2000 : 150 }, ev = [], sum = [];
    var payTotal = d.pay + d.pg, orderTotal = d.order + d.db + payTotal, total = d.gw + orderTotal;
    var spans = [['게이트웨이', 0, total, d.gw], ['게이트웨이 → 주문 호출', d.gw, orderTotal, 0], ['주문 서비스', d.gw, orderTotal, d.order], ['주문 DB 조회', d.gw + 10, d.db, d.db], ['주문 → 결제 호출', d.gw + d.order + d.db, payTotal, 0], ['결제 서비스', d.gw + d.order + d.db, payTotal, d.pay], ['외부 결제사 API 호출', d.gw + d.order + d.db + d.pay, d.pg, d.pg]];
    var own = spans.map(function (s) { return s[3]; }), mi = own.indexOf(Math.max.apply(null, own)), TID = '4bf92f35';
    var ids = c.prop ? [TID + '…', TID + '…', TID + '…', TID + '…', TID + '…'] : ['(없음)', '(없음)', '(없음)', '(없음)', '(없음)'];
    var logs = [['게이트웨이', 'POST /orders 수신'], ['주문 서비스', '주문 처리 시작 orderId=1024'], ['주문 서비스', '주문 조회 쿼리 실행'], ['결제 서비스', '결제 요청 amount=30000'], ['결제 서비스', '외부 결제사 호출']];
    function push(s, k, n) { ev.push({ s: s, k: k, snap: { n: n } }); }
    push(c.prop ? '요청이 게이트웨이에 도착합니다: 들어온 요청에 추적 헤더가 없으므로 새 Trace ID를 만듭니다(예: ' + TID + '…. 32자리 16진수이고 요청마다 무작위로 정해집니다). 이 요청이 끝날 때까지 이 번호가 따라다니고, 게이트웨이가 요청을 처리하는 구간이 첫 번째 스팬(서버 스팬)입니다.' : '요청이 게이트웨이에 도착합니다: 게이트웨이는 자기 로그를 남기고 주문 서비스를 호출합니다.', '', 1);
    push(c.prop ? '게이트웨이가 주문 서비스를 호출합니다: 이 호출이 게이트웨이 쪽의 스팬(클라이언트 스팬) 하나가 되고, HTTP 헤더 traceparent에 Trace ID와 이 클라이언트 스팬의 ID를 실어 보냅니다. 주문 서비스는 같은 Trace ID를 이어받아 자기 처리 구간을 새 서버 스팬으로 기록하며, 그 부모는 게이트웨이의 클라이언트 스팬입니다.' : '주문 서비스가 요청을 받아 처리합니다: 누가 보낸 어떤 요청의 일부인지는 알지 못합니다.', '', 2);
    push('주문 서비스가 DB를 조회합니다(넣은 지연 ' + d.db + 'ms).' + (c.prop ? ' 이 쿼리는 Observation API로 감싸 두었으므로 스팬 하나로 기록됩니다. 스프링 부트는 JDBC 쿼리를 스스로 스팬으로 만들지 않습니다.' : ''), d.db > 500 ? 'bad' : '', 3);
    push('주문 서비스가 결제 서비스를 호출합니다:' + (c.prop ? ' 이번에도 호출 구간이 클라이언트 스팬으로 남고, traceparent 헤더로 Trace ID가 전달됩니다. 로그를 남길 때마다 MDC에 들어 있는 Trace ID와 스팬 ID가 로그 줄에 자동으로 함께 찍힙니다.' : ' 결제 서비스의 로그에는 주문 서비스와 이어 줄 단서가 없습니다.'), '', 4);
    push('결제 서비스가 외부 결제사 API를 호출합니다(넣은 지연 ' + d.pg + 'ms). ' + (c.prop ? '외부 결제사로 가는 요청에도 traceparent 헤더가 붙지만, 외부 결제사는 추적 기록을 남기지 않으므로 이 구간은 결제 서비스가 잰 클라이언트 스팬 하나로만 보입니다. 응답이 돌아오면서 안쪽 스팬부터 차례로 닫힙니다.' : '응답이 거꾸로 결제 서비스, 주문 서비스, 게이트웨이 순으로 돌아갑니다.') + ' 넣은 지연의 합은 ' + total + 'ms이고, 실제 응답 시간은 처리 시간만큼 조금 더 깁니다.', d.pg > 500 ? 'bad' : '', 5);
    if (c.prop) push('추적 시스템(Zipkin, Tempo 등)에서 Trace ID 하나로 조회합니다: 세 서비스가 남긴 스팬 일곱 개가 부모 관계를 따라 시간 축 위에 계단 모양으로 그려집니다. ' + (c.slow === 'none' ? '크게 느린 구간은 없고, 안쪽 호출을 뺀 자체 시간이 가장 긴 것은 "' + spans[mi][0] + '"입니다.' : '안쪽 호출을 뺀 자체 시간이 가장 긴 구간은 "' + spans[mi][0] + '"입니다. 어디가 느린지 바로 보입니다.'), 'good', 6);
    else push('로그는 세 서비스에 각각 남아 있지만 추적 번호가 없습니다: 같은 시각에 수백 건의 요청이 섞여 있으면 이 요청의 로그가 어느 것인지 시각과 주문 번호로 짐작해 맞춰 봐야 합니다. 구간마다 걸린 시간도 기록되지 않습니다.', 'bad', 6);
    sum.push(c.prop ? 'Trace ID는 요청 하나 전체에 붙는 번호이고, 스팬은 그 안의 한 구간입니다. 서비스 하나의 처리(서버 스팬), 다른 서비스를 부르는 호출(클라이언트 스팬), 쿼리 하나가 각각 스팬이 됩니다. 스팬마다 부모 스팬의 ID를 기록하므로 호출 관계가 트리로 복원됩니다.' : '서비스가 나뉘면 요청 하나의 흔적도 여러 곳에 흩어집니다. 공통 번호를 헤더로 전달하고 모든 로그에 찍는 것이 분산 추적의 출발점입니다.');
    sum.push('로그는 "무슨 일이 있었나", 지표는 "전체적으로 얼마나", 추적은 "이 요청이 어디서 얼마나"를 알려 줍니다. 로그에도 Trace ID를 찍어 두면 추적 화면에서 느린 구간을 찾은 뒤 그 번호로 로그를 검색할 수 있습니다.');
    if (c.prop) sum.push('스프링 부트의 기본 표본 비율(management.tracing.sampling.probability)은 0.1이라 요청 10개 가운데 1개 꼴로만 스팬을 내보냅니다. 표본으로 뽑히지 않은 요청도 Trace ID는 만들어져 로그에 찍히고 다음 서비스로 전달됩니다(traceparent의 trace-flags가 02, 뽑히면 03). 이 실습은 모든 요청을 보도록 1.0으로 두었습니다.');
    return { events: ev, summary: sum, spans: spans, total: total, ids: ids, logs: logs, mi: mi, row: [total + 'ms 남짓 (넣은 지연의 합)', c.prop ? spans[mi][0] + ' (넣은 지연 ' + own[mi] + 'ms)' : '구간 기록 없음 (로그 시각으로 짐작)', c.prop ? 'Trace ID 하나로 조회' : '서비스별 로그를 시각으로 맞춰 봄'] };
  },
  render: function (v, sim, t, H, shown) {
    var c = sim.c, last = shown[shown.length - 1], n = last ? last.snap.n : 0;
    H.table(v, ['서비스', '로그의 추적 번호', '로그 내용'], sim.logs.slice(0, Math.min(n, 5)).map(function (l, i) { return { cells: [l[0], { v: sim.ids[i], cls: c.prop ? 'good' : 'bad' }, l[1]] }; }), '각 서비스에 남은 로그');  },
  // 그림: 요청 하나가 거친 구간(스팬 일곱 개)을 시간 순서의 막대로 그린다. 막대의 길이가 그 구간이 차지한 시간이다.
  draw: function (P, sim, shown) {
    var c = sim.c, last = shown[shown.length - 1], n = last ? last.snap.n : 0, total = sim.spans[0][2], sps = sim.spans;
    // 스팬이 보이기 시작하는 단계와 닫히는 단계: DB 조회는 3단계에 닫히고, 나머지는 응답이 돌아오는 5단계에 닫힌다. 닫히기 전에는 지금까지 흐른 시간만큼 점선 막대로 그린다
    var opens = [1, 2, 2, 3, 4, 4, 5], ends = [5, 5, 5, 3, 5, 5, 5], now = [0, sps[1][1], sps[3][1], sps[3][1] + sps[3][2], sps[5][1], total][Math.min(n, 5)];
    P.size(680, 300);
    P.region('tr', 16, 16, 648, 268, c.prop ? '추적 화면: 같은 Trace ID로 묶인 스팬들' : '로그에 추적 번호가 없어 이을 수 없음');
    if (c.prop) sps.forEach(function (sp, i) {
      var y = 46 + i * 32, on = n >= opens[i], closed = n >= ends[i], slow = n >= 6 && i === sim.mi && c.slow !== 'none';
      P.text('nm' + i, 28, y + 15, sp[0], { cls: on ? '' : 'mut' });
      if (on) P.box('bar' + i, 200 + 450 * sp[1] / total, y, Math.max(4, 450 * (closed ? sp[2] : now - sp[1]) / total), 22, { cls: slow ? 'bad' : closed ? 'wait' : 'ghost' });
      P.text('ms' + i, 652, y + 15, on ? (closed ? sp[2] + 'ms' + (sp[3] ? ' (자체 ' + sp[3] + 'ms)' : '') : '진행 중') : '', { anchor: 'end', cls: slow ? 'bad' : 'mut' });
    });
    else sim.logs.forEach(function (l, i) {
      var y = 50 + i * 44, on = i < n;
      P.text('nm' + i, 28, y + 17, l[0], { cls: on ? '' : 'mut' });
      if (on) P.box('id' + i, 200, y, 260, 24, { cls: 'bad', sub: '추적 번호 ' + sim.ids[i], mono: true, center: true });
    });
    P.note(c.prop ? '막대의 위치가 시작 시각, 길이가 걸린 시간입니다. 시간은 넣은 지연으로 계산한 값이고, 실제로 잰 스팬은 처리 시간만큼 조금씩 깁니다. 안쪽 구간은 바깥 구간의 시간에 포함됩니다. 점선 막대는 아직 끝나지 않은 구간이고, 걸린 시간은 구간이 끝나야 정해집니다. 빨간 막대가 실제로 시간을 쓴 구간이며, "자체" 시간이 큰 곳이 원인입니다. 호출 구간(클라이언트 스팬)의 자체 시간은 네트워크를 오간 몇 ms뿐입니다.' : '추적 번호가 없어서 이 로그들이 같은 요청의 것인지 알 수 없습니다. 구간별 시간 기록도 없으므로 어디가 느린지 찾기 어렵습니다.');
  },
  assume: '서비스 세 개(게이트웨이, 주문, 결제)와 외부 결제사를 차례로 부르는 단순한 구조입니다. 여덟 가지 조합을 모두 실제로 실행해 대조했습니다. 세 서비스는 스프링 부트 4.1.1 서버(스프링 MVC, 내장 톰캣 11.0.24)로 띄워 RestClient로 차례로 부르고, 추적을 켤 때는 Micrometer Tracing 1.7.1과 OpenTelemetry 1.62.0 브리지(micrometer-tracing-bridge-otel)를 넣었습니다. 게이트웨이 역할은 Spring Cloud Gateway가 아니라 받은 요청을 주문 서비스로 넘기는 스프링 MVC 서버로 대신했고, 외부 결제사는 추적 라이브러리가 없는 별도 서버입니다. 느린 구간은 실제 지연으로 만들었습니다(DB 조회는 MySQL 8.4.11의 SELECT SLEEP, 결제 서비스 내부와 외부 결제사는 그만큼 기다림). 조합마다 요청 다섯 개로 서버를 데운 뒤 이어서 보낸 요청 다섯 개가 모두 같은 결과를 냈습니다. 화면의 시간은 넣은 지연 값이고, 실제로 잰 응답 시간은 처리 시간만큼 조금 더 깁니다(이 컴퓨터에서 30~110ms). 가장 오래 걸린 구간은 실제 스팬의 자체 시간(스팬 시간에서 자식 스팬 시간을 뺀 값)으로 확인했습니다. 추적 수집기(Zipkin 등)는 띄우지 않고, OpenTelemetry SDK가 내보내는 스팬을 SpanExporter 빈으로 받아 파일에 적어 확인했습니다. 표본 비율은 1.0으로 두었고(기본값 0.1), 추적 번호를 전달하지 않는 조합은 추적 라이브러리 없이 띄웠습니다. Trace ID 값(4bf92f35…)과 traceparent의 값은 예시이며, 실제로는 요청마다 무작위로 정해집니다. traceparent의 형식은 W3C Trace Context 표준을 따릅니다.',
});
