// "재시도와 멱등성" 실습을 실제 실행 결과와 대조한다. 사용: node verify/spring/cmp_idem.js
// (실행 결과를 새로 만들려면 먼저 node verify/spring/idem_run.js. Docker가 필요하고 10분쯤 걸린다)
//  idem_probe.out.txt: 화면의 요청을 curl이 스프링 부트 4.1.1 서버에 보내고, 리눅스 커널의 방화벽(iptables)이 처음 n개 연결의 요청 또는 응답 패킷을 버린 결과다.
//  curl은 3초 안에 응답이 없으면 같은 요청을 다시 보낸다(--max-time 3 --retry). 대역은 없다.
//  아흔 조합(요청 5 × 유실 3 × 횟수 1·2·3 × 멱등키)마다 비교하는 것
//   1. 표 네 칸: 보낸 횟수(서버가 받은 연결 수), 서버가 실행한 횟수, 서버 상태(DB에 남은 주문), 한 번 실행한 것과 같은가(유실 없이 한 번 보낸 실제 결과와 비교)
//   2. 요청 기록 표의 줄마다: 서버에 닿았는지, 실행했는지(멱등키로 건너뛰었는지), 서버가 만든 응답, 그 응답이 사라졌는지
//   3. 서버가 기억하는 멱등키와 저장된 응답, 화면의 요청에 멱등키 헤더가 들어갔는지
//   4. 실행 쪽의 앞뒤가 맞는지: curl이 센 재전송 수 + 1 = 연결 수, 시간 초과는 유실 횟수만큼이고 3초씩, 요청 유실이면 서버 프로그램에 닿은 수가 그만큼 적음
//   5. 보낸 요청이 지금 화면의 요청과 같은지
const fs = require('fs'), path = require('path');
const { load, combos } = require('../model_rows.js');
const lesson = load('idem');
const lines = fs.readFileSync(path.join(__dirname, 'idem_probe.out.txt'), 'utf8').split(/\r?\n/).filter(Boolean);
console.log(lines[0]);
const real = {};
for (const ln of lines) {
  if (ln[0] === '#') continue;
  const i = ln.indexOf(' => '), f = {}; let rest = ln.slice(i + 4);
  // request=... 안에는 | 가 없지만 본문에 = 가 있으므로, 첫 칸은 따로 떼고 나머지를 나눈다
  const j = rest.indexOf('|sent='); f.request = rest.slice('request='.length, j); rest = rest.slice(j + 1);
  rest.split('|').forEach(p => { const x = p.indexOf('='); f[p.slice(0, x)] = p.slice(x + 1); });
  real[ln.slice(0, i)] = f;
}
function screenRequest(c) {
  const code = lesson.code(c), [head, body] = code.slice(0, code.indexOf('\n// 클라이언트')).split('\n\n'), hl = head.split('\n'), m = /^(\w+) (\S+) HTTP\/1\.1$/.exec(hl[0]);
  return m[1] + ' ' + m[2] + ' [' + hl.slice(1).filter(Boolean).join(', ') + '] ' + (body || '').trim();
}
const stateText = o => (o ? o.split(',').map(x => { const p = x.split(':'); return '주문 ' + p[0] + ' 수량 ' + p[2]; }).join(', ') : '주문 없음');
// 서버가 만든 응답을 화면의 글로
function resText(m, status, detail) {
  const v = detail.split('=')[1];
  if (m === 'GET' && status === '200') return '200 OK (주문 1: 수량 ' + v + ')';
  if ((m === 'PUT' || m === 'PATCH') && status === '200') return '200 OK (수량 ' + v + ')';
  if (m === 'DELETE') return status === '204' ? '204 No Content' : status === '404' ? '404 Not Found (이미 없음)' : '? ' + status;
  if (m === 'POST' && status === '201') return '201 Created (주문 ' + v + ')';
  return '? ' + status + ' ' + detail;
}
// 저장된 멱등키의 응답: 7f3a9c12>201>{"id":2,"item":"키보드","quantity":2}
function savedText(m, keys) {
  if (!keys) return null;
  const p = keys.split('>'), b = JSON.parse(p.slice(2).join('>'));
  return { key: p[0], text: m === 'POST' ? p[1] + ' Created (주문 ' + b.id + ')' : p[1] + ' OK (수량 ' + b.quantity + ')' };
}

