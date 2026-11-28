// saga 실습(Saga와 Outbox)을 실제 MySQL 8.4 · Kafka 4.1.1 · 스프링 부트 4.1.1(spring-kafka 4.1.1, Hibernate 7.4.5)로 실행해
// verify/spring/saga_probe.out.txt에 적는다. 대조는 cmp_saga.js가 한다(cmp_saga.js --run이 이 파일을 부른다).
//
// 구성(모두 Docker 네트워크 labv-saga-net 172.30.115.0/24 안)
//   labv-saga-mysql : mysql:8.4. 데이터베이스를 서비스마다 따로 둔다(order_db, payment_db, stock_db, ship_db / outbox_db, other_db).
//   labv-saga-kafka : apache/kafka:4.1.1 (KRaft, 브로커 하나).
//   labv-saga-<역할> : eclipse-temurin:21-jre 컨테이너. 역할마다 자바 프로세스 하나(verify/spring/src/sagaprobe/ 아래 코드).
//     Saga  : order(127.0.0.1:20060 → 8080), payment, stock, ship  — sagaprobe.saga.SagaService
//     Outbox: app(주문 서비스, 조합마다 띄우고 Runtime.halt로 죽인 뒤 다시 띄움), other(topic orders를 받는 다른 서비스) — sagaprobe.outbox.OutboxApp
// 클래스패스: /app(컴파일 결과) + libs/* + libs-saga/*(spring-kafka 4.1.1, spring-boot-kafka 4.1.1, spring-messaging 7.0.9, spring-boot-starter-kafka 4.1.1)
'use strict';
const fs = require('fs'), path = require('path'), cp = require('child_process'), http = require('http');
const ROOT = path.join(__dirname, '..', '..');
const LIB = 'E:/dev/java-interview-lab/verify/spring';
const OUT = path.join(ROOT, 'verify/out/saga').replace(/\\/g, '/');
const NET = 'labv-saga-net', MY = 'labv-saga-mysql', KF = 'labv-saga-kafka', PW = 'sagatest';
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const sh = (cmd, args, opt) => cp.execFileSync(cmd, args, Object.assign({ encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }, opt || {}));
const tryRm = n => { try { sh('docker', ['rm', '-f', n]); } catch (e) { } };
const sql = (db, q) => sh('docker', ['exec', MY, 'mysql', '-uroot', '-p' + PW, '-N', '-B', db, '-e', q]).replace(/\r/g, '').trim();
const rows = (db, q) => { const t = sql(db, q); return t ? t.split('\n').map(l => l.split('\t')) : []; };
const lines = [];
const out = s => { lines.push(s); console.log(s); };

