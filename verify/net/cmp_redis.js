// "Redis의 한 줄 처리" 실습(redis)을 실제 Redis에서 잰 결과(redis_probe.out.txt, redis_run.js가 만든다)와 대조한다.
// 사용: node verify/net/cmp_redis.js           대조
//       node verify/net/cmp_redis.js --write   결과 파일에서 고른 실행(아래)을 실습 파일(한국어·영어)의 M에 써넣고 대조
//  1. 실습에 들어 있는 값(M)이 결과 파일에서 고른 실행(조합마다 다섯 번 가운데 서비스 명령의 가장 긴 응답 시간이 가운데인 실행)과 같은가. 결과 표의 세 열을 결과 파일에서 따로 다시 만들어 비교한다.
//  2. 단계의 순서(보낸 곳과 명령)가 Redis가 실제로 실행한 순서(SLOWLOG의 번호 순)와 같은가. INCR의 응답이 11, 12인가.
//  3. 다섯 번의 실행 모두에서 성립해야 하는 것
//     - KEYS와 큰 LRANGE: 그 명령이 GET product:3·SET cart:9보다 먼저 실행됐고, 두 명령은 그 명령의 실행이 끝나기 전에는 응답을 받지 못했다
//       (응답까지 걸린 시간 ≥ 끼어든 명령의 서버 실행 시간 − 두 명령을 늦게 보낸 만큼). 그 뒤에 보낸 GET product:4는 그만큼 기다리지 않았다.
//     - 끼어드는 명령이 없을 때와 SCAN: 서비스 명령의 가장 긴 응답 시간이, 같은 회차의 KEYS·LRANGE 때 기다린 시간보다 짧다.
//     - SCAN: 커서가 0으로 돌아올 때까지 받은 키가 정확히 100만 개다.
//     - INCR을 보냈으면 view:1은 12, 보내지 않았으면 10.
//  4. 두 연결이 INCR을 20,000번씩 한꺼번에 보낸 뒤의 값이 40000인가.
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..', '..');
const lines = fs.readFileSync(path.join(__dirname, 'redis_probe.out.txt'), 'utf8').split(/\r?\n/).filter(Boolean);
const recs = lines.filter(x => x[0] === '{').map(x => JSON.parse(x));
const r3 = x => Math.round(x * 1000) / 1000, r1 = x => Math.round(x * 10) / 10;
const CODE = { svcA: 'A', svcB: 'B', admin: 'admin' };
const key = r => r.slow + '|' + (r.incr ? 1 : 0);
// 결과 파일의 기록 하나를 실습의 M 한 칸으로 만든다
function build(rec) {
  const lat = {}; rec.sent.forEach(s => { lat[s.who + '|' + s.cmd] = s.ms; });
  const rows = rec.log.map(e => (e.scan ? [CODE[e.who], 'SCAN', e.first, e.n, r3(e.sumMs / e.n), r1(e.sumUs / e.n)] : e.who === 'admin' ? ['admin', e.cmd, r3(rec.admin.ms), e.us] : [CODE[e.who], e.cmd, r3(lat[e.who + '|' + e.cmd]), e.us]));
  const scans = rec.log.filter(e => e.scan);
  return { rows, admin: rec.slow === 'scan' ? { calls: rec.admin.calls, keys: rec.admin.keys, ms: r3(rec.admin.ms), avgUs: r1(scans.reduce((a, e) => a + e.sumUs, 0) / rec.admin.calls) } : null };
}
const js = v => (Array.isArray(v) ? '[' + v.map(js).join(', ') + ']' : v === null ? 'null' : typeof v === 'object' ? '{ ' + Object.keys(v).map(k => k + ': ' + js(v[k])).join(', ') + ' }' : typeof v === 'string' ? "'" + v + "'" : String(v));
// 화면에 넣는 실행: 조합마다 다섯 번 가운데 "서비스 A·B의 가장 긴 응답 시간"이 가운데(세 번째)인 실행. 다른 작업 때문에 한 번씩 튀는 값을 피하려는 것이다
const first = {}; [...new Set(recs.map(key))].forEach(k => { const rs = recs.filter(r => key(r) === k).sort((a, b) => Math.max(...a.sent.map(s => s.ms)) - Math.max(...b.sent.map(s => s.ms))); first[k] = rs[Math.floor(rs.length / 2)]; });

