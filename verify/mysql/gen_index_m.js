// index_probe.out.txt에서 "인덱스와 풀 스캔" 실습의 M 표(옵티마이저가 계산한 비용과 예상 행 수, 인덱스 높이)를 만들어
// 한국어와 영어 실습 파일의 M 줄 세 개를 바꿔 쓴다. IndexProbe를 다시 실행한 뒤에 실행한다: node verify/mysql/gen_index_m.js
const fs = require('fs'), path = require('path');
const all = fs.readFileSync(path.join(__dirname, 'index_probe.out.txt'), 'utf8').split(/\r?\n/).filter(Boolean);
const kv = v => Object.fromEntries(v.split('|').map(x => [x.slice(0, x.indexOf('=')), x.slice(x.indexOf('=') + 1)]));
const real = {}; all.filter(l => !l.startsWith('#') && l.includes(' => ')).forEach(l => { const i = l.indexOf(' => '), p = l.slice(i + 4).split(' ## ')[0].split(' :: '); real[l.slice(0, i)] = p.length === 3 ? { e: kv(p[0]), t: kv(p[1]) } : { e: kv(p[0]) }; });
const lines = {};
for (const N of ['1000', '100000', '10000000']) {
  const h = +/^# N=\d+ idx_orders_amount height=(\d+)/.exec(all.find(l => l.startsWith('# N=' + N + ' idx_orders_amount')))[1];
  const est = new Set(), r = ['0.1', '1', '10', '20', '30', '50'].map(s => {
    const a = real[N + '|' + s + '|false|false'], b = real[N + '|' + s + '|true|false'];
    est.add(a.e.rows); est.add(b.t.scan_rows);
    return "'" + s + "': [" + [Math.round(+a.e.query_cost), Math.round(+b.t.scan_cost), +b.t.range_rows, Math.round(+b.t.range_cost)].join(', ') + ']';
  });
  if (est.size !== 1) throw new Error(N + '행: 통계의 테이블 행 수가 실행마다 다름 ' + [...est].join(', '));
  lines[N] = "    '" + N + "': { est: " + [...est][0] + ', h: ' + h + ', r: { ' + r.join(', ') + ' } },';
}
for (const f of ['../../src/lessons/17_index.js', '../../src/en/lessons/17_index.js']) {
  const p = path.join(__dirname, f), src = fs.readFileSync(p, 'utf8').split('\n');
  for (const N in lines) { const i = src.findIndex(l => l.startsWith("    '" + N + "': { est: ")); if (i < 0) throw new Error(f + ': M의 ' + N + ' 줄이 없음'); src[i] = lines[N]; }
  fs.writeFileSync(p, src.join('\n'));
}
Object.values(lines).forEach(l => console.log(l));
