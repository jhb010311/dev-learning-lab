// "로드밸런서와 스케일 아웃" 실습(scale)의 사용자 역할. scale_run.js가 node:22-alpine 컨테이너(labv-scale-client, Docker 네트워크 labv-scale-net 안)에서 띄운다.
// 9000번 포트(127.0.0.1:20112로 연 것)로 받는 명령
//   /run?rps=1000&secs=3 : 다음 정각 1초부터 secs초 동안 초당 rps건을 고르게 나눠 로드밸런서(http://172.30.124.2/)로 보내고, 응답을 모두 받은 뒤 결과를 센다
//   /srv?ip=...&path=... : 서버 하나에 직접 요청(설정과 수 읽기)
const http = require('http');
const LB = '172.30.124.2', keep = new http.Agent({ keepAlive: true, maxSockets: 1024 });
function get(host, port, p, method, agent, timeout) {
  return new Promise(res => {
    const r = http.request({ host, port, path: p, method: method || 'GET', agent: agent || false }, m => { let b = ''; m.setEncoding('utf8'); m.on('data', d => b += d); m.on('end', () => res({ status: m.statusCode, rej: m.headers['x-reject'] || '', body: b })); m.on('error', e => res({ status: 0, err: e.code })); });
    r.on('error', e => res({ status: 0, err: e.code || e.message })); r.setTimeout(timeout || 2000, () => r.destroy(new Error('timeout'))); r.end();
  });
}
async function run(rps, secs) {
  const start = Math.ceil((Date.now() + 200) / 1000) * 1000, total = rps * secs, pend = [];
  while (Date.now() < start) await new Promise(r => setTimeout(r, 1));
  let sent = 0;
  await new Promise(done => {
    const tick = () => {
      const want = Math.min(total, Math.floor((Date.now() - start) * rps / 1000) + 1);
      while (sent < want) { pend.push(get(LB, 80, '/', 'GET', keep, 2000)); sent++; }
      if (sent >= total) return done();
      setTimeout(tick, 1);
    };
    tick();
  });
  const sendMs = Date.now() - start, rs = await Promise.all(pend), c = { sent, sendMs, ok: 0, app: 0, db: 0, s502: 0, other: 0, err: 0 };
  rs.forEach(r => { if (r.status === 200) c.ok++; else if (r.status === 503 && r.rej === 'app') c.app++; else if (r.status === 503 && r.rej === 'db') c.db++; else if (r.status === 502) c.s502++; else if (r.status === 0) c.err++; else c.other++; });
  return c;
}
http.createServer(async (q, s) => {
  const u = new URL(q.url, 'http://x'), a = k => u.searchParams.get(k), send = o => { s.setHeader('Content-Type', 'application/json'); s.end(JSON.stringify(o)); };
  if (u.pathname === '/run') return send(await run(+a('rps'), +a('secs')));
  if (u.pathname === '/srv') return send(await get(a('ip'), 8080, a('path'), a('method') || 'GET', false, 5000));
  s.statusCode = 404; s.end();
}).listen(9000, () => console.log('AGENT READY'));