if (process.argv.includes('--write')) {
  for (const f of ['src/lessons/63_redis.js', 'src/en/lessons/63_redis.js']) {
    const p = path.join(root, f); let n = 0;
    const out = fs.readFileSync(p, 'utf8').split('\n').map(line => { const m = /^    '(\w+\|[01])': /.exec(line); if (!m) return line; n++; return "    '" + m[1] + "': " + js(build(first[m[1]])) + ','; });
    if (n !== 8) throw new Error(f + ': M의 여덟 줄을 찾지 못함'); fs.writeFileSync(p, out.join('\n'));
    console.log(f + ' 의 M을 써넣음');
  }
}

const { load, combos } = require('../model_rows.js');
const l = load('redis');
let fail = 0; const bad = m => { fail++; console.log('다름: ' + m); };
console.log(lines[0]);
const f = x => (x >= 1 ? x.toFixed(1) : x.toFixed(3)) + 'ms', num = n => String(n).replace(/\B(?=(\d{3})+$)/g, ',');
const WHO = { svcA: '서비스 A', svcB: '서비스 B' };
let ok = 0, stepOk = 0; const all = combos(l);
for (const c of all) {
  const rec = first[c.slow + '|' + (c.incr ? 1 : 0)], sim = l.simulate(Object.assign({}, c));
  if (JSON.stringify(l.M[key(rec)]) !== JSON.stringify(build(rec))) { bad(key(rec) + ': 실습의 M이 결과 파일에서 고른 실행과 다르다(--write로 다시 써넣을 것)'); continue; }
  // 결과 표를 결과 파일에서 따로 만든다
  const slowE = rec.log.find(e => e.who === 'admin' && !e.scan), worst = Math.max(...rec.sent.map(s => r3(s.ms)));
  const avgUs = rec.slow === 'scan' ? r1(rec.log.filter(e => e.scan).reduce((a, e) => a + e.sumUs, 0) / rec.admin.calls) : 0;
  const row = [rec.slow === 'none' ? '없음' : rec.slow === 'scan' ? 'SCAN ' + num(rec.admin.calls) + '번, 한 번에 평균 ' + f(avgUs / 1000) : f(slowE.us / 1000), f(worst), rec.incr ? rec.view : '10 (INCR을 보내지 않음)'];
  if (JSON.stringify(row) === JSON.stringify(sim.row)) ok++; else bad(key(rec) + ' 결과 표: 모형 ' + sim.row.join(' | ') + ' / 실행 ' + row.join(' | '));
  // 단계의 순서 = Redis가 실행한 순서. 첫 단계는 설명이므로 뺀다
  const steps = sim.events.slice(1).map(e => e.s), order = rec.log.map(e => (e.scan ? '의 SCAN ' : (WHO[e.who] || '') + '의 ' + e.cmd + ':'));
  const replies = {}; rec.sent.forEach(s => { replies[s.who + '|' + s.cmd] = s.reply; });
  const incrSeen = rec.log.filter(e => !e.scan && /^INCR/.test(e.cmd)).map(e => replies[e.who + '|' + e.cmd]);
  const incrSteps = steps.filter(s => /INCR view:1/.test(s)).map(s => +(/받은 값은 (\d+)/.exec(s) || [])[1]);
  if (steps.length === order.length && order.every((o, i) => steps[i].includes(o)) && JSON.stringify(incrSeen) === JSON.stringify(incrSteps) && JSON.stringify(incrSeen) === JSON.stringify(rec.incr ? [11, 12] : [])) stepOk++;
  else bad(key(rec) + ' 단계의 순서나 INCR의 응답이 실행과 다르다\n  모형 ' + steps.map(s => s.slice(0, 40)).join(' / ') + '\n  실행 ' + order.join(' / ') + ' INCR ' + incrSeen);
}
console.log('화면에 넣은 실행(조합마다 가운데 것, 회차 ' + all.map(c => first[c.slow + '|' + (c.incr ? 1 : 0)].run).join('·') + '): 결과 표 일치 ' + ok + ' / ' + all.length + ', 단계의 순서와 INCR의 응답 일치 ' + stepOk + ' / ' + all.length);