function infra() {
  tryRm(MY); tryRm(KF);
  try { sh('docker', ['network', 'rm', NET]); } catch (e) { }
  sh('docker', ['network', 'create', '--subnet', '172.30.115.0/24', NET]);
  sh('docker', ['run', '-d', '--name', MY, '--network', NET, '-e', 'MYSQL_ROOT_PASSWORD=' + PW, 'mysql:8.4']);
  sh('docker', ['run', '-d', '--name', KF, '--network', NET, '-e', 'KAFKA_NODE_ID=1', '-e', 'KAFKA_PROCESS_ROLES=broker,controller',
    '-e', 'KAFKA_LISTENERS=PLAINTEXT://:9092,CONTROLLER://:9093', '-e', 'KAFKA_ADVERTISED_LISTENERS=PLAINTEXT://' + KF + ':9092',
    '-e', 'KAFKA_CONTROLLER_LISTENER_NAMES=CONTROLLER', '-e', 'KAFKA_LISTENER_SECURITY_PROTOCOL_MAP=CONTROLLER:PLAINTEXT,PLAINTEXT:PLAINTEXT',
    '-e', 'KAFKA_CONTROLLER_QUORUM_VOTERS=1@localhost:9093', '-e', 'KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR=1',
    '-e', 'KAFKA_TRANSACTION_STATE_LOG_REPLICATION_FACTOR=1', '-e', 'KAFKA_TRANSACTION_STATE_LOG_MIN_ISR=1', '-e', 'KAFKA_GROUP_INITIAL_REBALANCE_DELAY_MS=0', 'apache/kafka:4.1.1']);
}
function waitInfra() {
  for (let i = 0; i < 120; i++) { try { sql('mysql', 'select 1'); break; } catch (e) { sleep(1000); } }
  for (let i = 0; i < 120; i++) { const r = cp.spawnSync('docker', ['logs', KF], { encoding: 'utf8' }); if (/Kafka Server started/.test(r.stdout + r.stderr)) break; sleep(1000); }
}
const kt = args => sh('docker', ['exec', KF, '/opt/kafka/bin/kafka-topics.sh', '--bootstrap-server', KF + ':9092'].concat(args));
function topic(name) { kt(['--create', '--if-not-exists', '--topic', name, '--partitions', '1', '--replication-factor', '1']); }
function dropTopic(name) {
  try { kt(['--delete', '--topic', name]); } catch (e) { }
  for (let i = 0; i < 30; i++) { if (!kt(['--list']).split('\n').includes(name)) return; sleep(500); }
}
// 토픽의 메시지를 처음부터 모두 읽는다(그룹 없이, 4초 동안 새것이 없으면 끝)
function readTopic(name) {
  const r = cp.spawnSync('docker', ['exec', KF, '/opt/kafka/bin/kafka-console-consumer.sh', '--bootstrap-server', KF + ':9092', '--topic', name, '--from-beginning', '--timeout-ms', '4000'], { encoding: 'utf8' });
  return (r.stdout || '').replace(/\r/g, '').split('\n').filter(Boolean);
}

function javaArgs(main, args, db, web) {
  return ['java', '-Dfile.encoding=UTF-8', '-Dstdout.encoding=UTF-8', '-cp', '/app:/libs/*:/libs-saga/*', main].concat(args, [
    '--spring.datasource.url=jdbc:mysql://' + MY + ':3306/' + db + '?allowPublicKeyRetrieval=true&useSSL=false', '--spring.datasource.username=root', '--spring.datasource.password=' + PW,
    '--spring.kafka.bootstrap-servers=' + KF + ':9092', '--spring.kafka.consumer.auto-offset-reset=earliest', '--spring.jpa.hibernate.ddl-auto=none', '--spring.jpa.open-in-view=false',
    '--spring.main.web-application-type=' + (web ? 'servlet' : 'none'), '--server.port=8080', '--logging.level.root=WARN',
    '--logging.level.org.springframework.kafka.listener.KafkaMessageListenerContainer=INFO', '--logging.level.sagaprobe=INFO']);
}
const vols = ['-v', LIB + '/libs:/libs:ro', '-v', LIB + '/libs-saga:/libs-saga:ro', '-v', OUT + ':/app:ro'];
function startSvc(name, main, args, db, web, ports) {
  tryRm(name);
  sh('docker', ['run', '-d', '--name', name, '--network', NET].concat(ports || [], vols, ['eclipse-temurin:21-jre'], javaArgs(main, args, db, web)));
}
const logsOf = name => { const r = cp.spawnSync('docker', ['logs', name], { encoding: 'utf8' }); return (r.stdout || '') + (r.stderr || ''); };
function waitAssigned(name, n) {
  for (let i = 0; i < 180; i++) {
    const t = logsOf(name), k = (t.match(/partitions assigned: \[[^\]]+\]/g) || []).length;
    if (k >= n) return;
    if (/APPLICATION FAILED TO START|Exception in thread "main"/.test(t)) throw new Error(name + ' 기동 실패\n' + t.slice(-3000));
    sleep(500);
  }
  throw new Error(name + ' 리스너 배정을 기다리다 시간 초과\n' + logsOf(name).slice(-3000));
}
function waitStarted(name) {
  for (let i = 0; i < 180; i++) { const t = logsOf(name); if (/Started OutboxApp/.test(t)) return; if (/APPLICATION FAILED TO START/.test(t)) throw new Error(t.slice(-3000)); sleep(500); }
  throw new Error(name + ' 기동 시간 초과');
}
function post(p) {
  return new Promise((res, rej) => { const r = http.request({ host: '127.0.0.1', port: 20060, path: p, method: 'POST' }, s => { let b = ''; s.on('data', d => b += d); s.on('end', () => res(s.statusCode + ' ' + b)); }); r.on('error', rej); r.end(); });
}

