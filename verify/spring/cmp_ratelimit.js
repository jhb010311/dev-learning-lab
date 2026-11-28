// "요청 수 제한" 실습(ratelimit)의 모형을 실제 실행 결과(ratelimit_probe.out.txt, ratelimit_run.js가 만든다)와 대조한다. 사용: node verify/spring/cmp_ratelimit.js
//  1. logical: 아홉 조합의 요청 하나하나에서 통과/거절과 단계의 핵심 값(고정 윈도의 카운터, 슬라이딩 윈도가 본 기록 수, 토큰 버킷의 토큰 수)을 비교하고, 결과 표의 세 열을 비교한다.
//  2. par: 같은 시각의 요청을 스레드 여러 개로 동시에 처리했을 때도 시각마다 통과한 수가 모형과 같은가.
//  3. concurrent: 화면의 코드는 빈 상태에서 동시에 온 12건 가운데 정확히 5건만 통과시키는가. 명령 세 개를 따로 보내는 비교용 슬라이딩 윈도는 5건을 넘길 때가 있는가(실습의 글이 기대는 사실. 몇 번 넘겼는지는 실행마다 다르다).
//  4. real: 화면의 코드 그대로(now = System.currentTimeMillis(), Bucket4j의 기본 시계) 열 번 실행한 결과가 모형과 같은가. 결과 표는 모든 조합·회차에서, 요청 하나하나는 sliding|even을 뺀 여덟 조합에서 같아야 한다.
//     "고르게" 패턴에는 두 요청이 정확히 1초 차이 나거나 토큰이 정확히 1개가 되는 순간이 있어, 요청이 정한 밀리초보다 늦게 처리되면 결과가 갈릴 수 있다. 늦은 정도도 적는다.
//  5. 결과 파일이 지금 화면의 코드로 만든 것인가(코드의 sha256).
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { load, combos } = require('../model_rows.js');
const l = load('ratelimit');
const lines = fs.readFileSync(path.join(__dirname, 'ratelimit_probe.out.txt'), 'utf8').split(/\r?\n/).filter(Boolean);
const P = {}; lines.filter(x => x[0] !== '#').forEach(x => { const i = x.indexOf(' => '); P[x.slice(0, i)] = x.slice(i + 4).split(','); });
let fail = 0; const bad = m => { fail++; console.log('다름: ' + m); };
console.log(lines[0]);

// 모형의 요청 하나하나: 시각(ms), 통과 여부, 단계 문장에 적힌 값
function model(c) {
  const sim = l.simulate(Object.assign({}, c)), ts = l.times(c.pat), ev = sim.events;
  if (ev.length !== ts.length) throw new Error('단계 수가 요청 수와 다르다');
  const reqs = ev.map((e, i) => {
    const m = c.algo === 'fixed' ? /카운터가 (\d+)/.exec(e.s) : c.algo === 'sliding' ? /통과한 요청이 (\d+)건/.exec(e.s) : /토큰이 ([\d.]+)개/.exec(e.s);
    if (!m) throw new Error('단계 문장에서 값을 찾지 못함: ' + e.s);
    return { t: Math.round(ts[i] * 1000), ok: e.k !== 'bad', seen: Math.floor(+m[1] + 1e-9) };
  });
  return { sim, reqs };
}
// 실행 결과에서 결과 표의 세 열을 다시 만든다(모형과 같은 식)
function rowOf(reqs) {
  const pass = reqs.filter(r => r.ok); let peak = 0;
  pass.forEach(p => { const n = pass.filter(q => q.t >= p.t && q.t < p.t + 1000).length; if (n > peak) peak = n; });
  return [pass.length + '건', (reqs.length - pass.length) + '건', peak + '건'];
}

const all = combos(l);
let rowOk = 0, reqOk = 0, reqN = 0, parOk = 0;
for (const c of all) {
  const m = model(c), key = c.algo + '|' + c.pat, got = (P['logical|' + key] || []).map(x => { const p = x.split(':'); return { t: +p[0], ok: p[1] === '200', seen: +p[2] }; });
  if (got.length !== m.reqs.length) { bad('logical ' + key + ' 요청 수 ' + got.length + ' ≠ ' + m.reqs.length); continue; }
  let same = true;
  m.reqs.forEach((r, i) => { reqN++; const g = got[i]; if (g.t === r.t && g.ok === r.ok && g.seen === r.seen) reqOk++; else { same = false; bad('logical ' + key + ' 요청 ' + (i + 1) + ' (' + r.t + 'ms): 모형 ' + (r.ok ? '통과' : '거절') + '·' + r.seen + ' / 실행 ' + (g.ok ? '통과' : '거절') + '·' + g.seen); } });
  const row = rowOf(got);
  if (JSON.stringify(row) === JSON.stringify(m.sim.row) && same) rowOk++; else if (JSON.stringify(row) !== JSON.stringify(m.sim.row)) bad('logical ' + key + ' 결과 표: 모형 ' + m.sim.row.join(' | ') + ' / 실행 ' + row.join(' | '));
  // par: 시각마다 통과한 수
  const groups = {}; m.reqs.forEach(r => { const g = groups[r.t] = groups[r.t] || { n: 0, pass: 0 }; g.n++; if (r.ok) g.pass++; });
  const want = Object.keys(groups).map(Number).sort((a, b) => a - b).map(t => t + ':' + groups[t].n + ':' + groups[t].pass).join(',');
  if ((P['par|' + key] || []).join(',') === want) parOk++; else bad('par ' + key + '\n  모형 ' + want + '\n  실행 ' + (P['par|' + key] || []).join(','));
}
console.log('logical(시각표의 시각을 넣어 실행): 결과 표 일치 ' + rowOk + ' / ' + all.length + ', 요청 하나하나(통과 여부와 단계의 값) 일치 ' + reqOk + ' / ' + reqN);
console.log('par(같은 시각의 요청을 스레드 여러 개로 동시에): 시각마다 통과한 수 일치 ' + parOk + ' / ' + all.length);

