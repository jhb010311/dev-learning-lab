// "쿠키" 실습의 모형 결과를 실제 Chrome으로 실행한 결과(cookie_probe_chrome.out.txt)와 모든 조합에서 대조한다.
// 조합마다 네 열을 모두 비교한다: /orders와 /shop/cart 요청에 Cookie 헤더가 붙었는지(서버가 받은 헤더와 응답 상태 200/401),
// 다른 사이트(other.example)로 간 요청에 붙었는지, 페이지의 document.cookie에 값이 보였는지.
// 내려 준 Set-Cookie 값(스프링의 ResponseCookie가 만든 글)이 화면의 헤더와 같은지도 본다(Expires의 시각만 "(… 뒤 시각)"으로 바꿔 비교).
const fs = require('fs'), path = require('path');
const { load, combos } = require('../model_rows.js');
const lesson = load('cookie'), real = {}, notes = [];
fs.readFileSync(path.join(__dirname, 'cookie_probe_chrome.out.txt'), 'utf8').split(/\r?\n/).filter(l => l.includes(' => ')).forEach(l => {
  const [k, v] = l.split(' => '), r = {}; v.split('|').forEach(p => { const i = p.indexOf('='); if (i > 0) r[p.slice(0, i)] = p.slice(i + 1); });
  if (k.startsWith('restore|')) notes.push(k + ' → /orders ' + r.orders + ', /shop/cart ' + r.cart + ', document.cookie "' + r.js + '"'); else real[k] = r;
});
let ok = 0, n = 0; const seen = new Set();
for (const c of combos(lesson)) {
  n++; const k = c.give ? [true, c.path, c.http, c.life, c.later].join('|') : 'false|/|true|session|now'; seen.add(k);
  const r = real[k], R = lesson.sent(c), row = lesson.simulate(Object.assign({}, c)).row, bad = [];
  if (!r) { console.log('실행 결과 없음: ' + k); continue; }
  const got = { orders: r.orders === '200,sid=abc123', cart: r.cart === '200,sid=abc123', other: r.other !== '', js: r.js === 'sid=abc123' };
  if (!got.orders && r.orders !== '401,') bad.push('/orders ' + r.orders);
  if (!got.cart && r.cart !== '401,') bad.push('/shop/cart ' + r.cart);
  if (!got.js && r.js !== '') bad.push('document.cookie ' + r.js);
  if (got.orders !== R.orders || got.cart !== R.shop || got.other !== R.other || got.js !== R.js) bad.push('모형 ' + JSON.stringify(R) + ' 실제 ' + JSON.stringify(got));
  const want = c.give ? [got.orders ? '쿠키 붙음' : '안 붙음 → 401', got.cart ? '쿠키 붙음' : '안 붙음 → 401', got.other ? '붙음' : '안 붙음', got.js ? '읽힘 (위험)' : got.cart ? '안 읽힘' : '쿠키 없음'] : ['쿠키 없음 → 401', '쿠키 없음 → 401', '안 붙음', '읽을 값 없음'];
  if (JSON.stringify(row) !== JSON.stringify(want)) bad.push('결과 표: 모형 ' + row.join(' / ') + ' 실제 ' + want.join(' / '));
  if (c.give) { const sent = 'Set-Cookie: ' + r.setCookie.replace(/Expires=[^;]+/, 'Expires=' + (c.life === 'hour' ? '(1시간 뒤 시각)' : '(3초 뒤 시각)')); if (sent !== lesson.header(c)) bad.push('헤더: 화면 ' + lesson.header(c) + ' 실제 ' + r.setCookie); }
  else if (r.setCookie) bad.push('쿠키를 주지 않는 조합인데 Set-Cookie가 나감');
  if (c.give && c.life === 'short' && c.later === 'now' && +r.sinceLogin >= 3000) bad.push('로그인 뒤 ' + r.sinceLogin + 'ms에 요청해 3초를 넘김(실행을 다시 해야 함)');
  if (bad.length) console.log('다름: ' + k + '\n  ' + bad.join('\n  ')); else ok++;
}
notes.forEach(x => console.log('참고(지난 세션을 복원하며 다시 켬): ' + x));
console.log('일치 ' + ok + ' / ' + n + '  (서로 다른 실행 ' + seen.size + '개)');
