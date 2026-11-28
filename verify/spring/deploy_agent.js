// "배포 전략" 실습(deploy)의 사용자 역할. deploy_run.js가 node:22-alpine 컨테이너(labv-deploy-client, Docker 네트워크 labv-deploy-net 안)에서 띄운다.
// 요청은 모두 같은 네트워크 안의 로드밸런서(nginx, http://172.30.122.2)로 보낸다. deploy_run.js는 9000번 포트(127.0.0.1:20111로 연 것)로 아래 명령만 준다.
//   /bg/start?ms=25 : 25ms마다 GET /api를 보내는 사용자 요청을 시작한다(응답 코드, 응답한 버전, 받지 못하면 오류)
//   /bg/stop        : 멈추고 그동안의 기록을 돌려준다
//   /slow?srv=s1&n=2&ms=3000 : 서버 s1이 처리하고 있을 요청 n건(POST /api/slow, ms 동안 처리)을 로드밸런서의 /direct/s1/로 보낸다. 보내고 바로 돌아온다
//   /slow/results   : 지금까지 보낸 그 요청들의 결과(아직 끝나지 않은 것은 pending)
//   /measure?n=100  : 사용자 요청을 잠시 멈추고 GET /api를 n번 차례로 보내 응답 코드별 수와 버전별 수를 돌려준다(라운드 로빈의 차례가 다른 요청과 섞이지 않게)
//   /ready?srv=s1   : 서버 s1의 /actuator/health/readiness 응답
const http = require('http');
const LB = '172.30.122.2';
function req(method, p, timeout) {
  return new Promise(res => {
    const t0 = Date.now();
    const r = http.request({ host: LB, port: 80, method, path: p, agent: false }, m => {
      let b = ''; m.setEncoding('utf8'); m.on('data', d => b += d); m.on('end', () => res({ status: m.statusCode, ver: m.headers['x-lab-version'] || '', body: b.trim(), ms: Date.now() - t0 }));
      m.on('error', e => res({ status: 0, err: e.code || e.message, ms: Date.now() - t0 }));
    });
    r.on('error', e => res({ status: 0, err: e.code || e.message, ms: Date.now() - t0 }));
    r.setTimeout(timeout || 5000, () => r.destroy(new Error('timeout')));
    r.end();
  });
}
let bg = null, bgRec = [], slow = [], T0 = Date.now(), paused = false;
const now = () => Date.now() - T0;
http.createServer(async (q, s) => {
  const u = new URL(q.url, 'http://x'), a = k => u.searchParams.get(k), send = o => { s.setHeader('Content-Type', 'application/json'); s.end(JSON.stringify(o)); };
  if (u.pathname === '/bg/start') { bgRec = []; T0 = Date.now(); const ms = +(a('ms') || 25); bg = setInterval(async () => { if (paused) return; const t = now(), r = await req('GET', '/api', 3000); bgRec.push({ t, status: r.status, ver: r.ver, err: r.err }); }, ms); return send({ ok: true }); }
  if (u.pathname === '/bg/stop') { clearInterval(bg); bg = null; await new Promise(r => setTimeout(r, 3500)); return send(bgRec); }
  if (u.pathname === '/slow') { const srv = a('srv'), n = +a('n'), ms = +a('ms'); for (let i = 0; i < n; i++) { const o = { srv, t: now(), pending: true }; slow.push(o); req('POST', '/direct/' + srv + '/api/slow?ms=' + ms, 60000).then(r => Object.assign(o, r, { pending: false, end: now() })); } return send({ ok: true }); }
  if (u.pathname === '/slow/results') { const r = slow; if (a('reset')) slow = []; return send(r); }
  if (u.pathname === '/measure') { paused = true; await new Promise(r => setTimeout(r, 200)); const n = +a('n'), st = {}, ver = {}; for (let i = 0; i < n; i++) { const r = await req('GET', '/api', 3000); st[r.status] = (st[r.status] || 0) + 1; ver[r.ver || '-'] = (ver[r.ver || '-'] || 0) + 1; } paused = false; return send({ status: st, ver }); }
  if (u.pathname === '/ready') { const r = await req('GET', '/direct/' + a('srv') + '/actuator/health/readiness', 2000); return send(r); }
  s.statusCode = 404; s.end();
}).listen(9000, () => console.log('AGENT READY'));
