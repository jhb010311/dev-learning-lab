// "재시도와 멱등성" 실습(idem)의 아흔 가지 조합을 실제로 보낸다. 사용: node verify/spring/idem_run.js → verify/spring/idem_probe.out.txt
// 실제로 도는 것 (모두 Docker 네트워크 labv-idem-net, 172.30.91.0/24 안의 리눅스 컨테이너. 밖으로 여는 포트는 없다)
//   서버       : 스프링 부트 4.1.1 서버(src/IdemOrderApp.java, 스프링 MVC와 내장 톰캣, 주문은 H2 메모리 DB). 컨테이너 labv-idem-server, 8080번 포트
//   클라이언트 : curl(curlimages/curl 컨테이너). 화면의 요청(요청 줄, 헤더, 본문)을 실습 파일의 code()에서 그대로 뽑아 보낸다.
//                화면의 "응답이 3초 안에 오지 않으면 같은 요청을 그대로 다시 보낸다"는 curl의 --max-time 3 --retry 5 로 한다(다시 보내기 전에 1초 쉰다: --retry-delay 1).
//   유실       : 서버 컨테이너의 네트워크 안에서 리눅스 커널의 방화벽(iptables)이 패킷을 실제로 버린다(DROP).
//                처음 n개의 연결에 표시를 하고(연결의 첫 SYN에 quota + CONNMARK. TCP가 같은 연결의 SYN을 다시 보내도 한 번만 센다), 표시된 연결에서
//                  "요청 유실"은 서버로 들어오는 데이터 패킷(PSH)을, "응답 유실"은 서버에서 나가는 데이터 패킷(PSH)을 버린다.
//                연결을 맺는 패킷(SYN, ACK)은 지나가므로 TCP 연결은 맺어지고, HTTP 요청이나 응답을 실은 패킷만 사라진다.
//   iptables는 받아 둔 이미지에 없어서, node:22-alpine에 알파인 공식 저장소의 iptables 패키지를 넣은 이미지(labv-fw-iptables)를 만들어 쓴다(이미 있으면 다시 만들지 않는다).
// 조합마다 적는 것: 서버가 받은 연결 수(방화벽이 센 새 연결 수 = 클라이언트가 보낸 횟수), curl이 다시 보낸 횟수와 마지막에 받은 응답,
//   서버 프로그램에 닿은 요청 수, 실제로 실행한 횟수, 요청마다 한 일과 응답, 남은 주문, 저장된 멱등키, 방화벽이 버린 패킷 수.
const fs = require('fs'), path = require('path'), cp = require('child_process');
const { load, combos } = require('../model_rows.js');
const JDK = 'E:/dev/jdk-21.0.12.1+1/bin', LIBS = 'E:/dev/java-interview-lab/verify/spring/libs';
const root = path.join(__dirname, '..', '..'), out = path.join(root, 'verify', 'out', 'idem'), src = path.join(__dirname, 'src');
const NET = 'labv-idem-net', SUBNET = '172.30.91.0/24', SERVER_IP = '172.30.91.10', JRE = 'eclipse-temurin:21-jre', FW = 'labv-fw-iptables', CURL = 'curlimages/curl:latest';
const SERVER = 'labv-idem-server', FWC = 'labv-idem-fw', SYN_LEN = 60;
const sh = (cmd, args, o) => cp.execFileSync(cmd, args, Object.assign({ encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }, o || {}));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const lesson = load('idem');

