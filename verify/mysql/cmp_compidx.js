// "복합·커버링 인덱스" 실습의 모형 결과를 실제 MySQL 8.4 실행 결과(compidx_probe.out.txt)와 서른두 가지 조합에서 대조한다.
// type, key, Extra는 EXPLAIN에 나온 글자 그대로 비교한다.
// 인덱스에서 읽은 항목 = Handler_read_next. 인덱스 컨디션 푸시다운(Using index condition)이 쓰인 조합은 켠 채로는 걸러지고 남은 항목만 세어지므로,
//   ICP를 끄고 같은 계획(type, key, key_len이 같음)으로 실행한 값을 쓴다. 풀 스캔(ALL)은 인덱스를 읽지 않으므로 0.
// 테이블에서 읽은 행 = ALL이면 Handler_read_rnd_next - 1(끝을 확인하는 마지막 호출을 뺀 값), Extra에 Using index가 있으면 0, 그 밖에는 ICP를 켠 실행의 Handler_read_next.
// Handler 값은 쿼리마다 새로 연 커넥션에서 실행 앞뒤의 차이로 잰다(FLUSH STATUS는 다른 세션의 값까지 지우므로 쓰지 않는다).
// 범위를 좁힌 컬럼 = 그 컬럼들의 조건에 맞는 실제 행 수(# counts 줄, 인덱스와 상관없이 센 값)가 인덱스에서 읽은 항목 수와 같은지로 확인한다.
// 스킵 스캔 = Extra의 Using index for skip scan, 건너뛴 값의 묶음 수는 (Handler_read_key - 1) / 2.
const fs = require('fs'), path = require('path');
const { load, combos } = require('../model_rows.js');
const lesson = load('compidx');
const all = fs.readFileSync(path.join(__dirname, 'compidx_probe.out.txt'), 'utf8').split(/\r?\n/).filter(Boolean);
console.log(all[0]);
const num = x => String(Math.round(x)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const kv = v => Object.fromEntries(v.split('|').map(x => [x.slice(0, x.indexOf('=')), x.slice(x.indexOf('=') + 1)]));
const pair = v => { const [e, r] = v.split(' :: '); return { e: kv(e), r: kv(r) }; };
function parse(v) {
  const parts = v.split(' ## ')[0].split(' || '), o = pair(parts[0]);
  parts.slice(1).forEach(p => { const i = p.indexOf(': '), name = p.slice(0, i), body = p.slice(i + 2); o[name] = name === 'skiptrace' ? body : pair(body); });
  return o;
}
const real = {}; all.filter(l => !l.startsWith('#') && l.includes(' => ')).forEach(l => { const [k, v] = l.split(' => '); real[k] = parse(v); });
const counts = kv(all.find(l => l.startsWith('# counts')).slice('# counts '.length));
const distinct = kv(all.find(l => l.startsWith('# distinct')).slice('# distinct '.length));
const KEYLEN = { m: 4, s: 42, d: 5 };   // member_id INT, status VARCHAR(10) utf8mb4, created_at DATETIME
const seen = new Set(); let ok = 0, n = 0;
for (const c of combos(lesson)) {
  const key = [c.ord, c.m, c.s, c.d, c.sel].join('|');
  if (seen.has(key)) continue; seen.add(key); n++;
  const r = real[key], sim = lesson.simulate(Object.assign({}, c)), p = sim.p, bad = [];
  if (!r) { console.log('Probe 출력에 없는 조합: ' + key); continue; }
  const extra = r.e.Extra === 'null' ? '' : r.e.Extra, icp = /Using index condition/.test(extra), skip = /skip scan/.test(extra);
  if (icp && !(r.icpoff && r.icpoff.e.type === r.e.type && r.icpoff.e.key === r.e.key && r.icpoff.e.key_len === r.e.key_len && +r.icpoff.r.out === +r.r.out)) bad.push('ICP를 끈 실행의 계획이나 결과가 다름');
  const idxRead = r.e.type === 'ALL' ? 0 : icp ? +r.icpoff.r.next : +r.r.next;
  const tblRead = r.e.type === 'ALL' ? +r.r.rnd_next - 1 : /Using index( for skip scan)?(;|$)/.test(extra) ? 0 : +r.r.next;
  // 결과 표의 다섯 칸
  const usedNames = (p.used.map(k => lesson.COLS[k][0]).join(', ') || '없음') + (p.skip.length ? ' (' + p.skip.map(k => lesson.COLS[k][0]).join(', ') + ' 건너뜀)' : '');
  const want = [usedNames, r.e.type, num(idxRead) + '개', num(tblRead) + '행', extra || '(없음)'];
  if (JSON.stringify(sim.row) !== JSON.stringify(want)) bad.push('결과 표  모형 ' + sim.row.join(' | ') + '  실제 ' + want.join(' | '));
  // key
  if ((r.e.key === 'null') !== (p.type === 'ALL') || (r.e.key !== 'null' && r.e.key !== 'idx_orders')) bad.push('key  실제 ' + r.e.key);
  // 범위를 좁힌 컬럼: 그 컬럼들의 조건에 실제로 맞는 행 수 = 인덱스에서 읽은 항목 수, 그리고 key_len이 그 컬럼들을 담을 만큼인지
  if (p.used.length) {
    const cnt = +counts[['m', 's', 'd'].filter(k => p.used.includes(k)).join('')];
    if (cnt !== idxRead) bad.push('범위를 좁힌 컬럼(' + p.used.join('') + ')의 조건에 맞는 행 ' + cnt + '개와 읽은 항목 ' + idxRead + '개가 다름');
    const need = lesson.order(c).slice(0, lesson.order(c).indexOf(p.used[p.used.length - 1]) + 1).reduce((a, k) => a + KEYLEN[k], 0);
    if (+r.e.key_len < need) bad.push('key_len ' + r.e.key_len + '이 범위를 좁힌 컬럼까지의 길이 ' + need + '보다 짧음');
  } else if (idxRead !== 0 && idxRead !== p.N) bad.push('범위를 좁히지 못했는데 읽은 항목이 ' + idxRead);
  // 걸러지고 남은 수, 결과 행 수
  if (+r.r.out !== Math.round(p.out)) bad.push('결과 행  모형 ' + Math.round(p.out) + '  실제 ' + r.r.out);
  // 같은 쿼리의 rows_examined(performance_schema)와도 맞는지 본다: 스토리지 엔진이 서버에 돌려준 행 수(ICP로 걸러진 것은 빠진다). 스킵 스캔에서는 MySQL 8.4가 이 값을 0으로 적는다.
  const handed = r.e.type === 'ALL' ? +r.r.rnd_next - 1 : +r.r.next;
  if (+r.r.examined !== (skip ? 0 : handed) || +r.r.sent !== +r.r.out) bad.push('rows_examined ' + r.r.examined + ', rows_sent ' + r.r.sent + '  (Handler로 센 값 ' + handed + ', 결과 ' + r.r.out + ')');
  // 스킵 스캔
  if (skip !== (p.skip.length > 0)) bad.push('스킵 스캔 여부  모형 ' + (p.skip.length > 0) + '  실제 ' + skip);
  if (skip && (+r.r.key - 1) / 2 !== p.groups) bad.push('건너뛴 값의 묶음 수  모형 ' + p.groups + '  실제 (Handler_read_key - 1) / 2 = ' + (+r.r.key - 1) / 2);
  if (skip && p.groups !== p.skip.reduce((a, k) => a * +distinct[lesson.COLS[k][0]], 1)) bad.push('건너뛴 컬럼의 값 종류 수가 실제 데이터와 다름');
  // 단계 문장이 말하는 것: SELECT *에서는 스킵 스캔을 쓸 수 없다, 값이 많은 created_at을 건너뛰어야 하면 고르지 않는다
  const covPlan = lesson.plan(Object.assign({}, c, { sel: 'cov' }));
  if (c.sel === 'star' && covPlan.skip.length && !/query_references_nonkey_column/.test(r.skiptrace)) bad.push('SELECT *에서 스킵 스캔을 못 쓰는 까닭이 트레이스에 없음: ' + r.skiptrace);
  if (c.sel === 'cov' && !p.skip.length && !p.used.includes('d') && !c.d && c.s && lesson.order(c)[2] === 's' && !/"num_groups"/.test(r.skiptrace)) bad.push('스킵 스캔을 따져 본 흔적이 트레이스에 없음: ' + r.skiptrace);
  if (bad.length) console.log('다름: ' + key + '\n   ' + bad.join('\n   ')); else ok++;
}
console.log('일치 ' + ok + ' / ' + n + (Object.keys(real).length === n ? '' : '  (Probe 출력의 조합 수 ' + Object.keys(real).length + '개와 다름)'));
// 덧붙인 확인: 화면의 가정(0.1%, 50%, 10%, 서로 독립)이 실제 데이터와 같은지
const C = lesson.COLS, exp = k => Math.round(1000000 * k.split('').reduce((a, x) => a * C[x][2], 1)), badCnt = Object.keys(counts).filter(k => exp(k) !== +counts[k]);
console.log('조건에 맞는 실제 행 수: ' + (badCnt.length ? '다름 ' + badCnt.map(k => k + ' 모형 ' + exp(k) + ' 실제 ' + counts[k]).join(', ') : '일곱 가지 조건 조합 모두 일치'));
// 덧붙인 확인: (member_id, created_at, status) 순서에서 세 조건을 모두 걸면 key_len은 51로 나오지만 읽은 항목은 member_id와 created_at 조건에 맞는 100개
const k51 = real['mcs|true|true|true|star'];
console.log('mcs, 세 조건, SELECT *: key_len=' + k51.e.key_len + ', ICP를 끄고 읽은 항목 ' + k51.icpoff.r.next + '개, ICP를 켜고 읽은 항목 ' + k51.r.next + '개');
