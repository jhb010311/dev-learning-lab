// "폴링·SSE·WebSocket" 실습(realtime)의 모든 조합을 실제 서버와 실제 브라우저로 실행한다. 사용: node verify/spring/realtime_run.js → verify/spring/realtime_probe.out.txt
// 실제로 도는 것
//   서버     : 스프링 부트 4.1.1(내장 톰캣 11, 스프링 MVC의 DeferredResult·SseEmitter, 스프링 WebSocket의 TextWebSocketHandler). src/RealtimeApp.java.
//              화면의 서버 코드는 실습 파일의 code()에서 그대로 뽑아 src/RealtimeScreen.java로 만든다(붙이는 것은 import, 클래스 선언, 생략된 필드와 예시 메서드의 선언뿐).
//   브라우저 : 이 컴퓨터의 Chrome(창 없이, --headless=new). 조합마다 새 사용자 데이터 폴더로 띄워 DevTools 프로토콜로 조종한다.
//              화면의 브라우저 코드를 그대로 페이지에서 실행한다. 바꾸는 것은 WebSocket 주소 하나다("wss://shop.example/chat" → 이 서버의 ws://127.0.0.1:포트/chat).
//              롱 폴링은 화면에 브라우저 코드가 없어("응답을 받으면 곧바로 다시 요청한다") 그 말대로 도는 반복문을 여기서 넣는다.
//   다른 사람 : WebSocket 조합에서는 Node의 WebSocket 클라이언트 하나가 같은 /chat에 붙어, 브라우저가 보낸 메시지가 전달되는지 본다.
// 줄거리(실습의 가정 그대로): 0초에 시작, 30초 동안 알림이 n건(모형이 정한 시각), 클라이언트가 보내는 메시지는 30초에 10건(0초에 화면의 코드가 1건, 그 뒤 3초마다 같은 문장으로 9건).
//   30.5초에 멈추고 센다(30초 정각의 폴링까지 넣기 위해 0.5초를 더 둔다).
//   0초는 서버와 브라우저가 미리 약속한 시각이다(/lab/start?in=1500이 1.5초 뒤의 시각을 정해 주고, 페이지는 그 순간에 화면의 코드를 실행한다). 알림 시각은 그 0초부터 잰다.
//   시작하기 전에 /lab/warm을 세 번 불러 JVM과 브라우저를 한 번씩 돌려 둔다. /lab/로 시작하는 주소와 브라우저가 스스로 보내는 /favicon.ico는 세지 않는다.
// 적는 것: 브라우저가 보낸 요청(DevTools의 Network 이벤트)과 서버가 받은 요청(필터), 요청마다 쓴 TCP 연결(서버가 본 상대 포트), show()가 불린 차례와 받은 알림,
//   알림마다 "서버가 만든 시각 → 브라우저의 show가 받은 시각"(같은 컴퓨터의 시계), 30.5초에 걸려 있는 요청·열린 SSE 응답·WebSocket 연결.
// 덧붙여 본 것(extra): SSE 응답을 서버가 끝냈을 때 브라우저가 다시 연결하는가, WebSocket을 서버가 닫았을 때는 어떤가, 롱 폴링의 30초 제한 시간에 빈 응답이 오는가,
//   그리고 고치기 전 화면 코드(new WebSocket 바로 다음 줄에서 ws.send)가 실제로는 어떻게 되는가.
const fs = require('fs'), path = require('path'), cp = require('child_process'), crypto = require('crypto');
const { load, combos } = require('../model_rows.js');
const JDK = 'E:/dev/jdk-21.0.12.1+1/bin', L = 'E:/dev/java-interview-lab/verify/spring', CP = L + '/libs/*;' + L + '/libs-realtime/*';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const root = path.join(__dirname, '..', '..'), outDir = path.join(root, 'verify', 'out', 'realtime'), src = path.join(__dirname, 'src');
const PORT0 = 19830, DBG0 = 19850, SLOTS = 4, WINDOW = 30500, TRIES = 4;
const sleep = ms => new Promise(r => setTimeout(r, ms));
// 이 컴퓨터가 다른 작업으로 바쁠 때 타이머와 응답이 밀리지 않게, 이 실행의 서버(JVM)와 브라우저(Chrome과 그 자식 프로세스), 이 프로그램의 우선순위를 "높음"으로 올린다
const os = require('os'), HIGH = os.constants.priority.PRIORITY_HIGH;
const raise = pid => { try { os.setPriority(pid, HIGH); } catch (e) { /* 이미 끝난 프로세스 */ } };
raise(process.pid);
function raiseChrome(pid) { try { cp.execFileSync('powershell', ['-NoProfile', '-Command', "Get-CimInstance Win32_Process -Filter \"Name='chrome.exe'\" | Where-Object { $_.ProcessId -eq " + pid + " -or $_.ParentProcessId -eq " + pid + " } | ForEach-Object { try { (Get-Process -Id $_.ProcessId).PriorityClass = 'High' } catch {} }"], { stdio: 'ignore' }); } catch (e) { /* 올리지 못해도 실행은 한다 */ } }
const l = load('realtime');

