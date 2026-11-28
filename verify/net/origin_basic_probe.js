// 기초개념 "출처(origin)" 실습의 모든 설정 조합(요청 주소 5가지)을 화면의 주소 그대로 이 PC의 Chrome에서 실행한다.
//  - Chrome(--headless=new)은 조합마다 새 사용자 데이터 폴더로 띄우고 DevTools 프로토콜로 조종한다.
//  - --host-resolver-rules로 화면의 이름과 포트를 이 PC의 시험 서버로 보낸다. 주소창과 스크립트가 보는 주소는 화면의 주소 그대로다.
//      shop.example:443, api.shop.example:443 → 127.0.0.1:20401 (https, 한 서버가 Host 헤더로 구분)
//      shop.example:8443                    → 127.0.0.1:20402 (https)
//      shop.example:80                      → 127.0.0.1:20403 (http)
//      shop.example:9443                    → 127.0.0.1:20404 (아무도 기다리지 않는 포트: 서버가 없을 때의 오류를 보려고)
//      그 밖의 이름은 찾지 못하게 막는다(MAP * ~NOTFOUND). 바깥으로 나가는 요청은 없다.
//    인증서는 이 실행이 만든 자체 서명 인증서이고, Chrome에는 --ignore-certificate-errors-spki-list로 그 인증서만 믿게 한다.
//  - 페이지 https://shop.example/cart 의 스크립트가 fetch로 요청 주소를 부르고 결과(상태와 본문, 또는 오류)를 남긴다.
//    서버는 CORS 헤더를 달지 않는다. 서버가 받은 요청과 Chrome이 콘솔에 남긴 글(혼합 콘텐츠, CORS)을 함께 적는다.
//  - 층 1: 화면의 주소의 출처는 Node.js의 new URL(...).origin 으로도 계산해 둔다(같은 출처인지, 어느 부분이 다른지).
// 사용: node verify/net/origin_basic_probe.js     결과는 verify/net/origin_basic_probe.out.txt
const http = require('http'), https = require('https'), net = require('net'), fs = require('fs'), path = require('path'), cp = require('child_process'), crypto = require('crypto');
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe', DBG = 20405;
const OUT = path.join(__dirname, '..', 'out', 'origin_basic'), sleep = ms => new Promise(r => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

const PAGE = 'https://shop.example/cart';
const SCREEN = {
  same: 'https://shop.example/api/items',
  path: 'https://shop.example/other?x=1',
  host: 'https://api.shop.example/items',
  port: 'https://shop.example:8443/items',
  scheme: 'http://shop.example/items',
};
const DEFPORT = { 'http:': '80', 'https:': '443' };
function parts(u) { const x = new URL(u); return { origin: x.origin, scheme: x.protocol.replace(':', ''), host: x.hostname, port: x.port || DEFPORT[x.protocol] }; }
function compare(a0, b0) { const a = parts(a0), b = parts(b0); return { origin: b.origin, same: a.origin === b.origin, scheme: a.scheme === b.scheme, host: a.host === b.host, port: a.port === b.port }; }
function screenCode(key) { return ['# 지금 열려 있는 페이지', PAGE, '# 그 페이지의 스크립트가 요청하는 주소', SCREEN[key]].join('\n'); }

// 시험용 자체 서명 인증서 (verify/out 아래에만 둔다)
const keyFile = path.join(OUT, 'key.pem'), certFile = path.join(OUT, 'cert.pem');
cp.execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', keyFile, '-out', certFile, '-days', '3', '-subj', '/CN=lab origin test', '-addext', 'subjectAltName=DNS:shop.example,DNS:api.shop.example'], { stdio: 'ignore', env: Object.assign({}, process.env, { MSYS_NO_PATHCONV: '1' }) });
const TLS = { key: fs.readFileSync(keyFile), cert: fs.readFileSync(certFile) };
const SPKI = crypto.createHash('sha256').update(new crypto.X509Certificate(TLS.cert).publicKey.export({ type: 'spki', format: 'der' })).digest('base64');

const log = [];   // 서버가 받은 요청
let target = '', cors = false;
function pageHtml() {
  return '<!doctype html><meta charset="utf-8"><title>cart</title><p>장바구니</p><script>\n' +
    'window.result = fetch(' + JSON.stringify(target) + ').then(async res => ({ ok: true, status: res.status, text: await res.text() }), e => ({ ok: false, name: e.name, message: e.message }));\n</script>';
}
function handler(name, scheme) {
  return (req, res) => {
    log.push({ server: name, scheme, host: req.headers.host, url: req.url, origin: req.headers.origin || null });
    if (req.url === '/favicon.ico') { res.writeHead(404); return res.end(); }
    if (req.url.startsWith('/cart')) { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(pageHtml()); }
    const h = { 'content-type': 'text/plain; charset=utf-8' };
    if (cors) h['access-control-allow-origin'] = 'https://shop.example';
    res.writeHead(200, h); res.end('상품 3개');
  };
}
const servers = [https.createServer(TLS, handler('A', 'https')), https.createServer(TLS, handler('B', 'https')), http.createServer(handler('C', 'http'))];
const RULES = 'MAP shop.example:443 127.0.0.1:20401, MAP api.shop.example:443 127.0.0.1:20401, MAP shop.example:8443 127.0.0.1:20402, MAP shop.example:80 127.0.0.1:20403, MAP shop.example:9443 127.0.0.1:20404, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1';

async function launch(dir) {
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  const proc = cp.spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=' + DBG, '--user-data-dir=' + dir,
    '--host-resolver-rules=' + RULES, '--ignore-certificate-errors-spki-list=' + SPKI, 'about:blank'], { stdio: 'ignore' });
  const exited = new Promise(r => proc.on('exit', r));
  let info;
  for (let i = 0; i < 100 && !info; i++) { try { info = await (await fetch('http://127.0.0.1:' + DBG + '/json/version')).json(); } catch (e) { await sleep(100); } }
  if (!info) throw new Error('Chrome이 뜨지 않음');
  const ws = new WebSocket(info.webSocketDebuggerUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0; const wait = {}, events = [], consoleText = [];
  ws.onmessage = m => { const o = JSON.parse(m.data); if (o.id && wait[o.id]) { wait[o.id](o); delete wait[o.id]; } else if (o.method) events.forEach(f => f(o)); };
  const send = (method, params, sessionId) => new Promise((r, j) => { const n = ++id, t = setTimeout(() => j(new Error('응답 없음: ' + method)), 20000); wait[n] = o => { clearTimeout(t); o.error ? j(new Error(method + ': ' + o.error.message)) : r(o.result); }; ws.send(JSON.stringify({ id: n, method, params: params || {}, sessionId })); });
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  events.push(o => { if (o.method === 'Log.entryAdded') consoleText.push(o.params.entry.text); });
  await send('Page.enable', {}, sessionId); await send('Log.enable', {}, sessionId);
  const go = async url => { const loaded = new Promise((r, j) => { const t = setTimeout(() => j(new Error('페이지가 열리지 않음: ' + url)), 20000), f = o => { if (o.method === 'Page.loadEventFired' && o.sessionId === sessionId) { clearTimeout(t); events.splice(events.indexOf(f), 1); r(); } }; events.push(f); }); await send('Page.navigate', { url }, sessionId); await loaded; };
  const evaluate = async expr => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, sessionId); if (r.exceptionDetails) throw new Error('스크립트 오류: ' + JSON.stringify(r.exceptionDetails).slice(0, 200)); return r.result.value; };
  const close = async () => { try { await send('Browser.close'); } catch (e) {} await Promise.race([exited, sleep(15000)]); };
  return { go, evaluate, close, consoleText, version: info.Browser, ua: info['User-Agent'] };
}

