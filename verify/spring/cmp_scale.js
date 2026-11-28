// "로드밸런서와 스케일 아웃" 실습을 실제 실행 결과와 대조한다. 사용: node verify/spring/cmp_scale.js   (실행 결과를 새로 만들려면 먼저 node verify/spring/scale_run.js)
//  scale_probe.out.txt: nginx 1.27(라운드 로빈) 뒤에 스프링 부트 서버 1~8대와 DB 역할의 Redis 8을 두고, 정각부터 3초 동안 초당 rps건을 보낸 기록(108가지 조합).
//  조합마다 결과 표의 네 칸을 실제 기록에서 다시 만들어 모형과 비교한다.
//   초당 처리량        : 200 응답 수 ÷ 3초. 허용 오차는 초당 요청의 2%(적어도 3건)
//   처리 못 한 요청     : (보낸 수 − 200 응답 수) ÷ 3초. 허용 오차는 같다
//   살아 있는 서버 1대의 부하 : 살아 있는 서버들이 실제로 받은 요청 수의 평균 ÷ 3초 ÷ 서버 1대의 처리 능력. 허용 오차 2%p
//   병목              : 모든 요청이 502(받을 서버 없음)이면 "서버 없음", DB가 거절한 요청이 초당 요청의 1% 넘게 있으면 "DB",
//                       아니고 서버가 거절한 요청이 1% 넘게 있으면 "애플리케이션 서버", 둘 다 아니면 "없음"
//  초당 요청이 1,000건을 넘는 조합(4,000건)은 요청과 처리 능력을 모두 4분의 1로 줄여 보낸 기록이라(scale_run.js 참고) 수에 4를 곱해 비교한다.
//  그 밖에: 로드밸런서가 요청을 살아 있는 서버에 고르게 나눴는지(서버마다 받은 수의 차이가 평균의 2% 안, 또는 1건), 죽은 서버로 간 요청이 사용자에게 오류로 보이지 않았는지
//          (nginx가 연결 거부를 받으면 다음 서버로 다시 보냄), 로드밸런서 뒤에 두지 않은 서버가 요청을 받지 않았는지.
//  초당 4,000건인 36개 조합은 실행마다 서로 다른 1~2개가 허용 오차를 넘는다(scale_probe_prev.out.txt가 그 앞의 실행. node verify/spring/cmp_scale.js verify/spring/scale_probe_prev.out.txt로 볼 수 있다). 그래서 검증 수준은 part다.
const fs = require('fs'), path = require('path');
const { load, combos } = require('../model_rows.js');
const l = load('scale');
let fail = 0; const bad = m => { fail++; console.log('다름: ' + m); };
const lines = fs.readFileSync(process.argv[2] || path.join(__dirname, 'scale_probe.out.txt'), 'utf8').split(/\r?\n/).filter(Boolean);
console.log(lines[0]);
const SECS = +((/한 조합 (\d+)초/.exec(lines[0]) || [])[1] || 3);
const real = {}; lines.filter(x => x[0] === '{').forEach(x => { const o = JSON.parse(x); real[JSON.stringify(o.c)] = o; });
const all = combos(l);
let ok = 0, maxDev = { out: 0, load: 0, spread: 0 };
const num = t => parseFloat(String(t).replace(/[^\d.-]/g, ''));
for (const c of all) {
  const o = real[JSON.stringify(c)], sim = l.simulate(Object.assign({}, c)), errs = [];
  if (!o) { bad('실행 기록 없음 ' + JSON.stringify(c)); continue; }
  const F = o.scale || 1, r = {}, alive = o.servers.slice(0, c.down ? c.n - 1 : c.n).map(x => ({ received: x.received * F })), tol = Math.max(3, c.rps * 0.02);   // 4분의 1로 줄여 보낸 조합은 수에 4를 곱한다
  Object.keys(o.run).forEach(k => { r[k] = k === 'sendMs' ? o.run[k] : o.run[k] * F; });
  if (r.sent !== c.rps * SECS) errs.push('보낸 수 ' + r.sent);
  if (r.err || r.other) errs.push('연결 오류·다른 응답 ' + JSON.stringify(r));
  const out = r.ok / SECS, lost = (r.sent - r.ok) / SECS;
  const load = alive.length ? alive.reduce((a, x) => a + x.received, 0) / alive.length / SECS / +c.spec * 100 : null;
  const neck = !alive.length ? (r.s502 === r.sent ? '서버 없음' : '502가 아닌 응답') : r.db / SECS > c.rps * 0.01 ? 'DB' : r.app / SECS > c.rps * 0.01 ? '애플리케이션 서버' : '없음';
  const [mOut, mLost, mLoad, mNeck] = sim.row;
  if (Math.abs(out - num(mOut)) > tol) errs.push('처리량 모형 ' + mOut + ' / 실제 ' + out.toFixed(1));
  if (Math.abs(lost - num(mLost)) > tol) errs.push('처리 못 함 모형 ' + mLost + ' / 실제 ' + lost.toFixed(1));
  if (mLoad === '-' ? load !== null : Math.abs(load - num(mLoad)) > 2) errs.push('부하 모형 ' + mLoad + ' / 실제 ' + (load === null ? '-' : load.toFixed(1) + '%'));
  if (neck !== mNeck) errs.push('병목 모형 ' + mNeck + ' / 실제 ' + neck + ' (서버 거절 ' + r.app + ', DB 거절 ' + r.db + ')');
  if (alive.length > 1) { const rc = alive.map(x => x.received), m = rc.reduce((a, b) => a + b) / rc.length, sp = (Math.max(...rc) - Math.min(...rc)) / m; maxDev.spread = Math.max(maxDev.spread, sp); if (sp > 0.02 && Math.max(...rc) - Math.min(...rc) > F) errs.push('고르게 나뉘지 않음 ' + rc.join(',')); }
  if (o.others) errs.push('로드밸런서 뒤에 없는 서버가 요청을 받음 ' + o.others);
  if (c.down && alive.length && r.s502) errs.push('죽은 서버 때문에 502 ' + r.s502);
  maxDev.out = Math.max(maxDev.out, Math.abs(out - num(mOut)) / c.rps); if (load !== null && mLoad !== '-') maxDev.load = Math.max(maxDev.load, Math.abs(load - num(mLoad)));
  if (errs.length) bad(JSON.stringify(c) + '\n  ' + errs.join('\n  ')); else ok++;
}
console.log('일치 ' + ok + ' / ' + all.length + '  (결과 표 네 칸. 처리량의 가장 큰 차이 초당 요청의 ' + (maxDev.out * 100).toFixed(2) + '%, 부하의 가장 큰 차이 ' + maxDev.load.toFixed(2) + '%p, 서버 사이 받은 수의 가장 큰 차이 ' + (maxDev.spread * 100).toFixed(2) + '%)');
console.log(fail ? '다른 곳 ' + fail + '개' : '모두 같음');