// 1. 화면의 서버 코드를 RealtimeScreen.java로
const code = how => l.code({ how, iv: '5', n: '3', up: false });
const cut = (text, from, to) => { const a = text.split('\n'), i = a.findIndex(x => from.test(x)), j = a.findIndex((x, k) => k > i && to.test(x)); if (i < 0 || j < 0) throw new Error('화면 코드의 모양이 달라졌다: ' + from); return a.slice(i, j + 1); };
const ind = lines => lines.map(x => (x ? '    ' + x : x)).join('\n');
const longM = cut(code('long'), /^@GetMapping\("\/notifications"\)$/, /^\}$/), sseM = cut(code('sse'), /^@GetMapping\(value = "\/notifications\/stream"/, /^\}$/), wsC = cut(code('ws'), /^@Component$/, /^\}$/);
const screen = ['import static org.springframework.http.MediaType.TEXT_EVENT_STREAM_VALUE;', '', 'import java.util.List;', 'import org.springframework.stereotype.Component;', 'import org.springframework.web.bind.annotation.GetMapping;',
  'import org.springframework.web.bind.annotation.RequestParam;', 'import org.springframework.web.bind.annotation.RestController;', 'import org.springframework.web.context.request.async.DeferredResult;',
  'import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;', 'import org.springframework.web.socket.CloseStatus;', 'import org.springframework.web.socket.TextMessage;', 'import org.springframework.web.socket.WebSocketSession;',
  'import org.springframework.web.socket.handler.TextWebSocketHandler;', '',
  '// realtime_run.js가 실습 파일(src/lessons/53_realtime.js)의 code()에서 만든 파일이다. 손으로 고치지 않는다.',
  '// 화면의 코드는 "메서드만 보임"이므로 클래스 선언과 필드(waiters, emitters: 예시로 만든 객체. RealtimeApp.java에 있다)를 붙였다.', '',
  '@RestController', 'class LongPollScreen {', '    final Waiters waiters;', '    LongPollScreen(Waiters waiters) { this.waiters = waiters; }', '', ind(longM), '}', '',
  '@RestController', 'class SseScreen {', '    final Emitters emitters;', '    SseScreen(Emitters emitters) { this.emitters = emitters; }', '', ind(sseM), '}', '',
  wsC.slice(0, -1).join('\n'), '',
  '    // 여기부터는 화면에서 생략한 선언이다: 연결을 기억하는 일과 예시 메서드 broadcast. serverPush는 서버가 만든 알림을 보낼 때 쓴다',
  '    final java.util.Set<WebSocketSession> sessions = java.util.concurrent.ConcurrentHashMap.newKeySet();', '    final java.util.concurrent.atomic.AtomicInteger received = new java.util.concurrent.atomic.AtomicInteger();',
  '    @Override public void afterConnectionEstablished(WebSocketSession s) { sessions.add(s); }', '    @Override public void afterConnectionClosed(WebSocketSession s, CloseStatus status) { sessions.remove(s); }',
  '    void broadcast(TextMessage m) { received.incrementAndGet(); serverPush(m); }',
  '    void serverPush(TextMessage m) { for (WebSocketSession x : sessions) { try { synchronized (x) { x.sendMessage(m); } } catch (java.io.IOException e) { throw new java.io.UncheckedIOException(e); } } }',
  '}', ''].join('\n');
