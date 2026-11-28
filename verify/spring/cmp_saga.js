// "Saga와 Outbox" 실습(saga)의 모든 조합을 실제 실행과 대조한다.
// 사용: node verify/spring/cmp_saga.js          (저장된 실행 결과 verify/spring/saga_probe.out.txt로 대조)
//       node verify/spring/cmp_saga.js --run    (컴파일하고 saga_run.js로 컨테이너를 띄워 다시 실행한 뒤 대조. 끝나면 컨테이너를 지운다. 10분쯤 걸린다)
// 실행 구성은 saga_run.js와 verify/spring/src/sagaprobe/의 머리말에 있다(MySQL 8.4, Kafka 4.1.1, 스프링 부트 4.1.1, spring-kafka 4.1.1).
// 대조하는 것
//  1. 화면의 Outbox 코드 세 가지가 실제 타입(스프링 데이터 JPA 리포지토리, KafkaTemplate, Probe의 엔티티)과 함께 컴파일되는가.
//  2. 결과 표 세 열: Saga는 주문 DB의 최종 상태와 보상된 행의 수, Outbox는 다시 띄운 뒤의 주문 행·Kafka 메시지·다른 서비스가 받은 메시지.
//  3. 단계가 보이는 값: Saga 네 단계의 마지막 상태(각 DB의 행), 보상이 실행 순서의 반대로 일어났는지(now(6) 시각), 실패 단계의 행이 롤백돼 없는지,
//     이벤트가 지나간 토픽의 차례, 잔액과 재고가 보상 뒤 원래대로인지. Outbox는 죽은 직후와 다시 띄운 뒤의 orders·outbox·Kafka·다른 서비스.
//  4. 단계와 assume에 적은 사실: 릴레이가 보낸 뒤 표시하기 전에 죽으면 다시 띄웠을 때 한 번 더 보낸다, send 뒤 flush 없이 바로 죽을 때 본 결과.
'use strict';
const fs = require('fs'), path = require('path'), cp = require('child_process');
const { load, combos } = require('../model_rows.js');
const l = load('saga');
const ROOT = path.join(__dirname, '..', '..');
const JDK = 'E:/dev/jdk-21.0.12.1+1/bin', LIB = 'E:/dev/java-interview-lab/verify/spring';
const CP = LIB + '/libs/*;' + LIB + '/libs-saga/*';
let fail = 0; const bad = m => { fail++; console.log('다름: ' + m); };

const OUTDIR = path.join(ROOT, 'verify/out/saga');
if (process.argv.includes('--run')) {
  fs.rmSync(OUTDIR, { recursive: true, force: true }); fs.mkdirSync(OUTDIR, { recursive: true });
  cp.execFileSync(JDK + '/javac', ['-encoding', 'UTF-8', '-parameters', '-proc:none', '-cp', CP, '-d', OUTDIR,
    path.join(__dirname, 'src/sagaprobe/saga/SagaService.java'), path.join(__dirname, 'src/sagaprobe/outbox/OutboxApp.java')], { stdio: 'inherit' });
  cp.execFileSync(process.execPath, [path.join(__dirname, 'saga_run.js')], { stdio: 'inherit' });
}

// 1. 화면 코드 컴파일: Probe의 엔티티·리포지토리와 같은 패키지에 두고, 화면에서 생략한 필드 선언만 더한다
{
  const dir = path.join(ROOT, 'verify/out/saga_code'); fs.rmSync(dir, { recursive: true, force: true });
  const fields = {
    after: 'OrderRepository orderRepository; AfterOrderService orderService; KafkaTemplate<String, Object> kafka;',
    before: 'OrderRepository orderRepository; KafkaTemplate<String, Object> kafka;',
    outbox: 'OrderRepository orderRepository; OutboxRepository outboxRepository; KafkaTemplate<String, String> kafka;',
  };
  let ok = 0;
  for (const pub of Object.keys(fields)) {
    const text = l.code({ part: 'outbox', fail: 'stock', pub }), d = path.join(dir, pub); fs.mkdirSync(d, { recursive: true });
    const src = ['package sagaprobe.outbox;', 'import org.springframework.kafka.core.KafkaTemplate;', 'import org.springframework.scheduling.annotation.Scheduled;',
      'import org.springframework.transaction.annotation.Transactional;', 'class Screen_' + pub + ' {', '    ' + fields[pub], text, '}', ''].join('\n');
    fs.writeFileSync(path.join(d, 'Screen_' + pub + '.java'), src);
    try { cp.execFileSync(JDK + '/javac', ['-encoding', 'UTF-8', '-proc:none', '-cp', CP + ';' + OUTDIR, '-d', path.join(d, 'classes'), path.join(d, 'Screen_' + pub + '.java')], { stdio: 'pipe' }); ok++; }
    catch (e) { bad('화면 코드 컴파일 실패 (' + pub + ')\n' + String(e.stderr || e.stdout).slice(0, 1500)); }
  }
  console.log('화면의 Outbox 코드 컴파일(spring-data-jpa 4.1.1, spring-kafka 4.1.1과 함께): ' + ok + ' / 3');
}

