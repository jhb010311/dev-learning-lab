// "폴링·SSE·WebSocket" 실습(realtime)의 모형을 실제 실행 결과(realtime_probe.out.txt, realtime_run.js가 만든다)와 대조한다. 사용: node verify/spring/cmp_realtime.js
// 모형의 조합은 72개이고(폴링 간격은 폴링에서만 뜻이 있다), 서로 다른 실행은 36개다. 조합마다 그 조합에 해당하는 실행과 비교한다.
//  1. HTTP 요청 수: 브라우저가 보낸 요청(DevTools의 Network 이벤트. WebSocket은 핸드셰이크 요청)과 서버가 받은 요청이 둘 다 모형과 같은가.
//  2. 빈손으로 끝난 요청: 브라우저의 show가 빈 배열을 받은 횟수와 서버가 빈 응답을 준 횟수가 모형과 같은가.
//  3. 평균 전달 지연: 폴링은 "어느 요청이 알림 몇 건을 받았는가"의 차례가 모형의 표와 같은가(같으면 지연은 요청 시각 − 알림 시각으로 정해진다). 잰 값이 그 값보다 0~0.2초 긴가.
//     나머지 세 방식은 알림이 모두 새 요청 없이 도착했고, 잰 평균이 0.5초보다 짧은가(모형의 "거의 0초").
//  4. 서버가 먼저 보낼 수 있는 통로: 30.5초에 걸려 있는 요청, 열린 SSE 응답, 열린 WebSocket의 수로 모형의 글을 다시 만든다.
//  5. 클라이언트가 보낸 메시지 10건이 어디로 갔는가(POST /messages 10번, 또는 같은 WebSocket의 프레임 10개와 다른 사람에게 전달된 10건).
//  6. 줄거리가 지켜진 실행인가(알림과 폴링이 정한 시각에서 늦은 정도), 덧붙여 본 것(extra), 결과 파일이 지금 화면의 코드로 만든 것인가.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { load, combos } = require('../model_rows.js');
const l = load('realtime');
const lines = fs.readFileSync(path.join(__dirname, 'realtime_probe.out.txt'), 'utf8').split(/\r?\n/).filter(Boolean);
const R = {}; lines.filter(x => x[0] === '{').map(x => JSON.parse(x)).forEach(r => { R[r.c.how + '|' + r.c.iv + '|' + r.c.n + '|' + r.c.up] = r; });
let fail = 0; const bad = m => { fail++; console.log('다름: ' + m); };
console.log(lines[0]);
const fmt = x => (Math.round(x * 10) / 10).toFixed(1), evT = n => { const a = []; for (let i = 0; i < n; i++) a.push(Math.round((30 / n * (i + 0.37)) * 10) / 10); return a; };