// 3. 다섯 번 모두에서 성립해야 하는 것
const runs = [...new Set(recs.map(r => r.run))], rng = a => f(Math.min(...a)) + '~' + f(Math.max(...a)), S = { keysRun: [], keysWait: [], bigRun: [], bigWait: [], scanAvg: [], scanMax: [], scanWorst: [], scanTotal: [], keysTotal: [], noneWorst: [], noneRun: [], scanCalls: new Set() };
let held = 0, heldN = 0;
for (const run of runs) {
  const by = {}; recs.filter(r => r.run === run).forEach(r => { by[key(r)] = r; });
  const lat = (r, cmd) => r.sent.find(s => s.cmd === cmd);
  for (const inc of [0, 1]) {
    const blockedWait = {};
    for (const slow of ['keys', 'big']) {
      heldN++; const r = by[slow + '|' + inc], names = r.log.map(e => e.cmd), i = r.log.findIndex(e => e.who === 'admin'), exec = r.log[i].us / 1000;
      const g3 = lat(r, 'GET product:3'), s9 = lat(r, 'SET cart:9 v'), g4 = lat(r, 'GET product:4');
      const orderOk = i >= 0 && names.indexOf('GET product:3') > i && names.indexOf('SET cart:9 v') > i && names.indexOf('GET product:1') < i && names.indexOf('GET product:2') < i && names.indexOf('GET product:4') === names.length - 1;
      const waitOk = [g3, s9].every(x => x.ms >= exec - (x.at - r.adminAt) - 1) && g4.ms < exec / 2;
      blockedWait[slow] = Math.min(g3.ms, s9.ms);
      if (orderOk && waitOk) held++; else bad('회차 ' + run + ' ' + slow + '|' + inc + ': 순서 ' + orderOk + ', 기다림 ' + waitOk + ' (실행 ' + f(exec) + ', GET product:3 ' + f(g3.ms) + ', SET ' + f(s9.ms) + ', GET product:4 ' + f(g4.ms) + ')');
      S[slow + 'Run'].push(exec); S[slow + 'Wait'].push(g3.ms, s9.ms); if (slow === 'keys') S.keysTotal.push(r.admin.ms);
    }
    for (const slow of ['none', 'scan']) {
      heldN++; const r = by[slow + '|' + inc], worst = Math.max(...r.sent.map(s => s.ms));
      const fastOk = worst < blockedWait.keys && worst < blockedWait.big, logged = slow === 'scan' ? r.log.filter(e => e.scan).reduce((a, e) => a + e.n, 0) : 0;
      // SLOWLOG에 SCAN이 한 번 빠지는 실행이 가끔 있다(redis_probe_client.js 참고). 화면에 넣는 실행은 모두 있어야 하고, 나머지는 한 번까지 빠져도 된다
      const scanOk = slow !== 'scan' || (r.admin.keys === 1000000 && (logged === r.admin.calls || (r !== first[key(r)] && logged === r.admin.calls - 1)));
      if (slow === 'scan' && logged !== r.admin.calls) S.scanGap = (S.scanGap || 0) + 1;
      if (fastOk && scanOk) held++; else bad('회차 ' + run + ' ' + slow + '|' + inc + ': 가장 긴 응답 ' + f(worst) + ' (KEYS 때 ' + f(blockedWait.keys) + ', LRANGE 때 ' + f(blockedWait.big) + '), SCAN으로 받은 키 ' + (r.admin && r.admin.keys));
      if (slow === 'scan') { S.scanWorst.push(worst); S.scanTotal.push(r.admin.ms); S.scanCalls.add(r.admin.calls); r.log.filter(e => e.scan).forEach(e => { S.scanMax.push(e.maxUs / 1000); }); S.scanAvg.push(r.log.filter(e => e.scan).reduce((a, e) => a + e.sumUs, 0) / r.admin.calls / 1000); }
      else { S.noneWorst.push(worst); S.noneRun.push(Math.max(...r.log.map(e => e.us)) / 1000); }
    }
  }
  recs.filter(r => r.run === run).forEach(r => { heldN++; if (r.view === (r.incr ? '12' : '10')) held++; else bad('회차 ' + run + ' ' + key(r) + ': view:1 = ' + r.view); });
}
console.log('다섯 번(' + runs.length + '회차 × 조합 8개)에서 순서·기다림·SCAN의 키 수·view:1의 값: 성립 ' + held + ' / ' + heldN);
console.log('  KEYS user:* 서버 실행 ' + rng(S.keysRun) + ', 그동안 보낸 GET·SET이 기다린 시간 ' + rng(S.keysWait) + ', 응답을 다 받기까지 ' + rng(S.keysTotal));
console.log('  LRANGE events 0 -1 서버 실행 ' + rng(S.bigRun) + ', 그동안 보낸 GET·SET이 기다린 시간 ' + rng(S.bigWait));
console.log('  SCAN ' + [...S.scanCalls].join('·') + '번: 한 번의 서버 실행 평균 ' + rng(S.scanAvg) + ' (가장 긴 한 번 ' + f(Math.max(...S.scanMax)) + '), 훑는 동안 서비스 명령의 가장 긴 응답 ' + rng(S.scanWorst) + ', 처음부터 끝까지 ' + rng(S.scanTotal));
console.log('  끼어드는 명령이 없을 때: 서비스 명령의 가장 긴 응답 ' + rng(S.noneWorst) + ', 서버 실행이 가장 긴 명령 ' + rng(S.noneRun));
// 예시 설명("1ms도 되지 않습니다")이 기대는 사실
if (!(Math.max(...S.noneRun) < 1)) bad('끼어드는 명령이 없을 때 서버 실행 시간이 1ms를 넘은 명령이 있다');
// assume에 적은 범위가 결과 파일과 같은가
const ri = a => Math.round(Math.min(...a)) + '~' + Math.round(Math.max(...a)) + 'ms';
for (const t of ['서버에서 ' + ri(S.keysRun) + ' 동안 실행됐고 그동안 보낸 GET과 SET은 ' + ri(S.keysWait) + '를 기다렸습니다', 'LRANGE events 0 -1은 ' + ri(S.bigRun) + ' 동안 실행됐고 그동안 보낸 명령은 ' + ri(S.bigWait) + '를 기다렸습니다', '가장 긴 한 번은 ' + f(Math.max(...S.scanMax)) + ')']) if (!l.assume.includes(t)) bad('assume의 숫자가 결과 파일과 다르다. 있어야 할 글: ' + t);
// 화면의 자바 코드(StringRedisTemplate)가 서버에 보낸 명령이 단계에 나오는 명령과 같은가 (RedisCmdProbe.java가 덧붙인 # code 줄)
let codeOk = 0;
for (const k of Object.keys(first)) {
  const [slow, incr] = k.split('|'), got = (lines.find(x => x.startsWith('# code|' + k + ' => ')) || '').split(' => ')[1];
  const want = 'GET product:1' + (incr === '1' ? ' / INCR view:1' : '') + { none: '', keys: ' / KEYS user:*', big: ' / LRANGE events 0 -1', scan: ' / SCAN 0 MATCH user:* COUNT 1000 (SCAN 모두 ' + (first['scan|' + incr].admin.calls) + '번, handle이 받은 키 1000000개)' }[slow];
  const inSteps = want.split(' (')[0].split(' / ').every(cmd => l.M[k].rows.some(r => r[1] === cmd || r[2] === cmd));
  if (got === want && inSteps) codeOk++; else bad('화면 코드가 보낸 명령 ' + k + ': ' + got + ' (기대 ' + want + ')');
}
console.log('화면의 자바 코드(스프링 데이터 Redis의 StringRedisTemplate)가 서버에 보낸 명령 = 단계의 명령: ' + codeOk + ' / 8');
// 4. INCR 20,000번씩
const inc =lines.find(x => x.startsWith('# incr:')) || '';
if (!/최종 값 40000$/.test(inc)) bad('INCR 40,000번의 최종 값: ' + inc); else console.log(inc.slice(2));
console.log(fail ? '\n대조 실패 ' + fail + '개' : '\n일치 ' + ok + ' / ' + all.length);
process.exit(fail ? 1 : 0);