// 실행 결과 읽기
const ls = fs.readFileSync(path.join(__dirname, 'saga_probe.out.txt'), 'utf8').split(/\r?\n/), R = {};
console.log(ls[0]);
if (!/^# MySQL 8\.4\.\d+ \| Kafka 4\.1\.1 .*spring-boot-4\.1\.1\.jar.*spring-kafka-4\.1\.1\.jar/.test(ls[0])) bad('버전 줄: ' + ls[0]);
ls.forEach(x => { if (x.startsWith('#') || !x.includes(' => ')) return; const i = x.indexOf(' => '); R[x.slice(0, i)] = JSON.parse(x.slice(i + 4)); });

const STEPS = ['order', 'pay', 'stock', 'ship'];
const COMP = ['보상 완료: 주문 취소', '보상 완료: 결제 취소(환불)', '보상 완료: 재고 복구'];
const FAILTOPIC = { pay: 'payment-failed', stock: 'stock-failed', ship: 'shipment-failed' };
// 실행에서 네 단계의 상태를 모형의 낱말로 옮긴다
function sagaStates(x) {
  const st = [];
  st[0] = x.order[0] === 'CONFIRMED' ? '완료(커밋됨)' : x.order[0] === 'CANCELLED' ? COMP[0] : '?' + x.order[0];
  const one = (row, okWord, compWord, ft, i) => row ? (row[0] === okWord ? '완료(커밋됨)' : row[0] === compWord ? COMP[i] : '?' + row[0]) : x.topics.includes(ft) ? '실패' : '대기';
  st[1] = one(x.payment, 'APPROVED', 'REFUNDED', 'payment-failed', 1);
  st[2] = one(x.stock, 'RESERVED', 'RESTORED', 'stock-failed', 2);
  st[3] = one(x.shipment, 'REQUESTED', '-', 'shipment-failed', 3);
  return st;
}
const EXPECT_TOPICS = {
  none: ['order-created', 'payment-approved', 'stock-reserved', 'shipment-requested'],
  pay: ['order-created', 'payment-failed'],
  stock: ['order-created', 'payment-approved', 'stock-failed', 'payment-refunded'],
  ship: ['order-created', 'payment-approved', 'stock-reserved', 'shipment-failed', 'stock-restored', 'payment-refunded'],
};
function sagaRow(x) {
  const comp = (x.order[0] === 'CANCELLED' ? 1 : 0) + (x.payment && x.payment[0] === 'REFUNDED' ? 1 : 0) + (x.stock && x.stock[0] === 'RESTORED' ? 1 : 0);
  return [x.order[0] === 'CONFIRMED' ? '주문 확정' : x.order[0] === 'CANCELLED' ? '주문 취소' : '?' + x.order[0], comp + '개', '-'];
}
const OB = x => x.outbox.length === 0 ? '없음' : '"주문 생성됨" ' + x.outbox.length + '건 (' + (x.outbox.every(r => r[2] === '1') ? '발송 완료' : '미발송') + ')';
function outboxRow(x) {
  const s = x.afterRestart, hasOrder = s.orders.length > 0, delivered = s.received.length > 0;
  return [hasOrder && delivered ? '주문과 메시지 모두 전달' : '어긋남', '-', hasOrder === delivered ? '맞음' : '어긋남'];
}

// 2·3. 조합마다
let ok = 0, n = 0;
const sagaChecked = new Set(), outboxChecked = new Set();
for (const c of combos(l)) {
  n++;
  const sim = l.simulate(Object.assign({}, c)), last = sim.events[sim.events.length - 1].snap;
  const key = c.part === 'saga' ? 'saga|' + c.fail : 'outbox|' + c.pub, x = R[key];
  if (!x) { bad('실행 결과 없음 ' + key); continue; }
  const got = c.part === 'saga' ? sagaRow(x) : outboxRow(x), errs = [];
  if (JSON.stringify(got) !== JSON.stringify(sim.row)) errs.push('결과 표 모형 ' + JSON.stringify(sim.row) + ' / 실행 ' + JSON.stringify(got));
  if (c.part === 'saga') {
    const st = sagaStates(x);
    if (JSON.stringify(st) !== JSON.stringify(last.st)) errs.push('네 단계의 마지막 상태 모형 ' + JSON.stringify(last.st) + ' / 실행 ' + JSON.stringify(st));
    if (JSON.stringify(x.topics) !== JSON.stringify(EXPECT_TOPICS[c.fail])) errs.push('이벤트 토픽 차례 ' + JSON.stringify(x.topics));
    if (!sagaChecked.has(c.fail)) {
      sagaChecked.add(c.fail);
      // 보상 시각: 실패한 단계의 바로 앞부터 거꾸로
      const t = { 0: x.order[3], 1: x.payment && x.payment[2], 2: x.stock && x.stock[2] };
      const fi = STEPS.indexOf(c.fail), modelOrder = sim.events.filter(e => /^보상 \d/.test(e.s)).map(e => e.s);
      if (fi > 0) {
        const order = []; for (let j = fi - 1; j >= 0; j--) order.push(t[j]);
        for (let k = 1; k < order.length; k++) if (!(order[k] > order[k - 1])) errs.push('보상 순서가 실행 순서의 반대가 아님 ' + JSON.stringify(order));
        if (modelOrder.length !== fi) errs.push('모형의 보상 단계 수 ' + modelOrder.length);
        // 보상이 끝나기 전 "결제는 됐는데 주문은 실패" 같은 중간 상태가 실제로 있었는가: 결제 승인 커밋 시각 < 주문 취소 시각
        if (x.payment && !(x.payment[1] < x.order[3])) errs.push('결제 승인 시각이 주문 취소보다 늦음');
        // 실패한 단계의 로컬 트랜잭션은 롤백: 그 DB에 행이 없다
        const failedRow = { pay: x.payment, stock: x.stock, ship: x.shipment }[c.fail];
        if (failedRow) errs.push('실패한 단계의 행이 남음 ' + JSON.stringify(failedRow));
        if (!x.topics.includes(FAILTOPIC[c.fail])) errs.push('실패 이벤트가 없음');
        if (x.balanceAfter !== x.balanceBefore || x.qtyAfter !== x.qtyBefore) errs.push('보상 뒤 잔액·재고가 원래대로가 아님 ' + JSON.stringify([x.balanceBefore, x.balanceAfter, x.qtyBefore, x.qtyAfter]));
      } else {
        if (x.balanceAfter !== x.balanceBefore - 30000 || x.qtyAfter !== x.qtyBefore - 1) errs.push('성공했는데 잔액·재고가 줄지 않음');
        if (!(x.payment[1] < x.stock[1] && x.stock[1] < x.shipment[1] && x.shipment[1] < x.order[2])) errs.push('네 단계의 커밋 시각 차례가 다름');
      }
    }
  } else {
    // 다시 띄운 뒤: 모형의 마지막 상태
    const s = x.afterRestart, a = x.afterCrash;
    const db = s.orders.length ? '주문 저장됨 (커밋)' : '롤백됨 (주문 없음)';
    if (db !== last.db) errs.push('orders 모형 ' + last.db + ' / 실행 ' + db);
    if (c.pub === 'outbox' && OB(s) !== last.ob) errs.push('outbox 모형 ' + last.ob + ' / 실행 ' + OB(s));
    if (c.pub !== 'outbox' && s.outbox.length) errs.push('outbox 테이블을 쓰지 않는데 행이 있음');
    const mq = s.kafka.length === 1 ? '"주문 생성됨" 발행됨' : s.kafka.length === 0 ? '없음' : '?' + s.kafka.length + '건';
    if (mq !== last.mq) errs.push('Kafka 모형 ' + last.mq + ' / 실행 ' + mq);
    const knows = s.received.length === 1, modelKnows = !/모름/.test(last.other) && last.other !== '대기';
    if (knows !== modelKnows || s.received.length > 1) errs.push('다른 서비스 모형 ' + last.other + ' / 받은 메시지 ' + s.received.length + '건');
    if (x.crash.exit !== 99) errs.push('죽는 지점에서 끝나지 않음 ' + JSON.stringify(x.crash));
    // 죽은 직후
    if (c.pub === 'after' && !(a.orders.length === 1 && a.kafka.length === 0)) errs.push('커밋 후 발행: 죽은 직후 ' + JSON.stringify(a));
    if (c.pub === 'before') {
      if (!/uncommittedOrders=1/.test(x.crash.crashpoint)) errs.push('커밋 전 INSERT가 보이지 않음 ' + x.crash.crashpoint);
      if (!(a.orders.length === 0 && a.kafka.length === 1 && a.received.length === 1)) errs.push('발행 후 커밋: 죽은 직후 ' + JSON.stringify(a));
    }
    if (c.pub === 'outbox') {
      const mid = sim.events.find(e => /죽어도 괜찮습니다/.test(e.s)).snap;
      if (!(a.orders.length === 1 && OB(a) === mid.ob && a.kafka.length === 0 && mid.mq === '없음')) errs.push('Outbox: 죽은 직후 모형 ' + JSON.stringify(mid) + ' / 실행 ' + JSON.stringify(a));
    }
    outboxChecked.add(c.pub);
  }
  if (errs.length) bad(JSON.stringify(c) + '\n  ' + errs.join('\n  ')); else ok++;
}

// 4. 사실
const F = R['fact|relayCrash'];
if (!F) bad('relayCrash 결과 없음');
else {
  const a = F.afterRelayCrash, b = F.afterRestart;
  const okDup = F.crash1.exit === 99 && F.crash2.exit === 99 && a.kafka.length === 1 && OB(a) === '"주문 생성됨" 1건 (미발송)' && b.kafka.length === 2 && b.received.length === 2 && OB(b) === '"주문 생성됨" 1건 (발송 완료)';
  console.log('릴레이가 보낸 뒤 표시 전에 죽음: 죽은 직후 Kafka ' + a.kafka.length + '건·' + OB(a) + ', 다시 띄운 뒤 Kafka ' + b.kafka.length + '건·다른 서비스가 받은 것 ' + b.received.length + '건·' + OB(b));
  if (!okDup) bad('릴레이 중복 발행이 단계의 설명과 다름');
  if (!sim0().events.some(e => /같은 메시지를 한 번 더 보내게 됩니다/.test(e.s))) bad('단계에 중복 발행 설명이 없음');
}
function sim0() { return l.simulate({ part: 'outbox', fail: 'stock', pub: 'outbox' }); }
const NW = R['fact|beforeNoWait'];
if (!NW) bad('beforeNoWait 결과 없음');
else {
  const lost = NW.filter(r => r.kafka === 0 && r.orders === 0).length;
  console.log('발행 후 커밋에서 flush 없이 send 직후 죽음: ' + NW.length + '번 가운데 메시지가 브로커에 닿지 않은 것 ' + lost + '번, 주문 행이 남은 것 ' + NW.filter(r => r.orders).length + '번');
  if (NW.some(r => r.crash.exit !== 99 || r.orders !== 0)) bad('nowait 실행이 예상한 지점에서 끝나지 않음 ' + JSON.stringify(NW));
  if (!l.assume.includes(NW.length + '번 모두') && lost === NW.length) bad('assume에 "flush 없이 죽으면 ' + NW.length + '번 모두 메시지가 나가지 않았다"는 사실이 없음');
}

console.log('일치 ' + ok + ' / ' + n + ' (서로 다른 경우: Saga ' + sagaChecked.size + '가지, Outbox ' + outboxChecked.size + '가지)');
if (fail) { console.log('다른 곳 ' + fail + '개'); process.exitCode = 1; }
