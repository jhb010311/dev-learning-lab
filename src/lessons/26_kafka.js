Lab.register({
  id: 'kafka', nav: 'Kafka 파티션과 컨슈머', cat: '메시지 큐', mode: 'step',
  title: '컨슈머를 늘렸는데 왜 처리량이 그대로인가',
  why: '흔한 메시지 큐는 소비자가 처리한 메시지를 지워서 다른 시스템이 같은 메시지를 다시 읽기 어렵고, 소비자를 여러 개 붙이면 처리 순서가 섞인다. Kafka는 토픽을 여러 파티션으로 나눠 파티션마다 순서를 지키면서 컨슈머들이 나눠 읽게 하고, 읽었다고 메시지를 지우지 않아 컨슈머 그룹마다 따로 읽을 수 있게 했다.',
  use: '주문 이벤트 하나를 결제·배송·알림 서비스가 각자 받아 처리하는 구조, 클릭과 로그처럼 초당 많이 쌓이는 기록을 모으는 곳에 쓴다. 같은 주문의 이벤트처럼 순서가 중요한 메시지는 같은 키를 붙여 같은 파티션으로 보낸다. 메시지가 적고 작업 분배만 필요하면 RabbitMQ 같은 큐를 쓰기도 한다.',
  intro: '토픽은 여러 파티션으로 나뉘고, 같은 그룹의 컨슈머들이 파티션을 나눠 맡습니다. 파티션 하나는 그룹 안에서 한 컨슈머만 읽을 수 있습니다.',
  terms: ['Kafka의 토픽, 파티션, 오프셋', '컨슈머 그룹과 리밸런싱', 'Consumer Lag', '메시지 전달 보장', '메시지 큐', '멱등성과 멱등키'], ranks: ['mq', 'msa'],
  controls: [
    { id: 'p', label: '파티션 수', type: 'range', min: 1, max: 6, value: 3, fmt: function (v) { return v + '개'; } },
    { id: 'c', label: '컨슈머 수 (같은 그룹)', type: 'range', min: 1, max: 6, value: 2, fmt: function (v) { return v + '개'; } },
    { id: 'r', label: '초당 들어오는 메시지', type: 'range', min: 30, max: 300, step: 30, value: 120, fmt: function (v) { return v + '건'; } },
    { id: 'k', label: '컨슈머 하나가 초당 처리하는 양', type: 'range', min: 10, max: 100, step: 10, value: 50, fmt: function (v) { return v + '건'; } },
    { id: 'commit', label: '오프셋을 커밋하는 시점', type: 'select', value: 'after', options: [['after', '메시지를 처리한 뒤에 커밋'], ['before', '메시지를 처리하기 전에 커밋']] },
    { id: 'crash', label: '컨슈머 하나가 처리 도중 죽는다', type: 'check', value: false },
  ],
  presets: [
    { t: '처음 설정으로', q: '파티션 3개에 컨슈머 2개를 두고 초당 120건이 들어오는데 컨슈머 하나가 초당 50건을 처리하면 어떻게 되나', d: '파티션 3개에 컨슈머 2개. 처리 능력이 모자라 메시지가 밀립니다.', v: { p: 3, c: 2, r: 120, k: 50, commit: 'after', crash: false } },
    { t: '컨슈머를 3개로', q: '컨슈머 수를 3개로 늘리면', d: '파티션마다 컨슈머가 하나씩 붙어 밀림이 사라집니다.', v: { p: 3, c: 3, r: 120, k: 50, commit: 'after', crash: false } },
    { t: '컨슈머를 6개로 늘려도', q: '파티션은 3개 그대로 두고 컨슈머를 6개로, 초당 들어오는 메시지를 240건으로 늘리면', d: '파티션이 3개뿐이라 3개는 할 일이 없습니다.', v: { p: 3, c: 6, r: 240, k: 50, commit: 'after', crash: false } },
    { t: '파티션도 6개로', q: '컨슈머 6개에 초당 240건이 들어오는데 파티션 수도 6개로 늘리면', d: '이제 6개가 모두 일합니다.', v: { p: 6, c: 6, r: 240, k: 50, commit: 'after', crash: false } },
    { t: '처리 도중 컨슈머가 죽으면 (처리 후 커밋)', q: '메시지를 처리한 뒤에 오프셋을 커밋하는 상태에서 컨슈머 3개 중 하나가 처리 도중 죽으면', d: '다른 컨슈머가 이어받으면서 일부를 다시 처리합니다.', v: { p: 3, c: 3, r: 120, k: 50, commit: 'after', crash: true } },
    { t: '처리 도중 컨슈머가 죽으면 (처리 전 커밋)', q: '메시지를 처리하기 전에 오프셋을 커밋하는데 컨슈머 3개 중 하나가 처리 도중 죽으면', d: '이미 커밋된 메시지는 처리되지 않은 채 건너뜁니다.', v: { p: 3, c: 3, r: 120, k: 50, commit: 'before', crash: true } },
  ],
  code: function (c) {
    return '// 메서드 안의 줄만 보임 (consumer를 만드는 줄, 예시로 만든 Order·handle의 선언, 클래스와 import는 생략)\n// 토픽 orders: 파티션 ' + c.p + '개\n// 컨슈머 그룹 order-service: 컨슈머 ' + c.c + '개\n\nwhile (true) {\n    ConsumerRecords<String, Order> records = consumer.poll(Duration.ofMillis(500));\n' + (c.commit === 'before' ? '    consumer.commitSync();               // 먼저 "여기까지 읽었다"고 기록\n    for (var r : records) {\n        handle(r.value());               // 그다음 처리\n    }\n' : '    for (var r : records) {\n        handle(r.value());               // 먼저 처리\n    }\n    consumer.commitSync();               // 그다음 "여기까지 읽었다"고 기록\n') + '}';
  },
  label: function (c) { return '파티션 ' + c.p + ' · 컨슈머 ' + c.c + ' · 유입 ' + c.r + ' · 처리 ' + c.k + ' · ' + (c.commit === 'after' ? '처리 후 커밋' : '처리 전 커밋') + (c.crash ? ' · 장애' : ''); },
  columns: ['초당 처리량', '10초 뒤 밀린 메시지', '노는 컨슈머', '중복 처리', '유실'],
  // 파티션 배정: kafka-clients의 기본 배정 방식(RangeAssignor)이 실제 실행에서 준 결과와 같게, 파티션을 번호 차례로 묶어 앞 컨슈머부터 나눈다
  assign: function (P, cons) { var own = [], n = cons.length, base = Math.floor(P / n), extra = P % n; for (var i = 0; i < n; i++) for (var j = 0; j < base + (i < extra ? 1 : 0); j++) own.push(cons[i]); return own; },
  calc: function (c, cons) {
    var own = this.assign(c.p, cons), per = c.r / c.p, parts = [], cs = [], total = 0, lag = 0, i;
    for (i = 0; i < c.p; i++) parts.push({ id: i, own: own[i], inflow: per });
    cons.forEach(function (x) { var m = own.filter(function (y) { return y === x; }).length, inflow = m * per, done = Math.min(inflow, c.k), l = Math.round((inflow - done) * 10); cs.push({ id: x, n: m, inflow: inflow, done: done, lag: l }); total += done; lag += l; });
    var idle = cons.filter(function (x) { return own.indexOf(x) < 0; }); return { parts: parts, cs: cs, total: Math.round(total), lag: lag, idle: idle, cons: cons.slice() };
  },
  simulate: function (c) {
    var ev = [], cons = [], sum = [], dup = 0, lost = 0;
    for (var i = 1; i <= c.c; i++) cons.push(i);
    var A = this.calc(c, cons), cur = A, note = '';
    function push(s, k, stage) { ev.push({ s: s, k: k, snap: { st: cur, stage: stage, note: note } }); }
    push('컨슈머 ' + c.c + '개가 같은 그룹으로 토픽을 구독합니다. 파티션 ' + c.p + '개를 컨슈머들이 나눠 맡습니다(배정은 그룹 코디네이터가 조율합니다). 이 실행의 배정 방식(kafka-clients의 기본값인 RangeAssignor)은 파티션을 번호 차례로 묶어 컨슈머 1번부터 나눠 줍니다. 파티션 하나는 그룹 안에서 한 컨슈머만 맡습니다.' + (A.idle.length ? ' 파티션보다 컨슈머가 많아서 컨슈머 ' + A.idle.join(', ') + '번은 맡을 파티션이 없습니다.' : ''), A.idle.length ? 'bad' : '', 1);
    push('메시지가 초당 ' + c.r + '건 들어와 파티션마다 ' + Math.round(c.r / c.p) + '건씩 쌓입니다(파티션마다 같은 양이 들어온다고 가정). 컨슈머는 하나당 초당 ' + c.k + '건을 처리하고, 파티션을 여러 개 맡아도 처리 능력은 그대로입니다. 맡은 파티션들에 들어오는 양을 합친 것이 ' + c.k + '건을 넘는 컨슈머는 넘는 만큼 밀립니다. 그룹 전체의 처리량은 초당 ' + A.total + '건입니다.', A.total < c.r ? 'bad' : 'good', 2);
    push('10초가 지났습니다. ' + (A.lag ? '처리가 유입을 따라가지 못해 메시지 ' + A.lag + '건이 읽히지 않은 채 밀려 있습니다(컨슈머 랙). 이 상태가 계속되면 랙은 끝없이 늘어납니다.' : '모든 파티션에서 들어오는 만큼 처리하고 있어 밀린 메시지가 없습니다.'), A.lag ? 'bad' : 'good', 3);
    if (c.crash) {
      var dead = cons[0], after = c.commit === 'after';
      note = '컨슈머 ' + dead + '번: 다음 메시지 다섯 건을 가져옴. 그중 앞의 세 건을 처리한 시점에 죽음. 커밋된 위치는 ' + (after ? '다섯 건의 맨 앞 (이번에 읽은 것은 아직 커밋 전)' : '다섯 건의 바로 뒤 (처리 전에 이미 커밋)');
      push('컨슈머 ' + dead + '번이 다음 메시지 다섯 건을 가져와 세 건을 처리한 순간 죽었습니다. ' + (after ? '처리를 다 끝낸 뒤 커밋할 예정이었으므로, 브로커에 기록된 위치는 아직 이 다섯 건의 맨 앞입니다.' : '처리하기 전에 먼저 커밋했으므로, 브로커에는 이미 이 다섯 건의 바로 뒤까지 읽었다고 기록돼 있습니다.'), 'bad', 4);
      var rest = cons.slice(1);
      if (!rest.length) { cur = { parts: A.parts.map(function (p) { return { id: p.id, own: null, inflow: p.inflow }; }), cs: [], total: 0, lag: c.r * 10, idle: [], cons: [] }; push('남은 컨슈머가 없습니다. 아무도 읽지 않으므로 메시지는 브로커에 계속 쌓이기만 합니다(10초 동안 ' + c.r * 10 + '건이 더 밀립니다). 메시지는 사라지지 않고 보관 기간 동안 남아 있어, 컨슈머가 다시 뜨면 이어서 읽습니다.', 'bad', 5); }
      else { cur = this.calc(c, rest); push('브로커가 컨슈머 ' + dead + '번의 응답이 끊긴 것을 감지하고 파티션을 다시 나눕니다(리밸런싱). 리밸런싱 중에는 소비가 잠시 멈춥니다(멈추는 범위는 배정 방식에 따라 다릅니다). 남은 컨슈머 ' + rest.length + '개가 파티션을 나눠 맡아 처리량은 초당 ' + cur.total + '건이 됩니다' + (cur.lag ? '(이 배정으로 10초가 지나면 ' + cur.lag + '건이 밀립니다).' : '.'), cur.total < c.r ? 'bad' : '', 5); }
      if (after) { dup = 3; push((rest.length ? '파티션을 이어받은 컨슈머는' : '컨슈머가 다시 뜨면') + ' 마지막으로 커밋된 위치인 그 다섯 건의 맨 앞부터 다시 읽습니다. 앞의 세 건은 이미 처리된 메시지인데 한 번 더 처리됩니다. 유실은 없지만 중복이 3건 생겼습니다(최소 한 번 전달).', 'bad', 6); }
      else { lost = 2; push((rest.length ? '파티션을 이어받은 컨슈머는' : '컨슈머가 다시 뜨면') + ' 커밋된 위치인 그 다섯 건의 바로 뒤부터 읽습니다. 다섯 건 가운데 뒤의 두 건은 커밋만 되고 처리되지 않았는데, 아무도 다시 읽지 않습니다. 중복은 없지만 2건이 유실됐습니다(최대 한 번 전달).', 'bad', 6); }
    }
    if (A.idle.length) sum.push('한 그룹에서 동시에 일할 수 있는 컨슈머 수는 파티션 수를 넘지 못합니다. 처리량을 더 올리려면 파티션부터 늘려야 합니다. 파티션은 늘릴 수는 있어도 줄일 수 없고, 늘리면 같은 키의 메시지가 가는 파티션이 바뀔 수 있습니다.');
    else if (A.lag) sum.push('랙이 쌓입니다. 컨슈머를 파티션 수까지 늘리거나, 컨슈머 하나의 처리 속도를 올려야 합니다. 랙은 컨슈머가 따라가고 있는지를 보여 주는 핵심 지표입니다.');
    if (c.crash) sum.push(c.commit === 'after' ? '처리 후 커밋은 메시지를 잃지 않는 대신 같은 메시지를 두 번 처리할 수 있습니다. 실무에서는 대부분 이 방식을 쓰고, 중복이 와도 결과가 같도록 컨슈머를 멱등하게 만듭니다(예: 처리한 메시지 ID를 기록해 두고 걸러내기).' : '처리 전 커밋은 중복이 없는 대신 메시지를 잃을 수 있습니다. 조금 빠져도 되는 로그나 통계에만 씁니다.');
    sum.push('순서는 같은 파티션 안에서만 보장됩니다. 같은 주문의 이벤트를 순서대로 처리해야 하면 주문 ID를 키로 줘서 같은 파티션에 들어가게 합니다.');
    return { events: ev, summary: sum, row: [A.total + '건', A.lag + '건', A.idle.length + '개', dup + '건', lost + '건'] };
  },
  render: function (v, sim, t, H, shown) {
    var c = sim.c, last = shown[shown.length - 1], s = last ? last.snap : null;
    if (!s) { H.text(v, '실행을 누르면 파티션 배정부터 시작합니다.'); return; }
    var st = s.st, show = s.stage >= 2, lagOn = s.stage >= 3;
    H.table(v, ['파티션', '담당 컨슈머', '초당 유입'], st.parts.map(function (p) { return { cells: ['파티션 ' + p.id, { v: p.own ? '컨슈머 ' + p.own : '없음', cls: p.own ? '' : 'bad' }, show ? Math.round(p.inflow) + '건' : '-'] }; }), '토픽 orders');
    H.title(v, '컨슈머 그룹'); var ln = H.lanes(v);
    for (var i = 1; i <= c.c; i++) { var mine = st.parts.filter(function (p) { return p.own === i; }), alive = st.cons.indexOf(i) >= 0;
      if (!alive) H.lane(ln, '컨슈머 ' + i, '죽음', 'bad');
      else if (!mine.length) H.lane(ln, '컨슈머 ' + i, '맡은 파티션 없음 (대기)', 'none');
      else { var inflow = mine.length * c.r / c.p, me = st.cs.filter(function (x) { return x.id === i; })[0]; H.lane(ln, '컨슈머 ' + i, '파티션 ' + mine.map(function (p) { return p.id; }).join(', ') + ' 담당' + (show ? ' · 유입 ' + Math.round(inflow) + '건 / 처리 능력 ' + c.k + '건' : '') + (lagOn ? ' · 10초 뒤 밀린 메시지 ' + me.lag + '건' : ''), show && inflow > c.k ? 'bad' : '', show ? Math.min(1, inflow / c.k) : undefined); } }
    if (s.note) H.text(v, s.note);
  },
  // 그림: 왼쪽에 토픽의 파티션, 오른쪽에 컨슈머 그룹. 화살표는 "이 파티션을 이 컨슈머가 맡는다"는 뜻.
  draw: function (P, sim, shown) {
    var c = sim.c, last = shown[shown.length - 1], s = last ? last.snap : null, st = s ? s.st : { parts: [], cons: [] }, stage = s ? s.stage : 0, rows = Math.max(c.p, c.c), rh = 42 + rows * 42;
    P.size(680, rh + 32);
    P.region('topic', 16, 16, 340, rh, '토픽 orders (파티션 ' + c.p + '개)');
    P.region('group', 430, 16, 234, rh, '컨슈머 그룹');
    if (!s) { P.text('hint', 186, 16 + rh / 2, '실행을 누르면 파티션을 나눠 줍니다', { cls: 'mut', anchor: 'middle' }); }
    st.parts.forEach(function (p, i) {
      P.box('pt' + p.id, 28, 52 + i * 42, 316, 34, { cls: !p.own ? 'bad' : 'wait', title: '파티션 ' + p.id, right: !p.own ? '읽는 컨슈머 없음' : stage >= 2 ? '초당 ' + Math.round(p.inflow) + '건 들어옴' : '' });
      if (p.own) P.arrow('own' + p.id, 'pt' + p.id + ':r', 'cs' + p.own + ':l', { cls: 'mut' });
    });
    for (var j = 1; j <= c.c; j++) {
      var alive = st.cons.indexOf(j) >= 0, mine = st.parts.filter(function (p) { return p.own === j; }), load = mine.length * c.r / c.p, me = (st.cs || []).filter(function (x) { return x.id === j; })[0], lg = me ? me.lag : 0;
      P.box('cs' + j, 442, 52 + (j - 1) * 42, 210, 34, { cls: s && !alive ? 'bad' : !mine.length ? 'ghost' : stage < 2 ? 'wait' : load > c.k ? 'hot' : 'good', title: '컨슈머 ' + j, right: s && !alive ? '죽음' : !mine.length ? '맡은 파티션 없음' : stage >= 3 && lg ? '밀린 메시지 ' + lg + '건' : stage >= 2 ? '초당 ' + c.k + '건 처리' : mine.length + '개 담당' });
    }
    P.note('화살표는 파티션을 맡은 컨슈머를 가리킵니다. 파티션 하나는 한 컨슈머만 맡으므로, 파티션보다 컨슈머가 많으면 남는 컨슈머(점선)는 할 일이 없습니다. 노란 컨슈머는 들어오는 양이 처리 능력보다 많아 밀리고 있습니다.');
  },
  assume: '324가지 조합(파티션 1·3·6개, 컨슈머 1·2·6개, 초당 유입 30·120·300건, 초당 처리 10·50·100건, 커밋 시점 2가지, 장애 유무)을 실제 Kafka로 실행해 대조했습니다. 브로커는 Apache Kafka 4.1.1(Docker 이미지 apache/kafka:4.1.1, 브로커 1대, 이 컴퓨터의 127.0.0.1 안에서만), 클라이언트는 kafka-clients 4.2.1, JDK 21.0.12.1입니다. 실행할 때마다 같은 수가 나오도록 시간을 건수로 옮겼습니다. "초당 r건이 10초 동안 들어온다"는 토픽에 r×10건을 파티션마다 같은 수로 넣는 것으로(프로듀서가 파티션 번호를 직접 지정), "컨슈머 하나가 초당 k건을 처리한다"는 컨슈머마다 k×10건까지만 처리하고 멈추게 하는 것으로 했습니다. 그래서 초당 처리량은 컨슈머들이 실제로 처리한 건수를 10으로 나눈 값이고, 밀린 메시지는 그때 브로커가 가진 끝 오프셋에서 커밋된 오프셋을 뺀 값의 합입니다. 컨슈머의 반복문은 화면의 코드와 같은 모양(poll, handle, commitSync)이고, 설정은 enable.auto.commit=false, auto.offset.reset=earliest, max.poll.records=5(한 번의 poll이 5건), session.timeout.ms=6000, heartbeat.interval.ms=1500이며 나머지는 기본값입니다. 파티션 배정은 kafka-clients 4.2.1의 기본 설정에서 나온 결과입니다(group.protocol=classic이고, 브로커가 알려 준 배정 방식 이름은 range). 이 방식은 파티션을 번호 차례로 묶어 client.id가 앞서는 컨슈머부터 나눠 주었습니다(파티션 3개에 컨슈머 2개면 1번이 파티션 0과 1, 2번이 파티션 2). 배정 방식을 바꾸거나(예: CooperativeStickyAssignor) 새 컨슈머 그룹 프로토콜(group.protocol=consumer)을 쓰면 어느 컨슈머가 어느 파티션을 맡는지와 리밸런싱 때 멈추는 범위가 달라질 수 있고, 그 경우는 실행하지 않았습니다. 한 컨슈머가 파티션을 여러 개 맡았을 때 처리 능력이 파티션 사이에 어떻게 나뉘는지는 메시지를 가져오는 순서에 달려 있어, 화면에는 컨슈머별 합계만 보였습니다. 이 실행에서는 미리 넣어 둔 메시지를 읽었기 때문에 번호가 앞선 파티션부터 비워졌습니다. 장애 조합은 컨슈머 1번을 따로 띄운 자바 프로세스로 두고, 5건을 가져와 3건째를 처리한 직후 프로세스를 그대로 끝냈습니다(close도 그룹을 떠난다는 요청도 없음). 그 뒤 브로커의 커밋 오프셋이 처리 후 커밋에서는 가져온 5건의 맨 앞, 처리 전 커밋에서는 5건의 바로 뒤인 것을 확인했습니다. 브로커는 3.7~7.2초 뒤 그 컨슈머를 그룹에서 빼고 리밸런싱을 마쳤습니다(session.timeout.ms를 기본값 45초에서 6초로 줄인 실행이고, 이 시간은 실행할 때마다 달라집니다). 이때 남은 컨슈머는 맡고 있던 파티션을 모두 내려놓았다가 새로 배정받았습니다(ConsumerRebalanceListener의 onPartitionsRevoked로 확인). 이어받은 컨슈머가 그 파티션에서 처음 처리한 오프셋은 커밋된 위치와 같았고, 밀린 것을 끝까지 처리하게 한 뒤 모든 handle 기록을 세어 처리 후 커밋에서는 중복 3건(앞의 세 건), 처리 전 커밋에서는 유실 2건(뒤의 두 건)을 확인했습니다. 재배정 뒤의 처리량과 밀리는 양은, 밀린 것을 모두 비운 다음 새 배정으로 10초치를 한 번 더 넣어 잰 값과 대조했습니다. 컨슈머가 하나뿐인 장애 조합에서는 그룹이 비는 것, 10초치를 더 넣자 랙이 그만큼 늘어난 것, 컨슈머를 다시 띄우자 커밋된 위치부터 읽은 것을 확인했습니다. 리밸런싱에 걸리는 시간과 그동안의 지연은 화면에 수치로 넣지 않았습니다. 한 파티션 안에서 처리 순서가 오프셋 순서와 같았던 것, 파티션 수를 3개에서 2개로 줄이려 하면 InvalidPartitionsException이 나고 6개로 늘리는 것은 되는 것, 키가 같은 메시지는 같은 파티션으로 가고 파티션을 3개에서 6개로 늘리자 키 10개 가운데 6개의 파티션이 바뀐 것도 실행으로 확인했습니다. 메시지가 보관 기간 동안 남는다는 것과 전달 보장의 이름(최소 한 번, 최대 한 번)은 Kafka 공식 문서를 따랐습니다. 대조는 verify/net/cmp_kafka.js가 합니다.',
});
