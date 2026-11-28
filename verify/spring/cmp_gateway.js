// gateway 실습: 모형(simulate)의 결과 표 네 열과 요청 10건의 라우팅 표(요청, 맞은 경로 규칙, 넘겨진 곳)를
// gateway_run.js가 실제 Spring Cloud Gateway 5.0.5로 실행한 결과(gateway_probe.out.txt)와 조합마다 비교한다.
// 사용: node verify/spring/cmp_gateway.js
// 실제 쪽 값을 만드는 방법
//   넘겨진 곳 : 같은 10건을 500번 보냈을 때 요청마다 응답한 서버(뒤쪽 nginx가 돌려준 자기 이름)나 응답 코드의 모음.
//              하나뿐이면 그 서버, 주문 서비스와 기존 서버 둘이면 "주문 서비스 (새) 또는 기존 서버"(Weight의 무작위 배정).
//   비율      : 둘로 나뉜 요청 전체에서 주문 서비스가 받은 몫이 설정(10%, 50%)과 3%p(10%)·4%p(50%) 안이면 설정값을 쓴다(아니면 잰 값을 그대로 적어 불일치가 된다).
//   맞은 경로 규칙 : 한 번 보낸 10건에서 게이트웨이 로그(RoutePredicateHandlerMapping의 "Route matched: <id>")가 찍은 경로 id.
//   기존 서버 종료 가능 : 한 번 보낸 10건과 500번 되풀이 동안 기존 서버(legacy-monolith)가 받은 요청이 0건인가.
//   그 밖에 확인: 거절된 요청은 nginx 접근 기록에 없을 것, 401에는 WWW-Authenticate: Bearer가 붙을 것,
//   403의 수 = CSRF 검사를 요구받은 요청의 수(스프링 시큐리티 로그. 403 본문은 "Access Denied"뿐이라 본문으로는 이유를 알 수 없다).
const fs = require('fs'), path = require('path');
const { load, combos } = require('../model_rows.js');
const lesson = load('gateway');
const txt = fs.readFileSync(path.join(__dirname, 'gateway_probe.out.txt'), 'utf8').split('\n').filter(Boolean);
const P = {}; txt.filter(l => !l.startsWith('#')).forEach(l => { const m = /^(\w+) (\S+) => (.*)$/.exec(l); (P[m[2]] = P[m[2]] || {})[m[1]] = m[3]; });
const LABEL = { 'legacy-monolith': '기존 서버 (모놀리스)', 'order-service': '주문 서비스 (새)', 'payment-service': '결제 서비스 (새)', 'member-service': '회원 서비스 (새)' };
const RULE = { order: '/orders/**', payment: '/payments/**', member: '/members/**', legacy: '/**' };
const TOL = { 10: 0.03, 50: 0.04 };
let ok = 0, n = 0; const bad = [], seen = new Set(); let stat = [];
for (const c of combos(lesson)) {
  const key = 'stage=' + c.stage + '|ratio=' + (c.stage === '1' ? c.ratio : '-') + '|auth=' + c.auth, p = P[key];
  if (seen.has(JSON.stringify(c))) continue; seen.add(JSON.stringify(c)); n++;
  const sim = lesson.simulate(Object.assign({}, c)), last = sim.events[sim.events.length - 1].snap;
  if (!p) { bad.push(key + ': 실행 결과 없음'); continue; }
  const reps = p.REPS.split(';').map(x => { const o = {}; x.split('+').forEach(y => { const [d, k] = y.split(':'); o[d] = +k; }); return o; });
  const pass = p.PASS.split(';').map(x => { const m = /^(\S+ \S+)>(\d+):(.*)$/.exec(x); return { req: m[1], status: +m[2], body: m[3] }; });
  const routes = p.ROUTE.split(',').filter(Boolean), be = p.BACKEND.split(' | '), beHosts = (be[1] || '').split(';').filter(Boolean).map(x => x.split(' ')[0]);
  const errs = [];
  // 거절된 요청은 뒤쪽에 닿지 않는다: nginx가 받은 순서 = 200 응답의 순서
  const ok200 = pass.filter(x => x.status === 200);
  if (beHosts.join(',') !== ok200.map(x => x.body).join(',')) errs.push('nginx 기록과 응답이 다름');
  if (routes.length !== ok200.length) errs.push('경로 로그 수가 다름');
  pass.forEach(x => { if (x.status === 401 && !/WWW-Authenticate Bearer/.test(x.body)) errs.push('401에 Bearer 없음');  });
  // 403은 CSRF 검사에서 나온 것이어야 한다: CSRF 검사를 요구받은 요청 수 = 403 응답 수(토큰 없는 POST 1건 또는 0건)
  const csrfN = +(/요청 (\d+)건/.exec(p.CSRF || '') || [0, -1])[1], n403 = pass.filter(x => x.status === 403).length;
  if (csrfN !== n403) errs.push('CSRF 검사 요구 ' + csrfN + '건, 403 ' + n403 + '건');
  // 요청마다 실제 행선지 모음과 경로 규칙
  let ri = 0, old = 0, neu = 0, rej = 0, rnd = 0, hit = 0, tot = 0;
  const realRows = pass.map((x, i) => {
    const ds = Object.keys(reps[i]).sort(), route = x.status === 200 ? routes[ri++] : null;
    if (ds.length === 1 && /^\d+$/.test(ds[0])) { rej++; return [x.req, '(토큰 없음)', '게이트웨이가 ' + ds[0] + (ds[0] === '403' ? '으로' : '로') + ' 거절']; }
    if (ds.length === 2 && ds.join() === 'legacy-monolith,order-service') {
      rnd++; hit += reps[i]['order-service']; tot += reps[i]['order-service'] + reps[i]['legacy-monolith'];
      const okRoute = (route === 'order' && x.body === 'order-service') || (route === 'order-legacy' && x.body === 'legacy-monolith');
      return [x.req, okRoute ? '/orders/** (order 또는 order-legacy)' : '경로 ' + route + '와 응답 ' + x.body + '이 맞지 않음', '주문 서비스 (새) 또는 기존 서버'];
    }
    if (ds.length !== 1) return [x.req, '?', '행선지 ' + ds.join('+')];
    if (ds[0] === 'legacy-monolith') old++; else neu++;
    return [x.req, RULE[route] || '경로 ' + route, LABEL[ds[0]]];
  });
  let pct = '';
  if (rnd) { const f = hit / tot; pct = Math.abs(f - c.ratio / 100) <= TOL[c.ratio] ? c.ratio : (f * 100).toFixed(1); stat.push(key + ': 둘로 나뉜 주문 요청 ' + tot + '건 가운데 주문 서비스 ' + hit + '건 (' + (100 * f).toFixed(1) + '%)'); }
  const legacyAny = reps.some(o => o['legacy-monolith']) || /legacy-monolith:[1-9]/.test(be[0]);
  const real = [rnd ? old + '~' + (old + rnd) + '건' : old + '건', rnd ? '0~' + rnd + '건 (건마다 ' + pct + '%)' : neu + '건', rej + '건', legacyAny ? '아니오' : '예'];
  const modelRows = last.rows.map(r => r.cells.map(x => typeof x === 'object' ? x.v : x));
  const same = JSON.stringify(real) === JSON.stringify(sim.row) && JSON.stringify(realRows) === JSON.stringify(modelRows) && !errs.length;
  if (same) ok++; else bad.push(key + '\n  모형 ' + JSON.stringify(sim.row) + '\n  실제 ' + JSON.stringify(real) + '\n  모형 표 ' + JSON.stringify(modelRows) + '\n  실제 표 ' + JSON.stringify(realRows) + (errs.length ? '\n  ' + errs.join(', ') : ''));
}
console.log(txt[0]);
stat.forEach(s => console.log(s));
bad.forEach(b => console.log('불일치 ' + b));
console.log('일치 ' + ok + ' / ' + n);
