// "HTTP 메시지와 상태 코드" 실습의 모형을 실제 스프링 부트 서버와 주고받은 글(httpmsg_probe.out.txt)과 대조한다.
// 상황마다 확인하는 것: 보낸 요청이 화면의 요청 글과 같은지(더한 것은 Content-Length와 Connection: close뿐), 응답의 시작 줄,
// 화면에 보인 응답 헤더가 실제 응답에 그 순서로 있는지(…는 뒷부분 생략), 본문(timestamp 값은 "(응답한 시각)"으로 바꿔 비교),
// 결과 표의 상태 코드 이름이 표준의 이름인지(Node의 http.STATUS_CODES), 분류가 첫 자리와 맞는지.
const fs = require('fs'), path = require('path'), http = require('http');
const { load, combos } = require('../model_rows.js');
const lesson = load('httpmsg'), real = {};
fs.readFileSync(path.join(__dirname, 'httpmsg_probe.out.txt'), 'utf8').split(/\r?\n/).filter(l => l[0] === '{').forEach(l => { const o = JSON.parse(l); real[o.sc] = o; });
function parse(text) {
  const i = text.indexOf('\r\n\r\n'), lines = text.slice(0, i).split('\r\n'); let body = text.slice(i + 4);
  if (lines.some(l => /^transfer-encoding:\s*chunked/i.test(l))) { let out = '', buf = Buffer.from(body, 'utf8'), p = 0; for (;;) { const e = buf.indexOf('\r\n', p), n = parseInt(buf.slice(p, e).toString(), 16); if (!n) break; out += buf.slice(e + 2, e + 2 + n).toString('utf8'); p = e + 2 + n + 2; } body = out; }
  return { start: lines[0], headers: lines.slice(1), body };
}
const same = (shown, actual) => shown.includes('…') ? actual.startsWith(shown.slice(0, shown.indexOf('…'))) && actual.endsWith(shown.slice(shown.indexOf('…') + 1)) : shown === actual;
let ok = 0, n = 0;
for (const c of combos(lesson)) {
  n++; const K = lesson.CASES[c.sc], r = real[c.sc], sim = lesson.simulate(Object.assign({}, c)), bad = [];
  if (!r) { console.log('실행 결과 없음: ' + c.sc); continue; }
  const q = parse(r.request), s = parse(r.response), code = K.status.slice(0, 3);
  const extra = q.headers.slice(K.req.length - 1);
  if (q.start !== K.req[0] || JSON.stringify(q.headers.slice(0, K.req.length - 1)) !== JSON.stringify(K.req.slice(1))) bad.push('요청 줄이 다름');
  if (extra.some(h => !/^(Content-Length: \d+|Connection: close)$/.test(h))) bad.push('요청에 더한 헤더: ' + extra.join(' / '));
  if (q.body !== K.body) bad.push('요청 본문이 다름');
  if (s.start.trimEnd() !== 'HTTP/1.1 ' + code) bad.push('시작 줄 ' + JSON.stringify(s.start));
  if (http.STATUS_CODES[code] !== K.status.slice(4)) bad.push('표준의 이름은 ' + http.STATUS_CODES[code]);
  let at = -1; for (const h of K.hdr) { const i = s.headers.findIndex((x, j) => j > at && same(h, x)); if (i < 0) bad.push('응답에 없는 헤더(또는 순서가 다름): ' + h); else at = i; }
  const body = s.body.replace(/"timestamp":"[^"]*"/, '"timestamp":"(응답한 시각)"');
  if (body !== K.rbody) bad.push('본문 ' + JSON.stringify(s.body));
  if (K.rbody && !s.headers.some(h => /^Content-Type: application\/json/.test(h))) bad.push('본문이 있는데 Content-Type이 JSON이 아님');
  const res = sim.events[sim.events.length - 1].snap.res, want = [['시작 줄', s.start.trimEnd()]].concat(K.hdr.map(h => ['헤더', h]), [['빈 줄', '']], K.rbody ? [['본문', body]] : []);
  if (JSON.stringify(res) !== JSON.stringify(want)) bad.push('화면의 응답 표가 다름');
  if (sim.row[0] !== K.status || sim.row[1].slice(0, 1) !== code[0]) bad.push('결과 표');
  if (bad.length) console.log('다름: ' + c.sc + '\n  ' + bad.join('\n  ')); else ok++;
}
// 화면 코드의 주석 두 가지: 인증 방식을 하나도 설정하지 않으면 403, 그리고 인증 정보 없이 보낸 옛 경로 요청은 301이 아니라 401
const st = k => real[k] ? parse(real[k].response).start.trimEnd() : '없음';
console.log('참고: 인증 방식 없는 구성에서 로그인 안 한 요청 → ' + st('noauth-nomech') + ' (기대 HTTP/1.1 403), Authorization 없는 옛 경로 요청 → ' + st('moved-noauth') + ' (기대 HTTP/1.1 401), 소유자 확인 코드로 자기 주문 조회 → ' + st('get-owner') + ' (기대 HTTP/1.1 200)');
console.log('일치 ' + ok + ' / ' + n + (st('noauth-nomech') === 'HTTP/1.1 403' && st('moved-noauth') === 'HTTP/1.1 401' && st('get-owner') === 'HTTP/1.1 200' ? '' : '  (참고 항목이 기대와 다름)'));
