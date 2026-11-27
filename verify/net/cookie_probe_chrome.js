// "쿠키" 실습의 모든 설정 조합을 이 컴퓨터의 Chrome(창 없이, --headless=new)과 시험 서버로 실행한다.
//  - 서버: Node http, 127.0.0.1:19440. Chrome에는 --host-resolver-rules로 shop.example과 other.example을 127.0.0.1로 보내게 해서
//          주소창의 호스트가 실제로 shop.example, other.example이 되게 한다. POST /login의 응답에 붙이는 Set-Cookie 값은
//          스프링의 ResponseCookie가 만든 글(verify/spring/cookie_header_probe.out.txt)을 그대로 쓰고, Expires의 시각만 응답하는 순간 기준으로 다시 적는다.
//          sid=abc123 쿠키가 온 요청에는 200, 없는 요청에는 401로 답하고, 받은 Cookie 헤더를 기록한다.
//  - 브라우저: 조합마다 새 사용자 데이터 폴더로 Chrome을 띄우고 DevTools 프로토콜(--remote-debugging-port)로 조종한다.
//          /start 페이지에서 fetch로 POST /login → (직후 | 10초 뒤 | 10초 뒤 브라우저를 끝냈다가 같은 폴더로 다시 켬)
//          → /orders로 이동 → /shop/cart로 이동해 document.cookie를 읽음 → http://other.example/ 로 이동.
//          브라우저는 Browser.close 명령으로 정상 종료한다(강제 종료가 아님).
//  - 시작 설정: 기본은 새 프로필 그대로("새 탭 페이지 열기"). 참고로 수명을 지정하지 않은 쿠키 + 다시 켜기 조합은
//          지난 세션을 복원하며 켜는 경우(다시 켤 때 --restore-last-session. 설정의 "중단한 위치에서 계속하기"와 같은 시작 방식)로도 한 번 더 실행해 restore| 줄로 적는다.
// 사용: node verify/net/cookie_probe_chrome.js     결과는 verify/net/cookie_probe_chrome.out.txt
// 한 줄의 모양: give|path|http|life|later => setCookie=내려 준 헤더|orders=상태,받은 Cookie|cart=상태,받은 Cookie|other=받은 Cookie|js=document.cookie|sinceLogin=로그인 뒤 /shop/cart 요청까지 ms
const http = require('http'), fs = require('fs'), path = require('path'), cp = require('child_process');
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe', PORT = 19440, DBG = 19441, SLOTS = 4;
const OUT = path.join(__dirname, '..', 'out', 'cookie'), sleep = ms => new Promise(r => setTimeout(r, ms));
const spring = {};
fs.readFileSync(path.join(__dirname, '..', 'spring', 'cookie_header_probe.out.txt'), 'utf8').split(/\r?\n/).filter(l => l.includes(' => ')).forEach(l => { const [k, v] = l.split(' => '); spring[k] = v; });

const log = {};   // 조합 이름 → 서버가 받은 요청 기록
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), k = u.searchParams.get('k'), host = (req.headers.host || '').split(':')[0], cookie = req.headers.cookie || '';
  const rec = log[k] || (log[k] = { reqs: [] });
  if (u.pathname === '/favicon.ico') { res.writeHead(404); return res.end(); }
  if (u.pathname === '/start') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end('<title>start</title>'); }
  if (u.pathname === '/login' && req.method === 'POST') {
    const h = {}; let set = '';
    if (u.searchParams.get('set')) { set = spring[u.searchParams.get('set')].replace(/Max-Age=(\d+); Expires=[^;]+/, (m, s) => 'Max-Age=' + s + '; Expires=' + new Date(Date.now() + s * 1000).toUTCString()); h['Set-Cookie'] = set; }
    rec.setCookie = set; rec.loginAt = Date.now();
    req.resume(); res.writeHead(200, h); return res.end();
  }
  const ok = /(^|;\s*)sid=abc123(;|$)/.test(cookie), status = host === 'other.example' ? 200 : ok ? 200 : 401;
  rec.reqs.push({ host, path: u.pathname, cookie, status, at: Date.now() });
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' }); res.end('<title>' + u.pathname + '</title>');
});