// 화면의 코드에서 HTTP 요청을 뽑는다: 첫 줄은 요청 줄, 빈 줄 전까지 헤더, 그 뒤가 본문. "// 클라이언트" 주석부터는 요청이 아니다.
function screenRequest(c) {
  const code = lesson.code(c), i = code.indexOf('\n// 클라이언트');
  if (i < 0) throw new Error('화면 코드의 모양이 달라졌다');
  const [head, body] = code.slice(0, i).split('\n\n'), hl = head.split('\n'), m = /^(GET|PUT|DELETE|POST|PATCH) (\S+) HTTP\/1\.1$/.exec(hl[0]);
  if (!m) throw new Error('요청 줄을 읽지 못함: ' + hl[0]);
  return { method: m[1], path: m[2], headers: hl.slice(1).filter(Boolean), body: (body || '').trim() };
}
const cleanup = () => { try { sh('docker', ['rm', '-f', FWC, SERVER]); } catch (e) { /* 없으면 그만 */ } try { sh('docker', ['network', 'rm', NET]); } catch (e) { /* 없으면 그만 */ } };
const admin = (method, p) => sh('docker', ['exec', SERVER, 'curl', '-s', '--max-time', '5', '-X', method, 'http://localhost:8080' + p]).trim();
const fw = a => sh('docker', ['exec', FWC, 'iptables'].concat(a)).trim();
const kv = t => { const o = {}; t.split('|').forEach(p => { const i = p.indexOf('='); o[p.slice(0, i)] = p.slice(i + 1); }); return o; };

