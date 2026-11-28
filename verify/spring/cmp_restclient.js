// "외부 API 호출과 타임아웃" 실습을 실제 실행 결과와 대조한다. 사용: node verify/spring/cmp_restclient.js
// (실행 결과를 새로 만들려면 먼저 node verify/spring/restclient_run.js. Docker가 필요하고 6~7분 걸린다)
//  restclient_probe.out.txt: 화면의 코드 그대로(RestClient + SimpleClientHttpRequestFactory, 타임아웃 2초·3초)를 리눅스 컨테이너에서 실행해
//  같은 Docker 네트워크의 결제 서버(스프링 부트 4.1.1), 듣는 프로그램이 없는 컨테이너, 방화벽이 패킷을 버리는 컨테이너를 호출한 결과다. 시간도 화면의 값 그대로다.
//  1. 스물네 조합의 표 네 칸(결과, 받은 예외, 기다린 시간, 상대 서버의 처리)과 예외의 원인, 받은 상태 코드, 느린 서버가 요청을 끝까지 처리했는지
//  2. 단계 글과 요약 글의 근거: 운영체제가 포기하기까지 걸린 시간(글의 숫자와 잰 값), 타임아웃을 정하지 않으면 연결에 0(제한 없음)이 들어감,
//     조금씩 오는 응답에는 읽기 타임아웃이 걸리지 않음, 작업 스레드가 모두 묶이면 다른 요청도 답을 받지 못함
//  3. 실행한 코드가 지금 화면의 코드와 같은지(sha256), 영어판의 코드가 주석만 다른지
const fs = require('fs'), path = require('path'), vm = require('vm'), crypto = require('crypto');
const { load, combos } = require('../model_rows.js');
const lesson = load('restclient');
let fail = 0; const bad = m => { fail++; console.log('다름: ' + m); };
const lines = fs.readFileSync(path.join(__dirname, 'restclient_probe.out.txt'), 'utf8').split(/\r?\n/).filter(Boolean);
console.log(lines[0]);
const kv = v => { const f = {}; v.split('|').forEach(p => { const i = p.indexOf('='); f[p.slice(0, i)] = p.slice(i + 1); }); return f; };
const real = {}, extra = {}, codeSha = {};
for (const ln of lines) {
  let m;
  if ((m = /^# EXTRA (\S+) => (.*)$/.exec(ln))) extra[m[1]] = kv(m[2]);
  else if ((m = /^# code (\S+) (\w+)$/.exec(ln))) codeSha[m[1]] = m[2];
  else if (ln[0] !== '#') { const [k, v] = ln.split(' => '); real[k] = kv(v); }
}
// 실제 호출에서 일어난 일을 화면의 "결과" 글로 바꾼다.
// 타임아웃이 연결 단계의 것인지 읽기 단계의 것인지는 예외의 메시지(Connect timed out / Read timed out)와 요청이 서버 프로그램에 닿았는지(served)로 가린다.
function resultOf(f) {
  if (f.ex === '-') return f.returned === 'paid' ? '200 응답을 받음' : '? ' + f.returned;
  if (f.ex !== 'ResourceAccessException') return f.status + ' 응답을 받음';
  if (/^SocketTimeoutException\(Read timed out\)/.test(f.cause) && f.served === '1') return '응답을 받지 못함 (읽기 타임아웃)';
  if (/^SocketTimeoutException\(Connect timed out\)/.test(f.cause) && f.served === '0') return '연결하지 못함 (연결 타임아웃)';
  if (/^ConnectException\(Connection refused/.test(f.cause)) return '연결하지 못함 (상대가 거절)';
  if (/^ConnectException\(Connection timed out/.test(f.cause)) return '연결하지 못함 (운영체제가 포기)';
  return f.cause;
}
// 기다린 시간: 모형의 ms는 화면의 시간 그대로(2초 → 2000). 0은 곧바로, -1은 운영체제가 포기할 때까지(정한 타임아웃보다 훨씬 김).
// "곧바로"는 가장 짧은 타임아웃(2초)의 절반인 1초 안쪽으로 본다. 조합마다 자바 프로세스를 새로 띄우므로 처음 실행하는 코드를 준비하는 시간이 들어 있고, PC가 바쁘면 수백 ms가 된다.
let slowestNow = 0;
const timeOk = (ms, actual) => { if (ms === 0) slowestNow = Math.max(slowestNow, actual); return ms === 0 ? actual < 1000 : ms === -1 ? actual > 20000 : actual >= ms - 20 && actual <= ms + 500; };

// 1. 표
let ok = 0; const all = combos(lesson), giveUp = [];
for (const c of all) {
  const k = c.server + '|' + c.ct + '|' + c.rt, f = real[k], sim = lesson.simulate(Object.assign({}, c));
  if (!f) { bad('실행 결과 없음: ' + k); continue; }
  const model = [sim.row[0], sim.row[1], sim.row[3], sim.cause, sim.status];
  const actual = [resultOf(f), f.ex === '-' ? '없음' : f.ex, f.served === '1' ? '처리함' : '요청이 닿지 않음', f.cause.split('(')[0], f.status];
  const errs = [];
  if (JSON.stringify(model) !== JSON.stringify(actual) || !timeOk(sim.ms, +f.ms)) errs.push('모형 ' + model.join(' | ') + ' | ' + sim.row[2] + ' (기대 ' + sim.ms + 'ms)\n   실제 ' + actual.join(' | ') + ' | ' + f.ms + 'ms');
  // 받은 예외는 화면의 catch 블록 가운데 어느 것에 잡혔는지다. 실제 예외 클래스가 그 타입(또는 하위 타입)인지도 본다
  if (f.ex !== '-' && f.exact.split('$')[0] !== f.ex) errs.push('예외 클래스 ' + f.exact);
  // 느린 서버: 호출한 쪽이 포기했든 아니든 서버는 10초 동안 끝까지 처리한다
  if (c.server === 'slow' && Math.abs(+f.serverTookMs - 10000) > 300) errs.push('서버 처리 시간 ' + f.serverTookMs);
  // 연결 거절은 듣는 프로그램이 없는 장비, 답이 없음은 프로그램은 떠 있지만 방화벽이 버리는 장비
  if ((c.server === 'refused') !== (f.program === 'none')) errs.push('상대 프로그램 ' + f.program);
  if (c.server === 'noanswer' && !c.ct) giveUp.push(+f.ms);
  if (errs.length) bad(k + '\n   ' + errs.join('\n   ')); else ok++;
}

// 2. 글의 근거
// 운영체제가 포기하기까지: 단계 글의 "약 N초"가 잰 값과 5초 안에서 같은가
const giveText = lesson.simulate({ server: 'noanswer', ct: false, rt: false }).events.map(e => e.s).join(' '), gm = /리눅스[^.]*약 (\d+)초/.exec(giveText);
if (!gm || giveUp.length !== 2 || giveUp.some(x => Math.abs(x / 1000 - +gm[1]) > 5)) bad('운영체제가 포기한 시간: 글 ' + (gm && gm[1]) + '초 / 실제 ' + giveUp.join(', ') + 'ms');
// assume에 적은 "곧바로"의 가장 긴 시간이 잰 값과 같은가
const nm = /가장 긴 것이 ([\d.]+)초/.exec(lesson.assume);
if (!nm || nm[1] !== (slowestNow / 1000).toFixed(1)) bad('"곧바로" 가운데 가장 긴 시간: 글 ' + (nm && nm[1]) + '초 / 실제 ' + slowestNow + 'ms');
const head2 = lines[1] || '';
if (!/-A INPUT -i eth0 -p tcp -m tcp --dport 80 -j DROP/.test(head2) || !(+(/dropped packets=(\d+)/.exec(head2) || [])[1] > 0) || !/silent app arrived=0/.test(head2)) bad('방화벽 기록: ' + head2);
const t = extra.timeouts || {}, d = extra.drip || {}, s0 = extra['starve|rt=false'] || {}, s1 = extra['starve|rt=true'] || {};
if (t.unset !== 'connect:0,read:0' || t.set !== 'connect:2000,read:3000') bad('연결에 들어간 타임아웃 값 ' + JSON.stringify(t));
if (d.returned !== 'xxxxxx' || !(+d.ms >= 5900 && +d.ms < 7000)) bad('조금씩 오는 응답 ' + JSON.stringify(d));
// 스레드 2개가 결제 호출에 묶인 동안의 /ping: 읽기 타임아웃이 없으면 10초 가까이, 3초로 정하면 3초 가까이 기다린다(0.5초 뒤에 보냈다). 평소에는 곧바로다.
if (!(+s0.idlePingMs < 200 && +s0.pingMs > 9000 && +s0.pingMs < 10500 && s0.pay1 === 'paid' && s0.pay2 === 'paid')) bad('스레드가 묶인 주문 서버(읽기 타임아웃 없음) ' + JSON.stringify(s0));
if (!(+s1.pingMs > 2000 && +s1.pingMs < 3500 && /ResourceAccessException/.test(s1.pay1) && /ResourceAccessException/.test(s1.pay2))) bad('스레드가 묶인 주문 서버(읽기 타임아웃 3초) ' + JSON.stringify(s1));

// 3. 실행한 코드 = 지금 화면의 코드, 영어판은 주석만 다름
const sha = x => crypto.createHash('sha256').update(x).digest('hex'), strip = x => x.split('\n').map(l => l.replace(/\s*\/\/.*$/, '')).filter(l => l.trim()).join('\n');
const E = []; const ctx = vm.createContext({ Lab: { register: o => E.push(o), fmt: String }, console, Math, JSON });
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'en', 'lessons', '113_restclient.js'), 'utf8'), ctx);
for (const ct of [false, true]) for (const rt of [false, true]) {
  const code = lesson.code({ ct, rt });
  if (codeSha[ct + '|' + rt] !== sha(code)) bad('실행한 코드가 지금 화면의 코드와 다름 (' + ct + '|' + rt + '). restclient_run.js를 다시 돌려야 한다');
  if (strip(E[0].code({ ct, rt })) !== strip(code)) bad('영어판의 코드가 주석 말고도 다름 (' + ct + '|' + rt + ')');
}
console.log('부가 확인: 운영체제가 포기한 시간 ' + giveUp.map(x => Math.round(x / 1000) + '초').join(', ') + ' | 타임아웃 값 ' + t.unset + ' | 조금씩 오는 응답 ' + d.ms + 'ms | /ping ' + s0.pingMs + 'ms, ' + s1.pingMs + 'ms' + (fail ? '' : ' | 모두 맞음'));
console.log('일치 ' + ok + ' / ' + all.length + (fail ? ' (다른 곳 ' + fail + ')' : ''));