// DevTools 프로토콜로 Chrome 하나를 조종한다
async function launch(dir, port, extra) {
  const proc = cp.spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=' + port, '--user-data-dir=' + dir,
    '--host-resolver-rules=MAP shop.example 127.0.0.1, MAP other.example 127.0.0.1'].concat(extra || [], ['about:blank']), { stdio: 'ignore' });
  const exited = new Promise(r => proc.on('exit', code => { if (process.env.LAB_DEBUG) console.error('chrome 종료 ' + port + ' code=' + code + ' t=' + (Date.now() % 100000)); r(); }));
  let info;
  for (let i = 0; i < 100 && !info; i++) { try { info = await (await fetch('http://127.0.0.1:' + port + '/json/version')).json(); } catch (e) { await sleep(100); } }
  if (!info) throw new Error('Chrome이 뜨지 않음');
  const ws = new WebSocket(info.webSocketDebuggerUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0; const wait = {}, events = [];
  ws.onmessage = m => { const o = JSON.parse(m.data); if (o.id && wait[o.id]) { wait[o.id](o); delete wait[o.id]; } else if (o.method) events.forEach(f => f(o)); };
  const send = (method, params, sessionId) => new Promise((r, j) => { const n = ++id, timer = setTimeout(() => j(new Error('응답 없음(20초): ' + method + ' ' + JSON.stringify(params || {}))), 20000); wait[n] = o => { clearTimeout(timer); o.error ? j(new Error(method + ': ' + o.error.message)) : r(o.result); }; ws.send(JSON.stringify({ id: n, method, params: params || {}, sessionId })); });
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Page.enable', {}, sessionId);
  const go = async url => { const loaded = new Promise((r, j) => { const timer = setTimeout(() => j(new Error('페이지가 20초 안에 열리지 않음: ' + url)), 20000), f = o => { if (o.method === 'Page.loadEventFired' && o.sessionId === sessionId) { clearTimeout(timer); events.splice(events.indexOf(f), 1); r(); } }; events.push(f); }); await send('Page.navigate', { url }, sessionId); await loaded; };
  const evaluate = async expr => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, sessionId); if (r.exceptionDetails) throw new Error('스크립트 오류: ' + JSON.stringify(r.exceptionDetails).slice(0, 200)); return r.result.value; };
  const close = async () => { try { await send('Browser.close'); } catch (e) {} await Promise.race([exited, sleep(15000).then(() => { throw new Error('Chrome이 15초 안에 끝나지 않음'); })]); };
  return { go, evaluate, close, version: info.Browser };
}

