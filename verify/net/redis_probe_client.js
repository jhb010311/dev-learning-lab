// "Redis의 한 줄 처리" 실습(redis)의 줄거리를 실제 Redis에 그대로 보내고 잰다. redis_run.js가 node:22-alpine 컨테이너 안에서 실행한다(Redis와 같은 Docker 네트워크).
// 인자: Redis 호스트, 포트, 조합마다 반복할 횟수. 결과는 표준 출력에 한 줄에 하나씩(JSON).
// 연결은 넷이다. svcA·svcB(서비스 A·B), admin(관리자 스크립트나 배치. 따로 떨어진 워커 스레드에서 돈다), ctl(준비와 SLOWLOG 읽기. 결과에서 뺀다).
// 줄거리: A와 B가 GET → (설정했으면 A와 B가 동시에 INCR view:1) → admin이 끼어드는 명령을 보냄 → 2ms 뒤 A가 GET product:3, B가 SET cart:9 → A가 GET product:4.
// 잰 것: 명령마다 "보낸 뒤 응답을 받기까지"(이 프로그램의 시계)와 "서버에서 실행된 시간"(Redis의 SLOWLOG, 마이크로초), 그리고 Redis가 실행한 순서(SLOWLOG의 번호).
const net = require('net'), { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const now = () => Number(process.hrtime.bigint()) / 1e6;   // 밀리초(프로세스 안의 모든 스레드가 같은 시계를 쓴다)
const enc = a => '*' + a.length + '\r\n' + a.map(x => '$' + Buffer.byteLength(String(x)) + '\r\n' + x + '\r\n').join('');

// RESP 응답 하나를 읽는다. 다 오지 않았으면 null
function parse(buf, pos) {
  const end = buf.indexOf('\r\n', pos); if (end < 0) return null;
  const type = String.fromCharCode(buf[pos]), head = buf.toString('latin1', pos + 1, end);
  if (type === '+' || type === '-') return [head, end + 2];
  if (type === ':') return [Number(head), end + 2];
  if (type === '$') { const n = +head; if (n < 0) return [null, end + 2]; if (buf.length < end + 2 + n + 2) return null; return [buf.toString('utf8', end + 2, end + 2 + n), end + 2 + n + 2]; }
  if (type === '*') { const n = +head, arr = []; let p = end + 2; for (let i = 0; i < n; i++) { const r = parse(buf, p); if (!r) return null; arr.push(r[0]); p = r[1]; } return [arr, p]; }
  throw new Error('모르는 응답 ' + type);
}
function connect(host, port, name) {
  return new Promise((res, rej) => {
    const s = net.connect(port, host); s.setNoDelay(true); let buf = Buffer.alloc(0); const wait = [];
    s.on('data', d => { buf = buf.length ? Buffer.concat([buf, d]) : d; for (;;) { if (!wait.length) break; const r = parse(buf, 0); if (!r) break; buf = buf.subarray(r[1]); const w = wait.shift(), t1 = now(); w.res({ reply: r[0], ms: t1 - w.t0, sent: w.t0 }); } });
    s.on('error', rej);
    const c = { cmd(...a) { return new Promise(r2 => { const w = { res: r2, t0: 0 }; wait.push(w); w.t0 = now(); s.write(enc(a)); }); }, close() { s.destroy(); }, socket: s };
    s.on('connect', () => c.cmd('CLIENT', 'SETNAME', name).then(() => res(c)));
  });
}

if (!isMainThread) {
  // admin: 끼어드는 명령을 보내는 연결. 큰 응답을 읽는 일이 서비스 A·B의 시간을 재는 스레드를 막지 않게 워커 스레드에 둔다
  (async () => {
    const { host, port } = workerData;
    parentPort.postMessage({ ready: true });
    parentPort.on('message', async m => {
      if (m.op === 'close') return;
      const c = await connect(host, port, 'admin'), s = c.socket;   // 끼어드는 작업마다 연결을 새로 맺는다
      if (m.op === 'scan') {   // SCAN을 커서 0이 올 때까지 되풀이한다
        let cursor = '0', calls = 0, keys = 0; const lat = [], cursors = [], t0 = now();
        parentPort.postMessage({ sent: t0 });
        do { cursors.push(cursor); const r = await c.cmd('SCAN', cursor, 'MATCH', 'user:*', 'COUNT', '1000'); cursor = r.reply[0]; keys += r.reply[1].length; calls++; lat.push(r.ms); } while (cursor !== '0');
        parentPort.postMessage({ done: true, calls, keys, lat, cursors, ms: now() - t0 });
        c.close();
        return;
      }
      // KEYS, LRANGE: 응답이 아주 크다. 줄바꿈(CRLF)의 수만 세어 끝을 안다(원소 N개짜리 배열의 응답에는 CRLF가 1 + 2N개 있다)
      s.removeAllListeners('data');
      let n = -1, crlf = 0, tail = false, bytes = 0, head = ''; const t0 = now();
      s.on('data', d => {
        bytes += d.length;
        if (n < 0) { head += d.toString('latin1', 0, Math.min(d.length, 32)); const m2 = /^\*(\d+)\r\n/.exec(head); if (!m2) throw new Error('배열 응답이 아니다: ' + head); n = +m2[1]; }
        if (tail && d[0] === 10) crlf++;
        let p = 0; for (;;) { const i = d.indexOf('\r\n', p); if (i < 0) break; crlf++; p = i + 2; }
        tail = d[d.length - 1] === 13;
        if (crlf === 1 + 2 * n) { parentPort.postMessage({ done: true, items: n, bytes, ms: now() - t0 }); c.close(); }
      });
      s.write(enc(m.cmd)); parentPort.postMessage({ sent: t0 });
    });
  })();
} else {
  (async () => {
    const [host, port, reps] = [process.argv[2], +process.argv[3], +process.argv[4]];
    const A = await connect(host, port, 'svcA'), B = await connect(host, port, 'svcB'), ctl = await connect(host, port, 'ctl');
    const worker = new Worker(__filename, { workerData: { host, port } });
    const next = () => new Promise(r => worker.once('message', r));
    await next();
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const info = (await ctl.cmd('INFO', 'server')).reply;
    console.log('# redis ' + /redis_version:(\S+)/.exec(info)[1] + ' | node ' + process.version + ' | 키 ' + (await ctl.cmd('DBSIZE')).reply + '개(user:* 100만 개 포함), 리스트 events 원소 ' + (await ctl.cmd('LLEN', 'events')).reply + '개 | io-threads ' + (await ctl.cmd('CONFIG', 'GET', 'io-threads')).reply[1]);
    await ctl.cmd('CONFIG', 'SET', 'slowlog-log-slower-than', '0');   // 모든 명령의 실행 시간을 기록하게 한다
    await ctl.cmd('CONFIG', 'SET', 'slowlog-max-len', '8000');
    const SLOW = { keys: ['KEYS', 'user:*'], big: ['LRANGE', 'events', '0', '-1'] };
    for (let run = 1; run <= reps; run++) for (const slow of ['none', 'keys', 'scan', 'big']) for (const incr of [false, true]) {
      await ctl.cmd('SET', 'view:1', '10'); await ctl.cmd('DEL', 'cart:9'); await sleep(50); await ctl.cmd('SLOWLOG', 'RESET');
      const sent = [], T0 = now();
      const rec = (who, cmd) => r => { sent.push({ who, cmd, ms: r.ms, at: r.sent - T0, reply: r.reply }); return r; };
      await Promise.all([A.cmd('GET', 'product:1').then(rec('svcA', 'GET product:1')), B.cmd('GET', 'product:2').then(rec('svcB', 'GET product:2'))]);
      if (incr) await Promise.all([A.cmd('INCR', 'view:1').then(rec('svcA', 'INCR view:1')), B.cmd('INCR', 'view:1').then(rec('svcB', 'INCR view:1'))]);
      let adminDone = null, adminAt = null;
      if (slow !== 'none') {
        const got = new Promise(res => { const h = m => { if (m.sent !== undefined) adminAt = m.sent - T0; if (m.done) { worker.off('message', h); res(m); } }; worker.on('message', h); });
        const first = next();
        worker.postMessage(slow === 'scan' ? { op: 'scan' } : { op: 'cmd', cmd: SLOW[slow] });
        await first; adminDone = got;
        await sleep(slow === 'scan' ? 20 : 2);   // 끼어드는 명령이 서버에 닿아 실행을 시작할 시간(SCAN은 여러 번 오가는 것이 보이게 20ms)
      }
      await Promise.all([A.cmd('GET', 'product:3').then(rec('svcA', 'GET product:3')), B.cmd('SET', 'cart:9', 'v').then(rec('svcB', 'SET cart:9 v'))]);
      if (slow === 'scan') await sleep(20);
      await A.cmd('GET', 'product:4').then(rec('svcA', 'GET product:4'));
      const admin = adminDone ? await adminDone : null;
      const view = (await ctl.cmd('GET', 'view:1')).reply;
      // Redis가 실행한 순서와 서버에서 실행된 시간: SLOWLOG GET은 새것부터 준다. [번호, 시각, 실행 시간(마이크로초), [명령과 인자], 주소, 연결 이름]
      const raw = (await ctl.cmd('SLOWLOG', 'GET', '8000')).reply;
      // SLOWLOG에 SCAN이 하나 빠질 때가 있다(이 환경에서 열 번에 한두 번. 번호는 건너뛰지 않는다). 빠졌으면 표준 오류에 적는다. cmp_redis.js는 화면에 넣는 실행에서만 SCAN 기록이 모두 있는지 본다
      if (admin && admin.cursors) { const seen = new Set(raw.filter(e => e[3][0] === 'SCAN').map(e => e[3][1])), miss = admin.cursors.filter(x => !seen.has(x)); if (miss.length) console.error('회차 ' + run + ' ' + slow + '|' + incr + ': SLOWLOG에 없는 SCAN ' + miss.length + '번 (보낸 순서로 ' + miss.map(x => admin.cursors.indexOf(x) + 1).join(', ') + '번째)'); delete admin.cursors; }
      const log = raw.filter(e => e[5] !== 'ctl' && e[3][0] !== 'CLIENT').sort((a, b) => a[0] - b[0]).map(e => ({ who: e[5], cmd: e[3].join(' '), us: e[2] }));
      const lat = admin && admin.lat; if (lat) { admin.maxMs = Math.max(...lat); delete admin.lat; }
      console.log(JSON.stringify({ run, slow, incr, view, adminAt, admin, sent, log: compact(log, lat) }));
    }
    // 두 연결이 같은 키에 INCR을 20,000번씩 한꺼번에 보낸다
    await ctl.cmd('SET', 'counter', '0');
    const N = 20000; await Promise.all([A, B].map(c => { const ps = []; for (let i = 0; i < N; i++) ps.push(c.cmd('INCR', 'counter')); return Promise.all(ps); }));
    console.log('# incr: 두 연결이 각각 ' + N + '번씩 INCR counter, 최종 값 ' + (await ctl.cmd('GET', 'counter')).reply);
    worker.postMessage({ op: 'close' }); A.close(); B.close(); ctl.close(); await worker.terminate();
  })().catch(e => { console.error(e); process.exit(1); });
}
// SCAN이 연달아 실행된 구간은 한 줄로 줄인다: 횟수와 그 가운데 가장 긴 실행 시간
// lat: SCAN을 보낸 쪽이 잰 "보낸 뒤 응답까지"(보낸 순서 = 실행된 순서)
function compact(log, lat) {
  const out = []; let k = 0;
  for (const e of log) {
    if (!/^SCAN /.test(e.cmd)) { out.push(e); continue; }
    let last = out[out.length - 1];
    if (!last || !last.scan) { last = { who: e.who, scan: true, first: e.cmd, n: 0, maxUs: 0, sumUs: 0, sumMs: 0 }; out.push(last); }
    last.n++; last.maxUs = Math.max(last.maxUs, e.us); last.sumUs += e.us; last.sumMs += lat[k++];
  }
  return out;
}