let ok = 0; const all = combos(lesson, { n: [1, 2, 3] });
for (const c of all) {
  const k = c.m + '|' + c.lost + '|' + c.n + '|' + c.key, o = real[k], base = real[c.m + '|none|1|false'], errs = [];
  if (!o || !base) { console.log('실행 결과 없음: ' + k); continue; }
  const sim = lesson.simulate(Object.assign({}, c)), losses = c.lost === 'none' ? 0 : c.n, useKey = c.key && (c.m === 'POST' || c.m === 'PATCH'), sent = +o.sent;
  // 1. 표
  const actual = [sent + '번', o.executed + '번', stateText(o.orders), o.orders === base.orders ? '같음' : '다름'];
  if (JSON.stringify(sim.row) !== JSON.stringify(actual)) errs.push('표\n   모형 ' + sim.row.join(' | ') + '\n   실제 ' + actual.join(' | '));
  // 2. 요청 기록
  const log = o.log ? o.log.split(';').map(x => { const p = x.split(':'); return { m: p[0], kind: p[1], status: p[2], detail: p.slice(3).join(':') }; }) : [], saved = savedText(c.m, o.keys), rows = [];
  let li = 0, lastStatus = '';
  for (let a = 1; a <= sent; a++) {
    if (c.lost === 'req' && a <= losses) { rows.push([String(a), '서버에 도착 못 함', '응답 없음 (타임아웃)']); continue; }
    const e = log[li++]; if (!e) { rows.push([String(a), '기록 없음', '']); continue; }
    const txt = e.kind === 'replay' ? (saved ? saved.text : '?') : resText(e.m, e.status, e.detail); lastStatus = e.status;
    rows.push([String(a), e.kind === 'replay' ? '처리하지 않음 (이미 본 멱등키)' : '실행함', txt + (c.lost === 'res' && a <= losses ? ' → 응답이 사라짐' : '')]);
  }
  const last = sim.events[sim.events.length - 1].snap, mrows = last.rows.map(r => [r.cells[0], r.cells[1], r.cells[2].v]);
  if (JSON.stringify(mrows) !== JSON.stringify(rows)) errs.push('요청 기록\n   모형 ' + JSON.stringify(mrows) + '\n   실제 ' + JSON.stringify(rows));
  if (li !== log.length) errs.push('서버 기록이 남음 ' + o.log);
  if (o.final !== lastStatus) errs.push('마지막에 클라이언트가 받은 응답 ' + o.final + ' / 서버가 마지막에 만든 응답 ' + lastStatus);
  // 3. 멱등키
  if ((last.saved || null) !== (saved ? saved.text : null)) errs.push('저장된 응답 모형 ' + last.saved + ' / 실제 ' + (saved && saved.text));
  if (saved && saved.key !== '7f3a9c12') errs.push('멱등키 ' + saved.key);
  if (/Idempotency-Key: 7f3a9c12/.test(o.request) !== useKey || !!saved !== useKey) errs.push('멱등키 헤더 ' + o.request);
  // 4. 실행 쪽의 앞뒤
  const touts = o.timeoutsMs ? o.timeoutsMs.split(',').map(Number) : [];
  if (+o.curlRetries + 1 !== sent) errs.push('curl의 재전송 수 ' + o.curlRetries + ' / 연결 수 ' + sent);
  if (touts.length !== losses || touts.some(x => x < 2990 || x > 3300)) errs.push('시간 초과 ' + o.timeoutsMs);
  if (+o.arrived !== sent - (c.lost === 'req' ? losses : 0)) errs.push('서버 프로그램에 닿은 수 ' + o.arrived);
  if (o.curlExit !== '0' || (+o.dropped > 0) !== (losses > 0) || +o.synBytes !== 60 * sent) errs.push('curl 종료 코드 ' + o.curlExit + ', 버린 패킷 ' + o.dropped + ', SYN 바이트 ' + o.synBytes);
  // 5. 보낸 요청 = 지금 화면의 요청
  if (o.request !== screenRequest(c)) errs.push('보낸 요청이 지금 화면과 다름. idem_run.js를 다시 돌려야 한다\n   ' + o.request + '\n   ' + screenRequest(c));
  if (errs.length) console.log('다름: ' + k + '\n   ' + errs.join('\n   ')); else ok++;
}
console.log('일치 ' + ok + ' / ' + all.length);
