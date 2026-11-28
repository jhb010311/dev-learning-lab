// subnet_probe.js가 컨테이너 안에서 실행하는 프로그램 (Node.js 22, 실제 TCP 연결)
//   node subnet_side.js listen            → 0.0.0.0:443에서 받는다. 연결마다 "ACCEPT 받은주소 보낸주소:포트"를 찍고 연결을 닫는다(FIN)
//   node subnet_side.js connect <목적지>   → 51000번 포트에서 <목적지>:443으로 연결한다. 이어지면 "CONNECTED", 1.5초 안에 안 되면 "TIMEOUT"
//   서버가 닫은 뒤 클라이언트가 RST로 끝내므로 양쪽 모두 TIME_WAIT가 남지 않는다(다음 조합이 같은 주소와 포트로 다시 연결한다)
const net = require('net');
const [mode, dest] = process.argv.slice(2);
if (mode === 'listen') {
  net.createServer(s => { console.log('ACCEPT ' + s.localAddress + ' ' + s.remoteAddress + ':' + s.remotePort); s.on('error', () => {}); s.end(); })
    .listen(443, '0.0.0.0', () => console.log('LISTEN'));
} else {
  const s = net.connect({ host: dest, port: 443, localPort: 51000 });
  const t = setTimeout(() => { console.log('TIMEOUT'); s.destroy(); process.exit(0); }, 1500);
  s.on('connect', () => { clearTimeout(t); console.log('CONNECTED ' + s.localAddress + ':' + s.localPort); setTimeout(() => s.resetAndDestroy(), 1000); });
  s.on('end', () => s.resetAndDestroy());
  s.on('error', e => { clearTimeout(t); console.log('ERR ' + e.code); });
}
