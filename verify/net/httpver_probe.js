// "HTTP/1.1, 2, 3" 실습의 모든 조합(버전 3 × 파일 수 6·30·60 × 유실 2 = 18)을 실제 nginx와 실제 브라우저(크로미움)로 실행한다.
// 전부 Docker 네트워크 labv-httpver-net(172.30.62.0/24) 안에서 돈다.
//  - 서버(.10): nginx 1.27. 포트 8441은 HTTP/1.1만, 8442는 HTTP/2(http2 on), 8443은 HTTP/3(listen 8443 quic)와 HTTP/2. 모두 TLS 1.3, 자체 서명 인증서.
//          파일은 1000바이트짜리 60개(/f/1.bin ~ /f/60.bin). 접근 로그에 요청마다 클라이언트 포트를 남겨 연결 수를 센다.
//  - 브라우저(.100): mcr.microsoft.com/playwright 이미지의 크로미움(창 없이). verify/net/httpver_client.js가 조종한다.
//          나가는 패킷에 tc netem으로 지연을 넣어 왕복 한 번이 RTT(ms)가 되게 하고, 시간을 RTT로 나눠 "왕복 몇 번"인지 센다.
//          유실은 브라우저 쪽 컨테이너의 iptables로 "서버에서 온 1000바이트 이상 패킷 가운데 첫 번째 하나"를 버려서 만든다.
// 사용: node verify/net/httpver_probe.js [되풀이 횟수(기본 3)] [왕복 시간 ms(기본 500)]     결과는 verify/net/httpver_probe.out.txt
// 한 줄의 모양: ver|n|loss => proto=받은 프로토콜|conns=요청이 지나간 연결 수|setup=페이지를 처음 열 때 연결을 맺는 데 든 왕복 수(크로미움이 잰 connectEnd - connectStart)|queued=요청을 보내기 전에 빈 연결을 기다린 왕복 수(가장 오래 기다린 파일)|rounds=마지막 파일까지 왕복 수|late=유실 없는 실행보다 늦게 끝난 파일 수|dropped=버린 패킷 수|times=파일별 끝난 시각(ms)
//   되풀이마다 한 줄씩 쓴다(줄 끝의 rep=몇 번째).
const fs = require('fs'), path = require('path'), cp = require('child_process');
const OUT = path.join(__dirname, '..', 'out', 'httpver'), NET = 'labv-httpver-net', S = '172.30.62.', N = 'labv-httpver-', RTT = +process.argv[3] || 500, REPS = +process.argv[2] || 3;
const env = Object.assign({}, process.env, { MSYS_NO_PATHCONV: '1', MSYS2_ARG_CONV_EXCL: '*' });
const sh = (cmd, args) => cp.execFileSync(cmd, args, { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 26 });
const quiet = (cmd, args) => { try { return sh(cmd, args); } catch (e) { return ''; } };
const unix = p => p.replace(/\\/g, '/');
function cleanup() { ['nginx', 'client'].forEach(n => quiet('docker', ['rm', '-f', N + n])); quiet('docker', ['network', 'rm', NET]); }
const LOC = '    location / { root /var/www; add_header Access-Control-Allow-Origin * always; add_header Timing-Allow-Origin * always; add_header Cache-Control no-store always; }\n';
const CONF = "events {}\nhttp {\n  log_format lab 'NGX uri=$uri proto=$server_protocol rport=$remote_port conn=$connection reqs=$connection_requests run=$arg_r';\n  access_log /dev/stdout lab;\n" +
  '  ssl_certificate /etc/nginx/certs/shop.example.crt;\n  ssl_certificate_key /etc/nginx/certs/shop.example.key;\n  ssl_protocols TLSv1.3;\n  keepalive_requests 100000;\n' +
  '  server {\n    listen 8441 ssl;                 # HTTP/1.1만\n' + LOC + '  }\n' +
  '  server {\n    listen 8442 ssl;\n    http2 on;                        # HTTP/2\n' + LOC + '  }\n' +
  '  server {\n    listen 8443 ssl;\n    listen 8443 quic reuseport;      # HTTP/3는 UDP 위의 QUIC\n    http2 on;\n' + LOC + '  }\n}\n';

