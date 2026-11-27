// "스레드 수와 컨텍스트 스위칭" 실습의 결과를 실제로 잰 값(CtxSwitch.out.txt, ctx_probe.js와 CtxSwitch.java)과 조합마다 대조한다.
// 화면의 수치는 모형이 계산한 값이 아니라 실습에 넣어 둔 측정값이다. 그래서 (1) 넣어 둔 값이 측정 기록과 같은지,
// (2) 그 값으로 만든 결과 표가 기록과 같은지, (3) 글이 말하는 관계가 측정값에서 성립하는지를 본다.
// 실행: node verify/plain/cmp_ctx.js [data]     (data를 붙이면 실습에 넣을 DATA를 기록에서 만들어 출력한다)
const fs = require('fs'), path = require('path');
const { load, combos } = require('../model_rows.js');
const lesson = load('ctx');
const lines = fs.readFileSync(path.join(__dirname, 'CtxSwitch.out.txt'), 'utf8').split(/\r?\n/).filter(Boolean);
console.log(lines[0]);
const real = {};
lines.slice(1).forEach(l => { const [k, v] = l.split(' => '); if (!k.startsWith('rep|')) real[k] = v.split('|').map(Number); });
if (process.argv[2] === 'data') { console.log('  DATA: { ' + Object.keys(real).map(k => "'" + k + "': [" + real[k].join(', ') + ']').join(', ') + ' },'); process.exit(0); }
// 화면의 표기(실습과 같은 규칙을 따로 적어 둔 것)
const n0 = x => String(Math.round(x)), n1 = x => String(Math.round(x * 10) / 10), ms = x => x >= 1000 ? n1(x / 1000) + '초' : x >= 100 ? n0(x) + 'ms' : n1(x) + 'ms';
let ok = 0, n = 0;
for (const c of combos(lesson)) {
  const key = c.core + '|' + c.th + '|' + c.kind, r = real[key]; n++;
  if (!r) { console.log('실행 결과 없음: ' + key); continue; }
  const want = [n0(r[0]) + '건', n0(r[1]) + '%', ms(r[2]), n0(r[3] + r[4]) + '번'], sim = lesson.simulate(Object.assign({}, c));
  if (JSON.stringify(sim.row) === JSON.stringify(want) && JSON.stringify(lesson.DATA[key]) === JSON.stringify(r)) ok++;
  else console.log('다름: ' + key + '\n  실습 ' + sim.row.join(' / ') + ' ' + JSON.stringify(lesson.DATA[key]) + '\n  기록 ' + want.join(' / ') + ' ' + JSON.stringify(r));
}
console.log('일치 ' + ok + ' / ' + n);
// 글이 말하는 관계가 측정값에서 성립하는가 (코어 1, 2, 4개 모두에서)
const R = (core, th, kind) => real[core + '|' + th + '|' + kind], TH = [1, 2, 4, 8, 10, 16, 20, 40, 80], CORES = [1, 2, 4];
const every = f => CORES.every(f);
const facts = [
  ['계산 위주: 스레드가 코어 수보다 많아져도 처리량은 코어 수일 때의 0.8~1.2배 안', every(C => TH.filter(t => t > C).every(t => { const x = R(C, t, 'cpu')[0] / R(C, C, 'cpu')[0]; return x >= 0.8 && x <= 1.2; }))],
  ['계산 위주: 코어 수까지는 스레드를 늘리면 처리량이 늘어남(스레드 1개 → 코어 수만큼, 1.6배 이상)', [2, 4].every(C => R(C, C, 'cpu')[0] >= 1.6 * R(C, 1, 'cpu')[0])],
  ['계산 위주: 스레드 80개일 때 작업 하나가 끝나는 시간은 코어 수일 때의 5배 이상', every(C => R(C, 80, 'cpu')[2] >= 5 * R(C, C, 'cpu')[2])],
  ['계산 위주: 스레드가 코어 수 이하이면 CPU 사용률은 대략 스레드 수 ÷ 코어 수(±12%p)', every(C => TH.filter(t => t <= C).every(t => Math.abs(R(C, t, 'cpu')[1] - t / C * 100) <= 12))],
  ['계산 위주: 밀려난 횟수(비자발적 컨텍스트 스위칭)는 스레드 16개일 때가 코어 수일 때의 3배 이상', every(C => R(C, 16, 'cpu')[4] >= 3 * R(C, C, 'cpu')[4])],
  ['기다림 위주: 스레드 1개는 초당 약 10건(9~10.5건), 작업 하나 약 100ms', every(C => R(C, 1, 'io')[0] >= 9 && R(C, 1, 'io')[0] <= 10.5 && Math.abs(R(C, 1, 'io')[2] - 100) <= 5)],
  ['기다림 위주: 코어 수 x 10개까지는 스레드를 늘릴수록 처리량이 늘어남', every(C => { const ts = TH.filter(t => t <= C * 10); return ts.every((t, i) => i === 0 || R(C, t, 'io')[0] > R(C, ts[i - 1], 'io')[0]); })],
  ['기다림 위주: 코어 수 x 10개를 넘겨 80개로 늘려도 처리량은 1.2배를 넘지 않음', every(C => R(C, 80, 'io')[0] <= 1.2 * R(C, C * 10, 'io')[0])],
  ['기다림 위주: 스레드가 코어 수 x 10개보다 적으면 CPU 사용률은 85% 미만, 80개이면 90% 이상', every(C => TH.filter(t => t < C * 10).every(t => R(C, t, 'io')[1] < 85) && R(C, 80, 'io')[1] >= 90)],
  ['기다림 위주: 스레드 80개일 때 작업 하나가 끝나는 시간은 스레드 1개일 때보다 김', every(C => R(C, 80, 'io')[2] > 1.2 * R(C, 1, 'io')[2])],
];
let fo = 0; facts.forEach(f => { if (f[1]) fo++; else console.log('사실 확인 다름: ' + f[0]); });
console.log('따로 확인한 사실 ' + fo + ' / ' + facts.length);
