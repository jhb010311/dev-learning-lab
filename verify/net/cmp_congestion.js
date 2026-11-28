// "흐름 제어와 혼잡 제어" 실습의 모형 결과를 실제 리눅스 커널 TCP(Reno)의 실행 결과(congestion_probe.out.txt)와 대조한다.
// 결과 표의 다섯 칸을 실행에서 잰 값으로 만든다.
//   보낸 양: 왕복마다 나간 데이터 세그먼트 수(재전송 포함) / 유실 직후의 문턱값: 유실이 일어난 다음 왕복의 커널 ssthresh /
//   유실 직후의 혼잡 윈도: 유실이 일어난 다음 왕복의 커널 cwnd / 합 / 수신 윈도에 막힌 왕복: 수신 윈도만큼 보냈고 커널 cwnd가 그보다 컸던 왕복 수
// 칸마다 몇 조합이 맞는지와, 되풀이 실행끼리 같은 값이 나왔는지를 함께 낸다.
const fs = require('fs'), path = require('path');
const { load, combos } = require('../model_rows.js');
const lesson = load('congestion');
const lines = fs.readFileSync(path.join(__dirname, 'congestion_probe.out.txt'), 'utf8').split(/\r?\n/).filter(l => l.includes(' => ') && !l.startsWith('#'));
const real = {};   // key -> [실행마다의 row]
for (const ln of lines) {
  const [k, v] = ln.split(' => ');
  if (v.startsWith('(실행 실패)')) { (real[k] = real[k] || []).push(null); continue; }
  const [fl, cw, st] = v.split('|'), F = fl.split(' ').map(Number), C = cw.split(' ').map(Number), T = st.split(' ').map(Number);
  const [loss, at, , rwnd] = k.split('|');
  const lost = loss !== 'none', i = +at;   // 0부터 세면 at번째 왕복의 다음 왕복
  const blocked = F.filter((f, j) => f === +rwnd && C[j] > +rwnd).length;
  (real[k] = real[k] || []).push([F.join(' '), lost ? T[i] + '조각' : '유실 없음', lost ? C[i] + '조각' : '유실 없음', F.reduce((a, b) => a + b, 0) + '조각', blocked + '번']);
}
const COLS = lesson.columns, col = COLS.map(() => 0), seen = new Set();
let all = 0, total = 0, stable = 0, failed = 0;
const diffs = [];
for (const c of combos(lesson, { at: [3, 4, 5, 6, 7, 8, 9, 10] })) {
  const k = [c.loss, c.at, c.ssth, c.rwnd].join('|'); if (seen.has(k)) continue; seen.add(k); total++;
  const row = lesson.simulate(Object.assign({}, c)).row, runs = (real[k] || []).filter(Boolean);
  if (!runs.length) { failed++; diffs.push('실행 결과 없음: ' + k); continue; }
  if (runs.every(r => JSON.stringify(r) === JSON.stringify(runs[0]))) stable++;
  const r = runs[0];
  row.forEach((x, j) => { if (x === r[j]) col[j]++; });
  if (JSON.stringify(row) === JSON.stringify(r)) all++; else diffs.push('다름: ' + k + '\n  모형 ' + row.join(' / ') + '\n  실제 ' + r.join(' / '));
}
if (process.argv.includes('-v')) diffs.forEach(d => console.log(d));
console.log('조합 ' + total + '개 (실행 결과가 없는 조합 ' + failed + '개), 되풀이 실행끼리 같은 값: ' + stable + '개');
COLS.forEach((n, j) => console.log('  ' + n + ': 일치 ' + col[j] + ' / ' + total));
console.log('일치 ' + all + ' / ' + total + ' (다섯 칸이 모두 같은 조합)');
const byLoss = {};
for (const k of seen) { const l = k.split('|')[0], row = lesson.simulate({ loss: l, at: +k.split('|')[1], ssth: k.split('|')[2], rwnd: k.split('|')[3] }).row, r = (real[k] || []).filter(Boolean)[0];
  byLoss[l] = byLoss[l] || [0, 0]; byLoss[l][1]++; if (r && JSON.stringify(row) === JSON.stringify(r)) byLoss[l][0]++; }
console.log('유실 종류별: ' + Object.entries(byLoss).map(([l, [a, b]]) => l + ' ' + a + '/' + b).join(', '));
