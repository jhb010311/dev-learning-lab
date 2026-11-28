// "커넥션 풀과 OSIV" 실습을 실제 실행 결과와 대조한다. 사용: node verify/spring/cmp_connpool.js
// (실행 결과를 새로 만들려면 먼저 node verify/spring/connpool_run.js. Docker가 필요하고 25분쯤 걸린다)
//  connpool_probe.out.txt: 화면의 application.yml과 컨트롤러 메서드로 띄운 스프링 부트 4.1.1 + Hibernate + HikariCP + MySQL 8.4 애플리케이션에
//  요청 n건을 0.1초 간격으로 보낸 결과다. 요청마다 HikariCP의 관측 지점이 알려 준 값(커넥션을 기다린 시간, 쥐고 있던 시간, 시간 초과)이 들어 있다.
//  216가지 조합(풀 1·3·10 × 요청 1·8·20 × DB 작업 0.5·1·2초 × 외부 호출 없음·1·2·3초 × OSIV)마다 비교하는 것
//   1. 요청 하나하나: 커넥션을 얻었는지 5초 뒤에 실패했는지(정확히 같아야 함), 기다린 시간, 커넥션을 쥔 시간, 응답까지 걸린 시간(허용 오차 0.15초)
//   2. 표 다섯 칸: 성공 건수와 시간 초과 건수(정확히), 평균 대기·가장 긴 대기(0.1초 안), 커넥션 1개를 쥐는 시간(0.05초 안)
//   3. OSIV의 뜻: 켜면 커넥션을 응답이 끝날 때 돌려주고, 끄면 DB 작업(트랜잭션)이 끝날 때 돌려주고 외부 호출은 커넥션 없이 한다
//   4. 실패한 요청의 예외 메시지, 띄운 설정(풀 크기, 5초, open-in-view)
//   5. 실행한 컨트롤러 메서드가 지금 화면의 코드와 같은지, 영어판의 코드가 주석만 다른지
// 인자로 파일을 주면 그 파일에 있는 조합만 본다(시험 삼아 일부만 돌렸을 때): node cmp_connpool.js verify/out/connpool/partial.out.txt
const fs = require('fs'), path = require('path'), vm = require('vm'), crypto = require('crypto');
const { load, combos } = require('../model_rows.js');
const lesson = load('connpool'), partial = process.argv[2];
let fail = 0; const bad = m => { fail++; console.log('다름: ' + m); };
const lines = fs.readFileSync(partial || path.join(__dirname, 'connpool_probe.out.txt'), 'utf8').split(/\r?\n/).filter(Boolean);
console.log(lines[0]);
const real = {}, cfg = {}; let codeLine = '';
for (const ln of lines) {
  let m;
  if ((m = /^# cfg pool=(\d+) osiv=(\w+) \| (.*)$/.exec(ln))) cfg[m[1] + '|' + m[2]] = m[3];
  else if (/^# code /.test(ln)) codeLine = ln;
  else if (ln[0] !== '#') {
    const i = ln.indexOf(' => '), k = ln.slice(0, i), v = ln.slice(i + 4), e = v.indexOf('|err='), s = v.lastIndexOf('|statuses=');
    const reqs = v.slice('reqs='.length, e).split(';').map(x => { const p = x.split(':').map(Number); return { no: p[0], at: p[1], wait: p[2], acquiredAt: p[3], usage: p[4], releasedAt: p[5], timeoutAt: p[6], doneAt: p[7], status: p[8], acquires: p[9] }; });
    (real[k] = real[k] || []).push({ reqs, err: v.slice(e + 5, s), statuses: v.slice(s + 10) });
  }
}
const TOL = 0.15, T = 5;
const stat = { waitDev: 0, holdOver: 0, holdOverSum: 0, holdN: 0, closest: 9, runs: 0, arriveDev: 0, countsOk: 0, tieGot: 0, tieTimeout: 0 };
// 계산으로는 대기 시간이 한도 5초에 딱 닿는 요청(먼저 온 순서대로, 지연 없이 계산했을 때)의 번호를 찾는다. 그런 요청은 실패로 치고 다음 요청으로 넘어간다(모형과 같은 규칙)
function tieRequests(c) {
  const hold = c.osiv ? +c.q + +c.ext : +c.q, free = Array(c.pool).fill(0), ties = [];
  for (let r = 0; r < c.n; r++) {
    const at = Math.round(r) / 10; let i = 0; for (let j = 1; j < free.length; j++) if (free[j] < free[i] - 1e-9) i = j;
    const start = Math.max(at, free[i]), w = start - at;
    if (Math.abs(w - T) < 1e-6) { ties.push(r); continue; }
    if (w > T) continue;
    free[i] = start + hold;
  }
  return ties;
}
let ok = 0, checked = 0; const all = combos(lesson);
for (const c of all) {
  const k = [c.pool, c.n, c.q, c.ext, c.osiv].join('|'), rr = real[k];
  if (!rr) { if (!partial) bad('실행 결과 없음: ' + k); continue; }
  checked++;
  const sim = lesson.simulate(Object.assign({}, c)), q = +c.q, ext = +c.ext, errs = [];
  for (const run of rr) {
    stat.runs++;
    const R = run.reqs, base = R[0].at;
    if (R.length === sim.reqs.length) {
      if (sim.row[0] === R.filter(r => r.timeoutAt === -1).length + '건') stat.countsOk++;
      tieRequests(c).forEach(i => { if (R[i].timeoutAt === -1) stat.tieGot++; else stat.tieTimeout++; });
    }
    if (R.length !== sim.reqs.length) { errs.push('요청 수 ' + R.length); continue; }
    const waits = [];
    sim.reqs.forEach((m, i) => {
      const r = R[i], tag = '요청 ' + (i + 1) + ': ';
      stat.arriveDev = Math.max(stat.arriveDev, Math.abs((r.at - base) / 1000 - m.at));
      if (Math.abs((r.at - base) / 1000 - m.at) > 0.1) errs.push(tag + '도착 시각 ' + (r.at - base) + 'ms');
      const failedReal = r.timeoutAt !== -1, failedModel = m.fail !== undefined;
      if (failedReal !== failedModel) { errs.push(tag + (failedModel ? '모형은 시간 초과, 실제는 ' + r.wait + 'ms 기다려 커넥션을 얻음' : '모형은 ' + (m.start - m.at).toFixed(1) + '초 기다려 얻음, 실제는 시간 초과')); return; }
      if (failedModel) {
        if (r.status !== 500 || Math.abs(r.wait - T * 1000) > 100 || Math.abs(r.timeoutAt - r.at - T * 1000) > 100 || r.usage !== -1) errs.push(tag + '시간 초과 기록 ' + JSON.stringify(r));
        return;
      }
      const w = m.start - m.at; waits.push(r.wait / 1000);
      stat.waitDev = Math.max(stat.waitDev, Math.abs(r.wait / 1000 - w)); if (w > 0) stat.closest = Math.min(stat.closest, T - r.wait / 1000);
      const over = r.usage / 1000 - sim.hold; stat.holdOver = Math.max(stat.holdOver, over); stat.holdOverSum += over; stat.holdN++;
      if (r.status !== 200 || r.acquires !== 1) errs.push(tag + '응답 ' + r.status + ', 커넥션을 얻은 횟수 ' + r.acquires);
      if (Math.abs(r.wait / 1000 - w) > TOL) errs.push(tag + '기다린 시간 모형 ' + w.toFixed(1) + '초 / 실제 ' + r.wait + 'ms');
      if (over < -0.005 || over > 0.1) errs.push(tag + '커넥션을 쥔 시간 모형 ' + sim.hold + '초 / 실제 ' + r.usage + 'ms');
      if (Math.abs((r.doneAt - r.at) / 1000 - (m.done - m.at)) > TOL) errs.push(tag + '응답까지 모형 ' + (m.done - m.at).toFixed(1) + '초 / 실제 ' + (r.doneAt - r.at) + 'ms');
      // 3. OSIV: 켜면 응답이 끝날 때 돌려준다. 끄면 DB 작업이 끝날 때 돌려주고, 외부 호출 시간만큼 더 지나 응답한다
      const tail = r.doneAt - r.releasedAt;
      if (c.osiv ? tail > 150 : Math.abs(tail - ext * 1000) > 150) errs.push(tag + '커넥션을 돌려준 뒤 응답까지 ' + tail + 'ms (OSIV ' + c.osiv + ', 외부 호출 ' + ext + '초)');
      if (Math.abs(r.releasedAt - r.acquiredAt - (c.osiv ? q + ext : q) * 1000) > 100) errs.push(tag + '얻은 때부터 돌려줄 때까지 ' + (r.releasedAt - r.acquiredAt) + 'ms');
    });
    // 2. 표
    const okN = R.filter(r => r.timeoutAt === -1).length, avg = waits.length ? waits.reduce((a, b) => a + b, 0) / waits.length : 0, mx = waits.length ? Math.max(...waits) : 0, hold = R.filter(r => r.usage >= 0).reduce((a, r) => a + r.usage, 0) / Math.max(1, okN) / 1000;
    if (sim.row[0] !== okN + '건' || sim.row[1] !== (R.length - okN) + '건') errs.push('표의 건수 모형 ' + sim.row[0] + ' / ' + sim.row[1] + ', 실제 ' + okN + '건 / ' + (R.length - okN) + '건');
    if (Math.abs(parseFloat(sim.row[2]) - avg) > 0.1 || Math.abs(parseFloat(sim.row[3]) - mx) > 0.1) errs.push('표의 대기 시간 모형 평균 ' + sim.row[2] + ' 최대 ' + sim.row[3] + ', 실제 ' + avg.toFixed(3) + ' / ' + mx.toFixed(3));
    if (okN && Math.abs(parseFloat(sim.row[4]) - hold) > 0.05) errs.push('표의 쥐는 시간 모형 ' + sim.row[4] + ', 실제 ' + hold.toFixed(3));
    // 4. 실패한 요청의 예외
    if (R.length - okN > 0 && !/^SQLTransientConnectionException\(HikariPool-1 - Connection is not available, request timed out after 5\d{3}ms/.test(run.err)) errs.push('예외 ' + run.err);
    if (R.length - okN === 0 && run.err !== '-') errs.push('예외 ' + run.err);
  }
  const g = cfg[c.pool + '|' + c.osiv] || '';
  if (!new RegExp('maximumPoolSize=' + c.pool + '\\|connectionTimeout=5000\\|openInView=' + c.osiv + '\\|').test(g) || !/boot=4\.1\.1\|/.test(g)) errs.push('띄운 설정 ' + g);
  // 요약 글의 근거: 트랜잭션이 끝난 뒤 컨트롤러에서 지연 로딩 연관에 접근하면 OSIV가 켜져 있을 때만 읽힌다
  if (!(c.osiv ? /\|lazy=loaded:1\|/ : /\|lazy=LazyInitializationException\|/).test(g)) errs.push('지연 로딩 확인 ' + g);
  if (errs.length) bad(k + '\n   ' + errs.slice(0, 6).join('\n   ') + (errs.length > 6 ? '\n   ... 외 ' + (errs.length - 6) + '곳' : '')); else ok++;
}
// 모형의 단계 글이 말하는 예외 메시지
if (!lesson.simulate({ pool: 1, n: 20, q: '2', ext: '3', osiv: true }).events.some(e => /"Connection is not available, request timed out" 예외로 실패합니다/.test(e.s))) bad('단계 글의 예외 메시지가 달라짐');
// 5. 실행한 컨트롤러 메서드 = 지금 화면의 코드, 영어판은 주석만 다름
const sha = t => crypto.createHash('sha256').update(t).digest('hex'), strip = x => x.split('\n').map(l => l.replace(/\s*\/\/.*$/, '')).join('\n');
const method = code => (/\n(OrderDto get\(long id\) \{\n[\s\S]*?\n\})$/.exec(code) || [])[1] || '';
const E = []; vm.runInContext(fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'en', 'lessons', '25_connpool.js'), 'utf8'), vm.createContext({ Lab: { register: o => E.push(o), fmt: String }, console, Math, JSON }));
for (const ext of ['2', '0']) {
  const c = { pool: 3, n: 8, q: '0.5', ext, osiv: true }, code = lesson.code(c), want = (new RegExp((ext === '0' ? 'noExt' : 'withExt') + ' (\\w+)').exec(codeLine) || [])[1];
  if (sha(strip(method(code))) !== want) bad('실행한 컨트롤러 메서드가 지금 화면의 코드와 다름. connpool_run.js를 다시 돌려야 한다');
  const strip2 = x => x.split('\n').map(l => l.replace(/\s*(\/\/|#).*$/, '')).filter(l => l.trim()).join('\n');
  if (strip2(E[0].code(c)) !== strip2(code)) bad('영어판의 코드가 주석 말고도 다름');
}
// assume에 적은 두 숫자(쥐는 시간이 더 긴 정도의 평균, 한도까지 남은 시간이 가장 짧았던 것)와 max_connections가 실행 결과와 같은가
if (!partial) {
  const a1 = (/화면보다 평균 ([\d.]+)ms 길었습니다/.exec(lesson.assume) || [])[1], a2 = (/가장 짧았던 것은 (\d+)ms/.exec(lesson.assume) || [])[1], a3 = (/max_connections는 (\d+)이었습니다/.exec(lesson.assume) || [])[1];
  const o1 = (stat.holdOverSum / Math.max(1, stat.holdN) * 1000).toFixed(1), o2 = (stat.closest * 1000).toFixed(0), o3 = (/maxConnections=(\d+)/.exec(Object.values(cfg)[0] || '') || [])[1];
  if (a1 !== o1 || a2 !== o2 || a3 !== o3) bad('assume의 숫자: 글 ' + [a1, a2, a3].join(', ') + ' / 실제 ' + [o1, o2, o3].join(', '));
  // assume에 적은 대조 결과: 건수가 같은 조합 수, 요청 하나하나까지 같은 조합 수, 한도에 딱 닿는 요청이 커넥션을 얻지 못한 횟수
  const KO = { 스물여섯: 26, 스물일곱: 27 }, b1 = /건수는 (\d+)가지 모두 화면과 같았습니다/.exec(lesson.assume), b2 = /화면과 같았던 조합은 (\d+)가지입니다/.exec(lesson.assume), b3 = /(\S+) 번 가운데 (\S+) 번 커넥션을 얻지 못했고/.exec(lesson.assume);
  if (!b1 || +b1[1] !== stat.countsOk || stat.countsOk !== all.length) bad('assume의 "건수가 같은 조합": 글 ' + (b1 && b1[1]) + ' / 실제 ' + stat.countsOk);
  if (!b2 || +b2[1] !== ok) bad('assume의 "요청 하나하나까지 같은 조합": 글 ' + (b2 && b2[1]) + ' / 실제 ' + ok);
  if (!b3 || KO[b3[1]] !== stat.tieGot + stat.tieTimeout || KO[b3[2]] !== stat.tieTimeout) bad('assume의 "한도에 딱 닿는 요청": 글 ' + (b3 && b3.slice(1)) + ' / 실제 ' + (stat.tieGot + stat.tieTimeout) + '번 가운데 ' + stat.tieTimeout + '번 시간 초과');
}
console.log('성공·시간 초과 건수가 같은 조합 ' + stat.countsOk + ' / ' + stat.runs + ' | 대기 시간이 한도에 딱 닿는 요청 ' + (stat.tieGot + stat.tieTimeout) + '번 가운데 시간 초과 ' + stat.tieTimeout + '번, 커넥션을 얻음 ' + stat.tieGot + '번');
console.log('실행 ' + stat.runs + '번 | 도착 시각의 최대 차이 ' + stat.arriveDev.toFixed(3) + '초 | 기다린 시간의 최대 차이 ' + stat.waitDev.toFixed(3) + '초 | 커넥션을 쥔 시간이 모형보다 긴 정도: 평균 ' + (stat.holdOverSum / Math.max(1, stat.holdN) * 1000).toFixed(1) + 'ms, 최대 ' + (stat.holdOver * 1000).toFixed(0) + 'ms | 기다려서 얻은 요청 가운데 한도 5초에 가장 가까웠던 것: ' + (stat.closest * 1000).toFixed(0) + 'ms 전');
console.log('일치 ' + ok + ' / ' + (partial ? checked : all.length) + (fail ? ' (다른 곳 ' + fail + ')' : ''));
