// "분산 추적"(trace) 실습: 모형의 결과 표와 실제 실행(trace_run.js가 만든 trace_probe.out.txt)을 여덟 가지 조합에서 대조한다.
//   결과로 삼는 요청은 조합마다 다섯 개(데우는 요청 다섯 개 뒤)이며, 다섯 개 모두 아래를 만족해야 일치로 센다.
//   전체 응답 시간  : 모형의 "넣은 지연의 합"이 실행에 넣은 지연의 합과 같고, 실제로 잰 응답 시간이 그 이상이며 200ms를 넘게 차이 나지 않는다.
//   가장 오래 걸린 구간: 추적을 켠 조합은 실제 스팬 일곱 개 가운데 자체 시간(스팬 시간 - 자식 스팬 시간)이 가장 긴 것이 모형의 구간과 같고,
//                     그 자체 시간이 넣은 지연 이상, 넣은 지연 + 150ms 이하. 끈 조합은 내보낸 스팬이 없고 로그에 추적 번호가 없다.
//   원인을 찾는 방법  : 켠 조합은 스팬 일곱 개가 한 Trace ID로 묶이고 부모 관계가 모형의 호출 관계와 같으며, 로그 다섯 줄과 traceparent 헤더가 모두 같은 Trace ID를 지닌다.
//                     끈 조합은 traceparent 헤더가 없고 로그 다섯 줄에 추적 번호가 없다.
'use strict';
const fs = require('fs'), path = require('path');
const { load, combos } = require('../model_rows.js');
const lesson = load('trace');
const real = fs.readFileSync(path.join(__dirname, 'trace_probe.out.txt'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
const KEY = ['gateway SERVER', 'gateway CLIENT', 'order SERVER', 'order INTERNAL', 'order CLIENT', 'payment SERVER', 'payment CLIENT'];
const PARENT = [-1, 0, 1, 2, 2, 4, 5];   // 모형의 호출 관계: 각 스팬의 부모 스팬 번호
let ok = 0, n = 0;
for (const c of combos(lesson)) {
  const sim = lesson.simulate(Object.assign({}, c)), row = sim.row;
  const x = real.find(e => e.c && e.c.slow === c.slow && e.c.prop === c.prop); n++;
  if (!x) { console.log('실행 결과 없음', JSON.stringify(c)); continue; }
  const R = x.r, bad = [];
  if (sim.total !== R.sumDelay) bad.push('넣은 지연의 합 ' + sim.total + ' != ' + R.sumDelay);
  if (row[0] !== sim.total + 'ms 남짓 (넣은 지연의 합)') bad.push('1열 ' + row[0]);
  if (!c.prop && R.exportedSpans !== 0) bad.push('추적을 끈 조합에서 스팬 ' + R.exportedSpans + '개');
  // 결과로 삼은 요청 다섯 개가 모두 같은 결과를 내야 한다
  const cols = R.runs.map((r, j) => {
    const tag = '요청 ' + (j + 1) + ': ';
    if (!(r.totalMs >= R.sumDelay && r.totalMs <= R.sumDelay + 200)) bad.push(tag + '응답 시간 ' + r.totalMs + 'ms가 넣은 지연 ' + R.sumDelay + 'ms 남짓이 아님');
    let col2 = '?', col3 = '?';
    if (c.prop) {
      const sp = r.spans, byKey = KEY.map(k => sp.filter(s => s.service + ' ' + s.kind === k));
      if (sp.length !== sim.spans.length || byKey.some(q => q.length !== 1)) { bad.push(tag + '스팬 ' + sp.length + '개: ' + sp.map(s => s.service + ' ' + s.kind + ' ' + s.name).join(', ')); return [col2, col3]; }
      const S = byKey.map(q => q[0]);
      S.forEach((s, i) => { const want = PARENT[i] < 0 ? '0000000000000000' : S[PARENT[i]].spanId; if (s.parent !== want) bad.push(tag + KEY[i] + '의 부모가 다름'); if (s.sampled !== true) bad.push(tag + KEY[i] + ' 표본 아님'); });
      const mx = S.reduce((m, s, i) => s.selfMs > S[m].selfMs ? i : m, 0);
      col2 = sim.spans[mx][0] + ' (넣은 지연 ' + sim.spans[mx][3] + 'ms)';
      if (!(S[mx].selfMs >= sim.spans[mx][3] && S[mx].selfMs <= sim.spans[mx][3] + 150)) bad.push(tag + '자체 시간 ' + S[mx].selfMs + 'ms가 넣은 지연 ' + sim.spans[mx][3] + 'ms 남짓이 아님');
      const tid = r.traceId, hdr = k => (r.headers[k] || '').match(/traceparent=00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})/);
      const same = sp.every(s => s.traceId === tid) && r.logs.length === 5 && r.logs.every((l, i) => l.traceId === tid && l.msg === sim.logs[i][1]);
      const h = [['order', 1], ['payment', 4], ['pg', 6]].every(([k, i]) => { const m = hdr(k); return m && m[1] === tid && m[2] === S[i].spanId && m[3] === '03'; }) && /traceparent=null/.test(r.headers.gateway);
      if (!same) bad.push(tag + 'Trace ID가 한 가지가 아니거나 로그가 다름');
      if (!h) bad.push(tag + 'traceparent 헤더가 호출 구간과 맞지 않음');
      if (same && h) col3 = 'Trace ID 하나로 조회';
    } else {
      const noHdr = Object.values(r.headers).every(v => /traceparent=null/.test(v)), noId = r.logs.length === 5 && r.logs.every((l, i) => l.traceId === '' && l.msg === sim.logs[i][1]);
      if (!noHdr || !noId) bad.push(tag + '추적 번호가 남아 있거나 로그가 다름');
      if (R.exportedSpans === 0) col2 = '구간 기록 없음 (로그 시각으로 짐작)';
      if (noHdr && noId) col3 = '서비스별 로그를 시각으로 맞춰 봄';
    }
    return [col2, col3];
  });
  const col2 = cols.every(q => q[0] === cols[0][0]) ? cols[0][0] : '요청마다 다름', col3 = cols.every(q => q[1] === cols[0][1]) ? cols[0][1] : '요청마다 다름';
  if (col2 !== row[1]) bad.push('2열 모형 ' + row[1] + ' / 실행 ' + col2);
  if (col3 !== row[2]) bad.push('3열 모형 ' + row[2] + ' / 실행 ' + col3);
  if (bad.length) console.log('불일치', JSON.stringify(c), bad.join('; ')); else ok++;
  console.log((bad.length ? 'X ' : 'O ') + c.slow + '|' + c.prop + ' => ' + row.join(' | ') + '   (요청 다섯 개의 실제 응답 ' + R.runs.map(r => r.totalMs).join('/') + 'ms' + (c.prop ? ', 스팬 ' + R.runs.map(r => r.spans.length).join('/') + '개, 가장 긴 자체 시간 ' + R.runs.map(r => Math.max(...r.spans.map(s => s.selfMs))).join('/') + 'ms' : '') + ')');
}
const ex = real.find(e => e.extra === 'default-sampling');
if (ex) console.log('덧붙임(표본 비율 기본값 0.1, 요청 ' + ex.requests + '개): trace-flags ' + JSON.stringify(ex.traceFlags) + ', 내보낸 스팬 ' + ex.exportedSpans + '개(추적 ' + ex.exportedTraces + '개), Trace ID가 찍힌 게이트웨이 로그 ' + ex.gatewayLogWithTraceId + '줄');
const my = real.find(e => e.mysql); if (my) console.log('MySQL ' + my.mysql);
console.log('일치 ' + ok + ' / ' + n);