fs.writeFileSync(path.join(src, 'RealtimeScreen.java'), screen);
fs.mkdirSync(outDir, { recursive: true });
cp.execFileSync(JDK + '/javac', ['-encoding', 'UTF-8', '-parameters', '-proc:none', '-cp', CP, '-d', outDir, path.join(src, 'RealtimeApp.java'), path.join(src, 'RealtimeScreen.java')], { stdio: 'inherit' });

// 2. 화면의 브라우저 코드: "// 브라우저"로 시작하는 줄부터 끝까지
function browserCode(c) {
  const a = l.code(c).split('\n'), i = a.findIndex(x => /^\/\/ 브라우저/.test(x)); if (i < 0) throw new Error('브라우저 코드가 없다');
  let t = a.slice(i).join('\n');
  if (c.how === 'ws') { if (!t.includes('"wss://shop.example/chat"')) throw new Error('WebSocket 주소가 달라졌다'); t = t.replace('"wss://shop.example/chat"', '"ws://" + location.host + "/chat"'); }
  if (c.how === 'long') t += '\n(async () => { for (;;) { const res = await fetch("/notifications?after=" + lastId); show(await res.json()); } })();   // realtime_run.js가 넣은 반복문';
  return t;
}
// 클라이언트가 한 번 더 보낼 때 쓰는 문장: 화면의 코드에서 그대로 뽑는다
function sendAgain(c) {
  const t = l.code(c), m = c.how === 'ws' ? /ws\.send\("[^"]*"\)/.exec(t) : /fetch\("\/messages", \{ method: "POST", body: "[^"]*" \}\);/.exec(t);
  if (!m) throw new Error('보내는 문장이 없다'); return m[0];
}
// 모형이 정한 알림 시각(초): 단계 문장이 아니라 모형의 식을 그대로 쓴다(cmp_realtime.js가 모형의 표와 맞는지 따로 본다)
const eventTimes = n => { const a = []; for (let i = 0; i < n; i++) a.push(Math.round((30 / n * (i + 0.37)) * 10) / 10); return a; };

// 3. Chrome 하나를 DevTools 프로토콜로 조종한다(처음부터 열려 있는 탭을 쓴다)
async function launch(dir, port) {
  const proc = cp.spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=' + port, '--user-data-dir=' + dir, 'about:blank'], { stdio: 'ignore' });
  const exited = new Promise(r => proc.on('exit', r));
  let info;
  for (let i = 0; i < 600 && !info; i++) { try { info = await (await fetch('http://127.0.0.1:' + port + '/json/version')).json(); } catch (e) { await sleep(100); } }
  if (!info) throw new Error('Chrome이 뜨지 않음');
  raiseChrome(proc.pid);
  const ws = new WebSocket(info.webSocketDebuggerUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0; const wait = {}, handlers = [];
  ws.onmessage = m => { const o = JSON.parse(m.data); if (o.id && wait[o.id]) { wait[o.id](o); delete wait[o.id]; } else if (o.method) handlers.forEach(f => f(o)); };
  const send = (method, params, sessionId) => new Promise((r, j) => { const n = ++id, timer = setTimeout(() => j(new Error('응답 없음(60초): ' + method)), 60000); wait[n] = o => { clearTimeout(timer); o.error ? j(new Error(method + ': ' + o.error.message)) : r(o.result); }; ws.send(JSON.stringify({ id: n, method, params: params || {}, sessionId })); });
  const page = (await send('Target.getTargets')).targetInfos.find(t => t.type === 'page');
  const { sessionId } = await send('Target.attachToTarget', { targetId: page.targetId, flatten: true });
  await send('Page.enable', {}, sessionId); await send('Network.enable', {}, sessionId);
  const go = async url => { const loaded = new Promise((r, j) => { const timer = setTimeout(() => j(new Error('페이지가 60초 안에 열리지 않음: ' + url)), 60000), f = o => { if (o.method === 'Page.loadEventFired' && o.sessionId === sessionId) { clearTimeout(timer); handlers.splice(handlers.indexOf(f), 1); r(); } }; handlers.push(f); }); await send('Page.navigate', { url }, sessionId); await loaded; };
  const evaluate = async (expr, awaitPromise) => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: !!awaitPromise, returnByValue: true }, sessionId); if (r.exceptionDetails) throw new Error('스크립트 오류: ' + ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text)); return r.result.value; };
  const close = async () => { try { await send('Browser.close'); } catch (e) { /* 이미 끝남 */ } await Promise.race([exited, sleep(15000)]); try { proc.kill(); } catch (e) { /* 이미 끝남 */ } };
  return { go, evaluate, close, on: f => handlers.push(f), version: info.Browser, pid: proc.pid };
}
// 이 프로그램이 띄운 Chrome(디버깅 포트 1985x)만 끝낸다
function killMine() { try { cp.execFileSync('powershell', ['-NoProfile', '-Command', "Get-CimInstance Win32_Process -Filter \"Name='chrome.exe'\" | Where-Object { $_.CommandLine -like '*remote-debugging-port=1985*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"], { stdio: 'ignore' }); } catch (e) { /* 없음 */ } }

