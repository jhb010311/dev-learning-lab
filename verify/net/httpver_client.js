// "HTTP/1.1, 2, 3" 실습의 브라우저 쪽. verify/net/httpver_probe.js가 Playwright 이미지의 컨테이너 안에서 실행한다(이 컴퓨터에서 직접 실행하지 않는다).
// 조합마다 크로미움을 새로 띄워(창 없이) DevTools 프로토콜로 조종한다.
//   ① 준비: 서버의 빈 페이지(/index.html)를 연다. 이때 연결이 처음 맺어진다(연결에 든 시간은 PerformanceNavigationTiming으로 읽는다).
//      이어서 그 페이지에서 파일 60개를 한꺼번에 fetch해 연결들을 데운다.
//   ② 유실 조합이면 이 컨테이너의 iptables에 "서버에서 오는 1000바이트 이상 패킷 가운데 첫 번째 하나를 버린다"는 규칙을 넣는다.
//   ③ 측정: 파일 n개를 한꺼번에 fetch하고 파일마다 끝난 시각과, 요청을 보내기 전에 기다린 시간(requestStart - startTime: 빈 연결을 기다린 시간)을 잰다. 어느 프로토콜로 받았는지는 PerformanceResourceTiming의 nextHopProtocol로 읽는다.
// 결과는 표준 출력에 "RES {JSON}" 한 줄씩 쓴다.
const cp = require('child_process'), fs = require('fs');
const RTT = +process.env.RTT, SPKI = process.env.SPKI, REPS = +process.env.REPS || 3, SERVER = process.env.SERVER;
const CHROME = '/ms-playwright/' + fs.readdirSync('/ms-playwright').filter(d => /^chromium-\d+$/.test(d))[0] + '/chrome-linux64/chrome';
const PORT = { '1.1': 8441, '2': 8442, '3': 8443 }, sleep = ms => new Promise(r => setTimeout(r, ms));
const sh = cmd => cp.execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

async function launch(ver, id) {
  const proc = cp.spawn(CHROME, ['--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run', '--user-data-dir=/tmp/prof-' + id, '--remote-debugging-port=9222',
    '--host-resolver-rules=MAP shop.example ' + SERVER, '--ignore-certificate-errors-spki-list=' + SPKI,
    ver === '3' ? '--origin-to-force-quic-on=shop.example:8443' : '--disable-quic', 'about:blank'], { stdio: 'ignore' });
  const exited = new Promise(r => proc.on('exit', r));
  let info;
  for (let i = 0; i < 150 && !info; i++) { try { info = await (await fetch('http://127.0.0.1:9222/json/version')).json(); } catch (e) { await sleep(100); } }
  if (!info) throw new Error('크로미움이 뜨지 않음');
  const ws = new WebSocket(info.webSocketDebuggerUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let n = 0; const wait = {};
  ws.onmessage = m => { const o = JSON.parse(m.data); if (o.id && wait[o.id]) { wait[o.id](o); delete wait[o.id]; } };
  const send = (method, params, sessionId) => new Promise((r, j) => { const i = ++n, t = setTimeout(() => j(new Error('응답 없음: ' + method)), 60000); wait[i] = o => { clearTimeout(t); o.error ? j(new Error(method + ': ' + o.error.message)) : r(o.result); }; ws.send(JSON.stringify({ id: i, method, params: params || {}, sessionId })); });
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const evaluate = async expr => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, sessionId); if (r.exceptionDetails) throw new Error('스크립트 오류: ' + JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
  const close = async () => { try { await send('Browser.close'); } catch (e) {} await Promise.race([exited, sleep(10000)]); try { proc.kill('SIGKILL'); } catch (e) {} };
  // 주소로 이동하고 다 열릴 때까지 기다린다. 이때 서버와의 연결이 처음 맺어진다
  const go = async url => { await send('Page.navigate', { url }, sessionId); for (let i = 0; i < 300; i++) { await sleep(100); try { if (await evaluate('location.href === ' + JSON.stringify(url) + ' && document.readyState === "complete"')) return; } catch (e) {} } throw new Error('페이지가 열리지 않음: ' + url); };
  return { evaluate, go, close, version: info.Browser };
}
// 페이지 안에서 실행할 스크립트: 파일 count개를 한꺼번에 받고, 파일마다 끝난 시각(ms)과 프로토콜을 돌려준다
const batch = (port, count, tag) => '(async () => { const t0 = performance.now(); const out = await Promise.all(Array.from({ length: ' + count + ' }, (_, i) => { const u = location.origin + "/f/" + (i + 1) + ".bin?r=' + tag + '"; return fetch(u, { cache: "no-store" }).then(r => r.arrayBuffer()).then(b => ({ t: Math.round(performance.now() - t0), bytes: b.byteLength, u })); })); const pr = {}; performance.getEntriesByType("resource").forEach(e => { pr[e.name] = e; }); return JSON.stringify(out.map(o => ({ t: o.t, bytes: o.bytes, p: pr[o.u].nextHopProtocol, q: Math.round(pr[o.u].requestStart - pr[o.u].startTime) }))); })()';

async function one(ver, n, loss, rep) {
  const id = [ver, n, loss ? 1 : 0, rep].join('-'), port = PORT[ver], proto = ver === '3' ? 'udp' : 'tcp';
  const rule = '-p ' + proto + ' -s ' + SERVER + ' --sport ' + port + ' -m length --length 1000:65535 -m statistic --mode nth --every 1000000 --packet 0 -j DROP';
  const b = await launch(ver, id);
  try {
    await b.go('https://shop.example:' + port + '/index.html');
    const nav = JSON.parse(await b.evaluate('(() => { const e = performance.getEntriesByType("navigation")[0]; return JSON.stringify({ p: e.nextHopProtocol, connect: Math.round(e.connectEnd - e.connectStart), first: Math.round(e.responseStart - e.requestStart) }); })()'));
    const warm = JSON.parse(await b.evaluate(batch(port, 60, id + '-warm')));
    if (loss) sh('iptables -A INPUT ' + rule);
    const res = JSON.parse(await b.evaluate(batch(port, n, id + '-run')));
    let dropped = 0;
    if (loss) { const m = sh('iptables -L INPUT -v -n -x').split('\n').filter(l => /DROP/.test(l))[0]; dropped = m ? +m.trim().split(/\s+/)[0] : -1; sh('iptables -D INPUT ' + rule); }
    console.log('RES ' + JSON.stringify({ ver, n, loss, rep, tag: id + '-run', browser: b.version, nav, warmLast: Math.max(...warm.map(x => x.t)), protos: [...new Set(res.map(x => x.p))], bytes: [...new Set(res.map(x => x.bytes))], times: res.map(x => x.t).sort((a, c) => a - c), queued: res.map(x => x.q).sort((a, c) => a - c), dropped }));
  } finally { await b.close(); try { sh('iptables -F INPUT'); } catch (e) {} }
}
(async () => {
  // 유실 없는 조합을 모두 끝낸 뒤 유실 조합을 한다 (유실 조합이 실패해도 앞의 결과에 영향이 없게)
  for (let rep = 1; rep <= REPS; rep++) for (const loss of [false, true]) for (const ver of ['1.1', '2', '3']) for (const n of [6, 30, 60]) {
    try { await one(ver, n, loss, rep); } catch (e) { console.log('ERR ' + [ver, n, loss, rep].join('|') + ' ' + e.message.slice(0, 160)); }
  }
})();
