// "메시지 큐 기본" 실습(mq)의 36개 조합을 실제 실행과 대조한다.
// 사용: node verify/spring/cmp_mq.js          (저장된 실행 결과로 대조)
//       node verify/spring/cmp_mq.js --run    (RabbitMQ 컨테이너를 띄우고 다시 실행한 뒤 대조. 끝나면 컨테이너를 지운다. 5분쯤 걸린다)
// 실행은 verify/spring/src/MqProbe.java가 한다. 화면의 메서드를 그대로 두고 생략한 선언만 더해 컴파일한 뒤,
// 주문 서버와 메일 서버를 스프링 부트 4.1.1로 띄우고(큐 방식은 실제 RabbitMQ 4.4.1과 스프링 AMQP 4.1.1) POST /orders를 차례로 보낸다.
//  - 직접 호출 18개 조합: verify/spring/mq_probe.out.txt, 큐 18개 조합: verify/spring/mq_rabbit_probe.out.txt
// 대조하는 것
//  1. 결과 표 네 열을 실행에서 따로 만들어 모형의 row와 견준다.
//     주문 성공 = 응답 코드 200의 수, 보낸 메일 = 메일 서버가 끝낸 메일 수, 큐에 가장 많이 쌓인 수 = RabbitMQ 안에서 1ms마다 읽은 (준비된 메시지 + 확인을 기다리는 메시지)의 최댓값.
//     주문 한 건의 응답 시간은 잰 값이다. 방식·메일 시간·메일 서버 상태가 같은 주문 9건의 가운데값(0.001초까지)이 화면의 값과 같은지 본다.
//     실행할 때마다 달라지는 값이므로 --run으로 다시 돌리면 이 값이 조금 달라져 "다름"이 나올 수 있다. 그때는 실습 파일의 잰 값 표를 새 값으로 바꾼다(아래에 표를 찍는다).
//  2. 단계 문장이 기대는 사실: 직접 호출은 메일이 끝난 뒤에 응답(응답 시간 >= 메일 시간), 죽어 있으면 500과 ResourceAccessException(원인 ConnectException)·저장된 주문은 남음·복구 뒤 1초 동안 메일 없음,
//     큐는 모든 주문이 응답한 뒤에야 첫 메일이 끝남, 죽어 있으면 주문 뒤 준비된 메시지 n·받는 쪽 0이고 복구 전에는 메일이 시작되지 않음, 메일은 넣은 차례대로 하나씩,
//     큐의 메시지 수가 모형의 그림(큐 칸)과 같은 차례로 바뀜.
//  3. 실행이 읽은 글이 지금 화면의 코드와 같은가.
const fs = require('fs'), path = require('path'), cp = require('child_process');
const { load, combos } = require('../model_rows.js');
const l = load('mq');
const ROOT = path.join(__dirname, '..', '..');
const JDK = 'E:/dev/jdk-21.0.12.1+1/bin', LIBDIR = 'E:/dev/java-interview-lab/verify/spring/libs', AMQPDIR = 'E:/dev/java-interview-lab/verify/spring/libs-amqp', RABBIT = 'labv-mq-rabbit';
let fail = 0; const bad = m => { fail++; console.log('다름: ' + m); };
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const codeOf = how => l.code({ how, n: 3, work: '1000', state: 'ok' });