// 줄거리가 지켜졌는가: 화면의 코드를 0초보다 얼마나 늦게 실행했나(start), 알림이 정한 시각보다 얼마나 늦게 만들어졌나(event), 폴링 요청이 간격의 배수보다 얼마나 늦게 서버에 닿았나(tick). 밀리초
function lateness(rec) {
  const c = rec.c, evT = eventTimes(+c.n), ev = rec.server.events, d = ev.map((t, i) => t - Math.round(evT[i] * 1000));
  const polls = c.how === 'poll' ? rec.server.requests.filter(x => x.m === 'GET' && x.t >= 0).map((x, k) => x.t - (k + 1) * c.iv * 1000) : [0];
  return { start: rec.page.lab.ranAt, event: ev.length === evT.length ? Math.max(...d) : null, eventMin: ev.length === evT.length ? Math.min(...d) : null, tick: Math.max(...polls), tickMin: Math.min(...polls) };
}
const disturbed = t => !(t.start >= 0 && t.start <= 50 && t.event !== null && t.eventMin >= -2 && t.event <= 60 && t.tickMin >= -2 && t.tick <= 150);
let chromeVersion = '';
async function runCombo(c, slot) {
  const port = PORT0 + slot, dir = path.join(outDir, 'chrome-' + slot + '-' + Date.now()), base = 'http://127.0.0.1:' + port;
  const b = await launch(dir, DBG0 + slot); chromeVersion = b.version;
  const net = { http: {}, ws: {}, wsSent: 0, wsRecv: 0, esMsgs: 0 }; let counting = false;
  b.on(o => {
    const p = o.params || {};
    if (o.method === 'Network.requestWillBeSent') { const u = new URL(p.request.url); if (counting && !u.pathname.startsWith('/lab/') && u.pathname !== '/favicon.ico') net.http[p.requestId] = { m: p.request.method, p: u.pathname + u.search, at: Date.now() }; }
    else if (o.method === 'Network.responseReceived' && net.http[p.requestId]) Object.assign(net.http[p.requestId], { status: p.response.status, conn: p.response.connectionId });
    else if ((o.method === 'Network.loadingFinished' || o.method === 'Network.loadingFailed') && net.http[p.requestId]) net.http[p.requestId].done = true;
    else if (o.method === 'Network.webSocketCreated') net.ws[p.requestId] = { url: new URL(p.url).pathname };
    else if (o.method === 'Network.webSocketHandshakeResponseReceived' && net.ws[p.requestId]) net.ws[p.requestId].status = p.response.status;
    else if (o.method === 'Network.webSocketClosed' && net.ws[p.requestId]) net.ws[p.requestId].closed = true;
    else if (o.method === 'Network.webSocketFrameSent') net.wsSent++;
    else if (o.method === 'Network.webSocketFrameReceived') net.wsRecv++;
    else if (o.method === 'Network.eventSourceMessageReceived') net.esMsgs++;
  });
  const snap = () => ({ http: Object.values(net.http).map(x => ({ m: x.m, p: x.p, status: x.status, conn: x.conn, done: !!x.done })), ws: Object.values(net.ws).map(x => Object.assign({}, x)), wsSent: net.wsSent, wsRecv: net.wsRecv, esMsgs: net.esMsgs });
  const stats = async () => (await fetch(base + '/lab/stats')).json();
  const rec = { c, extra: {} };
  try {
    await b.go(base + '/lab/page');
    raiseChrome(b.pid);
    rec.visibility = await b.evaluate('document.visibilityState');
    let other = null; const otherGot = [];
    if (c.how === 'ws') { other = new WebSocket('ws://127.0.0.1:' + port + '/chat'); await new Promise((r, j) => { other.onopen = r; other.onerror = j; }); other.onmessage = m => otherGot.push(String(m.data)); }
    for (let k = 0; k < 3; k++) await b.evaluate('fetch("/lab/warm").then(r => r.json()).then(x => x.length)', true);
    counting = true;
    // 1.5초 뒤를 0초로 정하고, 그 순간에 화면의 브라우저 코드를 <script>로 넣어 실행한다(전역에서 실행되어야 const es, const ws를 뒤에서 다시 쓸 수 있다)
    const t0 = +(await (await fetch(base + '/lab/start?in=1500', { method: 'POST' })).text());
    await b.evaluate('lab.t0 = ' + t0 + '; setTimeout(function () { var s = document.createElement("script"); s.textContent = ' + JSON.stringify(browserCode(c)) + '; document.head.appendChild(s); lab.ranAt = Date.now() - lab.t0; }, ' + t0 + ' - Date.now()); undefined;');
    if (c.up) { const again = sendAgain(c); for (let k = 1; k <= 9; k++) setTimeout(() => { b.evaluate(again + '\nundefined;').catch(e => { rec.extra.sendError = String(e.message); }); }, t0 + k * 3000 - Date.now()); }
    await sleep(t0 + WINDOW - Date.now());
    const state = "JSON.stringify({ lab: lab, es: typeof es === 'undefined' ? null : es.readyState, ws: typeof ws === 'undefined' ? null : ws.readyState })";
    rec.page = JSON.parse(await b.evaluate(state)); rec.chrome = snap(); rec.server = await stats(); rec.other = otherGot.slice();
    // 덧붙여 본 것
    if (c.how === 'sse' || c.how === 'ws') {   // 서버가 끊으면
      await fetch(base + '/lab/drop', { method: 'POST' }); const droppedAt = Date.now(); await sleep(7000);
      const after = await stats(), p2 = JSON.parse(await b.evaluate(state)), n2 = snap();
      rec.extra.drop = c.how === 'sse' ? { streamRequests: after.requests.filter(x => x.p === '/notifications/stream').length, reconnectAfterMs: (after.requests.filter(x => x.p === '/notifications/stream')[1] || {}).t - (droppedAt - t0), readyState: p2.es, emitters: after.emitters }
        : { handshakes: n2.ws.length, serverHandshakes: after.requests.filter(x => x.p === '/chat').length, readyState: p2.ws, wsSessions: after.wsSessions };
    }
    if (c.how === 'long' && c.n === '1' && !c.up) {   // 롱 폴링의 30초 제한 시간: 두 번째 요청(11.1초에 보냄)은 41.1초에 빈 응답을 받아야 한다
      await sleep(t0 + 43000 - Date.now());
      const p2 = JSON.parse(await b.evaluate(state)), after = await stats();
      rec.extra.timeout = { shows: p2.lab.shows, requests: after.requests.map(x => x.t), timeouts: after.timeouts };
    }
    if (c.how === 'ws' && c.n === '1' && !c.up) {   // 고치기 전 화면 코드: new WebSocket 바로 다음 줄에서 send
      rec.extra.sendWhileConnecting = await b.evaluate('(() => { try { const w = new WebSocket("ws://" + location.host + "/chat"); w.send("안녕하세요"); return "오류 없음"; } catch (e) { return e.name + ": " + e.message; } })()');
    }
    if (other) other.close();
  } finally {
    await b.close();
    for (let i = 0; i < 20; i++) { try { fs.rmSync(dir, { recursive: true, force: true }); break; } catch (e) { await sleep(300); } }
  }
  return rec;
}