let chromeVersion = ''; const used = [];
async function experiment(name, pageUrl, targetUrl, withCors) {
  log.length = 0; target = targetUrl; cors = !!withCors;
  const dir = path.join(OUT, 'prof-' + name), b = await launch(dir);
  chromeVersion = b.version;
  await b.go(pageUrl);
  const r = await b.evaluate('window.result');
  const pageUrlSeen = await b.evaluate('location.origin');
  await sleep(300);
  await b.close();
  const u = new URL(targetUrl), hits = log.filter(e => e.url === u.pathname + u.search);
  const cons = b.consoleText.map(t => /Mixed Content/.test(t) ? 'mixed-content' : /CORS policy/.test(t) ? 'cors' : /ERR_CONNECTION_REFUSED/.test(t) ? 'refused' : null).filter(Boolean);
  used.push(dir);
  return { r, hits, pageOrigin: pageUrlSeen, page: log.filter(e => e.url.startsWith('/cart')).length, console: [...new Set(cons)].join(',') || '(없음)' };
}
function closedPort(p) { return new Promise(r => { const s = net.connect(p, '127.0.0.1'); s.on('connect', () => { s.destroy(); r(false); }); s.on('error', () => r(true)); }); }

(async () => {
  await Promise.all(servers.map((s, i) => new Promise(r => s.listen(20401 + i, '127.0.0.1', r))));
  if (!await closedPort(20404)) throw new Error('20404 포트에 누가 있음');
  const lines = [], extra = [];
  const f = [];
  f.push('기본포트생략|https://shop.example:443/x=' + new URL('https://shop.example:443/x').origin);
  f.push('포트없음|https://shop.example/x=' + new URL('https://shop.example/x').origin);
  f.push('경로쿼리|' + new URL('https://shop.example/other?x=1').origin + '=' + new URL('https://shop.example/api/items').origin);
  f.push('http기본포트생략|http://shop.example:80/x=' + new URL('http://shop.example:80/x').origin);
  for (const key of Object.keys(SCREEN)) {
    const sc = compare(PAGE, SCREEN[key]), x = await experiment(key, PAGE, SCREEN[key]), h = x.hits[0];
    lines.push(key + ' => ' + ['origin=' + sc.origin, 'same=' + sc.same, 'scheme=' + (sc.scheme ? '같음' : '다름'), 'host=' + (sc.host ? '같음' : '다름'), 'port=' + (sc.port ? '같음' : '다름'),
      'arrived=' + (x.hits.length > 0), 'read=' + (x.r.ok === true), 'errName=' + (x.r.name || '(없음)'), 'errMsg=' + (x.r.message || '(없음)'), 'status=' + (x.r.status || '(없음)'), 'body=' + (x.r.text || '(없음)'),
      'pageOrigin=' + x.pageOrigin, 'serverSaw=' + (h ? h.server + ' ' + h.scheme + ' Host:' + h.host : '(도착 안 함)'), 'originHeader=' + (h ? (h.origin || '(없음)') : '(없음)'), 'console=' + x.console, 'pageLoads=' + x.page].join('|'));
    extra.push('# 화면의 코드 ' + key + ' = ' + JSON.stringify(screenCode(key)));
  }
  lines.unshift('# node ' + process.version + ' · ' + chromeVersion + ' (--headless=new, 조합마다 새 사용자 데이터 폴더) · 화면의 주소 그대로(--host-resolver-rules로 127.0.0.1:20401~20404의 시험 서버에 연결, CORS 헤더 없음, 자체 서명 인증서를 SPKI로 믿게 함)',
    '# 화면의 페이지 = ' + PAGE, '# 사실 ' + f.join(' ; '));
  // 근거 1: 반대 방향(http 페이지 → https 주소)은 혼합 콘텐츠가 아니다
  { const x = await experiment('scheme_rev', 'http://shop.example/cart', 'https://shop.example/items');
    lines.push('# 근거 스킴 반대(http 페이지에서 https 주소로) => 읽음=' + (x.r.ok === true) + '|오류=' + x.r.name + ': ' + x.r.message + '|서버에 도착=' + (x.hits.length > 0) + '|서버가 본 것=' + (x.hits[0] ? x.hits[0].scheme + ' Origin:' + x.hits[0].origin : '-') + '|콘솔=' + x.console); }
  // 근거 2: 서버가 응답에 Access-Control-Allow-Origin으로 페이지의 출처를 적어 주면 읽힌다 (CORS는 다른 실습에서)
  { const x = await experiment('host_cors', PAGE, 'https://api.shop.example/items', true);
    lines.push('# 근거 허락 헤더를 단 다른 출처 서버 => 읽음=' + (x.r.ok === true) + '|본문=' + (x.r.text || '(없음)') + '|오류=' + (x.r.name || '(없음)') + '|서버에 도착=' + (x.hits.length > 0)); }
  // 근거 3: 아무도 기다리지 않는 포트에 요청하면 스크립트가 받는 오류가 막힌 경우와 같은가
  { const x = await experiment('closed', PAGE, 'https://shop.example:9443/items');
    lines.push('# 근거 서버가 없는 포트 => 읽음=' + (x.r.ok === true) + '|오류=' + x.r.name + ': ' + x.r.message + '|서버에 도착=' + (x.hits.length > 0) + '|콘솔=' + x.console); }
  // 근거 4: 혼합 콘텐츠는 서버가 허락 헤더를 달아 두어도 풀리지 않는다 (요청이 서버에 가지 않으므로)
  { const x = await experiment('scheme_cors', PAGE, SCREEN.scheme, true);
    lines.push('# 근거 스킴이 다른 주소에 허락 헤더를 달아 둠 => 읽음=' + (x.r.ok === true) + '|오류=' + x.r.name + ': ' + x.r.message + '|서버에 도착=' + (x.hits.length > 0) + '|콘솔=' + x.console); }
  await Promise.all(servers.map(s => new Promise(r => { s.close(r); s.closeAllConnections && s.closeAllConnections(); })));
  try { cp.execFileSync('powershell', ['-NoProfile', '-Command', "Get-CimInstance Win32_Process -Filter \"Name='chrome.exe'\" | Where-Object { $_.CommandLine -like '*remote-debugging-port=" + DBG + "*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"], { stdio: 'ignore' }); } catch (e) {}
  await sleep(3000); used.forEach(d => { try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 1000 }); } catch (e) { console.error('지우지 못함: ' + d); } });
  const text = lines.join('\n') + '\n' + extra.join('\n') + '\n';
  fs.writeFileSync(path.join(__dirname, 'origin_basic_probe.out.txt'), text);
  console.log(text);
})().catch(e => { console.error(e); process.exit(1); });
