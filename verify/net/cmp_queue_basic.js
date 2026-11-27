// 기초개념 "메시지 큐" 실습의 네 조합을 실제 실행과 대조한다.
// 사용: node verify/net/cmp_queue_basic.js          (저장된 실행 결과로 대조)
//       node verify/net/cmp_queue_basic.js --run    (RabbitMQ 컨테이너를 띄우고 세 실행을 다시 돌린 뒤 대조. 끝나면 컨테이너를 지운다)
//  1. 화면의 코드(code 함수)를 조합마다 뽑아 package/import 머리글만 붙이고 javac로 컴파일한다. 대역은 쓰지 않는다.
//     큐를 쓰는 조합은 실제 spring-rabbit·spring-amqp(libs-amqp)와, 직접 부르는 조합은 spring-web·spring-webmvc와 컴파일한다. 한 줄이 75칸 이내인지도 본다.
//  2. 직접 부르는 두 조합: 스프링 부트 실행 결과(verify/spring/queue_basic_probe.out.txt)에서 결과 표 세 열을 따로 만들어 모형의 row와 견주고,
//     단계 문장이 기대는 사실(handle이 다 찍은 뒤에 order가 끝남, 알림 하나 0.3초, ResourceAccessException과 원인 ConnectException, 켜진 뒤 1초 동안 handle이 불리지 않음)을 본다.
//  3. 큐를 쓰는 두 조합: 실제 RabbitMQ와 스프링 AMQP 실행 결과(verify/spring/queue_basic_rabbit_probe.out.txt)에서 결과 표 세 열을 따로 만들어 모형의 row와 견주고,
//     단계 문장이 기대는 사실을 본다. 큐 안의 메시지 수는 RabbitMQ가 알려 준 값이다(준비된 메시지 + 넘겨주고 확인을 기다리는 메시지).
//     - 주문 3건의 결과를 모두 받은 뒤에야 첫 알림이 끝난다. 알림은 주문 1, 2, 3 차례로, 한 스레드에서 하나씩, 하나에 0.3초.
//     - 큐의 메시지 수가 모형의 그림(큐 칸의 메시지 수)과 같은 차례로 바뀐다(0 → 1 → 2 → 3 → 2 → 1 → 0).
//     - 받는 쪽이 있으면 준비된 메시지는 0이고 모두 확인을 기다리는 메시지다(미리 받아 두는 수 prefetch 250, 확인 필요, AUTO).
//     - 꺼져 있다가 켜지는 조합: 주문 전에는 큐가 없고, 주문 3건 뒤 준비된 메시지 3·받는 쪽 0, 알림 서버가 켜지기 전에는 handle이 불리지 않는다.
//  4. 덧붙인 관찰(verify/spring/queue_basic_rabbit_noqueue.out.txt): 큐가 없는 채로 알림 서버만 띄우면 기동에 실패한다(assume에 적은 사실).
//  5. 실행이 읽은 글이 지금 화면의 코드와 같은가.
// 옛 대조에 쓰던 Node 모형(verify/net/queue_basic_broker_probe.js, queue_basic_probe.js)과 대역(verify/spring/amqp_stubs)은 이제 이 대조에 쓰이지 않는다.
const fs = require('fs'), path = require('path'), cp = require('child_process');
const { load, combos } = require('../model_rows.js');
const lesson = load('queue_basic');
const ROOT = path.join(__dirname, '..', '..');
const JDK = 'E:/dev/jdk-21.0.12.1+1/bin', LIBDIR = 'E:/dev/java-interview-lab/verify/spring/libs', AMQPDIR = 'E:/dev/java-interview-lab/verify/spring/libs-amqp';
const LIBS = LIBDIR + '/*', RABBIT = 'labv-queue_basic-rabbit';
let fail = 0; const bad = m => { fail++; console.log('다름: ' + m); };
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// 0. --run: 실행을 다시 돌린다
if (process.argv.includes('--run')) {
  cp.execFileSync('node', [path.join(ROOT, 'verify/spring/queue_basic_probe_src.js')], { stdio: 'inherit' });
  // 보안·JPA·JDBC 자동 설정이 끼지 않게 실행 클래스패스에서 그 jar들을 뺀다
  const runCp = fs.readdirSync(LIBDIR).filter(f => f.endsWith('.jar') && !/security|jpa|hibernate|jdbc|h2-|HikariCP|mysql|data-|kafka|persistence|sql-/.test(f)).map(f => LIBDIR + '/' + f).join(';');
  const amqpCp = fs.readdirSync(AMQPDIR).filter(f => f.endsWith('.jar')).map(f => AMQPDIR + '/' + f).join(';');
  const outDir = path.join(ROOT, 'verify/spring/out/queue_basic');
  fs.mkdirSync(outDir, { recursive: true });
  cp.execFileSync(JDK + '/javac', ['-nowarn', '-encoding', 'UTF-8', '-cp', runCp + ';' + amqpCp, '-d', outDir, path.join(ROOT, 'verify/spring/src/QueueBasicProbe.java')], { stdio: 'inherit' });
  cp.execFileSync(JDK + '/java', ['-cp', outDir + ';' + runCp, 'QueueBasicProbe', ROOT, 'direct'], { stdio: 'inherit' });
  try { cp.execFileSync('docker', ['rm', '-f', RABBIT], { stdio: 'ignore' }); } catch (e) { }
  cp.execFileSync('docker', ['run', '-d', '--name', RABBIT, '--hostname', 'labv-rabbit', '-p', '127.0.0.1:19200:5672', 'rabbitmq:4'], { stdio: 'ignore' });
  try {
    // 서버가 다 뜨기 전에 docker exec를 하면 쿠키 파일의 주인이 바뀌어 서버가 죽으므로, 로그만 보며 기다린다
    let up = false;
    for (let i = 0; i < 90 && !up; i++) { sleep(1000); up = /Server startup complete/.test(cp.spawnSync('docker', ['logs', RABBIT], { encoding: 'utf8' }).stdout || ''); }
    if (!up) throw new Error('RabbitMQ가 뜨지 않음');
    cp.execFileSync(JDK + '/java', ['-cp', outDir + ';' + runCp + ';' + amqpCp, 'QueueBasicProbe', ROOT, 'queue'], { stdio: 'inherit' });
    cp.execFileSync(JDK + '/java', ['-cp', outDir + ';' + runCp + ';' + amqpCp, 'QueueBasicProbe', ROOT, 'nolistenerqueue'], { stdio: 'ignore' });
  } finally { cp.execFileSync('docker', ['rm', '-f', RABBIT], { stdio: 'ignore' }); }
}

