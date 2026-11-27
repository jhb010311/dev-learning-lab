// "인덱스와 풀 스캔" 실습의 모형 결과를 실제 MySQL 8.4 실행 결과(index_probe.out.txt)와 모든 조합에서 대조한다.
// 선택된 방법 = EXPLAIN의 type과 key(range + idx_orders_amount이면 인덱스, ALL + NULL이면 풀 스캔).
// 읽은 행 = 쿼리를 끝까지 실행한 뒤의 Handler_read_% 값. 풀 스캔은 Handler_read_rnd_next - 1(끝을 확인하는 마지막 호출을 뺀 값), 인덱스는 Handler_read_next.
//   쿼리마다 새로 연 커넥션에서 실행 앞뒤의 차이로 잰 값이고, 같은 문장의 rows_examined(performance_schema)와도 같은지 본다.
// 결과 행 = 실제로 돌려받은 행 수. 버린 행 = 읽은 행 - 결과 행.
// 예상 비용과 예상 행 수 = 실습 파일의 M 표에 옮겨 적은 값이 Probe 출력의 값(정수로 반올림)과 같은지 본다.
//   인덱스가 있을 때: 옵티마이저 트레이스 range_analysis의 table_scan.cost, range_scan_alternatives[0].rows와 cost. 인덱스가 없을 때: EXPLAIN FORMAT=JSON의 query_cost.
//   FORCE INDEX 조합의 비용은 힌트가 없는 같은 쿼리의 트레이스 값이다(힌트가 있으면 MySQL은 풀 스캔의 비용을 1.79769e308로 두고 행 수 어림을 건너뛴다. 이것도 확인한다).
// 이 값들은 통계를 다시 모으거나 버퍼 풀의 상태가 달라지면 조금씩 바뀐다. Probe를 다시 실행했으면 node verify/mysql/gen_index_m.js로 M 표를 다시 만든다.
const fs = require('fs'), path = require('path');
const { load, combos } = require('../model_rows.js');
const lesson = load('index');
const all = fs.readFileSync(path.join(__dirname, 'index_probe.out.txt'), 'utf8').split(/\r?\n/).filter(Boolean);
console.log(all[0]);
const num = x => String(Math.round(x)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const kv = v => Object.fromEntries(v.split('|').map(x => [x.slice(0, x.indexOf('=')), x.slice(x.indexOf('=') + 1)]));
function parse(v) { const p = v.split(' ## ')[0].split(' :: '); return p.length === 3 ? { e: kv(p[0]), t: kv(p[1]), r: kv(p[2]) } : { e: kv(p[0]), r: kv(p[1]) }; }
const real = {}; all.filter(l => !l.startsWith('#') && l.includes(' => ')).forEach(l => { const i = l.indexOf(' => '); real[l.slice(0, i)] = parse(l.slice(i + 4)); });
const height = {}; all.filter(l => /^# N=\d+ idx_orders_amount height=/.test(l)).forEach(l => { const m = /^# N=(\d+) idx_orders_amount height=(\d+)/.exec(l); height[m[1]] = +m[2]; });
const seen = new Set(); let ok = 0, n = 0;
for (const c of combos(lesson)) {
  const key = [c.rows, c.sel, c.idx, c.idx && c.force].join('|');
  if (seen.has(key)) continue; seen.add(key); n++;
  const r = real[key], plain = real[[c.rows, c.sel, true, false].join('|')], sim = lesson.simulate(Object.assign({}, c)), k = sim.k, bad = [], N = +c.rows;
  if (!r) { console.log('Probe 출력에 없는 조합: ' + key); continue; }
  const viaIdx = r.e.type === 'range' && r.e.key === 'idx_orders_amount', full = r.e.type === 'ALL' && r.e.key === 'null';
  if (!viaIdx && !full) bad.push('실행 계획  ' + JSON.stringify(r.e));
  const read = full ? +r.r.rnd_next - 1 : +r.r.next, out = +r.r.out;
  if (viaIdx && +r.r.rnd_next !== 0) bad.push('인덱스로 읽었는데 Handler_read_rnd_next가 ' + r.r.rnd_next);
  if (+r.r.examined !== read || +r.r.sent !== out) bad.push('rows_examined ' + r.r.examined + ', rows_sent ' + r.r.sent + '  (Handler로 센 값 ' + read + ', 결과 ' + out + ')');
  // 예상 비용: 그 방법에 옵티마이저가 매긴 값
  const cost = !c.idx ? +r.e.query_cost : viaIdx ? +plain.t.range_cost : +plain.t.scan_cost;
  const want = [viaIdx ? '인덱스' : '풀 스캔', num(read) + '행', num(out) + '행', num(read - out) + '행', num(cost)];
  if (JSON.stringify(sim.row) !== JSON.stringify(want)) bad.push('결과 표  모형 ' + sim.row.join(' | ') + '  실제 ' + want.join(' | '));
  // 단계와 화면에 나오는 값
  if (k.matched !== out) bad.push('조건에 걸리는 행  모형 ' + k.matched + '  실제 ' + out);
  if (k.est !== +(c.idx ? plain.t.scan_rows : r.e.rows)) bad.push('통계의 테이블 행 수  모형 ' + k.est + '  실제 ' + (c.idx ? plain.t.scan_rows : r.e.rows));
  if (k.costFull !== Math.round(c.idx ? +plain.t.scan_cost : +r.e.query_cost)) bad.push('풀 스캔의 비용  모형 ' + k.costFull + '  실제 ' + (c.idx ? plain.t.scan_cost : r.e.query_cost));
  if (c.idx) {
    if (k.rr !== +plain.t.range_rows || k.costIdx !== Math.round(+plain.t.range_cost)) bad.push('인덱스 쪽 어림  모형 ' + k.rr + '행, 비용 ' + k.costIdx + '  실제 ' + plain.t.range_rows + '행, 비용 ' + plain.t.range_cost);
    if ((k.costIdx < k.costFull) !== (plain.t.chosen === 'true')) bad.push('힌트 없이 고르는 방법  모형 ' + (k.costIdx < k.costFull ? '인덱스' : '풀 스캔') + '  실제 chosen=' + plain.t.chosen);
    if ((plain.e.type === 'range') !== (plain.t.chosen === 'true')) bad.push('트레이스의 chosen과 EXPLAIN의 type이 어긋남');
    if (r.e.possible_keys !== 'idx_orders_amount') bad.push('possible_keys  실제 ' + r.e.possible_keys);
    if (viaIdx && k.h !== height[c.rows]) bad.push('인덱스의 높이  모형 ' + k.h + '  실제 ' + height[c.rows]);
    // 건당 비용: 인덱스 쪽이 풀 스캔보다 비싸다고 계산했는가
    if (!(+plain.t.range_cost / +plain.t.range_rows > +plain.t.scan_cost / +plain.t.scan_rows)) bad.push('건당 비용이 인덱스 쪽이 더 비싸지 않음');
  } else if (r.e.possible_keys !== 'null') bad.push('possible_keys  실제 ' + r.e.possible_keys);
  if (c.idx && c.force) {
    if (!viaIdx) bad.push('FORCE INDEX인데 인덱스를 쓰지 않음');
    if (!/e308$/.test(r.t.scan_cost) || r.t.dives !== 'skipped_due_to_force_index') bad.push('FORCE INDEX의 트레이스  ' + JSON.stringify(r.t));
  }
  if (bad.length) console.log('다름: ' + key + '\n   ' + bad.join('\n   ')); else ok++;
}
console.log('일치 ' + ok + ' / ' + n + (Object.keys(real).length === n ? '' : '  (Probe 출력의 조합 수 ' + Object.keys(real).length + '개와 다름)'));
// 덧붙인 확인 1: 가정에 적은 "등호 조건이면 절반이 걸려도 인덱스(ref)를 고른다"
const eq = all.filter(l => l.startsWith('# extra eq50')).map(l => { const m = /N=(\d+) => (.*?) \| matched=(\d+)/.exec(l), e = kv(m[2]); return m[1] + '행: type=' + e.type + ', key=' + e.key + ' (걸리는 행 ' + num(m[3]) + ')'; });
console.log('등호 조건(status = \'CANCELED\', 50%): ' + eq.join(' / ') + (eq.length === 3 && eq.every(x => /type=ref, key=idx_orders_status/.test(x)) ? '  → 세 크기 모두 ref' : '  → 가정의 문장과 다름'));
// 덧붙인 확인 2: 가정에 적은 경계, 높이, 실행 시간(한 번 잰 값)
for (const N of ['1000', '100000', '10000000']) {
  const sels = ['0.1', '1', '10', '20', '30', '50'], first = sels.find(s => real[N + '|' + s + '|true|false'].e.type === 'ALL');
  const ms = (idx, force) => sels.map(s => real[[N, s, idx, force].join('|')].r.ms).join('/');
  console.log(num(N) + '행: 풀 스캔을 고르기 시작한 비율 ' + first + '%, 인덱스 높이 ' + height[N] + ', 시간(ms) 인덱스 없음 ' + ms(false, false) + ' | 인덱스 있음 ' + ms(true, false) + ' | FORCE INDEX ' + ms(true, true));
}
