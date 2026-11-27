// "Kafka 파티션과 컨슈머" 실습(kafka)의 324개 조합을 실제 Kafka 실행과 대조한다.
// 사용: node verify/net/cmp_kafka.js          (저장된 실행 결과 verify/net/kafka_probe.out.txt로 대조)
//       node verify/net/cmp_kafka.js --run    (Kafka 컨테이너를 띄우고 다시 실행한 뒤 대조. 끝나면 컨테이너를 지운다. 20분쯤 걸린다)
// 실행은 verify/net/KafkaProbe.java가 한다(브로커 apache/kafka:4.1.1, kafka-clients 4.2.1). 시간을 건수로 옮긴 방법은 그 파일의 머리말에 있다.
// 대조하는 것
//  1. 화면의 코드(커밋 시점 두 가지)가 kafka-clients와 함께 컴파일되는가(생략한 선언만 더함).
//  2. 결과 표 다섯 열을 실행에서 따로 만들어 모형의 row와 견준다.
//     초당 처리량 = 컨슈머들이 처리한 건수 / 10, 밀린 메시지 = 브로커의 끝 오프셋 - 커밋 오프셋의 합, 노는 컨슈머 = 브로커가 알려 준 배정이 빈 멤버 수,
//     중복 = 두 번 처리된 레코드 수, 유실 = 끝까지 처리하게 한 뒤에도 한 번도 처리되지 않은 레코드 수.
//  3. 단계가 보이는 값: 파티션마다 맡은 컨슈머(브로커가 알려 준 배정), 컨슈머마다 처리한 건수와 밀린 건수,
//     장애 뒤의 커밋 오프셋(처리 후 커밋은 가져온 5건의 맨 앞, 처리 전 커밋은 바로 뒤), 재배정 결과, 이어받은 컨슈머가 처음 읽은 오프셋,
//     중복된 레코드가 앞의 세 건이고 유실된 레코드가 뒤의 두 건인지, 재배정 뒤 10초치의 처리량과 밀린 건수, 컨슈머가 없을 때 랙이 유입만큼 느는지.
//  4. assume에 적은 사실: 배정 방식 이름 range, 리밸런싱 때 남은 컨슈머가 맡던 파티션을 모두 내려놓음, 파티션 안의 처리 순서, 파티션 수 줄이기/늘리기, 키와 파티션.
const fs = require('fs'), path = require('path'), cp = require('child_process');
const { load, combos } = require('../model_rows.js');
const l = load('kafka');
const ROOT = path.join(__dirname, '..', '..');
const JDK = 'E:/dev/jdk-21.0.12.1+1/bin', LIBDIR = 'E:/dev/java-interview-lab/verify/spring/libs', BROKER = 'labv-kafka-broker';
const KCP = LIBDIR + '/kafka-clients-4.2.1.jar;' + LIBDIR + '/slf4j-api-2.0.18.jar';
let fail = 0; const bad = m => { fail++; console.log('다름: ' + m); };
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