// 1. 화면 코드 컴파일
const HEAD = ['package app;', '',
  'import org.springframework.beans.factory.annotation.Autowired;', 'import org.springframework.context.annotation.Bean;', 'import org.springframework.context.annotation.Configuration;',
  'import org.springframework.stereotype.Component;', 'import org.springframework.stereotype.Service;',
  'import org.springframework.web.bind.annotation.PostMapping;', 'import org.springframework.web.bind.annotation.RequestBody;', 'import org.springframework.web.bind.annotation.RestController;',
  'import org.springframework.web.client.RestClient;', ''].join('\n');
const AMQP = ['import org.springframework.amqp.core.Queue;', 'import org.springframework.amqp.rabbit.annotation.RabbitListener;', 'import org.springframework.amqp.rabbit.core.RabbitTemplate;', ''].join('\n');
const outc = path.join(ROOT, 'verify/out/queue_basic_code');
fs.rmSync(outc, { recursive: true, force: true });
let cok = 0, cn = 0;
const codeOf = {};
for (const c of combos(lesson)) {
  const key = c.via + '|' + c.consumer, text = lesson.code(Object.assign({}, c)); codeOf[key] = text; cn++;
  const q = c.via === 'queue', dir = path.join(outc, key.replace('|', '-'));
  fs.mkdirSync(path.join(dir, 'app'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'app', 'Screen.java'), HEAD + (q ? AMQP : '') + '\n' + text + '\n');
  try { cp.execFileSync(JDK + '/javac', ['-encoding', 'UTF-8', '-parameters', '-proc:none', '-cp', q ? LIBS + ';' + AMQPDIR + '/*' : LIBS, '-d', path.join(dir, 'classes'), path.join(dir, 'app', 'Screen.java')], { stdio: 'pipe' }); cok++; }
  catch (e) { bad('컴파일 실패 ' + key + '\n' + String(e.stderr).slice(0, 800)); }
  text.split('\n').forEach(l => { const w = Array.from(l).reduce((a, ch) => a + (ch.charCodeAt(0) > 0x7f ? 2 : 1), 0); if (w > 75) bad('코드 줄이 75칸을 넘음(' + w + '): ' + l); });
  if (q !== /rabbitTemplate\.convertAndSend\("order-created", no\);/.test(text) || q !== /@RabbitListener\(queues = "order-created"\)/.test(text)) bad('큐 조합의 보내는 줄/받는 줄이 다름 ' + key);
}
console.log('화면 코드 컴파일(큐 조합은 실제 스프링 AMQP 4.1.1과 함께): ' + cok + ' / ' + cn);