if (process.argv.includes('--run')) {
  for (const how of ['direct', 'queue']) { const d = path.join(ROOT, 'verify/out/mq_std', how); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'screen.txt'), codeOf(how), 'utf8'); }
  // 보안·JPA·JDBC 자동 설정이 끼지 않게 실행 클래스패스에서 그 jar들을 뺀다
  const runCp = fs.readdirSync(LIBDIR).filter(f => f.endsWith('.jar') && !/security|jpa|hibernate|jdbc|h2-|HikariCP|mysql|data-|kafka|persistence|sql-/.test(f)).map(f => LIBDIR + '/' + f).join(';');
  const amqpCp = fs.readdirSync(AMQPDIR).filter(f => f.endsWith('.jar')).map(f => AMQPDIR + '/' + f).join(';');
  const outDir = path.join(ROOT, 'verify/spring/out/mq');
  fs.mkdirSync(outDir, { recursive: true });
  cp.execFileSync(JDK + '/javac', ['-nowarn', '-encoding', 'UTF-8', '-cp', runCp + ';' + amqpCp, '-d', outDir, path.join(ROOT, 'verify/spring/src/MqProbe.java')], { stdio: 'inherit' });
  cp.execFileSync(JDK + '/java', ['-cp', outDir + ';' + runCp, 'MqProbe', ROOT, 'direct'], { stdio: 'ignore' });
  try { cp.execFileSync('docker', ['rm', '-f', RABBIT], { stdio: 'ignore' }); } catch (e) { }
  cp.execFileSync('docker', ['run', '-d', '--name', RABBIT, '--hostname', 'labv-rabbit', '-p', '127.0.0.1:19210:5672', 'rabbitmq:4'], { stdio: 'ignore' });
  try {
    // 서버가 다 뜨기 전에 docker exec를 하면 쿠키 파일의 주인이 바뀌어 서버가 죽으므로, 로그만 보며 기다린다
    let up = false;
    for (let i = 0; i < 90 && !up; i++) { sleep(1000); up = /Server startup complete/.test(cp.spawnSync('docker', ['logs', RABBIT], { encoding: 'utf8' }).stdout || ''); }
    if (!up) throw new Error('RabbitMQ가 뜨지 않음');
    cp.execFileSync(JDK + '/java', ['-cp', outDir + ';' + runCp + ';' + amqpCp, 'MqProbe', ROOT, 'queue'], { stdio: 'ignore' });
  } finally { cp.execFileSync('docker', ['rm', '-f', RABBIT], { stdio: 'ignore' }); }
}

function read(file) {
  const ls = fs.readFileSync(path.join(ROOT, file), 'utf8').split(/\r?\n/), out = { head: ls[0] };
  ls.forEach(x => { if (x.startsWith('#') || !x.includes(' => ')) return; const i = x.indexOf(' => '); out[x.slice(0, i)] = JSON.parse(x.slice(i + 4)); });
  return out;
}
const D = read('verify/spring/mq_probe.out.txt'), Q = read('verify/spring/mq_rabbit_probe.out.txt');
console.log(D.head.slice(0, 110)); console.log(Q.head.slice(0, 190));
if (!/spring boot 4\.1\.1 .*spring framework 7\.0\.9 .*java 21\.0\.12\.1/.test(D.head)) bad('직접 호출 실행의 버전 줄: ' + D.head);
if (!/RabbitMQ 4\.4\.1 .*spring-rabbit 4\.1\.1 .*amqp-client 5\.30\.0/.test(Q.head)) bad('큐 실행의 버전 줄(assume에 적은 버전과 다름): ' + Q.head);

