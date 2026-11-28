// layers_probe.js가 컨테이너 안에서 실행하는 양쪽 프로그램 (Node.js 22, 실제 TCP 연결)
//   node layers_side.js server            → 192.168.0.20:80에서 받는다. HTTP 요청 하나를 다 받으면 "GOT 바이트수 sha256"을 찍고 204로 답한다
//   node layers_side.js client <크기>     → 192.168.0.10:51000에서 192.168.0.20:80으로, 정확히 <크기>바이트인 HTTP 요청을 write 한 번으로 보낸다
const net = require('net'), crypto = require('crypto');
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
// 전체가 정확히 size바이트인 HTTP 요청. 본문은 되풀이되지 않는 글자로 채워, 조각의 순서가 바뀌면 드러나게 한다
function httpMessage(size) {
  for (let n = 0; n <= size; n++) {
    const head = 'POST /reviews HTTP/1.1\r\nHost: shop.example\r\nContent-Type: text/plain\r\nContent-Length: ' + n + '\r\n\r\n';
    if (Buffer.byteLength(head) + n !== size) continue;
    let body = ''; for (let i = 0; body.length < n; i++) body += i + ',';
    return Buffer.from(head + body.slice(0, n), 'latin1');
  }
  throw new Error('크기를 맞출 수 없음: ' + size);
}
module.exports = { httpMessage, sha };
const [mode, arg] = require.main === module ? process.argv.slice(2) : [];
if (mode === 'server') {
  net.createServer(s => {
    let buf = Buffer.alloc(0);
    s.on('data', d => {
      buf = Buffer.concat([buf, d]);
      const end = buf.indexOf('\r\n\r\n'); if (end < 0) return;
      const len = +(/Content-Length: (\d+)/.exec(buf.subarray(0, end).toString('latin1')) || [])[1];
      if (buf.length < end + 4 + len) return;
      console.log('GOT ' + buf.length + ' ' + sha(buf));
      s.end('HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n');
    });
    s.on('error', () => {});
  }).listen(80, '0.0.0.0', () => console.log('LISTEN'));
} else if (mode === 'client') {
  const msg = httpMessage(+arg);
  const s = net.connect({ host: '192.168.0.20', port: 80, localAddress: '192.168.0.10', localPort: 51000 }, () => s.write(msg));
  s.on('data', d => { if (/204/.test(d.toString())) { console.log('SENT ' + msg.length + ' ' + sha(msg)); s.resetAndDestroy(); } });
  s.on('error', e => { console.log('ERR ' + e.message); process.exit(1); });
}
