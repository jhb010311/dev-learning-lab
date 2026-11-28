// "TCP와 UDP" 대조에서 리눅스 컨테이너 안에서 도는 한쪽 프로그램(화면의 code(c)와 같은 구조). 결과는 JSON 한 줄.
// 사용: node udp_side.js recv tcp|udp 포트       받는 프로그램
//       node udp_side.js send tcp|udp 주소 포트  보내는 프로그램
const net = require('net'), dgram = require('dgram');
const [role, proto] = process.argv.slice(2, 4);
const sleep = ms => new Promise(r => setTimeout(r, ms));

if (role === 'recv' && proto === 'tcp') {
  // 받는 프로그램: 세 번이 다 도착한 뒤에 읽기 시작한다(연결된 뒤 0.5초 동안 읽지 않음)
  const port = +process.argv[4], got = [];
  const server = net.createServer({ pauseOnConnect: true }, conn => {
    conn.on('data', d => got.push(d.toString()));
    conn.on('error', () => {});
    conn.on('close', () => { console.log(JSON.stringify({ got })); process.exit(0); });
    setTimeout(() => conn.resume(), 500);
  }).listen(port, '0.0.0.0', () => console.log('LISTEN'));
  setTimeout(() => { console.log(JSON.stringify({ got, timeout: true })); process.exit(0); }, 8000);
}
if (role === 'recv' && proto === 'udp') {
  // 받는 프로그램: 포트를 연 뒤 0.4초 멈춰 있다가 읽는다. 그동안 온 것은 운영체제가 맡아 둔다
  const port = +process.argv[4], got = [];
  const receiver = dgram.createSocket('udp4');
  let first = null;
  receiver.on('message', m => { got.push(m.toString()); if (!first) first = setTimeout(() => { console.log(JSON.stringify({ got })); process.exit(0); }, 1000); });
  receiver.bind(port, '0.0.0.0', () => { console.log('LISTEN'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400); });
  setTimeout(() => { console.log(JSON.stringify({ got })); process.exit(0); }, 8000);   // 아무것도 오지 않으면 8초 뒤에 끝낸다
}
if (role === 'send' && proto === 'tcp') {
  const [host, port] = [process.argv[4], +process.argv[5]], res = { conn: 'pending', sent: 0, err: 'none' };
  const socket = net.connect(port, host);   // 먼저 연결을 맺는다
  socket.setNoDelay(true);
  socket.on('connect', async () => {      // 연결된 뒤에야 보낸다
    res.conn = 'connected';
    for (const p of ['AB', 'CD', 'EF']) { socket.write(p, e => { if (!e) res.sent++; }); await sleep(50); }
    await sleep(900); socket.end(); await sleep(200); console.log(JSON.stringify(res)); process.exit(0);
  });
  socket.on('error', e => { res.err = e.code; if (res.conn === 'pending') { res.conn = 'failed'; console.log(JSON.stringify(res)); process.exit(0); } });
}
if (role === 'send' && proto === 'udp') {
  const [host, port] = [process.argv[4], +process.argv[5]], res = { conn: 'none', sent: 0, err: 'none', cb: [] };
  const socket = dgram.createSocket('udp4');   // 연결하는 코드가 없다
  socket.on('error', e => { res.err = e.code; });
  const done = err => { res.cb.push(err ? err.code : null); if (!err) res.sent++; };   // null이면 오류 없이 보냈다는 뜻
  (async () => {
    socket.send('AB', port, host, done); await sleep(50);
    socket.send('CD', port, host, done); await sleep(50);
    socket.send('EF', port, host, done);
    await sleep(600); console.log(JSON.stringify(res)); socket.close();
  })();
}