if (process.argv.includes('--run')) {
  const outDir = path.join(ROOT, 'verify/out/kafka');
  fs.mkdirSync(outDir, { recursive: true });
  cp.execFileSync(JDK + '/javac', ['-encoding', 'UTF-8', '-cp', KCP, '-d', outDir, path.join(__dirname, 'KafkaProbe.java')], { stdio: 'inherit' });
  try { cp.execFileSync('docker', ['rm', '-f', BROKER], { stdio: 'ignore' }); } catch (e) { }
  cp.execFileSync('docker', ['run', '-d', '--name', BROKER, '-p', '127.0.0.1:19250:19250',
    '-e', 'KAFKA_NODE_ID=1', '-e', 'KAFKA_PROCESS_ROLES=broker,controller', '-e', 'KAFKA_LISTENERS=PLAINTEXT://:19250,CONTROLLER://:9093',
    '-e', 'KAFKA_ADVERTISED_LISTENERS=PLAINTEXT://127.0.0.1:19250', '-e', 'KAFKA_CONTROLLER_LISTENER_NAMES=CONTROLLER',
    '-e', 'KAFKA_LISTENER_SECURITY_PROTOCOL_MAP=CONTROLLER:PLAINTEXT,PLAINTEXT:PLAINTEXT', '-e', 'KAFKA_CONTROLLER_QUORUM_VOTERS=1@localhost:9093',
    '-e', 'KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR=1', '-e', 'KAFKA_TRANSACTION_STATE_LOG_REPLICATION_FACTOR=1', '-e', 'KAFKA_TRANSACTION_STATE_LOG_MIN_ISR=1',
    'apache/kafka:4.1.1'], { stdio: 'ignore' });
  try {
    let up = false;
    for (let i = 0; i < 90 && !up; i++) { sleep(1000); const r = cp.spawnSync('docker', ['logs', BROKER], { encoding: 'utf8' }); up = /Kafka Server started/.test((r.stdout || '') + (r.stderr || '')); }
    if (!up) throw new Error('Kafka가 뜨지 않음');
    cp.execFileSync(JDK + '/java', ['-Dfile.encoding=UTF-8', '-Dstdout.encoding=UTF-8', '-cp', outDir + ';' + KCP, 'KafkaProbe', ROOT, '6'], { stdio: 'ignore' });
  } finally { cp.execFileSync('docker', ['rm', '-f', BROKER], { stdio: 'ignore' }); }
}

// 1. 화면 코드 컴파일
const outc = path.join(ROOT, 'verify/out/kafka_code');
fs.rmSync(outc, { recursive: true, force: true });
let cok = 0; const texts = new Map();
for (const c of combos(l)) { const t = l.code(Object.assign({}, c)).split('\n').filter(x => !/^\/\/ (토픽|컨슈머 그룹)/.test(x)).join('\n'); if (!texts.has(t)) texts.set(t, c); }
let vi = 0;
for (const [text, c] of texts) {
  const dir = path.join(outc, 'v' + (++vi)); fs.mkdirSync(dir, { recursive: true });
  const src = ['import java.time.Duration;', 'import org.apache.kafka.clients.consumer.ConsumerRecords;', 'import org.apache.kafka.clients.consumer.KafkaConsumer;', '',
    '// 화면에서 선언을 생략한 것(가장 작은 모양)', 'class Order { }', 'class Screen {', '    KafkaConsumer<String, Order> consumer;', '    void handle(Order order) { }', '    void run() {', text, '    }', '}', ''].join('\n');
  fs.writeFileSync(path.join(dir, 'Screen.java'), src);
  try { cp.execFileSync(JDK + '/javac', ['-encoding', 'UTF-8', '-proc:none', '-cp', KCP, '-d', path.join(dir, 'classes'), path.join(dir, 'Screen.java')], { stdio: 'pipe' }); cok++; }
  catch (e) { bad('컴파일 실패 ' + JSON.stringify(c) + '\n' + String(e.stderr).slice(0, 800)); }
}
console.log('화면 코드 컴파일(kafka-clients 4.2.1과 함께): ' + cok + ' / ' + texts.size);