// ---------------- Saga ----------------
async function saga() {
  sql('mysql', "drop database if exists order_db; drop database if exists payment_db; drop database if exists stock_db; drop database if exists ship_db;" +
    "create database order_db; create database payment_db; create database stock_db; create database ship_db;");
  sql('order_db', 'create table orders(id bigint primary key, status varchar(20) not null, created_at datetime(6), confirmed_at datetime(6), compensated_at datetime(6))');
  sql('payment_db', "create table payment(order_id bigint primary key, customer varchar(20), amount int, status varchar(20), approved_at datetime(6), compensated_at datetime(6));" +
    "create table balance(customer varchar(20) primary key, amount int not null); insert into balance values ('c-ok', 1000000), ('c-poor', 0);");
  sql('stock_db', "create table stock_log(order_id bigint primary key, product varchar(20), status varchar(20), reserved_at datetime(6), compensated_at datetime(6));" +
    "create table stock(product varchar(20) primary key, qty int not null); insert into stock values ('p-ok', 100), ('p-empty', 0);");
  sql('ship_db', "create table shipment(order_id bigint primary key, region varchar(20), status varchar(20), requested_at datetime(6));" +
    "create table region(name varchar(20) primary key); insert into region values ('seoul');");
  const TOPICS = ['order-created', 'payment-approved', 'payment-failed', 'stock-reserved', 'stock-failed', 'shipment-requested', 'shipment-failed', 'stock-restored', 'payment-refunded'];
  TOPICS.forEach(topic);
  const M = 'sagaprobe.saga.SagaService';
  startSvc('labv-saga-order', M, ['order'], 'order_db', true, ['-p', '127.0.0.1:20060:8080']);
  startSvc('labv-saga-payment', M, ['payment'], 'payment_db', false);
  startSvc('labv-saga-stock', M, ['stock'], 'stock_db', false);
  startSvc('labv-saga-ship', M, ['ship'], 'ship_db', false);
  waitAssigned('labv-saga-order', 2); waitAssigned('labv-saga-payment', 2); waitAssigned('labv-saga-stock', 2); waitAssigned('labv-saga-ship', 1);
  for (let i = 0; i < 60; i++) { try { await post('/x'); break; } catch (e) { sleep(500); } }
  const cases = { none: [101, 'c-ok', 'p-ok', 'seoul'], pay: [102, 'c-poor', 'p-ok', 'seoul'], stock: [103, 'c-ok', 'p-empty', 'seoul'], ship: [104, 'c-ok', 'p-ok', 'island-x'] };
  const res = {};
  for (const fail of ['none', 'pay', 'stock', 'ship']) {
    const [id, cust, prod, region] = cases[fail], amount = 30000;
    const bal0 = +sql('payment_db', "select amount from balance where customer='" + cust + "'"), qty0 = +sql('stock_db', "select qty from stock where product='" + prod + "'");
    const r = await post('/orders?id=' + id + '&customer=' + cust + '&amount=' + amount + '&product=' + prod + '&region=' + region);
    let st = 'PENDING';
    for (let i = 0; i < 120 && st === 'PENDING'; i++) { sleep(250); st = sql('order_db', 'select status from orders where id=' + id); }
    sleep(1500);   // 마지막 이벤트 뒤에 더 일어나는 일이 없는지 잠시 본다
    const o = rows('order_db', 'select status, created_at, ifnull(confirmed_at,\'-\'), ifnull(compensated_at,\'-\') from orders where id=' + id)[0];
    const p = rows('payment_db', 'select status, approved_at, ifnull(compensated_at,\'-\') from payment where order_id=' + id)[0] || null;
    const s = rows('stock_db', 'select status, reserved_at, ifnull(compensated_at,\'-\') from stock_log where order_id=' + id)[0] || null;
    const h = rows('ship_db', 'select status, requested_at from shipment where order_id=' + id)[0] || null;
    const bal1 = +sql('payment_db', "select amount from balance where customer='" + cust + "'"), qty1 = +sql('stock_db', "select qty from stock where product='" + prod + "'");
    res[fail] = { post: r, order: o, payment: p, stock: s, shipment: h, balanceBefore: bal0, balanceAfter: bal1, qtyBefore: qty0, qtyAfter: qty1 };
  }
  // 이벤트 경로: 토픽마다 실린 주문번호
  const ev = {};
  for (const t of TOPICS) for (const m of readTopic(t)) { const id = m.split(';')[0]; (ev[id] = ev[id] || []).push(t); }
  for (const fail of Object.keys(res)) { res[fail].topics = ev[String(cases[fail][0])] || []; out('saga|' + fail + ' => ' + JSON.stringify(res[fail])); }
  ['order', 'payment', 'stock', 'ship'].forEach(n => tryRm('labv-saga-' + n));
}

