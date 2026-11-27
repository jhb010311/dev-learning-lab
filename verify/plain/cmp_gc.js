// "GC와 메모리 누수" 실습의 모형 결과를 실제 JVM의 GC 로그(GcProbe.out.txt, gc_probe.js와 GcProbe.java)와 대조한다.
// 범위 설정의 양 끝과 기본값만이 아니라 화면에서 고를 수 있는 324가지 조합을 모두 본다.
// 조합마다 결과 표의 네 열과, GC가 일어난 순서 전체(몇 틱에 어떤 GC가 돌았고 Eden·Survivor·Old가 몇 칸에서 몇 칸이 됐는지)를 비교한다.
const fs = require('fs'), path = require('path');
const { load, combos } = require('../model_rows.js');
const lesson = load('gc');
const lines = fs.readFileSync(path.join(__dirname, 'GcProbe.out.txt'), 'utf8').split(/\r?\n/).filter(Boolean);
console.log(lines[0]);
const real = {}, extra = {}, long = {};
lines.slice(1).forEach(l => { const [k, v] = l.split(' => '); if (k.startsWith('extra|')) extra[k.slice(6)] = v; else if (k.startsWith('long|')) long[k.slice(5)] = v; else real[k] = v.split('|'); });
const all = combos(lesson, { rate: [2, 3, 4, 5, 6, 7, 8, 9, 10], live: [0, 10, 20, 30, 40, 50] });
let ok = 0, n = 0, gcs = 0, needLong = 0, longOk = 0;
for (const c of all) {
  const key = [c.rate, c.live, c.heap, c.leak].join('|'), r = real[key]; n++;
  if (!r) { console.log('실행 결과 없음: ' + key); continue; }
  const [minor, full, oldEnd, end, seq] = r, sim = lesson.simulate(Object.assign({}, c));
  const want = [minor + '번', full + '번', oldEnd + '/' + sim.OC + '칸', end];
  gcs += sim.gc.length;
  if (JSON.stringify(sim.row) === JSON.stringify(want) && sim.gc.join(';') === seq) ok++;
  else console.log('다름: ' + key + '\n  모형 ' + sim.row.join(' / ') + '  ' + sim.gc.join(';') + '\n  실제 ' + want.join(' / ') + '  ' + seq);
  // "더 오래 돌리면 OutOfMemoryError로 끝납니다": 누수가 있는데 40틱 안에 죽지 않은 조합을 400틱까지 돌린 결과
  if (c.leak && sim.row[3] === '정상') { needLong++; if (/^OutOfMemoryError\|/.test(long[[c.rate, c.live, c.heap].join('|')] || '')) longOk++; else console.log('긴 실행이 OutOfMemoryError로 끝나지 않음: ' + key); }
}
console.log('일치 ' + ok + ' / ' + n + ' (대조한 GC ' + gcs + '번)');
console.log('누수가 있는데 40틱을 버틴 조합을 400틱까지 돌리면 OutOfMemoryError: ' + longOk + ' / ' + needLong);
// 글에서 말하는 사실
const p = /Pause Young (\d+)번 평균 ([\d.]+)ms, Pause Full (\d+)번 평균 ([\d.]+)ms/.exec(extra['작은 객체(10KB)를 많이 만드는 프로그램의 멈춤 시간'] || '');
const sizeOk = ['small', 'mid', 'large'].every(h => { const m = /Eden (\d+)K, Survivor (\d+)K, Old (\d+)K/.exec(extra[h + ' 힙의 실제 크기'] || ''), z = lesson.SIZES[h]; return m && [+m[1], +m[2], +m[3]].every((k, i) => Math.floor(k / 4096) === z[i]); });
const facts = [
  ['세 가지 힙의 Eden, Survivor, Old에 4MB 객체가 화면의 칸 수만큼 들어감', sizeOk],
  ['작은 객체가 많은 프로그램에서는 Pause Full의 평균이 Pause Young의 평균보다 김: ' + (p ? p[0] : '기록 없음'), !!p && +p[1] > 0 && +p[3] > 0 && +p[4] > +p[2]],
];
let fo = 0; facts.forEach(f => { if (f[1]) fo++; else console.log('사실 확인 다름: ' + f[0]); });
console.log('따로 확인한 사실 ' + fo + ' / ' + facts.length);
console.log('참고: ' + (extra['이 프로그램(4MB 객체)의 멈춤 시간'] || ''));
console.log('참고: 옵션 없이 실행하면 고르는 수집기 ' + (extra['옵션 없이 실행하면 고르는 수집기'] || '기록 없음'));