// 3. concurrent
const cc = k => (P['concurrent|' + k] || []).map(Number), range = a => (Math.min(...a) === Math.max(...a) ? String(a[0]) : Math.min(...a) + '~' + Math.max(...a));
for (const k of ['fixed', 'sliding', 'bucket']) if (!(cc(k).length === 20 && cc(k).every(x => x === 5))) bad('concurrent ' + k + ': 12건 가운데 5건만 통과해야 하는데 ' + cc(k).join(','));
const s3 = cc('sliding3'), over5 = s3.filter(x => x > 5).length;
if (!(s3.length === 20 && over5 > 0 && s3.every(x => x >= 5))) bad('concurrent sliding3: 5건을 넘긴 반복이 있어야 하는데 ' + s3.join(','));
console.log('concurrent(빈 상태에서 12건을 동시에, 20번): 고정 윈도 ' + range(cc('fixed')) + '건, 슬라이딩 윈도(화면의 Lua 스크립트) ' + range(cc('sliding')) + '건, 토큰 버킷 ' + range(cc('bucket')) + '건, 명령 세 개를 따로 보내는 슬라이딩 윈도 ' + range(s3) + '건 통과');
// 실습의 글이 이 숫자를 그대로 적었는가
const sumText = l.simulate({ algo: 'sliding', pat: 'burst' }).summary.join(' '), wantText = '20번 가운데 ' + over5 + '번 제한인 5건보다 많이 통과했습니다(많을 때는 ' + Math.max(...s3) + '건)';
if (!sumText.includes(wantText)) bad('요약에 "' + wantText + '"가 없다');
if (!l.assume.includes(wantText)) bad('assume에 "' + wantText + '"가 없다');

// 4. real: 화면의 코드 그대로(실제 시계). 결과 표는 아홉 조합 모두, 모든 회차에서 모형과 같아야 한다.
//    요청 하나하나는 경계에 걸리는 sliding|even(두 요청이 정확히 1초 차이)만 회차마다 달라도 되고, 달랐던 회차를 적는다. 나머지 여덟 조합은 모든 회차에서 같아야 한다
const rounds = [...new Set(Object.keys(P).filter(k => k.startsWith('real|')).map(k => +k.split('|')[1]))];
const TIE = 'sliding|even';
let realRowOk = 0, realOk = 0, realN = 0; const tieNote = [];
for (const round of rounds) for (const c of all) {
  const m = model(c), key = c.algo + '|' + c.pat, got = (P['real|' + round + '|' + key] || []).map(x => { const p = x.split(':'); return { t: +p[0], ok: p[1] === '200' }; });
  realN++;
  if (got.length === m.reqs.length && JSON.stringify(rowOf(got)) === JSON.stringify(m.sim.row)) realRowOk++; else bad('real ' + round + ' ' + key + ' 결과 표: 모형 ' + m.sim.row.join(' | ') + ' / 실행 ' + rowOf(got).join(' | '));
  const diff = m.reqs.filter((r, i) => !got[i] || got[i].ok !== r.ok).length;
  if (diff === 0) realOk++; else if (key === TIE) tieNote.push(round + '회차 ' + diff + '건'); else bad('real ' + round + ' ' + key + ': 요청 ' + diff + '건의 통과 여부가 모형과 다름');
}
const lates = Object.keys(P).filter(k => k.startsWith('real|')).flatMap(k => P[k].map(x => +x.split(':')[3]));
if (rounds.length < 10) bad('real을 ' + rounds.length + '번만 실행했다');
console.log('real(화면의 코드 그대로, 실제 시계, ' + rounds.length + '번): 결과 표 일치 ' + realRowOk + ' / ' + realN + ', 요청 하나하나까지 일치 ' + realOk + ' / ' + realN + ' (요청이 시각표의 밀리초에 처리된 것 ' + lates.filter(x => x === 0).length + ' / ' + lates.length + ', 가장 늦은 것 ' + Math.max(...lates) + 'ms)');
console.log('  ' + TIE + '에서 요청 하나하나가 모형과 다르게 나온 회차: ' + (tieNote.length ? tieNote.join(', ') : '없음') + ' / ' + rounds.length + '회');
const tieText = '열 번 가운데 ' + ['', '한', '두', '세', '네', '다섯', '여섯', '일곱', '여덟', '아홉', '열'][tieNote.length] + ' 번';
if (tieNote.length && !l.assume.includes(tieText)) bad('assume에 "' + tieText + '"가 없다');

// 5. 화면 코드의 sha256
const sha = crypto.createHash('sha256').update(['fixed', 'sliding', 'bucket'].map(a => l.codeBody({ algo: a })).join('\n---\n')).digest('hex');
if (!lines[0].includes('code ' + sha)) bad('결과 파일이 지금 화면의 코드로 만든 것이 아니다(ratelimit_run.js를 다시 실행)');
console.log(fail ? '\n대조 실패 ' + fail + '개' : '\n일치 ' + rowOk + ' / ' + all.length + ' (시각표의 시각을 넣은 실행). 실제 시계로는 결과 표 ' + realRowOk + ' / ' + realN + ', 요청 하나하나 ' + realOk + ' / ' + realN);
process.exit(fail ? 1 : 0);