const all = combos(l), over = { poll: [], push: [] }, conns = {}; let ok = 0, stepOk = 0, upOk = 0, upN = 0;
for (const c of all) {
  const key = c.how + '|' + (c.how === 'poll' ? c.iv : '-') + '|' + c.n + '|' + c.up, r = R[key], tag = JSON.stringify(c);
  if (!r) { bad('실행 기록 없음 ' + key); continue; }
  const sim = l.simulate(Object.assign({}, c)), n = +c.n, times = evT(n), http = r.chrome.http, srv = r.server.requests.filter(x => x.t >= 0), shows = r.page.lab.shows.filter(s => s.at <= 30500), got = r.page.lab.got.filter(g => g.at <= 30500);
  // 1. HTTP 요청 수
  const reqB = http.length + r.chrome.ws.length, reqS = srv.length;
  // 2. 빈손
  const emptyB = c.how === 'poll' || c.how === 'long' ? shows.filter(s => s.n === 0).length : 0, emptyS = r.server.emptyResponses;
  // 3. 지연
  const mean = got.reduce((a, g) => a + g.delay, 0) / got.length / 1000; let delayText, structOk;
  const table = sim.events[sim.events.length - 1].snap.rows.map(x => x.cells);   // 모형의 표(마지막 단계까지 쌓인 것)
  if (c.how === 'poll') {
    const iv = +c.iv, want = table.filter(x => x[1] === '요청').map(x => (/알림 (\d+)건/.exec(x[2].v) ? +/알림 (\d+)건/.exec(x[2].v)[1] : 0));
    structOk = JSON.stringify(shows.map(s => s.n)) === JSON.stringify(want) && got.length === n;
    let tot = 0, last = 0; for (let t = iv; t <= 30; t += iv) { times.filter(x => x > last && x <= t).forEach(x => { tot += t - x; }); last = t; }
    const model = tot / n; delayText = model < 0.1 ? '거의 0초' : fmt(model) + '초';
    over.poll.push(mean - model);
    if (!(mean - model >= 0 && mean - model <= 0.2)) bad(tag + ' 폴링의 잰 지연 ' + mean.toFixed(3) + '초가 모형 ' + model.toFixed(3) + '초보다 0~0.2초 길지 않다');
  } else {
    // 알림 n건이 모두, 생긴 차례대로, 알림을 받으려고 새로 보낸 요청 없이(롱 폴링은 미리 걸어 둔 요청으로) 도착했는가
    structOk = got.length === n && got.every((g, i) => g.id === i + 1) && (c.how === 'long' ? shows.length === n && shows.every(s => s.n === 1) && http.filter(x => x.m === 'GET').length === n + 1 : c.how === 'sse' ? r.chrome.esMsgs === n && http.filter(x => x.m === 'GET').length === 1 : r.chrome.wsRecv === n + (c.up ? 10 : 0) && http.length === 0);
    delayText = mean < 0.5 ? '거의 0초' : fmt(mean) + '초'; over.push.push(...got.map(g => g.delay / 1000));
  }
  // 4. 통로: 30.5초의 상태로 글을 만든다
  const pending = http.filter(x => x.m === 'GET' && x.status === undefined).length, streaming = http.filter(x => x.p === '/notifications/stream' && x.status === 200 && !x.done).length, wsOpen = r.chrome.ws.filter(x => x.status === 101 && !x.closed).length;
  const s = r.server, state = [pending, s.waiting, streaming, s.emitters, r.page.es === 1 ? 1 : 0, wsOpen, r.page.ws === 1 ? 1 : 0, s.wsSessions].join(',');
  const conn = { '0,0,0,0,0,0,0,0': '없음 (요청할 때만 응답)', '1,1,0,0,0,0,0,0': '응답을 미뤄 둔 요청 1개가 항상 걸려 있음', '0,0,1,1,1,0,0,0': '끝나지 않은 응답 1개 (서버 → 브라우저 방향)', '0,0,0,0,0,1,1,2': 'WebSocket 연결 1개 (양방향)' }[state] || '알 수 없는 상태 ' + state;
  const row = [reqB + '번', emptyB + '번', delayText, conn];
  if (JSON.stringify(row) === JSON.stringify(sim.row) && reqS === reqB && emptyS === emptyB) ok++; else bad(tag + '\n  모형 ' + sim.row.join(' | ') + '\n  실행 ' + row.join(' | ') + ' (서버가 받은 요청 ' + reqS + '번, 서버의 빈 응답 ' + emptyS + '번)');
  if (structOk) stepOk++; else bad(tag + ' 알림이 도착한 차례가 모형의 표와 다르다: show ' + shows.map(x => x.n).join(',') + ' 받은 알림 ' + got.map(g => g.id).join(','));
  // 5. 클라이언트가 보낸 10건
  if (c.up) { upN++; const posts = http.filter(x => x.m === 'POST' && x.p === '/messages').length;
    const good = c.how === 'ws' ? posts === 0 && r.chrome.wsSent === 10 && s.wsReceived === 10 && r.other.length === n + 10 && r.page.lab.chat === 10 : posts === 10 && s.messages === 10 && r.chrome.wsSent === 0;
    if (good) upOk++; else bad(tag + ' 클라이언트가 보낸 메시지: POST ' + posts + '번, 서버가 받은 POST ' + s.messages + '건, WebSocket으로 보낸 프레임 ' + r.chrome.wsSent + '개, 서버의 handleTextMessage ' + s.wsReceived + '번'); }
  else if (http.some(x => x.m === 'POST') || r.chrome.wsSent !== 0) bad(tag + ' 보내지 않는 조합인데 보낸 것이 있다');
  if (c.how !== 'ws') (conns[c.how + (c.up ? '+보냄' : '')] = conns[c.how + (c.up ? '+보냄' : '')] || []).push(new Set(srv.map(x => x.port)).size + '/' + srv.length);
}
console.log('결과 표(네 열) 일치 ' + ok + ' / ' + all.length + ', 알림이 도착한 차례 일치 ' + stepOk + ' / ' + all.length + ', 클라이언트가 보낸 10건이 간 곳 일치 ' + upOk + ' / ' + upN);
const ms = x => Math.round(x * 1000) + 'ms';
console.log('잰 전달 시간: 폴링은 모형의 값보다 ' + ms(Math.min(...over.poll)) + '~' + ms(Math.max(...over.poll)) + ' 길었고, 롱 폴링·SSE·WebSocket은 알림마다 ' + ms(Math.min(...over.push)) + '~' + ms(Math.max(...over.push)) + ' (평균 ' + ms(over.push.reduce((a, b) => a + b, 0) / over.push.length) + ')');
console.log('참고(쓴 TCP 연결 수/요청 수, 서버가 본 상대 포트): ' + Object.keys(conns).map(k => k + ' ' + [...new Set(conns[k])].join(' ')).join(' | '));

