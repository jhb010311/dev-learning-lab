// "비밀번호 해시" 실습의 모형 결과를 실제 실행 결과(pwhash_probe.out.txt, PwHashProbe.java)와 조합마다 대조한다
const fs = require('fs'), path = require('path');
const { load, combos } = require('../model_rows.js');
const lesson = load('pwhash');
const lines = fs.readFileSync(path.join(__dirname, 'pwhash_probe.out.txt'), 'utf8').split(/\r?\n/).filter(Boolean);
console.log(lines[0]);
const real = {}, extra = {}, stored = {}, speed = {};
lines.slice(1).forEach(l => { const [k, v] = l.split(' => '); if (k.startsWith('extra|')) extra[k.slice(6)] = v; else if (k.startsWith('stored|')) stored[k.slice(7)] = v.split('|'); else if (k.startsWith('speed|')) speed[k.slice(6)] = v.split('|'); else real[k] = v.split('|'); });
// 화면의 시간 표기(실습과 같은 규칙을 따로 적어 둔 것)
function dur(sec) { return sec < 1 ? '1초 미만' : sec < 90 ? '약 ' + Math.round(sec) + '초' : sec < 3600 ? '약 ' + Math.round(sec / 60) + '분' : sec < 86400 * 2 ? '약 ' + Math.round(sec / 3600) + '시간' : sec < 86400 * 365 * 2 ? '약 ' + Math.round(sec / 86400) + '일' : '약 ' + (Math.round(sec / 86400 / 365 * 10) / 10) + '년'; }
let ok = 0, n = 0;
for (const c of combos(lesson)) {
  const key = c.how + '|' + c.cost, r = real[key]; n++;
  if (!r) { console.log('실행 결과 없음: ' + key); continue; }
  // 실제: 두 저장값이 같은가 | 미리 계산한 표에서 찾았는가 | 사전 대입 결과 | 맞춰 보는 속도 | 로그인 1회 검증 시간(ms)
  const [same, found, attack, guess, verifyMs] = r;
  let m, perSec = (m = /^초당 (\d+)번$/.exec(guess)) ? +m[1] : (m = /^한 번에 ([\d.]+)ms$/.exec(guess)) ? 1000 / +m[1] : 0;
  const want = [same === 'true' ? '같음' : '다름', c.how === 'plain' ? '필요 없음' : found === '찾음:password123' ? '가능' : found === '못 찾음' ? '불가능' : '?',
    c.how === 'plain' ? '필요 없음 (그대로 보임)' : dur(1e8 / perSec), +verifyMs < 1 ? '1ms 미만' : '약 ' + Math.round(+verifyMs) + 'ms'];
  const sim = lesson.simulate(Object.assign({}, c));
  // 사전 대입이 실제로 비밀번호를 찾아냈는가(평문은 대입이 필요 없음), 화면의 저장값이 실행에서 나온 값과 같은가
  const hit = c.how === 'plain' ? attack === '대입이 필요 없음' : attack.startsWith('찾음:password123, 20번째');
  const sv = c.how === 'plain' ? ['password123', 'password123'] : c.how === 'bcrypt' ? stored['bcrypt|' + c.cost].slice(0, 2) : stored[c.how];
  const storedOk = sim.stored[0][1] === sv[0] && sim.stored[1][1] === sv[1] && (c.how !== 'bcrypt' || (stored['bcrypt|' + c.cost][2] === '고정한 값 검증=true' && /=true$/.test(stored['bcrypt|' + c.cost][3])));
  if (JSON.stringify(sim.row) === JSON.stringify(want) && hit && storedOk) ok++;
  else console.log('다름: ' + key + '\n  모형 ' + sim.row.join(' / ') + '\n  실제 ' + want.join(' / ') + ' (대입 ' + attack + ', 저장값 일치 ' + storedOk + ')');
}
console.log('일치 ' + ok + ' / ' + n);
// 실습에 넣어 둔 측정값이 실행 기록과 같은가, 그리고 글에서 말하는 사실
const ratios = (extra['cost를 1 올릴 때 검증 시간의 비'] || '').match(/[\d.]+(?=배)/g) || [];
const facts = [
  ['실습의 SHA-256 속도 = 실행 기록', lesson.M.sha === +speed.sha[0]],
  ['실습의 bcrypt 검증 시간(cost 10, 12, 14) = 실행 기록', [10, 12, 14].every(k => lesson.M.bc[k] === +speed['bcrypt|' + k][0])],
  ['BCryptPasswordEncoder의 기본 cost는 10', extra['BCryptPasswordEncoder 기본 cost'] === '10'],
  ['bcrypt 저장값은 60자: $2a$ + cost + $ + 솔트 22자 + 해시 31자', /=true$/.test(extra['bcrypt 저장값의 구조'] || '')],
  ['cost를 1 올리면 검증 시간이 약 두 배(1.6~2.4배): ' + ratios.join(', '), ratios.length === 4 && ratios.every(x => +x >= 1.6 && +x <= 2.4)],
  ['SHA-256 한 번은 bcrypt cost 10 한 번보다 만 배 넘게 빠름', +speed.sha[0] * +speed['bcrypt|10'][0] / 1000 > 10000],
  ['SHA-256 1억 번을 실제로 계산한 시간이 잰 속도로 계산한 시간의 0.7~1.6배: ' + extra['SHA-256 1억 번을 실제로 계산한 시간'], (x => x >= 0.7 && x <= 1.6)(parseFloat(extra['SHA-256 1억 번을 실제로 계산한 시간']) / (1e8 / +speed.sha[0]))],
];
let fo = 0; facts.forEach(f => { if (f[1]) fo++; else console.log('사실 확인 다름: ' + f[0]); });
console.log('따로 확인한 사실 ' + fo + ' / ' + facts.length);