// 잰 응답 시간: 방식|메일 시간|상태가 같은 주문들의 가운데값
const groups = {};
for (const R of [D, Q]) for (const k in R) { if (k === 'head') continue; const [how, , work, state] = k.split('|'); (groups[how + '|' + work + '|' + state] = groups[how + '|' + work + '|' + state] || []).push(...R[k].results.map(x => x.ms)); }
const med = {};
for (const k in groups) { const a = groups[k].slice().sort((x, y) => x - y); med[k] = Math.round(a[(a.length - 1) / 2]) / 1000; if (a.length !== 9) bad(k + '의 주문 수가 9가 아님: ' + a.length); }
console.log('잰 값 표(실습 파일의 표와 같아야 함): ' + JSON.stringify(med).replace(/"/g, "'"));
// 실행을 시작한 뒤의 첫 요청(assume에 적은 값)
const first = [D['direct|1|200|ok'].results[0].ms, Q['queue|1|200|ok'].results[0].ms].map(x => (Math.round(x) / 1000) + '초');
console.log('첫 요청: 직접 호출 ' + first[0] + ', 큐 ' + first[1]);
if (!l.assume.includes('첫 요청이 ' + first[0]) || !l.assume.includes('첫 요청이 ' + first[1])) bad('assume에 적은 첫 요청 시간이 실행 결과와 다름');
const f = x => (Math.round(x * 1000) / 1000) + '초';

let ok = 0, n = 0;
for (const c of combos(l)) {
  n++;
  const key = [c.how, c.n, c.work, c.state].join('|'), direct = c.how === 'direct', down = c.state === 'down', N = +c.n, work = +c.work;
  const r = (direct ? D : Q)[key], probs = [];
  if (!r) { bad('실행 결과 없음: ' + key); continue; }
  if (r.text !== l.code(Object.assign({}, c))) probs.push('실행이 읽은 글과 지금 화면의 코드가 다름');
  const sim = l.simulate(Object.assign({}, c));
  const lg = r.log.map(e => ({ k: e[0], v: e[1], t: e[2] }));
  const at = (k, v) => lg.findIndex(e => e.k === k && (v === undefined || e.v === v));
  const lastAt = k => { let x = -1; lg.forEach((e, i) => { if (e.k === k) x = i; }); return x; };
  const mails = lg.filter(e => e.k === '메일 끝').map(e => e.v);
  const okCount = r.results.filter(x => x.status === 200).length;
  // --- 결과 표 네 열
  let col3 = '큐 없음', totals = null, st = null;
  if (!direct) {
    st = r.queue.map(x => x[1]).filter(x => Array.isArray(x));
    if (r.queue.some(x => !Array.isArray(x[1]))) probs.push('관찰에 큐 없음/오류가 섞임');
    totals = st.map(x => x[0] + x[1]).filter((x, i, a) => i === 0 || a[i - 1] !== x);
    col3 = Math.max(...totals) + '건';
  }
  const want = [okCount + ' / ' + N + '건', f(med[c.how + '|' + c.work + '|' + c.state]), mails.length + '통', col3];
  if (JSON.stringify(sim.row) !== JSON.stringify(want)) probs.push('표 모형 ' + sim.row.join(' | ') + '\n   실제 ' + want.join(' | '));
  // --- 단계 문장이 기대는 사실
  if (r.results.length !== N) probs.push('주문 수 ' + r.results.length);
  if (JSON.stringify(r.saved) !== JSON.stringify(Array.from({ length: N }, (_, i) => i + 1))) probs.push('저장된 주문: ' + JSON.stringify(r.saved));
  for (let i = 1; i < N; i++) if (!(at('주문 끝', i + ' ' + r.results[i - 1].status) < at('주문 시작', String(i + 1)))) probs.push('다음 주문이 앞 주문의 응답 전에 나감');
  // 메일은 번호 차례대로, 하나씩, 한 통에 정해진 시간
  if (JSON.stringify(mails) !== JSON.stringify(Array.from({ length: mails.length }, (_, i) => String(i + 1)))) probs.push('메일 차례: ' + mails.join(','));
  let open = 0;
  lg.forEach((e, i) => { if (e.k === '메일 시작') { open++; if (open > 1) probs.push('메일이 겹쳐 처리됨'); const d = lg.slice(i + 1).find(x => x.k === '메일 끝' && x.v === e.v); if (!d) probs.push('끝나지 않은 메일 ' + e.v); else if (d.t - e.t < work - 5 || d.t - e.t > work + 150) probs.push('메일 한 통에 걸린 시간 ' + (d.t - e.t) + 'ms'); } if (e.k === '메일 끝') open--; });
  if (direct && !down) {
    if (okCount !== N || r.errors.length) probs.push('성공이 아닌 주문이 있음');
    r.results.forEach(x => { if (x.ms < work) probs.push('응답 시간 ' + x.ms + 'ms가 메일 시간보다 짧음'); if (x.body !== '{"id":' + x.no + '}') probs.push('응답 본문 ' + x.body); });
    for (let i = 1; i <= N; i++) if (!(at('주문 시작', String(i)) < at('메일 시작', String(i)) && at('메일 끝', String(i)) < at('주문 끝', i + ' 200'))) probs.push('주문 ' + i + '의 응답이 메일이 끝난 뒤가 아님');
    if (!(at('메일 서버 켜짐') < at('주문 시작', '1'))) probs.push('메일 서버가 주문보다 먼저 켜지지 않음');
  }
  if (direct && down) {
    if (!r.results.every(x => x.status === 500 && x.ms < 200)) probs.push('500이 아니거나 오래 걸린 주문: ' + JSON.stringify(r.results.map(x => [x.status, x.ms])));
    if (r.errors.length !== N || !r.errors.every(x => x === 'org.springframework.web.client.ResourceAccessException / java.net.ConnectException')) probs.push('주문 서버의 예외: ' + JSON.stringify(r.errors));
    if (at('메일 시작') >= 0) probs.push('메일이 보내짐');
    const on = at('메일 서버 켜짐'), w = lg.find(e => e.k === '지켜보기 끝');
    if (!(at('메일 서버 켜는 중') > lastAt('주문 끝')) || !w || w.t - lg[on].t < 990) probs.push('주문을 다 보낸 뒤 메일 서버를 띄워 1초를 지켜보지 않음');
  }
  if (!direct) {
    if (okCount !== N || r.errors.length) probs.push('성공이 아닌 주문이 있음');
    r.results.forEach(x => { if (x.body !== '{"id":' + x.no + '}') probs.push('응답 본문 ' + x.body); });
    if (!(lastAt('주문 끝') < at('메일 끝'))) probs.push('첫 메일이 모든 주문의 응답보다 먼저 끝남');
    if (mails.length !== N) probs.push('보낸 메일 ' + mails.length);
    if (!/\norder-created true 250 true$/.test(r.consumers)) probs.push('RabbitMQ가 본 받는 쪽(확인 필요, prefetch 250, active): ' + JSON.stringify(r.consumers));
    if (!/\norder-created true false false$/.test(r.queueProps)) probs.push('큐의 속성: ' + JSON.stringify(r.queueProps));
    if (lg[at('처음 큐')].v !== '준비 0 받는쪽 0' || lg[at('메일 뒤 큐')].v !== '준비 0 받는쪽 1') probs.push('처음/끝의 큐: ' + lg[at('처음 큐')].v + ' / ' + lg[at('메일 뒤 큐')].v);
    // 큐의 메시지 수가 모형의 그림(큐 칸)과 같은 차례로 바뀌는가. 1ms마다 읽으므로 중간값을 건너뛸 수 있다(부분 수열이면 된다)
    const model = sim.events.map(e => e.snap.q.length).filter((x, i, a) => i === 0 || a[i - 1] !== x);
    const up = Array.from({ length: N + 1 }, (_, i) => i), expect = up.concat(up.slice(0, N).reverse());
    if (JSON.stringify(model) !== JSON.stringify(expect)) probs.push('모형의 큐 칸 변화: ' + JSON.stringify(model));
    let j = 0; totals.forEach(x => { while (j < model.length && model[j] !== x) j++; if (j >= model.length) probs.push('큐의 메시지 수가 모형과 다른 차례로 바뀜: ' + JSON.stringify(totals)); else j++; });
    if (totals[0] !== 0 || totals[totals.length - 1] !== 0) probs.push('큐의 메시지 수 처음/끝: ' + JSON.stringify(totals));
    if (st.some(x => x[2] === 1 && x[0] !== 0)) probs.push('받는 쪽이 있는데 준비된 메시지가 남아 있음');
    if (!down) {
      if (lg[at('메일 서버 켜짐')].v !== '준비 0 받는쪽 1' || !(at('메일 서버 켜짐') < at('주문 시작', '1'))) probs.push('메일 서버가 주문보다 먼저 켜져 있지 않음');
      if (lg[at('주문 뒤 큐')].v !== '준비 0 받는쪽 1') probs.push('주문 뒤: ' + lg[at('주문 뒤 큐')].v);
    } else {
      if (lg[at('주문 뒤 큐')].v !== '준비 ' + N + ' 받는쪽 0' || lg[at('메일 서버 켜는 중')].v !== '준비 ' + N + ' 받는쪽 0') probs.push('주문 뒤: ' + lg[at('주문 뒤 큐')].v);
      if (at('메일 시작') < at('메일 서버 켜는 중')) probs.push('메일 서버가 켜지기 전에 메일이 시작됨');
      if (!st.some(x => x[0] === N && x[1] === 0 && x[2] === 0) || !st.some(x => x[0] === 0 && x[1] === N && x[2] === 1)) probs.push('준비 ' + N + '·받는 쪽 0인 때나, 모두 넘겨받아 확인을 기다리는 때를 보지 못함');
    }
  }
  if (!probs.length) ok++; else bad(key + '\n   ' + probs.join('\n   '));
}
console.log('일치 ' + ok + ' / ' + n);
console.log(fail ? '\n대조 실패 ' + fail + '개' : '\n대조 통과');
process.exit(fail ? 1 : 0);