(async () => {
  cleanup(); fs.rmSync(OUT, { recursive: true, force: true });
  ['certs', 'www/f'].forEach(d => fs.mkdirSync(path.join(OUT, d), { recursive: true }));
  fs.writeFileSync(path.join(OUT, 'nginx.conf'), CONF);
  fs.writeFileSync(path.join(OUT, 'www', 'index.html'), '<!doctype html><title>httpver</title>');
  for (let i = 1; i <= 60; i++) fs.writeFileSync(path.join(OUT, 'www/f', i + '.bin'), Buffer.alloc(1000, 97 + (i % 26)));
  const out = []; let raw = '', ngx = '';
  try {
    sh('docker', ['network', 'create', '--subnet', S + '0/24', NET]);
    const spki = sh('docker', ['run', '--rm', '-v', unix(path.join(OUT, 'certs')) + ':/c', '--entrypoint', 'sh', 'nginx:1.27-alpine', '-c', 'apk add --no-cache openssl >/dev/null 2>&1; openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 10 -subj /CN=shop.example -addext subjectAltName=DNS:shop.example -keyout /c/shop.example.key -out /c/shop.example.crt 2>/dev/null && chmod 644 /c/* && openssl x509 -in /c/shop.example.crt -pubkey -noout | openssl pkey -pubin -outform der | openssl dgst -sha256 -binary | base64']).trim();
    sh('docker', ['run', '-d', '--name', N + 'nginx', '--network', NET, '--ip', S + '10', '-v', unix(path.join(OUT, 'nginx.conf')) + ':/etc/nginx/nginx.conf:ro', '-v', unix(path.join(OUT, 'certs')) + ':/etc/nginx/certs:ro', '-v', unix(path.join(OUT, 'www')) + ':/var/www:ro', 'nginx:1.27-alpine']);
    const r = cp.spawnSync('docker', ['run', '--rm', '--name', N + 'client', '--network', NET, '--ip', S + '100', '--user', 'root', '--cap-add', 'NET_ADMIN', '-e', 'RTT=' + RTT, '-e', 'SPKI=' + spki, '-e', 'REPS=' + REPS, '-e', 'SERVER=' + S + '10',
      '-v', unix(__dirname) + ':/probe:ro', 'mcr.microsoft.com/playwright:v1.62.1-noble', 'sh', '-c',
      '(apt-get update -qq && apt-get install -y -qq iproute2 iptables) >/tmp/apt.log 2>&1 || { tail -5 /tmp/apt.log; echo APT-FAIL; exit 9; }\n' +
      'echo "PKG $(dpkg-query -W -f \'${Package} ${Version} \' iproute2 iptables)"\n' +
      'tc qdisc add dev eth0 root netem delay ' + RTT + 'ms || { echo TC-FAIL; exit 8; }\nping -c 1 -W 3 ' + S + '10 >/dev/null\n' +
      'iptables -A INPUT -p tcp --sport 1 -m length --length 1000:65535 -m statistic --mode nth --every 1000000 --packet 0 -j DROP && iptables -F INPUT || { echo IPTABLES-FAIL; exit 7; }\n' +
      'node /probe/httpver_client.js'], { encoding: 'utf8', env, maxBuffer: 1 << 27, timeout: 3600000 });
    raw = (r.stdout || '') + (r.stderr || '');
    ngx = cp.spawnSync('docker', ['logs', N + 'nginx'], { encoding: 'utf8', maxBuffer: 1 << 27 }).stdout || '';
    const nginxV = sh('docker', ['exec', N + 'nginx', 'sh', '-c', 'nginx -v 2>&1']).trim();
    const res = raw.split('\n').filter(l => l.startsWith('RES ')).map(l => JSON.parse(l.slice(4)));
    if (!res.length) throw new Error('결과 없음:\n' + raw.slice(-3000));
    const rtOf = x => Math.floor((x + 10) / RTT);   // 지연은 RTT보다 짧아질 수 없고 처리 시간만큼 길어지므로 내림한다(10ms의 오차는 봐준다)
    out.push('# ' + nginxV + ' | ' + res[0].browser + ' (playwright v1.62.1 이미지, --headless=new) | ' + (raw.split('\n').filter(l => l.startsWith('PKG '))[0] || '') + ' | 왕복 ' + RTT + 'ms(tc netem), 파일 1000바이트, 되풀이 ' + REPS + '회');
    raw.split('\n').filter(l => l.startsWith('ERR ')).forEach(l => out.push('# 오류: ' + l));
    for (const x of res) {
      const ports = new Set(ngx.split('\n').filter(l => l.includes('run=' + x.tag)).map(l => (l.match(/rport=(\d+)/) || [])[1]));
      const base = res.filter(b => b.ver === x.ver && b.n === x.n && !b.loss && b.rep === x.rep)[0];   // 같은 되풀이의 유실 없는 실행
      const late = base ? x.times.filter((t, i) => t > base.times[i] + RTT / 2).length : -1;
      out.push([x.ver, x.n, x.loss].join('|') + ' => proto=' + x.protos.join(',') + '|conns=' + ports.size + '|setup=' + rtOf(x.nav.connect) + '|navproto=' + x.nav.p + '|queued=' + rtOf(x.queued[x.queued.length - 1]) + '|rounds=' + rtOf(x.times[x.times.length - 1]) + '|late=' + (x.loss ? late : 0) + '|dropped=' + x.dropped + '|bytes=' + x.bytes.join(',') + '|times=' + x.times.join(',') + '|rep=' + x.rep);
    }
    out.push('# nginx 설정: ' + CONF.replace(/\s+/g, ' '));
  } finally { cleanup(); }
  fs.writeFileSync(path.join(__dirname, 'httpver_probe.out.txt'), out.join('\n') + '\n');
  console.log(out.map(l => l.slice(0, 400)).join('\n'));
})().catch(e => { console.error(e); cleanup(); process.exit(1); });
