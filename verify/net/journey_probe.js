// "주소 입력부터 응답까지" 실습의 모든 단계를 실제 소프트웨어로 실행한다. 전부 Docker 네트워크 labv-journey-net(172.30.61.0/24) 안에서 돈다.
//  - DNS 서버: dnsmasq 두 대. .53은 shop.example을 nginx(.10)로, .54는 CDN 역할의 캐싱 서버(.20)로 답한다(CDN을 쓰는 도메인). 질의를 로그로 남긴다.
//  - nginx 1.27(.10): 화면의 설정 그대로. 443에서 TLS를 풀고, /static/은 직접 응답, 나머지는 스프링 부트(.30:8080)로 넘기며 X-Forwarded-For를 붙인다.
//  - CDN 역할(.20): nginx 1.27의 proxy_cache. 미리 한 번 요청해 logo.png의 사본을 보관해 둔다. 상용 CDN이 아니다.
//  - 애플리케이션 서버(.30): verify/spring/src/JourneyProbe.java (스프링 부트, 내장 톰캣, HikariCP, MySQL은 공용 lab-mysql의 lab_journey).
//  - 브라우저 역할: curl 8.22(curlimages/curl). 컨테이너의 나가는 패킷에 tc netem으로 100ms 지연을 넣어 왕복 한 번이 100ms가 되게 하고,
//    curl이 잰 시간(이름 해석, TCP 연결, TLS, 첫 바이트)을 100ms로 나눠 "왕복 몇 번"인지 센다. resolv.conf는 dnsmasq를 직접 가리킨다.
//    실행 A(curl 프로세스 하나, 요청 여섯 개): ①첫 요청 ②바로 다시 ③70초 걸리는 느린 파일(같은 연결) ④다시 ⑤Connection: close를 붙여 ⑥다시
//       ① = DNS 캐시 없음·연결 없음   ② = DNS 캐시 있음·연결 재사용   ④ = curl의 DNS 캐시(60초)가 지났지만 연결은 남아 있음
//       ⑥ = 연결이 닫혀 새로 연결. 이때 DNS 질의가 다시 나가면 ④의 시점에 DNS 캐시가 비어 있었다는 증거가 된다.
//    실행 B(프로세스 하나, 요청 두 개): ①Connection: close를 붙여 ②다시 → ② = DNS 캐시 있음·새 연결
//    TLS 세션 재사용은 끈다(--no-sessionid). 새 연결마다 인증서를 주고받는 전체 핸드셰이크를 하게 하기 위해서다.
//    이것을 동적 페이지(/orders), 정적 파일(/static/logo.png), CDN으로 받는 정적 파일에 대해 각각 한다.
// 사용: node verify/net/journey_probe.js     결과는 verify/net/journey_probe.out.txt
// 한 줄의 모양: what|dns|conn|cdn => dnsq=DNS 질의가 나갔는지|tcp=새 TCP 연결|tls=TLS 핸드셰이크|rt=왕복 수(DNS,TCP,TLS,요청과 응답. 마지막 것은 서버가 처리한 시간 server-ms를 빼고 센다)|edge=CDN 서버의 판단|nginx=nginx(.10)에 요청이 왔는지|upstream=nginx가 뒤로 넘겼는지|app=스프링 서버 안의 순서|code=상태|ms=curl이 잰 시간
const fs = require('fs'), path = require('path'), cp = require('child_process');
const ROOT = path.join(__dirname, '..', '..'), OUT = path.join(ROOT, 'verify', 'out', 'journey'), NET = 'labv-journey-net', S = '172.30.61.', N = 'labv-journey-';
const J = 'E:/dev/jdk-21.0.12.1+1/bin/', LIBS = 'E:/dev/java-interview-lab/verify/spring/libs', RTT = 100, REPS = 2;
const env = Object.assign({}, process.env, { MSYS_NO_PATHCONV: '1', MSYS2_ARG_CONV_EXCL: '*' });
const sh = (cmd, args) => cp.execFileSync(cmd, args, { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 26 });
const quiet = (cmd, args) => { try { return sh(cmd, args); } catch (e) { return ''; } };
const logs = name => { const r = cp.spawnSync('docker', ['logs', N + name], { encoding: 'utf8', maxBuffer: 1 << 26 }); return (r.stdout || '') + (r.stderr || ''); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const unix = p => p.replace(/\\/g, '/');
const NAMES = ['dns1', 'dns2', 'nginx', 'edge', 'app', 'c1', 'c2', 'c3', 'c4', 'c5', 'c6'];
function cleanup() { NAMES.forEach(n => quiet('docker', ['rm', '-f', N + n])); quiet('docker', ['network', 'rm', NET]); }
async function waitFor(what, test, tries) { for (let i = 0; i < (tries || 120); i++) { if (test()) return; await sleep(500); } throw new Error('준비되지 않음: ' + what); }

const SERVER = '    listen 443 ssl;\n    server_name shop.example;\n    ssl_certificate     /etc/nginx/certs/shop.example.crt;\n    ssl_certificate_key /etc/nginx/certs/shop.example.key;\n    keepalive_timeout 300s;\n    location = /static/slow.bin { root /var/www; limit_rate 100; }   # 70초쯤 걸리는 느린 파일(시험용, 7000바이트를 초당 100바이트로)\n';
const LOGF = "  log_format lab 'NGX uri=$request_uri status=$status upstream=$upstream_addr conn=$connection reqs=$connection_requests tls=$ssl_protocol remote=$remote_addr cache=$upstream_cache_status time=$request_time';\n  access_log /dev/stdout lab;\n";
const ORIGIN_CONF = 'events {}\nhttp {\n' + LOGF + '  server {\n' + SERVER + '    location /static/ {                  # 정적 파일은 직접 응답\n        root /var/www;\n    }\n    location / {                         # 나머지는 애플리케이션 서버로 전달\n        proxy_pass http://' + S + '30:8080;\n        proxy_set_header X-Forwarded-For $remote_addr;\n    }\n  }\n}\n';
const EDGE_CONF = 'events {}\nhttp {\n' + LOGF + '  proxy_cache_path /var/cache/nginx/edge keys_zone=edge:1m;\n  server {\n' + SERVER + '    location / {\n        proxy_pass https://' + S + '10;\n        proxy_set_header Host shop.example;\n        proxy_cache edge;\n        proxy_cache_key $request_uri;\n        proxy_cache_valid 200 10m;\n        add_header X-Cache $upstream_cache_status always;\n    }\n  }\n}\n';

// 브라우저 역할의 컨테이너 하나: 준비(tc, resolv.conf) 뒤 curl 프로세스 하나를 실행하고 표준 출력과 -v 출력을 돌려준다
function client(name, ip, dns, web, curlArgs) {
  const W = 'LABW code=%{http_code} conns=%{num_connects} dns=%{time_namelookup} tcp=%{time_connect} tls=%{time_appconnect} pre=%{time_pretransfer} first=%{time_starttransfer} total=%{time_total} ip=%{remote_ip} xcache=%header{x-cache}\\n';
  const script = 'apk add --no-cache iproute2-tc >/dev/null 2>&1 || { echo APK-FAIL; exit 9; }\necho "nameserver ' + dns + '" > /etc/resolv.conf\ntc qdisc add dev eth0 root netem delay ' + RTT + 'ms || { echo TC-FAIL; exit 8; }\n' +
    'ping -c 1 -W 3 ' + dns + ' >/dev/null; ping -c 1 -W 3 ' + web + ' >/dev/null\n' +   // 같은 네트워크 안이라 처음 보내는 패킷 앞에 ARP 왕복이 한 번 더 낀다. 재기 전에 이웃의 주소를 알아 둔다
    'curl ' + curlArgs.replace(/@W/g, "-4 -sS -v --no-sessionid --cacert /certs/shop.example.crt -w '" + W + "'") + ' >/tmp/out 2>/tmp/err\necho "EXIT $?"\ncat /tmp/out\necho ===ERR\ncat /tmp/err\n';
  return new Promise((resolve, reject) => cp.execFile('docker', ['run', '--rm', '--name', N + name, '--network', NET, '--ip', ip, '--user', 'root', '--cap-add', 'NET_ADMIN', '--entrypoint', 'sh', '-v', unix(path.join(OUT, 'certs')) + ':/certs:ro', 'curlimages/curl', '-c', script],
    { encoding: 'utf8', env, maxBuffer: 1 << 26 }, (e, so, se) => e ? reject(new Error(name + ': ' + (se || so || e.message))) : resolve(so)));
}
// 걸린 시간을 왕복 수로 바꾼다. 지연은 100ms보다 짧아질 수 없고 서버가 일하는 시간만큼 길어지므로, 100ms의 배수에서 내림한다(10ms의 측정 오차는 봐준다)
const rtOf = x => Math.floor((x + 10) / RTT);
// curl 출력에서 요청마다의 값과, 그 요청 앞에 curl이 한 일(-v의 글)을 뽑는다
function parse(text) {
  const [o, err] = text.split('===ERR\n');
  if (!/EXIT 0/.test(o)) throw new Error('curl 실패: ' + text.slice(0, 600));
  const rows = o.split('\n').filter(l => l.startsWith('LABW ')).map(l => { const r = {}; l.slice(5).split(' ').forEach(p => { const i = p.indexOf('='); r[p.slice(0, i)] = p.slice(i + 1); }); return r; });
  const segs = err.split(/^> GET .*$/m).slice(0, rows.length);
  rows.forEach((r, i) => {
    const s = segs[i] || '', ms = k => Math.round(parseFloat(r[k]) * 1000);
    // curl은 DNS 캐시에서 찾았을 때도 was resolved를 찍으므로, 캐시에서 찾았다는 줄이 없을 때만 새로 물은 것으로 본다
    r.cached = /found in DNS cache/.test(s); r.resolved = !r.cached && /was resolved/.test(s); r.reused = /Re-?using existing/i.test(s); r.handshake = /SSL connection using/.test(s);
    r.ms = { dns: ms('dns'), tcp: ms('tcp'), tls: ms('tls'), pre: ms('pre'), first: ms('first'), total: ms('total') };
    r.newconn = r.conns === '1';
    r.rt = r.newconn ? [r.ms.dns, r.ms.tcp - r.ms.dns, r.ms.tls - r.ms.tcp, r.ms.first - r.ms.pre].map(rtOf) : [0, 0, 0, rtOf(r.ms.first - r.ms.pre)];
    r.verbose = s.split('\n').filter(l => /^\* /.test(l) && /resolved|DNS cache|Re-?using|Connected to|SSL connection using|IPv4/i.test(l)).map(l => l.trim()).join(' ');
  });
  return rows;
}

(async () => {
  cleanup(); fs.rmSync(OUT, { recursive: true, force: true });
  ['certs', 'classes', 'www/static', 'edgewww/static'].forEach(d => fs.mkdirSync(path.join(OUT, d), { recursive: true }));
  fs.writeFileSync(path.join(OUT, 'origin.conf'), ORIGIN_CONF); fs.writeFileSync(path.join(OUT, 'edge.conf'), EDGE_CONF);
  fs.writeFileSync(path.join(OUT, 'www/static/logo.png'), Buffer.from('89504e470d0a1a0a' + '00'.repeat(200), 'hex'));
  fs.writeFileSync(path.join(OUT, 'www/static/slow.bin'), 'x'.repeat(7000)); fs.writeFileSync(path.join(OUT, 'edgewww/static/slow.bin'), 'x'.repeat(7000));
  const out = [];
  try {
    sh('docker', ['network', 'create', '--subnet', S + '0/24', NET]);
    // 인증서(자체 서명, shop.example)는 nginx 이미지 안의 openssl로 만든다
    sh('docker', ['run', '--rm', '-v', unix(path.join(OUT, 'certs')) + ':/c', '--entrypoint', 'sh', 'nginx:1.27-alpine', '-c', 'apk add --no-cache openssl >/dev/null 2>&1; openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj /CN=shop.example -addext subjectAltName=DNS:shop.example -keyout /c/shop.example.key -out /c/shop.example.crt 2>/dev/null && chmod 644 /c/*']);
    // MySQL: 공용 컨테이너를 켜기만 한다
    if (!/true/.test(quiet('docker', ['inspect', '-f', '{{.State.Running}}', 'lab-mysql']))) sh('docker', ['start', 'lab-mysql']);
    await waitFor('lab-mysql', () => /1/.test(quiet('docker', ['exec', 'lab-mysql', 'mysql', '-uroot', '-plabtest', '-N', '-e', 'select 1'])));
    sh('docker', ['exec', 'lab-mysql', 'mysql', '-uroot', '-plabtest', '-e', 'create database if not exists lab_journey character set utf8mb4']);
    // 애플리케이션 서버
    cp.execFileSync(J + 'javac', ['-encoding', 'UTF-8', '-parameters', '-cp', LIBS + '/*', '-d', path.join(OUT, 'classes'), path.join(ROOT, 'verify', 'spring', 'src', 'JourneyProbe.java')], { stdio: 'inherit' });
    sh('docker', ['run', '-d', '--name', N + 'app', '--network', NET, '--ip', S + '30', '--add-host', 'host.docker.internal:host-gateway', '-v', LIBS + ':/libs:ro', '-v', unix(path.join(OUT, 'classes')) + ':/app:ro', 'eclipse-temurin:21-jre',
      'java', '-Dfile.encoding=UTF-8', '-Dstdout.encoding=UTF-8', '-cp', '/libs/*:/app', 'JourneyProbe', '--server.port=8080', '--spring.datasource.url=jdbc:mysql://host.docker.internal:3307/lab_journey?allowPublicKeyRetrieval=true&useSSL=false&characterEncoding=UTF-8',
      '--spring.datasource.username=root', '--spring.datasource.password=labtest', '--logging.level.root=OFF']);
    const ngx = (name, ip, conf, www) => sh('docker', ['run', '-d', '--name', N + name, '--network', NET, '--ip', ip, '-v', unix(path.join(OUT, conf)) + ':/etc/nginx/nginx.conf:ro', '-v', unix(path.join(OUT, 'certs')) + ':/etc/nginx/certs:ro', '-v', unix(path.join(OUT, www)) + ':/var/www:ro', 'nginx:1.27-alpine']);
    ngx('nginx', S + '10', 'origin.conf', 'www'); ngx('edge', S + '20', 'edge.conf', 'edgewww');
    const dns = (name, ip, target) => sh('docker', ['run', '-d', '--name', N + name, '--network', NET, '--ip', ip, '--user', 'root', '--entrypoint', 'sh', 'curlimages/curl', '-c', 'apk add --no-cache dnsmasq >/dev/null 2>&1; dnsmasq -v | head -1; exec dnsmasq -k --no-resolv --no-hosts --log-queries --log-facility=- --address=/shop.example/' + target]);
    dns('dns1', S + '53', S + '10'); dns('dns2', S + '54', S + '20');
    await waitFor('스프링 부트', () => { const l = logs('app'); if (/Exception|Error/.test(l) && !/LAB READY/.test(l)) throw new Error(l.slice(-1500)); return /LAB READY/.test(l); }, 240);
    await waitFor('dnsmasq', () => /started/.test(logs('dns1')) && /started/.test(logs('dns2')));
    // 준비 요청: 스프링 쪽 첫 요청의 초기화와, CDN 역할 서버에 logo.png 사본 보관
    await waitFor('nginx', () => /200/.test(quiet('docker', ['exec', N + 'nginx', 'curl', '-sk', '-o', '/dev/null', '-w', '%{http_code}', 'https://127.0.0.1/orders'])));
    await waitFor('edge', () => /200/.test(quiet('docker', ['exec', N + 'edge', 'curl', '-sk', '-o', '/dev/null', '-w', '%{http_code}', 'https://127.0.0.1/static/logo.png'])));
    for (let i = 0; i < 30; i++) quiet('docker', ['exec', N + 'nginx', 'curl', '-sk', '-o', '/dev/null', 'https://127.0.0.1/orders']);   // 스프링 쪽을 데워 둔다
    const mark = { nginx: logs('nginx').split('\n').filter(l => l.startsWith('NGX')).length, app: logs('app').split('\n').filter(l => l.startsWith('LAB')).length };

    const A = u => '@W -o /dev/null ' + u + ' -o /dev/null ' + u + ' -o /dev/null https://shop.example/static/slow.bin -o /dev/null ' + u + " --next @W -H 'Connection: close' -o /dev/null " + u + ' --next @W -o /dev/null ' + u;
    const B = u => "@W -H 'Connection: close' -o /dev/null " + u + ' --next @W -o /dev/null ' + u;
    const API = 'https://shop.example/orders', STATIC = 'https://shop.example/static/logo.png';
    const cases = [['api', false, API, 'c1', 'c2', S + '53', S + '10'], ['static', false, STATIC, 'c3', 'c4', S + '53', S + '10'], ['static', true, STATIC, 'c5', 'c6', S + '54', S + '20']];
    // 실행 B 셋을 먼저 끝낸 뒤 실행 A 셋을 한다 (스프링 서버에 가는 요청이 겹치지 않게)
    // 전체를 REPS번 되풀이한다. 지연은 더해지기만 하므로(재전송 등), 조합마다 왕복 수의 합이 가장 작은 실행을 결과로 쓰고 모든 실행의 값을 reps-rt에 적는다
    const rawA = [], rawB = [];
    for (let rep = 0; rep < REPS; rep++) {
      rawB.push(await Promise.all(cases.map(([, , u, a, b, d, w]) => client(b, S + (100 + +b[1]), d, w, B(u)))));
      rawA.push(await Promise.all(cases.map(([, , u, a, b, d, w]) => client(a, S + (100 + +a[1]), d, w, A(u)))));
    }

    const ngxLines = logs('nginx').split('\n').filter(l => l.startsWith('NGX')).slice(mark.nginx), edgeLines = logs('edge').split('\n').filter(l => l.startsWith('NGX'));
    const appLines = logs('app').split('\n').filter(l => l.startsWith('LAB')), appNew = appLines.slice(mark.app);
    const dnsLog = { [S + '53']: logs('dns1'), [S + '54']: logs('dns2') };
    const kv = l => { const r = {}; l.split(' ').slice(1).forEach(p => { const i = p.indexOf('='); if (i > 0) r[p.slice(0, i)] = p.slice(i + 1); }); return r; };
    // 스프링 서버의 기록을 요청 단위로 묶는다 (동적 페이지를 요청하는 것은 c1, c2뿐이고 차례로 온다)
    const appReqs = []; appNew.forEach(l => { if (l.startsWith('LAB filter uri=')) appReqs.push([]); if (appReqs.length) appReqs[appReqs.length - 1].push(l); });
    out.push('# ' + sh('docker', ['exec', N + 'nginx', 'sh', '-c', 'nginx -v 2>&1']).trim() + ' | ' + appLines.filter(l => l.startsWith('LAB READY'))[0].slice(10) + ' | ' + (logs('dns1').match(/Dnsmasq version \S+/) || ['dnsmasq ?'])[0] + ' | ' + sh('docker', ['run', '--rm', 'curlimages/curl', '-V']).split('\n')[0].split(' ').slice(0, 2).join(' ') + ' | 나가는 패킷 지연 ' + RTT + 'ms(tc netem)');
    cases.forEach(([what, cdn, u, a, b, d], ci) => {
      const ras = rawA.map(x => parse(x[ci])), rbs = rawB.map(x => parse(x[ci])), ipA = S + (100 + +a[1]), ipB = S + (100 + +b[1]), uri = u.replace('https://shop.example', '');
      const q = ip => (dnsLog[d].match(new RegExp('query\\[A\\] shop\\.example from ' + ip.replace(/\./g, '\\.'), 'g')) || []).length;
      const server = (ip, idx) => {   // 그 클라이언트의 idx번째 요청(느린 파일 제외)이 nginx(.10)와 CDN 역할 서버, 스프링 서버에 남긴 기록
        const pick = lines => lines.filter(l => l.includes('remote=' + ip + ' ') && l.includes('uri=' + uri + ' '))[idx];
        const n = cdn ? null : pick(ngxLines), e = cdn ? pick(edgeLines) : null;
        return { nginx: n ? kv(n) : null, edge: e ? kv(e) : null };
      };
      const appSeq = (ip, i) => { const r = appReqs.filter(x => x[0].includes(' xff=' + ip + ' '))[i]; if (!r) return '-'; const f = kv(r[0]); return r.map(l => l.split(' ')[1]).join('>') + '(thread=' + f.thread.replace(/-\d+$/, '-N') + ',remote=' + f.remote + ',xff=' + f.xff + ',scheme=' + f.scheme + ',port=' + f.port + ',' + r.filter(l => /pool-active/.test(l)).map(l => l.split(' ').filter(p => /pool-active|rows=/.test(p)).join(',')).join(',') + ')'; };
      // 요청 → 설정 조합. 실행 A의 ①②④(느린 파일을 빼면 0, 1, 2번째), 실행 B의 ②(1번째)
      // (DNS 캐시, 연결 재사용, 어느 실행, 그 실행의 몇 번째 요청, 느린 파일을 뺀 순서)
      const map = [[false, false, 'a', 0, 0], [true, true, 'a', 1, 1], [false, true, 'a', 3, 2], [true, false, 'b', 1, 1]];
      map.forEach(([dnsC, conn, which, ti, idx0]) => {
        const tries = ras.map((_, rep) => {
          const r = (which === 'a' ? ras : rbs)[rep][ti], ip = which === 'a' ? ipA : ipB, idx = idx0 + rep * (which === 'a' ? 5 : 2);   // 실행 A는 느린 파일을 빼고 요청 5개, 실행 B는 2개
          const sv = server(ip, idx), n = sv.nginx, e = sv.edge, serverMs = Math.round(parseFloat((n || e).time) * 1000);   // 요청을 받은 서버(nginx)가 잰 처리 시간. 요청과 응답의 왕복 수를 셀 때 뺀다
          const rt = r.rt.slice(0, 3).concat(rtOf(r.ms.first - r.ms.pre - serverMs));
          return { rt, sum: rt.reduce((x, y) => x + y, 0), text: [what, dnsC, conn, cdn].join('|') + ' => dnsq=' + (r.resolved ? 1 : 0) + '|tcp=' + (r.newconn ? 1 : 0) + '|tls=' + (r.handshake ? 1 : 0) + '|rt=' + rt.join(',') + '|edge=' + (e ? e.cache : '-') + '|nginx=' + (n ? 1 : 0) + '|upstream=' + (n && n.upstream !== '-' ? 1 : 0) +
            '|app=' + (what === 'api' ? appSeq(ip, idx) : '-') + '|server-ms=' + serverMs + '|code=' + r.code + '|tlsver=' + ((n || e).tls) + '|reqs-on-conn=' + (n || e).reqs + '|ms=' + JSON.stringify(r.ms) + '|curl=' + r.verbose };
        });
        const best = tries.slice().sort((x, y) => x.sum - y.sum)[0];
        out.push(best.text + '|reps-rt=' + tries.map(t => t.rt.join(',')).join('/'));
      });
      // 덧붙이는 증거
      const slow = ras.map(r => r[2].ms.total), last = ras.map(r => r[5]);
      out.push('# ' + what + (cdn ? '+cdn' : '') + ' 실행 A ' + REPS + '회: dnsmasq가 ' + ipA + '에게서 받은 A 질의 ' + q(ipA) + '번(기대 ' + 2 * REPS + ': 실행마다 ①과 ⑥), 느린 파일 ' + slow.join('·') + 'ms, ⑥ 새 연결=' + last.map(r => r.newconn).join('·') + ' 이름 해석=' + last.map(r => r.resolved).join('·') + ' | 실행 B ' + REPS + '회: 질의 ' + q(ipB) + '번(기대 ' + REPS + '), ② 새 연결=' + rbs.map(r => r[1].newconn).join('·') + ' DNS 캐시 사용=' + rbs.map(r => r[1].cached).join('·'));
      if (q(ipA) !== 2 * REPS || q(ipB) !== REPS || slow.some(t => t < 61000) || last.some(r => !r.resolved)) out.push('# 경고: 위 줄이 기대와 다름');
      if (what === 'static') out.push('# ' + what + (cdn ? '+cdn' : '') + ': 이 요청들 동안 스프링 서버에 온 /static 요청 ' + appNew.filter(l => /filter uri=\/static/.test(l)).length + '개' + (cdn ? ', nginx(.10)에 ' + ipA + '·' + ipB + '가 보낸 요청 ' + ngxLines.filter(l => l.includes('remote=' + ipA + ' ') || l.includes('remote=' + ipB + ' ')).length + '개, CDN 역할 서버가 오리진에 보낸 logo.png 요청 ' + ngxLines.filter(l => l.includes('remote=' + S + '20 ') && l.includes('logo.png')).length + '개(준비 요청 뒤)' : ''));
    });
    out.push('# nginx 설정(.10): ' + ORIGIN_CONF.replace(/\s+/g, ' '));
  } finally { cleanup(); }
  fs.writeFileSync(path.join(__dirname, 'journey_probe.out.txt'), out.join('\n') + '\n');
  console.log(out.join('\n'));
})().catch(e => { console.error(e); process.exit(1); });