// 실행 결과
const fileArg = process.argv.indexOf('--file');   // 다른 결과 파일로 대조해 볼 때: --file <경로>
const ls = fs.readFileSync(fileArg > 0 ? process.argv[fileArg + 1] : path.join(__dirname, 'kafka_probe.out.txt'), 'utf8').split(/\r?\n/), R = {};
console.log(ls[0]);
if (!/^# Kafka 브로커 4\.1\.1 .*kafka-clients 4\.2\.1 .*java 21\.0\.12\.1/.test(ls[0])) bad('버전 줄(assume에 적은 버전과 다름): ' + ls[0]);
if (!/group\.protocol=classic/.test(ls[0]) || !/RangeAssignor/.test(ls[0])) bad('기본 설정 줄(group.protocol=classic, RangeAssignor가 앞선 배정 방식 목록)이 예상과 다름');
ls.forEach(x => { if (x.startsWith('#') || !x.includes(' => ')) return; const i = x.indexOf(' => '); R[x.slice(0, i)] = JSON.parse(x.slice(i + 4)); });

// 4. 한 번만 본 사실
const F = R.facts;
if (!F) bad('facts 줄이 없음');
else {
  if (JSON.stringify(F.partitionsWith3) !== JSON.stringify(F.sameKeyAgain)) bad('같은 키가 같은 파티션으로 가지 않음');
  if (!/InvalidPartitionsException/.test(F.shrinkTo2)) bad('파티션을 줄이려 할 때: ' + F.shrinkTo2);
  if (F.growTo6 !== '됨' || F.partitionCountAfter !== 6) bad('파티션 늘리기: ' + F.growTo6 + ' / ' + F.partitionCountAfter);
  const moved = F.partitionsWith3.filter((x, i) => x !== F.partitionsWith6[i]).length;
  console.log('파티션 3 → 2: ' + F.shrinkTo2.split(':')[0] + ', 3 → 6: ' + F.growTo6 + ', 키 10개 가운데 파티션이 바뀐 것 ' + moved + '개');
  if (!l.assume.includes('키 10개 가운데 ' + moved + '개')) bad('assume에 적은 "파티션이 바뀐 키의 수"가 실행과 다름: ' + moved);
}

const num = c => +String(c).replace(/[^0-9]/g, '');
let ok = 0, n = 0, detMin = 1e9, detMax = 0;
for (const c of combos(l)) {
  n++;
  const key = [c.p, c.c, c.r, c.k, c.commit, c.crash].join('|'), r = R[key], probs = [];
  if (!r) { bad('실행 결과 없음: ' + key); continue; }
  if (r.error) { bad(key + ' 실행 오류: ' + r.error); continue; }
  const sim = l.simulate(Object.assign({}, c)), A = sim.events[0].snap.st, after = c.commit === 'after';
  const names = Array.from({ length: c.c }, (_, i) => 'c' + (i + 1));
  if (r.assignor !== 'range') probs.push('배정 방식 이름: ' + r.assignor);
  if (r.anomalies.length) probs.push('이상한 일: ' + r.anomalies.slice(0, 3).join(' / '));
  if (!r.ordered) probs.push('파티션 안의 처리 순서가 오프셋 순서가 아님');
  // 배정: 파티션마다 맡은 컨슈머
  const ownerOf = a => { const o = []; for (const nm in a) a[nm].forEach(p => { if (o[p] !== undefined) o[p] = '겹침'; else o[p] = +nm.slice(1); }); return o; };
  const real1 = ownerOf(r.a1), model1 = A.parts.map(p => p.own);
  if (Object.keys(r.a1).sort().join() !== names.slice().sort().join()) probs.push('그룹의 멤버: ' + Object.keys(r.a1));
  if (JSON.stringify(real1) !== JSON.stringify(model1)) probs.push('배정 모형 ' + JSON.stringify(model1) + ' 실제 ' + JSON.stringify(real1));
  // 결과 표
  const handled = Object.values(r.w1.handled).reduce((a, b) => a + b, 0), idle = Object.values(r.a1).filter(x => !x.length).length;
  const want = [handled / 10 + '건', r.w1.lag + '건', idle + '개', (c.crash ? r.crash.after.dup : 0) + '건', (c.crash ? r.crash.after.lost : 0) + '건'];
  if (JSON.stringify(sim.row) !== JSON.stringify(want)) probs.push('표 모형 ' + sim.row.join(' | ') + '\n   실제 ' + want.join(' | '));
  // 컨슈머마다 처리한 건수와 밀린 건수
  A.cs.forEach(x => {
    const h = r.w1.handled['c' + x.id], lg = (r.a1['c' + x.id] || []).reduce((a, p) => a + r.w1.end[p] - r.w1.committed[p], 0);
    if (h !== x.done * 10) probs.push('컨슈머 ' + x.id + '이 처리한 건수: 모형 ' + x.done * 10 + ' 실제 ' + h);
    if (lg !== x.lag) probs.push('컨슈머 ' + x.id + '에 밀린 건수: 모형 ' + x.lag + ' 실제 ' + lg);
  });
  if (r.w1.committed.reduce((a, b) => a + b, 0) !== handled) probs.push('커밋된 오프셋의 합이 처리한 건수와 다름');
  if (r.w1.end.some(e => e !== c.r * 10 / c.p)) probs.push('넣은 메시지 수: ' + JSON.stringify(r.w1.end));
  if (num(sim.row[1]) !== A.lag || num(sim.row[0]) !== A.total) probs.push('표와 첫 단계의 값이 다름');
  if (!c.crash) { if (r.crash) probs.push('장애가 없는 조합인데 장애 기록이 있음'); if (sim.events.length !== 3) probs.push('단계 수 ' + sim.events.length); }
  else {
    const k = r.crash, X = k.fetchedFrom, P = k.partition, cur = sim.events[sim.events.length - 1].snap.st;
    if (k.fetchedCount !== 5 || JSON.stringify(k.handledByDead) !== JSON.stringify([X, X + 1, X + 2])) probs.push('죽은 컨슈머: 가져온 수 ' + k.fetchedCount + ', 처리한 것 ' + JSON.stringify(k.handledByDead));
    if (!r.a1.c1.includes(P)) probs.push('죽은 컨슈머가 맡지 않은 파티션에서 가져옴');
    if (k.committedBefore !== X) probs.push('가져오기 전 커밋 위치 ' + k.committedBefore + '가 가져온 첫 오프셋 ' + X + '와 다름');
    if (k.committedAfterDeath !== (after ? X : X + 5)) probs.push('죽은 뒤 커밋 위치 ' + k.committedAfterDeath + ' (기대 ' + (after ? X : X + 5) + ')');
    detMin = Math.min(detMin, k.detectMs); detMax = Math.max(detMax, k.detectMs);
    if (k.detectMs < 1000 || k.detectMs >= 15000) probs.push('브로커가 죽음을 알아채고 리밸런싱을 마치기까지 ' + k.detectMs + 'ms');
    // 재배정
    const real2 = ownerOf(k.a2), model2 = cur.parts.map(p => p.own);
    if (c.c === 1) {
      if (k.state2.toLowerCase() !== 'empty' || Object.keys(k.a2).length) probs.push('컨슈머가 하나뿐인데 그룹이 비지 않음: ' + k.state2);
      if (model2.some(x => x !== null) || cur.total !== 0) probs.push('모형: 남은 컨슈머가 없는데 배정이 있음');
      if (k.empty.lagAfter - k.empty.lagBefore !== cur.lag || cur.lag !== c.r * 10) probs.push('아무도 읽지 않는 10초 동안 늘어난 랙: 모형 ' + cur.lag + ' 실제 ' + (k.empty.lagAfter - k.empty.lagBefore));
      if (k.after.takeoverBy !== 'c1') probs.push('다시 뜬 컨슈머가 읽지 않음');
      if (r.crash.w2) probs.push('컨슈머가 없는데 재배정 뒤 측정이 있음');
    } else {
      if (k.state2.toLowerCase() !== 'stable') probs.push('재배정 뒤 그룹 상태 ' + k.state2);
      if (JSON.stringify(real2) !== JSON.stringify(model2)) probs.push('재배정 모형 ' + JSON.stringify(model2) + ' 실제 ' + JSON.stringify(real2));
      if (k.after.takeoverBy !== 'c' + model2[P]) probs.push('이어받은 컨슈머: 모형 ' + model2[P] + ' 실제 ' + k.after.takeoverBy);
      // 남은 컨슈머는 맡고 있던 파티션을 모두 내려놓았다가 다시 받았다
      names.slice(1).forEach(nm => { const had = r.a1[nm], rv = k.revoked[nm]; if (had.length ? JSON.stringify(rv) !== JSON.stringify(had) : (rv && rv.length)) probs.push(nm + '이 리밸런싱 때 내려놓은 파티션 ' + JSON.stringify(rv) + ' (맡고 있던 것 ' + JSON.stringify(had) + ')'); });
      // 새 배정으로 10초치
      const h2 = Object.values(k.w2.handled).reduce((a, b) => a + b, 0);
      if (h2 / 10 !== cur.total || k.w2.lag !== cur.lag) probs.push('재배정 뒤 10초: 모형 처리 ' + cur.total + '·밀림 ' + cur.lag + ' / 실제 처리 ' + h2 / 10 + '·밀림 ' + k.w2.lag);
      cur.cs.forEach(x => { if (k.w2.handled['c' + x.id] !== x.done * 10) probs.push('재배정 뒤 컨슈머 ' + x.id + '이 처리한 건수: 모형 ' + x.done * 10 + ' 실제 ' + k.w2.handled['c' + x.id]); });
    }
    // 이어받은 쪽이 처음 읽은 오프셋 = 커밋된 위치, 중복은 앞의 세 건, 유실은 뒤의 두 건
    if (k.after.takeoverPosition !== k.committedAfterDeath) probs.push('이어받은 컨슈머가 읽기 시작한 위치 ' + k.after.takeoverPosition + ' (커밋 위치 ' + k.committedAfterDeath + ')');
    // 그 파티션에 더 처리할 메시지가 있었으면 처음 처리한 오프셋도 커밋 위치와 같다(없었으면 -1)
    if (k.after.firstHandledOffset !== -1 && (k.after.firstHandledOffset !== k.committedAfterDeath || k.after.firstHandledBy !== k.after.takeoverBy)) probs.push('이어받아 처음 처리한 오프셋 ' + k.after.firstHandledOffset + ' (커밋 위치 ' + k.committedAfterDeath + ')');
    if (after && k.after.firstHandledOffset === -1) probs.push('처리 후 커밋인데 이어받은 쪽이 그 파티션에서 아무것도 처리하지 않음');
    const wantDup = after ? [X, X + 1, X + 2].map(o => P + ':' + o) : [], wantLost = after ? [] : [X + 3, X + 4].map(o => P + ':' + o);
    if (JSON.stringify(k.after.dupRecords) !== JSON.stringify(wantDup)) probs.push('두 번 처리된 레코드 ' + JSON.stringify(k.after.dupRecords) + ' (기대 ' + JSON.stringify(wantDup) + ')');
    if (JSON.stringify(k.after.lostRecords) !== JSON.stringify(wantLost)) probs.push('처리되지 않은 레코드 ' + JSON.stringify(k.after.lostRecords) + ' (기대 ' + JSON.stringify(wantLost) + ')');
    if (k.after.lagAfterDrain !== 0) probs.push('끝까지 처리한 뒤에도 랙이 남음: ' + k.after.lagAfterDrain);
    if (k.after.handleCalls - k.after.distinct !== k.after.dup || k.after.produced - k.after.distinct !== k.after.lost) probs.push('중복·유실의 셈이 맞지 않음');
    if (sim.events.length !== 6) probs.push('단계 수 ' + sim.events.length);
  }
  if (!probs.length) ok++; else bad(key + '\n   ' + probs.join('\n   '));
}
console.log('브로커가 죽은 컨슈머를 빼고 리밸런싱을 마치기까지: ' + detMin + '~' + detMax + 'ms (session.timeout.ms=6000)');
// 화면에는 없고 assume에만 적은 값. 실행할 때마다 달라지므로 다시 실행했으면 assume의 범위를 새 값으로 바꾼다
const range = (Math.round(detMin / 100) / 10) + '~' + (Math.round(detMax / 100) / 10) + '초 뒤';
if (!l.assume.includes('브로커는 ' + range)) bad('assume에 적은 리밸런싱까지의 시간이 실행 결과(' + range + ')와 다름');
console.log('일치 ' + ok + ' / ' + n);
console.log(fail ? '\n대조 실패 ' + fail + '개' : '\n대조 통과');
process.exit(fail ? 1 : 0);