let chromeVersion = ''; const used = [];
// 이 Probe가 띄운 Chrome(디버깅 포트 1944x)만 끝낸다
function killMine() { try { cp.execFileSync('powershell', ['-NoProfile', '-Command', "Get-CimInstance Win32_Process -Filter \"Name='chrome.exe'\" | Where-Object { $_.CommandLine -like '*remote-debugging-port=1944*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"], { stdio: 'ignore' }); } catch (e) {} }
async function combo(c, slot, restore) {
  const key = (restore ? 'restore|' : '') + [c.give, c.path, c.http, c.life, c.later].join('|'), k = key.replace(/[^a-z0-9]/gi, '_'), dir = path.join(OUT, 'chrome-' + k);
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(path.join(dir, 'Default'), { recursive: true });
  const shop = 'http://shop.example:' + PORT, other = 'http://other.example:' + PORT;
  let b = await launch(dir, DBG + slot); chromeVersion = b.version;
  await b.go(shop + '/start?k=' + k);
  await b.evaluate('fetch("/login?k=' + k + (c.give ? '&set=' + encodeURIComponent([c.path, c.life, c.http].join('|')) : '') + '", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: "kim", password: "pw" }) }).then(r => r.status)');
  if (c.later !== 'now') await sleep(10000);
  if (c.later === 'restart') {
    await b.close(); await sleep(500);
    b = await launch(dir, DBG + slot, restore ? ['--restore-last-session'] : []);
  }
  const st = 'performance.getEntriesByType("navigation")[0].responseStatus';
  await b.go(shop + '/orders?k=' + k); const s1 = await b.evaluate(st);
  await b.go(shop + '/shop/cart?k=' + k); const s2 = await b.evaluate(st), js = await b.evaluate('document.cookie');
  await b.go(other + '/?k=' + k);
  await b.close();
  const rec = log[k], find = (h, p) => rec.reqs.filter(r => r.host === h && r.path === p)[0];
  const o = find('shop.example', '/orders'), s = find('shop.example', '/shop/cart'), x = find('other.example', '/');
  if (o.status !== s1 || s.status !== s2) throw new Error('브라우저가 본 상태와 서버가 보낸 상태가 다름: ' + key);
  used.push(dir);
  return key + ' => setCookie=' + rec.setCookie + '|orders=' + s1 + ',' + o.cookie + '|cart=' + s2 + ',' + s.cookie + '|other=' + x.cookie + '|js=' + js + '|sinceLogin=' + (s.at - rec.loginAt) + (restore ? '|다시 켤 때 --restore-last-session' : '');
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  killMine();   // 앞선 실행이 남긴 시험용 Chrome이 같은 디버깅 포트를 쥐고 있으면 엉뚱한 Chrome을 조종하게 된다
  await new Promise(r => server.listen(PORT, '127.0.0.1', r));
  const jobs = [[{ give: false, path: '/', http: true, life: 'session', later: 'now' }, false]];
  for (const p of ['/', '/shop']) for (const h of [false, true]) for (const life of ['session', 'hour', 'short']) for (const later of ['now', 'wait', 'restart']) jobs.push([{ give: true, path: p, http: h, life, later }, false]);
  for (const p of ['/', '/shop']) for (const h of [false, true]) jobs.push([{ give: true, path: p, http: h, life: 'session', later: 'restart' }, true]);
  const only = process.argv[2];   // 인자를 주면 이름에 그 글자가 든 조합만 실행한다(점검용. 이때는 결과 파일을 쓰지 않는다)
  if (only) for (let i = jobs.length - 1; i >= 0; i--) if (!((jobs[i][1] ? 'restore|' : '') + Object.values(jobs[i][0]).join('|')).includes(only)) jobs.splice(i, 1);
  const lines = []; let next = 0;
  try {
    await Promise.all(Array.from({ length: SLOTS }, async (_, slot) => { while (next < jobs.length) { const i = next++; lines[i] = await combo(jobs[i][0], slot, jobs[i][1]); console.error(lines[i].slice(0, 150)); } }));
  } finally { await new Promise(r => { server.close(r); server.closeAllConnections(); }); await sleep(3000); used.forEach(d => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) {} }); }   // 프로필 폴더는 Chrome이 완전히 끝난 뒤에야 지워진다
  const out = ['# ' + chromeVersion + ' (--headless=new, 조합마다 새 사용자 데이터 폴더, Browser.close로 정상 종료 뒤 같은 폴더로 다시 켬) · node ' + process.version + ' · Set-Cookie 값은 ' + fs.readFileSync(path.join(__dirname, '..', 'spring', 'cookie_header_probe.out.txt'), 'utf8').split(/\r?\n/)[0].slice(2)].concat(lines);
  if (!only) fs.writeFileSync(path.join(__dirname, 'cookie_probe_chrome.out.txt'), out.join('\n') + '\n');
  console.log(out.join('\n'));
})().catch(e => { console.error(e); process.exit(1); });
