// 기초개념 "프록시 서버" 실습(nginx + 스프링 부트)의 모형 결과를 실행 결과(proxy_basic_probe_nginx.out.txt)와 대조한다.
// 실행(proxy_basic_probe_nginx.js): 실제 nginx(nginx:1.27-alpine 이미지)와 실제 스프링 부트 4.1.1을 Docker에서 화면의 주소 그대로(사용자 203.0.113.7, 서버 컴퓨터 192.0.2.10) 돌렸다.
// (옛 실행 proxy_basic_probe_boot.out.txt는 nginx 자리에 Node.js 모형을 둔 것, proxy_basic_probe.out.txt는 Node.js만의 것이라 여기서는 쓰지 않는다)
// 대조:
//   - 결과 표 네 열(사용자가 받은 것, getRemoteAddr(), X-Forwarded-For, 요청이 지나간 길)을 실행에서 잰 사실로부터 따로 만들어 모형의 row와 견준다.
//     getRemoteAddr()와 X-Forwarded-For는 스프링 부트 컨트롤러가 돌려준 본문에서 읽는다. 주소는 바꿔 적지 않고 실행에서 나온 글자 그대로 견준다.
//   - 단계 문장이 기대는 사실: 컨트롤러 본문 글(문장에 적은 본문과 같은지), 502 본문이 nginx의 502 페이지이고 Server 헤더가 nginx인지,
//     nginx가 받은 요청 수($remote_addr가 사용자 주소인지)와 뒤쪽 연결 오류(access_log의 $upstream_status, error_log의 connect() failed (111: Connection refused)),
//     스프링 부트에 도착한 X-Forwarded-For·Host·Connection과 연결 상대, 스프링 부트의 /hello 요청 수.
//   - 화면의 코드(code 함수)가 실행이 읽은 글과 같은지, 화면의 nginx 설정 글이 실행한 nginx.conf에 그대로 들어 있는지, 코드 한 줄이 75칸(한글 2칸)을 넘지 않는지.
//   - 실행 머리줄: server.address=127.0.0.1이면 127.0.0.1의 8080에서만, 줄이 없으면 모든 주소의 8080에서 기다렸는지(netstat), 두 컴퓨터의 주소가 화면과 같은지.
const fs = require('fs'), path = require('path');
const { load, combos } = require('../model_rows.js');
const lesson = load('proxy_basic');
const lines = fs.readFileSync(path.join(__dirname, 'proxy_basic_probe_nginx.out.txt'), 'utf8').split(/\r?\n/);
console.log(lines[0]);
const real = {}, head = lines.filter(l => l.startsWith('# application.properties'));
lines.forEach(l => { if (l.startsWith('#') || !l.includes(' => ')) return; const i = l.indexOf(' => '); real[l.slice(0, i)] = JSON.parse(l.slice(i + 4)); });
let ok = 0, n = 0;
const G = lesson.GOT, NONE = lesson.NONE, CL = lesson.CL, HOST = lesson.HOST;
const conf = JSON.parse((lines.find(l => l.startsWith('# nginx.conf(실행한 그대로) ')) || '# nginx.conf(실행한 그대로) ""').slice('# nginx.conf(실행한 그대로) '.length));
// 실행 머리줄 확인
{
  const probs = [];
  if (!/^# 실제 nginx\/1\.27\.\d+ .* spring boot 4\.1\.1 /.test(lines[0])) probs.push('실제 nginx 1.27·스프링 부트 4.1.1로 돌린 결과가 아님: ' + lines[0]);
  const addr = lines.find(l => l.startsWith('# 서버 컴퓨터의 주소')) || '';
  if (!new RegExp('eth0 ' + HOST.replace(/\./g, '\\.') + '/32 · 사용자 컴퓨터의 주소 lo 127\\.0\\.0\\.1/8, eth0 ' + CL.replace(/\./g, '\\.') + '/24$').test(addr)) probs.push('두 컴퓨터의 주소가 화면과 다름: ' + addr);
  const withAddr = head.find(l => l.includes('server.address=127.0.0.1')), without = head.find(l => !l.includes('server.address'));
  // 자바는 IPv6 소켓 하나로 IPv4도 함께 받는다. 리눅스의 netstat에는 127.0.0.1만이면 ::ffff:127.0.0.1:8080, 모든 주소면 :::8080으로 보인다.
  if (!withAddr || !/"server\.port=8080\\nserver\.address=127\.0\.0\.1\\n" → 기다리는 주소\(netstat\) \["(::ffff:)?127\.0\.0\.1:8080"\]$/.test(withAddr)) probs.push('server.address=127.0.0.1인데 127.0.0.1의 8080에서만 기다리지 않음: ' + withAddr);
  if (!without || !/"server\.port=8080\\n" → 기다리는 주소\(netstat\) \["(:::|0\.0\.0\.0:)8080"\]$/.test(without)) probs.push('server.address 줄이 없는데 모든 주소의 8080에서 기다리지 않음: ' + without);
  n++; if (!probs.length) ok++; else console.log('다름: 실행 머리줄\n   ' + probs.join('\n   '));
}
for (const c of combos(lesson)) {
  n++;
  const k = [c.via, c.bind, c.up].join('|'), r = real[k], probs = [];
  if (!r) { console.log('실행 결과 없음: ' + k); continue; }
  const sim = lesson.simulate(Object.assign({}, c)), cl = r.client, viaP = c.via === 'proxy', lg = r.nginxLog, sg = r.springGot;
  const upRefused = lg.length === 1 && lg[0].upstream_addr === '127.0.0.1:8080' && lg[0].upstream_status === '502' && r.nginxErr.length === 1 && /^\[error\] connect\(\) failed \(111: Connection refused\) while connecting to upstream, .*upstream: "http:\/\/127\.0\.0\.1:8080\/hello"/.test(r.nginxErr[0]);
  // 실행에서 표의 네 열을 따로 만든다
  let got, peer = NONE, xff = NONE;
  if (cl.ok && cl.status === 200 && r.springHelloRequests === 1) got = G.ok;
  else if (cl.ok && cl.status === 502 && upRefused && /^nginx\//.test(cl.server || '') && /<title>502 Bad Gateway<\/title>/.test(cl.body) && /<center>nginx\/1\.27\.\d+<\/center>/.test(cl.body)) got = G.bad;
  else if (!cl.ok && cl.errCode === 'ECONNREFUSED') got = G.refuse;
  else got = '??? ' + JSON.stringify(cl);
  if (got === G.ok) {
    const m = /^연결한 상대: (\S+), X-Forwarded-For: (\S+)$/.exec(cl.body);
    if (!m) probs.push('본문 모양이 다름: ' + cl.body);
    else {
      peer = m[1] === '127.0.0.1' && lg.length === 1 ? '127.0.0.1 (nginx)' : m[1] === CL && lg.length === 0 ? CL + ' (사용자)' : '??? ' + m[1];
      xff = m[2] === 'null' ? 'null (헤더 없음)' : m[2];
      // 단계 문장에 적은 본문이 실제 본문과 같은지
      if (!sim.events.some(e => e.s.includes('본문 "' + cl.body + '"'))) probs.push('단계 문장에 실제 본문이 없음: ' + cl.body);
      // 컨트롤러가 돌려준 값 = 스프링 부트가 적어 둔 도착 기록
      if (!sg || sg.remoteAddr !== m[1] || String(sg['x-forwarded-for']) !== m[2]) probs.push('컨트롤러의 답과 스프링 부트의 도착 기록이 다름: ' + JSON.stringify(sg));
      // 200 응답이 누구를 거쳐 왔는지: nginx를 거치면 Server 헤더가 nginx, 직접이면 Server 헤더 없음(톰캣은 붙이지 않는다)
      if (viaP ? !/^nginx\//.test(cl.server || '') : cl.server !== null) probs.push('응답의 Server 헤더가 기대와 다름: ' + cl.server);
    }
  }
  const hops = ['사용자'];
  if (viaP) {
    hops.push(r.nginxOn ? 'nginx(80)' : 'nginx(80) (연결 거부)');
    if (lg.length > 0) hops.push(upRefused ? '스프링 부트(8080) (연결 거부)' : '스프링 부트(8080)');
  } else hops.push(!cl.ok && cl.errCode === 'ECONNREFUSED' ? '스프링 부트(8080) (연결 거부)' : '스프링 부트(8080)');
  const want = [got, peer, xff, hops.join(' → ')];
  if (JSON.stringify(sim.row) !== JSON.stringify(want)) probs.push('표 모형 ' + sim.row.join(' | ') + '\n   실제 ' + want.join(' | '));
  // 문장이 기대는 사실
  const pOn = c.up !== 'noproxy', sOn = c.up !== 'noserver';
  if (r.nginxOn !== pOn || r.springOn !== sOn) probs.push('화면과 켠 프로그램이 다름');
  // 켜 둔 프로그램만 그 포트에서 기다렸는가 (nginx는 모든 주소의 80, 스프링 부트는 server.address 줄에 따라)
  const wantListen = (pOn ? ['0.0.0.0:80'] : []).concat(sOn ? [c.bind ? '::ffff:127.0.0.1:8080' : ':::8080'] : []);
  if (JSON.stringify(r.listening) !== JSON.stringify(wantListen)) probs.push('기다리는 포트 실제 ' + JSON.stringify(r.listening) + ' 기대 ' + JSON.stringify(wantListen));
  // 사용자가 부른 주소 = 화면의 주소, 사용자의 연결이 나간 주소 = 화면의 사용자 주소
  const wantUrl = 'http://' + HOST + (viaP ? '' : ':8080') + '/hello';
  if (r.called !== wantUrl) probs.push('부른 주소 ' + r.called + ' 기대 ' + wantUrl);
  if (cl.ok ? (cl.from !== CL || cl.connectedTo !== HOST + ':' + (viaP ? 80 : 8080)) : (cl.tries.length !== 1 || cl.tries[0].from !== CL || cl.tries[0].to !== HOST + ':' + (viaP ? 80 : 8080))) probs.push('사용자의 연결이 화면의 주소와 다름: ' + JSON.stringify(cl));
  if (!viaP && lg.length !== 0) probs.push('직접 불렀는데 nginx가 요청을 받음');
  if (viaP && pOn) {
    if (lg.length !== 1) probs.push('nginx가 받은 요청 수 ' + lg.length);
    else if (lg[0].remote_addr !== CL || lg[0].host !== HOST || lg[0].http_x_forwarded_for !== '-' || lg[0].proxy_add_x_forwarded_for !== CL || lg[0].upstream_addr !== '127.0.0.1:8080') probs.push('nginx의 기록이 기대와 다름: ' + JSON.stringify(lg[0]));
    // 스프링 부트에 도착한 헤더: nginx가 붙인 X-Forwarded-For와 Host, nginx의 기본값 Connection: close, 연결 상대 127.0.0.1
    if (sOn && (!sg || sg['x-forwarded-for'] !== CL || sg.host !== HOST || sg.connection !== 'close' || sg.remoteAddr !== '127.0.0.1' || sg.localAddr !== '127.0.0.1' || sg.localPort !== 8080)) probs.push('스프링 부트에 도착한 것이 기대와 다름: ' + JSON.stringify(sg));
  }
  if (!viaP && got === G.ok && (!sg || sg.remoteAddr !== CL || sg.localAddr !== HOST || sg['x-forwarded-for'] !== null || sg.host !== HOST + ':8080')) probs.push('직접 불렀을 때 스프링 부트에 도착한 것이 기대와 다름: ' + JSON.stringify(sg));
  if (got !== G.ok && r.springHelloRequests !== 0) probs.push('실패한 조합인데 스프링 부트가 /hello를 받음');
  // 화면의 코드 = 실행이 읽은 글, 화면의 nginx 설정 글 = 실행한 nginx.conf 안의 글
  const code = lesson.code(Object.assign({}, c));
  if (code !== r.text) probs.push('화면의 코드와 실행한 글이 다름');
  const L = code.split('\n'), ss = L.indexOf('server {'), se = L.findIndex((l, i) => i > ss && l === '}'), text = L.slice(ss, se + 1).join('\n');
  if (conf.indexOf('\n' + text + '\n') < 0) probs.push('실행한 nginx.conf에 화면의 nginx 설정 글이 그대로 들어 있지 않음');
  else {
    const rest = conf.replace('\n' + text + '\n', '\n').split('\n').map(l => l.replace(/#.*$/, '').trim()).filter(Boolean).join(' ');
    if (rest !== "error_log /tmp/error.log warn; events {} http { log_format probe '$msec|$remote_addr|$request|$http_host|$host|$http_x_forwarded_for|$proxy_add_x_forwarded_for|$upstream_addr|$upstream_status|$status'; access_log /tmp/access.log probe; }") probs.push('nginx.conf에 덧붙인 줄이 기대와 다름: ' + rest);
  }
  code.split('\n').forEach(l => { const w = Array.from(l).reduce((a, ch) => a + (ch.charCodeAt(0) > 0x7f ? 2 : 1), 0); if (w > 75) probs.push('코드 줄이 75칸을 넘음(' + w + '): ' + l); });
  if (!probs.length) ok++; else console.log('다름: ' + k + '\n   ' + probs.join('\n   '));
}
console.log('일치 ' + ok + ' / ' + n);