// ---------------- Outbox ----------------
const OM = 'sagaprobe.outbox.OutboxApp';
function resetOutbox() {
  tryRm('labv-saga-other'); tryRm('labv-saga-app');
  sql('mysql', 'drop database if exists outbox_db; drop database if exists other_db; create database outbox_db; create database other_db;');
  sql('outbox_db', 'create table orders(id bigint auto_increment primary key, item varchar(40)); create table outbox_message(id bigint auto_increment primary key, type varchar(40), topic varchar(40), payload varchar(400), sent boolean not null)');
  sql('other_db', 'create table received(id bigint auto_increment primary key, payload varchar(400), received_at datetime(6))');
  dropTopic('orders'); topic('orders');
  try { sh('docker', ['exec', KF, '/opt/kafka/bin/kafka-consumer-groups.sh', '--bootstrap-server', KF + ':9092', '--delete', '--group', 'other-service']); } catch (e) { }
  startSvc('labv-saga-other', OM, ['other'], 'other_db', false);
  waitAssigned('labv-saga-other', 1);
}
function appArgs(mode, extra) { return ['app', '--app.mode=' + mode].concat(extra, mode === 'outbox' ? [] : ['--spring.kafka.producer.value-serializer=org.springframework.kafka.support.serializer.JacksonJsonSerializer']); }
// 죽는 실행: 포그라운드로 띄우고 끝날 때까지 기다린다. 종료 코드 99 = Crash.point의 Runtime.halt
function crashRun(mode, extra) {
  tryRm('labv-saga-app');
  const r = cp.spawnSync('docker', ['run', '--name', 'labv-saga-app', '--network', NET].concat(vols, ['eclipse-temurin:21-jre'], javaArgs(OM, appArgs(mode, extra), 'outbox_db', false)), { encoding: 'utf8', timeout: 180000 });
  const t = (r.stdout || '') + (r.stderr || ''), cpLine = (t.match(/CRASHPOINT[^\n]*/) || [''])[0].trim();
  tryRm('labv-saga-app');
  return { exit: r.status, crashpoint: cpLine, placed: /PLACED/.test(t), err: r.status === 99 ? '' : t.slice(-2000) };
}
// 다시 띄우는 실행: 떠 있는 동안 릴레이가 몇 번 돌 시간(6초)을 준 뒤 정상 종료
function restartRun(mode, extra) {
  startSvc('labv-saga-app', OM, appArgs(mode, extra || []), 'outbox_db', false);
  waitStarted('labv-saga-app'); sleep(6000);
  sh('docker', ['stop', '-t', '20', 'labv-saga-app']); tryRm('labv-saga-app');
}
function state() {
  sleep(3000);   // 다른 서비스가 받을 시간
  return {
    orders: rows('outbox_db', 'select id, item from orders'),
    outbox: rows('outbox_db', 'select id, type, sent from outbox_message'),
    kafka: readTopic('orders'),
    received: rows('other_db', 'select payload from received').map(x => x[0]),
  };
}
function outbox() {
  const point = { after: 'after-commit', before: 'before-commit', outbox: 'outbox-after-commit' };
  for (const mode of ['after', 'before', 'outbox']) {
    resetOutbox();
    const crash = crashRun(mode, ['--app.place=item-' + mode, '--app.crash=' + point[mode]]);
    const s1 = state();
    restartRun(mode);
    const s2 = state();
    out('outbox|' + mode + ' => ' + JSON.stringify({ crash, afterCrash: s1, afterRestart: s2 }));
  }
  // 단계의 설명 "발행 직후, 표시하기 전에 릴레이가 죽으면 같은 메시지를 한 번 더 보낸다"
  resetOutbox();
  const c1 = crashRun('outbox', ['--app.place=item-dup', '--app.crash=outbox-after-commit']);
  const c2 = crashRun('outbox', ['--app.crash=relay-after-send']);
  const s1 = state();
  restartRun('outbox');
  const s2 = state();
  out('fact|relayCrash => ' + JSON.stringify({ crash1: c1, crash2: c2, afterRelayCrash: s1, afterRestart: s2 }));
  // KafkaTemplate.send가 비동기라는 것: 발행 후 커밋 전에, flush로 기다리지 않고 바로 죽으면
  const nowait = [];
  for (let i = 0; i < 3; i++) {
    resetOutbox();
    const c = crashRun('before', ['--app.place=item-nowait', '--app.crash=before-commit-nowait']);
    const s = state();
    nowait.push({ crash: c, orders: s.orders.length, kafka: s.kafka.length, received: s.received.length });
  }
  out('fact|beforeNoWait => ' + JSON.stringify(nowait));
  tryRm('labv-saga-other');
}