// 실행 결과 읽기
function read(file) {
  const ls = fs.readFileSync(path.join(ROOT, file), 'utf8').split(/\r?\n/), out = { head: ls[0] };
  ls.forEach(l => { if (l.startsWith('#') || !l.includes(' => ')) return; const i = l.indexOf(' => '); out[l.slice(0, i)] = JSON.parse(l.slice(i + 4)); });
  return out;
}
const D = read('verify/spring/queue_basic_probe.out.txt'), Q = read('verify/spring/queue_basic_rabbit_probe.out.txt'), X = read('verify/spring/queue_basic_rabbit_noqueue.out.txt');
console.log(D.head); console.log(Q.head);
if (!/spring boot 4\.1\.1 .*spring framework 7\.0\.9/.test(D.head)) bad('직접 부르는 실행의 버전 줄: ' + D.head);
if (!/RabbitMQ 4\.4\.1 .*spring-rabbit 4\.1\.1 .*amqp-client 5\.30\.0/.test(Q.head)) bad('큐 실행의 버전 줄(assume에 적은 버전과 다름): ' + Q.head);

const LINES = ['주문 1 알림 보냄', '주문 2 알림 보냄', '주문 3 알림 보냄'];
let ok = 0, n = 0;
for (const c of combos(lesson)) {
  n++;
  const key = c.via + '|' + c.consumer, q = c.via === 'queue', late = c.consumer === 'late', r = (q ? Q : D)[key], probs = [];
  if (!r) { bad('실행 결과 없음: ' + key); continue; }
  if (r.text !== codeOf[key]) probs.push('실행이 읽은 글과 지금 화면의 코드가 다름');
  const sim = lesson.simulate(Object.assign({}, c));
  const lg = r.log.map(e => ({ k: e[0], v: e[1], t: e[2] }));
  const at = (k, v) => lg.findIndex(e => e.k === k && (v === undefined || e.v === v));
  const lastAt = k => { let x = -1; lg.forEach((e, i) => { if (e.k === k) x = i; }); return x; };
  const printed = lg.filter(e => e.k === '찍힌 줄').map(e => e.v);
  const allOk = r.results.length === 3 && r.results.every(x => x.ok), allFail = r.results.length === 3 && r.results.every(x => !x.ok);
  const lastEnd = lastAt('주문 끝'), firstPrinted = at('찍힌 줄');
  // --- 결과 표 세 열을 실행에서 잰 값으로 만든다
  const doneBeforeEachResult = [1, 2, 3].every(no => { const p = at('찍힌 줄', LINES[no - 1]), e = at('주문 끝', no + ' 성공'), s = at('주문 시작', String(no)); return s >= 0 && s < p && p < e; });
  let col1;
  if (q && allOk && (firstPrinted < 0 || lastEnd < firstPrinted)) col1 = '3건 모두 성공 (알림 처리를 기다리지 않고 바로 받음)';
  else if (!q && allOk && doneBeforeEachResult) col1 = '3건 모두 성공 (알림 서버가 처리를 마친 뒤에 받음)';
  else if (!q && allFail && r.results.every(x => x.ex === 'org.springframework.web.client.ResourceAccessException' && x.cause === 'java.net.ConnectException')) col1 = '3건 모두 실패 (ResourceAccessException: 알림 서버에 연결하지 못함)';
  else col1 = '??? ' + JSON.stringify(r.results);
  const col2 = printed.length === 0 ? '0건 (알림 서버가 켜진 뒤에도 처리된 알림이 없음)' : (JSON.stringify(printed) === JSON.stringify(LINES) ? '3건: 주문 1 → 주문 2 → 주문 3' : '??? ' + JSON.stringify(printed));
  let col3;
  if (!q) col3 = '큐 없음';
  else {
    // 알림 서버가 받기 시작할 때 RabbitMQ가 알려 준 준비된 메시지 수: 켜져 있는 조합은 켜진 직후, 늦게 켜지는 조합은 켜기 직전
    const st = late ? lg[at('알림 서버 켜는 중')].v : lg[at('알림 서버 켜짐')].v;
    col3 = st === '준비 0 받는쪽 1' && !late ? '0건 (알림 서버가 먼저 켜져 있었음)' : st === '준비 3 받는쪽 0' && late ? '3건 (주문 번호 1, 2, 3)' : '??? ' + st;
  }
  const want = [col1, col2, col3];
  if (JSON.stringify(sim.row) !== JSON.stringify(want)) probs.push('표 모형 ' + sim.row.join(' | ') + '\n   실제 ' + want.join(' | '));
  // --- 단계 문장이 기대는 사실
  // 알림 하나는 0.3초, 한 번에 하나씩
  let open = 0;
  lg.forEach((e, i) => { if (e.k === '찍기 시작') { open++; if (open > 1) probs.push('handle이 겹쳐 불림'); const d = lg[i + 1]; if (!d || d.k !== '찍힌 줄') probs.push('찍기 시작 바로 뒤가 찍힌 줄이 아님'); else if (d.t - e.t < 295 || d.t - e.t > 450) probs.push('알림 하나에 걸린 시간 ' + (d.t - e.t) + 'ms'); } if (e.k === '찍힌 줄') open--; });
  if (r.workMs !== 300) probs.push('알림 하나의 시간 설정이 300ms가 아님');
  if (!q && !late) {
    if (!(at('알림 서버 켜짐') >= 0 && at('알림 서버 켜짐') < at('주문 시작', '1'))) probs.push('알림 서버가 주문보다 먼저 켜지지 않음');
    r.results.forEach(x => { if (x.ms < 295) probs.push('직접 부를 때 결과까지 ' + x.ms + 'ms (0.3초를 기다린다고 적음)'); });
    if (!(at('주문 끝', '1 성공') < at('주문 시작', '2') && at('주문 끝', '2 성공') < at('주문 시작', '3'))) probs.push('다음 주문이 앞 주문의 결과 전에 나감');
  }
  if (!q && late) {
    const on = at('알림 서버 켜짐'), ing = at('알림 서버 켜는 중');
    if (!(ing > lastEnd && on > ing)) probs.push('알림 서버가 주문을 다 보낸 뒤에 켜지지 않음');
    if (printed.length || at('찍기 시작') >= 0) probs.push('handle이 불림');
    const watch = lg.find(e => e.k === '지켜보기 끝'); if (!watch || watch.t - lg[on].t < 990) probs.push('켜진 뒤 1초를 지켜보지 않음');
  }
  if (q) {
    if (!/RabbitTemplate \/ org\.springframework\.amqp\.support\.converter\.SimpleMessageConverter$/.test(r.template)) probs.push('RabbitTemplate의 변환기: ' + r.template);
    if (r.listener !== 'org.springframework.amqp.rabbit.listener.SimpleMessageListenerContainer ack=AUTO queues=order-created') probs.push('리스너 컨테이너: ' + r.listener);
    if (!/\norder-created true 250 true$/.test(r.consumers)) probs.push('RabbitMQ가 본 받는 쪽(확인 필요, prefetch 250, active): ' + JSON.stringify(r.consumers));
    if (!/\norder-created true false false$/.test(r.queueProps)) probs.push('큐의 속성(durable, auto_delete, exclusive): ' + JSON.stringify(r.queueProps));
    const threads = new Set(lg.filter(e => e.k === '찍기 시작').map(e => e.v)); if (threads.size !== 1) probs.push('handle을 부른 스레드가 하나가 아님: ' + [...threads]);
    if (lg[at('처음 큐')].v !== '없음') probs.push('실행을 시작할 때 큐가 이미 있음');
    if (lg[at('알림 3건 뒤 큐')].v !== '준비 0 받는쪽 1' || lg[at('두 서버를 끈 뒤 큐')].v !== '준비 0 받는쪽 0') probs.push('끝난 뒤 큐: ' + lg[at('알림 3건 뒤 큐')].v + ' / ' + lg[at('두 서버를 끈 뒤 큐')].v);
    // 브로커 안에서 읽은 큐의 변화: [준비, 확인 대기, 받는 쪽]
    const S = r.queue.map(x => x[1]);
    if (S[0] !== 'none') probs.push('관찰이 큐가 생기기 전부터 시작되지 않음');
    if (S.some(x => x === 'err')) probs.push('관찰 오류');
    const st = S.filter(x => Array.isArray(x));
    const totals = st.map(x => x[0] + x[1]).filter((x, i, a) => i === 0 || a[i - 1] !== x);
    // 모형의 그림이 보이는 큐 칸의 메시지 수(단계마다)와 같은 차례인가. 관찰은 1ms마다 읽으므로 중간값 하나를 건너뛸 수 있다(부분 수열이면 된다)
    const model = sim.events.map(e => e.snap.qn.length).filter((x, i, a) => i === 0 || a[i - 1] !== x);
    if (JSON.stringify(model) !== '[0,1,2,3,2,1,0]') probs.push('모형의 큐 칸 변화: ' + JSON.stringify(model));
    let j = 0; totals.forEach(x => { while (j < model.length && model[j] !== x) j++; if (j >= model.length) probs.push('큐의 메시지 수가 모형과 다른 차례로 바뀜: 실제 ' + JSON.stringify(totals)); else j++; });
    if (Math.max(...totals) !== 3 || totals[0] !== 0 || totals[totals.length - 1] !== 0) probs.push('큐의 메시지 수 처음/최대/끝: ' + JSON.stringify(totals));
    // 3 → 2 → 1 → 0으로 줄어드는 간격이 0.3초쯤(하나를 처리하고 확인할 때마다 하나씩 지워짐)
    const down = r.queue.filter(x => Array.isArray(x[1]) && x[1][2] === 1 && x[1][0] === 0);
    const tOf = u => { const e = down.filter(x => x[1][1] === u).pop(); return e ? e[0] : null; };
    [[3, 2], [2, 1], [1, 0]].forEach(([a, b]) => { const ta = tOf(a), tb = tOf(b); if (ta == null || tb == null) probs.push('확인 대기 ' + a + ' → ' + b + '를 보지 못함'); else if (a !== 3 && (tb - ta < 250 || tb - ta > 450)) probs.push('확인 대기 ' + a + ' → ' + b + ' 간격 ' + (tb - ta) + 'ms'); });
    // 받는 쪽이 있는 동안에는 준비된 메시지가 0(오는 대로 알림 서버에 넘겨줌)
    if (st.some(x => x[2] === 1 && x[0] !== 0)) probs.push('받는 쪽이 있는데 준비된 메시지가 남아 있음: ' + JSON.stringify(st));
    if (!st.some(x => x[0] === 0 && x[1] === 3 && x[2] === 1)) probs.push('세 메시지가 모두 알림 서버에 넘어가 확인을 기다리는 때를 보지 못함');
    if (!late) {
      if (lg[at('주문 서버 켜짐')].v !== '없음' || lg[at('주문 서버가 RabbitMQ에 연결해 큐를 만듦')].v !== '준비 0 받는쪽 0') probs.push('주문 서버가 연결할 때 큐가 만들어지지 않음');
      if (lg[at('알림 서버 켜짐')].v !== '준비 0 받는쪽 1') probs.push('알림 서버가 켜질 때 큐가 비어 있지 않음');
      if (!(at('알림 서버 켜짐') < at('주문 시작', '1'))) probs.push('알림 서버가 주문보다 먼저 켜지지 않음');
      if (lg[at('주문 3건 뒤 큐')].v !== '준비 0 받는쪽 1') probs.push('주문 3건 뒤: ' + lg[at('주문 3건 뒤 큐')].v);
      if (!(lastEnd < at('찍힌 줄', LINES[0]))) probs.push('첫 알림이 주문 3건의 결과보다 먼저 끝남');
    } else {
      if (lg[at('주문 서버 켜짐')].v !== '없음') probs.push('주문 전에 큐가 이미 있음(문장은 첫 convertAndSend 때 만들어진다고 함)');
      if (lg[at('주문 3건 뒤 큐')].v !== '준비 3 받는쪽 0') probs.push('주문 3건 뒤: ' + lg[at('주문 3건 뒤 큐')].v);
      if (!(at('알림 서버 켜는 중') > lastEnd) || at('찍기 시작') < at('알림 서버 켜는 중')) probs.push('알림 서버가 켜지기 전에 handle이 불림');
      if (!st.some(x => x[0] === 3 && x[1] === 0 && x[2] === 0)) probs.push('준비된 메시지 3·받는 쪽 0인 때를 보지 못함');
    }
  }
  if (!probs.length) ok++; else bad(key + '\n   ' + probs.join('\n   '));
}

// 4. 덧붙인 관찰
const nx = X['extra|listener_without_queue'];
if (!nx || !/^기동 실패: org\.springframework\.context\.ApplicationContextException .*reply-code=404.*no queue 'order-created'/.test(nx.outcome)) bad('큐 없이 알림 서버만 띄운 관찰이 assume과 다름: ' + (nx && nx.outcome));
else console.log('덧붙인 관찰: 큐가 없는 채로 알림 서버만 띄우면 기동 실패(404 NOT_FOUND), ' + nx.startMs + 'ms 뒤');

console.log('일치 ' + ok + ' / ' + n);
console.log(fail ? '\n대조 실패 ' + fail + '개' : '\n대조 통과');
process.exit(fail ? 1 : 0);