(async () => {
  fs.mkdirSync(path.join(out, 'req'), { recursive: true });
  sh(JDK + '/javac', ['-encoding', 'UTF-8', '-parameters', '-proc:none', '-cp', LIBS + '/*', '-d', out, path.join(src, 'IdemOrderApp.java')], { stdio: 'inherit' });
  const lines = [], t00 = Date.now();
  cleanup();
  try {
    if (!sh('docker', ['images', '-q', FW]).trim()) sh('docker', ['build', '-t', FW, '-'], { input: 'FROM node:22-alpine\nRUN apk add --no-cache iptables\n', stdio: ['pipe', 'pipe', 'pipe'] });
    sh('docker', ['network', 'create', '--subnet', SUBNET, NET]);
    sh('docker', ['run', '-d', '--name', SERVER, '--network', NET, '--ip', SERVER_IP, '-v', LIBS + ':/libs:ro', '-v', out.replace(/\\/g, '/') + ':/classes:ro', JRE, 'java', '-Dfile.encoding=UTF-8', '-Dstdout.encoding=UTF-8', '-cp', '/libs/*:/classes', 'IdemOrderApp']);
    sh('docker', ['run', '-d', '--name', FWC, '--network', 'container:' + SERVER, '--cap-add', 'NET_ADMIN', FW, 'sleep', 'infinity']);
    let up = false; for (let i = 0; i < 120 && !up; i++) { try { up = /^reset$/.test(admin('POST', '/admin/reset')); } catch (e) { await sleep(500); } }
    if (!up) throw new Error('서버 기동 실패\n' + sh('docker', ['logs', SERVER]));
    const boot = kv(admin('GET', '/admin/state')).boot, jre = sh('docker', ['exec', SERVER, 'sh', '-c', 'java -version 2>&1 | head -1; uname -sr']).trim().split('\n');
    const curlV = sh('docker', ['run', '--rm', CURL, '--version']).split('\n')[0].split(' ').slice(0, 2).join(' ');

    for (const c of combos(lesson, { n: [1, 2, 3] })) {
      const k = c.m + '|' + c.lost + '|' + c.n + '|' + c.key, rq = screenRequest(c), losses = c.lost === 'none' ? 0 : c.n;
      admin('POST', '/admin/reset');
      fw(['-F', 'INPUT']); fw(['-F', 'OUTPUT']);
      // 연결 표시(connmark)의 둘째 비트(0x2)는 "이미 센 연결", 첫째 비트(0x1)는 "데이터를 버릴 연결"이다.
      // 규칙 1: 아직 세지 않은 연결의 SYN 가운데 처음 losses개에 0x1을 붙인다(SYN 하나가 60바이트이므로 quota를 60 × losses + 30으로 주면 정확히 losses개만 걸린다).
      // 규칙 2: 아직 세지 않은 연결의 SYN에 0x2를 붙인다. 이 규칙에 걸린 패킷 수가 서버가 받은 연결 수다(TCP가 SYN을 다시 보내도 한 번만 센다).
      // 규칙 3: 들어온 SYN 패킷을 모두 센다(다시 보낸 SYN이 있었는지 보려는 것).
      if (losses) fw(['-A', 'INPUT', '-i', 'eth0', '-p', 'tcp', '--dport', '8080', '--syn', '-m', 'connmark', '--mark', '0x0/0x2', '-m', 'quota', '--quota', String(SYN_LEN * losses + SYN_LEN / 2), '-j', 'CONNMARK', '--or-mark', '0x1']);
      fw(['-A', 'INPUT', '-i', 'eth0', '-p', 'tcp', '--dport', '8080', '--syn', '-m', 'connmark', '--mark', '0x0/0x2', '-j', 'CONNMARK', '--or-mark', '0x2']);
      fw(['-A', 'INPUT', '-i', 'eth0', '-p', 'tcp', '--dport', '8080', '--syn']);
      if (c.lost === 'req') fw(['-A', 'INPUT', '-i', 'eth0', '-p', 'tcp', '--dport', '8080', '--tcp-flags', 'PSH', 'PSH', '-m', 'connmark', '--mark', '0x1/0x1', '-j', 'DROP']);
      if (c.lost === 'res') fw(['-A', 'OUTPUT', '-o', 'eth0', '-p', 'tcp', '--sport', '8080', '--tcp-flags', 'PSH', 'PSH', '-m', 'connmark', '--mark', '0x1/0x1', '-j', 'DROP']);
      fs.writeFileSync(path.join(out, 'req', 'body.json'), rq.body);
      const args = ['run', '--rm', '--network', NET, '-v', path.join(out, 'req').replace(/\\/g, '/') + ':/req:ro', CURL, '-sS', '--http1.1', '-X', rq.method, 'http://' + SERVER_IP + ':8080' + rq.path];
      rq.headers.forEach(h => args.push('-H', h));
      if (rq.body) args.push('--data-binary', '@/req/body.json');
      args.push('--max-time', '3', '--retry', '5', '--retry-delay', '1', '-o', '/dev/null', '-w', 'HTTP=%{http_code}|RETRIES=%{num_retries}');
      const r = cp.spawnSync('docker', args, { encoding: 'utf8', timeout: 120000 });
      const w = kv(r.stdout.trim()), timeouts = (r.stderr.match(/Operation timed out after \d+ milliseconds/g) || []).map(x => /(\d+) ms|after (\d+)/.exec(x)[2]);
      const st = kv(admin('GET', '/admin/state'));
      const tbl = fw(['-L', '-v', '-n', '-x']).split('\n'), syn = tbl.find(x => /flags:0x17\/0x02/.test(x) && /CONNMARK or 0x2/.test(x)).trim().split(/\s+/), synAll = tbl.find(x => /flags:0x17\/0x02/.test(x) && !/CONNMARK/.test(x)).trim().split(/\s+/), drop = tbl.find(x => /DROP/.test(x));
      lines.push(k + ' => request=' + rq.method + ' ' + rq.path + ' [' + rq.headers.join(', ') + '] ' + rq.body + '|sent=' + syn[0] + '|synBytes=' + syn[1] + '|synPackets=' + synAll[0] + '|curlRetries=' + w.RETRIES + '|timeoutsMs=' + timeouts.join(',') + '|final=' + w.HTTP + '|curlExit=' + r.status
        + '|arrived=' + st.arrived + '|executed=' + st.executed + '|orders=' + st.orders + '|keys=' + st.keys + '|log=' + st.log + '|dropped=' + (drop ? drop.trim().split(/\s+/)[0] : '0'));
      console.log('[' + Math.round((Date.now() - t00) / 1000) + 's] ' + lines[lines.length - 1]);
    }
    const head = ['# spring boot ' + boot + ' | server image ' + JRE + ' (' + jre[0] + ') | kernel ' + jre[1] + ' | client ' + curlV + ' (' + CURL + ') --max-time 3 --retry 5 --retry-delay 1 | ' + fw(['--version']) + ' | network ' + NET + ' ' + SUBNET];
    fs.writeFileSync(path.join(__dirname, 'idem_probe.out.txt'), head.concat(lines).join('\n') + '\n');
    console.log(head[0] + '\n' + lines.length + ' combos');
  } finally { cleanup(); }
})().catch(e => { console.error(e); process.exit(1); });