// 6. 줄거리, extra, 코드
const recs = Object.values(R), late = k => Math.max(...recs.map(r => r.late[k]));
if (recs.length !== 36) bad('실행 기록이 36개가 아니다: ' + recs.length);
for (const r of recs) { const t = r.late; if (!(t.start >= 0 && t.start <= 50 && t.eventMin >= -2 && t.event <= 60 && t.tickMin >= -2 && t.tick <= 150) || r.visibility !== 'visible') bad('줄거리가 지켜지지 않은 실행 ' + JSON.stringify(r.c) + ' ' + JSON.stringify(t)); }
console.log('줄거리: 화면 코드의 시작은 0초보다 최대 ' + late('start') + 'ms, 알림은 정한 시각보다 최대 ' + late('event') + 'ms, 폴링 요청은 간격의 배수보다 최대 ' + late('tick') + 'ms 늦었다. 다시 실행한 조합 ' + recs.filter(r => r.attempt > 1).length + '개');
const sse = recs.filter(r => r.c.how === 'sse'), ws = recs.filter(r => r.c.how === 'ws'), lt = recs.find(r => r.extra.timeout), sw = recs.find(r => r.extra.sendWhileConnecting);
if (!sse.every(r => r.extra.drop && r.extra.drop.streamRequests === 2)) bad('SSE: 서버가 응답을 끝낸 뒤 브라우저가 다시 연결하지 않은 실행이 있다');
if (!ws.every(r => r.extra.drop && r.extra.drop.handshakes === 1 && r.extra.drop.readyState === 3)) bad('WebSocket: 서버가 닫은 뒤의 상태가 예상과 다르다');
if (!(lt && lt.extra.timeout.timeouts === 1 && lt.extra.timeout.shows.length === 2 && lt.extra.timeout.shows[1].n === 0 && Math.abs(lt.extra.timeout.shows[1].at - lt.extra.timeout.requests[1] - 30000) < 1500 && lt.extra.timeout.requests.length === 3)) bad('롱 폴링의 30초 제한 시간: ' + JSON.stringify(lt && lt.extra.timeout));
if (!(sw && /^InvalidStateError/.test(sw.extra.sendWhileConnecting))) bad('연결 중에 send를 부른 결과: ' + (sw && sw.extra.sendWhileConnecting));
console.log('extra: SSE 응답을 서버가 끝내자 브라우저가 ' + sse.map(r => (r.extra.drop.reconnectAfterMs / 1000).toFixed(1)).join('·') + '초 뒤 GET /notifications/stream을 다시 보냄 / WebSocket은 서버가 닫은 뒤 7초 동안 다시 연결하지 않음(readyState 3, 핸드셰이크 1번)');
console.log('extra: 롱 폴링의 두 번째 요청(' + (lt.extra.timeout.requests[1] / 1000).toFixed(1) + '초)은 ' + (lt.extra.timeout.shows[1].at / 1000).toFixed(1) + '초에 빈 배열을 받고 곧바로 세 번째 요청을 보냄 / new WebSocket 바로 다음 줄의 ws.send → ' + sw.extra.sendWhileConnecting);
const sha = crypto.createHash('sha256').update([...new Set(all.map(c => l.code(c)))].join('\n---\n')).digest('hex');
if (!lines[0].includes('code ' + sha)) bad('결과 파일이 지금 화면의 코드로 만든 것이 아니다(realtime_run.js를 다시 실행)');
console.log(fail ? '\n대조 실패 ' + fail + '개' : '\n일치 ' + ok + ' / ' + all.length);
process.exit(fail ? 1 : 0);