(async () => {
  const keep = process.argv.includes('--keep');   // 개발 중: 이미 떠 있는 MySQL·Kafka를 그대로 쓴다
  if (!keep) infra();
  try {
    waitInfra();
    const ver = {
      mysql: sql('mysql', 'select version()'),
      kafka: (sh('docker', ['exec', KF, '/opt/kafka/bin/kafka-topics.sh', '--version']).trim().split(/\s/)[0]),
    };
    const jv = cp.spawnSync('docker', ['run', '--rm', 'eclipse-temurin:21-jre', 'java', '-version'], { encoding: 'utf8' }).stderr.split('\n')[0].trim();
    const jars = fs.readdirSync(LIB + '/libs-saga').concat(fs.readdirSync(LIB + '/libs').filter(f => /^(spring-boot-4|spring-core|hibernate-core|kafka-clients|mysql-connector)/.test(f))).sort().join(',');
    out('# MySQL ' + ver.mysql + ' | Kafka ' + ver.kafka + ' (apache/kafka:4.1.1) | ' + jv + ' | ' + jars);
    if (!process.argv.includes('--outbox-only')) await saga();
    if (!process.argv.includes('--saga-only')) outbox();
  } finally {
    if (!keep) { ['order', 'payment', 'stock', 'ship', 'app', 'other'].forEach(n => tryRm('labv-saga-' + n)); tryRm(MY); tryRm(KF); try { sh('docker', ['network', 'rm', NET]); } catch (e) { } }
    const f = process.argv.includes('--out') ? process.argv[process.argv.indexOf('--out') + 1] : path.join(__dirname, 'saga_probe.out.txt');
    fs.writeFileSync(f, lines.join('\n') + '\n');
  }
})().catch(e => { console.error(e); process.exit(1); });