(async () => {
  // 서로 다른 실행 조합만(폴링 간격은 폴링에서만 뜻이 있다)
  const seen = new Set(), list = [];
  for (const c of combos(l)) { const k = c.how + '|' + (c.how === 'poll' ? c.iv : '-') + '|' + c.n + '|' + c.up; if (seen.has(k)) continue; seen.add(k); list.push({ how: c.how, iv: c.how === 'poll' ? c.iv : '-', n: c.n, up: c.up }); }
  if (process.env.LAB_ONLY) { const re = new RegExp(process.env.LAB_ONLY), keep = list.filter(c => re.test(c.how + '|' + c.iv + '|' + c.n + '|' + c.up)); list.length = 0; list.push(...keep); }   // 시험용: 일부 조합만
  const lines = []; let head = '';
  killMine();
  try {
    const queue = list.map(c => ({ c, attempt: 1 })), total = list.length; let done = 0;
    while (queue.length) {
      const jobs = queue.splice(0, SLOTS), batch = jobs.map(j => j.c);
      const jvm = cp.spawn(JDK + '/java', ['-Dfile.encoding=UTF-8', '-Dstdout.encoding=UTF-8', '-cp', CP + ';' + outDir, 'RealtimeApp'].concat(batch.map((c, s) => (PORT0 + s) + ':' + c.how + ':' + eventTimes(+c.n).join(','))), { stdio: ['pipe', 'pipe', 'pipe'] });
      raise(jvm.pid);
      try {
        head = await new Promise((res, rej) => { let o = '', e = ''; jvm.stdout.on('data', d => { o += d; const m = /READY (.*)/.exec(o); if (m) res(m[1].trim()); }); jvm.stderr.on('data', d => { e += d; }); jvm.on('exit', code => rej(new Error('서버 기동 실패 ' + code + '\n' + e.slice(-3000) + o.slice(-1000)))); });
        const recs = await Promise.all(batch.map((c, s) => runCombo(c, s)));
        recs.forEach((r, k) => {
          r.late = lateness(r); r.attempt = jobs[k].attempt;
          // 줄거리가 지켜지지 않은 실행(서버가 알림을 제때 만들지 못했거나 브라우저의 시작·폴링이 늦음)은 버리고 다시 한다. 결과가 아니라 주어진 조건만 본다
          if (disturbed(r.late) && r.attempt < TRIES) { console.log('  다시 실행: ' + JSON.stringify(r.c) + ' 늦은 정도 ' + JSON.stringify(r.late)); queue.push({ c: r.c, attempt: r.attempt + 1 }); }
          else { lines.push(JSON.stringify(r)); done++; }
        });
        console.log('조합 ' + done + ' / ' + total);
      } finally {
        await new Promise(res => { jvm.on('exit', res); try { jvm.stdin.write('\n'); } catch (e) { res(); } setTimeout(() => { try { jvm.kill(); } catch (e) { /* 이미 끝남 */ } res(); }, 10000); });
      }
    }
    const sha = crypto.createHash('sha256').update([...new Set(combos(l).map(c => l.code(c)))].join('\n---\n')).digest('hex');   // cmp_realtime.js가 결과 파일과 화면 코드를 맞춰 본다
    const headLine = '# ' + head + ' | code ' + sha + ' | 브라우저 ' + chromeVersion + ' (--headless=new) | 다른 사람 역할 Node ' + process.version + '의 WebSocket';
    fs.writeFileSync(path.join(__dirname, 'realtime_probe.out.txt'), headLine + '\n' + lines.join('\n') + '\n');
    console.log(headLine); console.log('조합 ' + lines.length + '개 기록');
  } finally {
    killMine();
    for (let i = 0; i < 20; i++) { const left = fs.readdirSync(outDir).filter(f => /^chrome-/.test(f)); if (!left.length) break; await sleep(500); for (const f of left) { try { fs.rmSync(path.join(outDir, f), { recursive: true, force: true }); } catch (e) { if (i === 19) console.log('폴더 지우기 실패 ' + f); } } }
  }
})().catch(e => { console.error(e); process.exit(1); });
