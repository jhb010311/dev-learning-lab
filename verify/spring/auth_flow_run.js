// "세션과 JWT" 실습(auth)의 일흔두 가지 조합을 실제 소프트웨어로 실행한다. 사용: node verify/spring/auth_flow_run.js → verify/spring/auth_flow_probe.out.txt
// 실제로 도는 것
//   로드밸런서 : nginx 1.27(컨테이너 labv-auth-nginx, 127.0.0.1:19610). 조합마다 upstream 블록을 따로 두어 라운드 로빈이 첫 서버부터 시작한다.
//   서버       : 스프링 부트 4.1.1 서버 1~3대(포트마다 내장 톰캣 한 대). src/AuthSessionApp.java(세션), src/AuthJwtApp.java(JWT, 스프링 시큐리티 리소스 서버)
//   공용 저장소 : Redis 8(컨테이너 labv-auth-redis, 127.0.0.1:19640). 세션(스프링 세션)과 리프레시 토큰이 여기에 들어간다.
// 클라이언트(이 파일)는 실습의 줄거리대로만 움직인다: 0분에 로그인, 10분마다 요청, 25분에 관리자의 강제 로그아웃(설정했을 때),
//   JWT에서 401을 받으면 다시 로그인해야 하므로 멈춤, 리프레시 구성에서 401을 받으면 재발급을 요청하고 되면 원래 요청을 다시 보냄.
// 요청마다 적는 것: 받은 서버(서버가 붙인 X-Lab-Server, nginx가 붙인 X-Upstream), 응답 코드, 그 요청 동안 Redis가 받은 명령(INFO commandstats의 차이).
// 시간: 세션 쪽은 기다리지 않고 순서대로 보낸다(세션 유효 시간에 닿지 않는다는 실습의 가정). JWT 쪽은 서버의 시계를 분 단위로 돌린다(AuthJwtApp 참고).
const fs = require('fs'), path = require('path'), cp = require('child_process'), net = require('net'), http = require('http');
const { load, combos } = require('../model_rows.js');
const JDK = 'E:/dev/jdk-21.0.12.1+1/bin', L = 'E:/dev/java-interview-lab/verify/spring';
const root = path.join(__dirname, '..', '..'), out = path.join(root, 'verify', 'out', 'auth_flow'), src = path.join(__dirname, 'src');
const NGINX = 19610, REDIS = 19640, PORTS = { local: [19611, 19612, 19613], redis: [19621, 19622, 19623], jwt: [19631, 19632, 19633] }, NOSTARTER = 19624;
const CP = { local: L + '/libs/*', redis: [L + '/libs/*', L + '/libs-auth-redis/*', L + '/libs-auth-session/*'].join(';'), jwt: [L + '/libs/*', L + '/libs-oauth2/*', L + '/libs-auth-redis/*'].join(';'),
  nostarter: [L + '/libs/*', L + '/libs-auth-redis/*', L + '/libs-auth-session/spring-session-core-4.1.1.jar', L + '/libs-auth-session/spring-session-data-redis-4.1.1.jar'].join(';') };
const ID = 'user7', PW = 'lab-test-password-7';   // AuthSessionApp, AuthJwtApp의 시험 계정
const sh = (cmd, args, o) => cp.execFileSync(cmd, args, Object.assign({ encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }, o || {}));
const sleep = ms => new Promise(r => setTimeout(r, ms));

function req(port, method, p, headers, body) {
  return new Promise((res, rej) => {
    const r = http.request({ host: '127.0.0.1', port, method, path: p, agent: false, headers: Object.assign(body ? { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) } : {}, headers || {}) }, m => {
      let t = ''; m.setEncoding('utf8'); m.on('data', d => t += d); m.on('end', () => res({ status: m.statusCode, headers: m.headers, body: t }));
    });
    r.on('error', rej); r.setTimeout(90000, () => r.destroy(new Error('timeout'))); if (body) r.write(body); r.end();
  });
}
// Redis에 직접 묻는다(INFO, FLUSHALL). RESP 응답 가운데 한 덩어리 글(bulk string)과 한 줄 응답만 읽는다
function redisCmd(line) {
  return new Promise((res, rej) => {
    const s = net.connect(REDIS, '127.0.0.1'); let buf = Buffer.alloc(0);
    s.on('connect', () => s.write(line + '\r\n'));
    s.on('data', d => { buf = Buffer.concat([buf, d]); const t = buf.toString('utf8');
      if (t[0] === '$') { const i = t.indexOf('\r\n'), n = +t.slice(1, i); if (buf.length >= i + 2 + n + 2) { s.destroy(); res(buf.slice(i + 2, i + 2 + n).toString('utf8')); } }
      else if (t.endsWith('\r\n')) { s.destroy(); res(t.trim()); } });
    s.on('error', rej);
  });
}
async function stats() { const m = {}; (await redisCmd('INFO commandstats')).split(/\r?\n/).forEach(l => { const x = /^cmdstat_([^:]+):calls=(\d+)/.exec(l); if (x) m[x[1]] = +x[2]; }); return m; }
const SKIP = new Set(['info', 'hello', 'client|setinfo', 'client|setname', 'client', 'ping', 'flushall', 'auth', 'select']);
const delta = (a, b) => Object.keys(b).filter(k => !SKIP.has(k) && b[k] !== (a[k] || 0)).sort().map(k => k + ':' + (b[k] - (a[k] || 0))).join(',');

const procs = [];
function startJvm(cls, cpath, classes, args) {
  return new Promise((res, rej) => {
    const p = cp.spawn(JDK + '/java', ['-Dfile.encoding=UTF-8', '-Dstdout.encoding=UTF-8', '-cp', cpath + ';' + classes, cls].concat(args), { stdio: ['pipe', 'pipe', 'pipe'] });
    procs.push(p); let o = '', e = '';
    p.stdout.on('data', d => { o += d; if (/READY/.test(o)) res(p); });
    p.stderr.on('data', d => { e += d; });
    p.on('exit', c => { if (!/READY/.test(o)) rej(new Error(cls + ' 기동 실패 ' + c + '\n' + e.slice(-3000) + o.slice(-2000))); });
  });
}
const stopJvm = p => new Promise(res => { p.on('exit', res); try { p.stdin.write('\n'); } catch (e) { res(); } setTimeout(() => { try { p.kill(); } catch (e) { /* 이미 끝남 */ } res(); }, 15000); });
const javac = (cpath, dir, files) => { fs.mkdirSync(dir, { recursive: true }); sh(JDK + '/javac', ['-encoding', 'UTF-8', '-parameters', '-proc:none', '-cp', cpath, '-d', dir].concat(files.map(f => path.join(src, f))), { stdio: 'inherit' }); };

(async () => {
  const lesson = load('auth'), all = combos(lesson), lines = [];
  fs.mkdirSync(out, { recursive: true });
  javac(CP.local, path.join(out, 'session'), ['AuthSessionApp.java']);
  javac(CP.redis, path.join(out, 'session_redis'), ['AuthSessionApp.java', 'AuthSessionRedisAdmin.java']);
  javac(CP.jwt, path.join(out, 'jwt'), ['AuthJwtApp.java']);
  try { sh('docker', ['rm', '-f', 'labv-auth-redis', 'labv-auth-nginx']); } catch (e) { /* 없으면 그만 */ }
  try {
    sh('docker', ['run', '-d', '--name', 'labv-auth-redis', '-p', '127.0.0.1:' + REDIS + ':6379', 'redis:8-alpine']);
    for (let i = 0; i < 50; i++) { try { if (/PONG/.test(await redisCmd('PING'))) break; } catch (e) { /* 아직 */ } await sleep(200); }
    // nginx 설정: 조합마다 upstream과 location 하나씩. host.docker.internal은 IPv4 주소 하나로 적는다(주소가 둘로 풀리면 서버 한 대가 두 번 들어간다)
    const hostIp = (/(\d+\.\d+\.\d+\.\d+)/.exec(sh('docker', ['run', '--rm', 'nginx:1.27-alpine', 'getent', 'ahostsv4', 'host.docker.internal'])) || [])[1];
    if (!hostIp) throw new Error('host.docker.internal의 주소를 알 수 없음');
    const group = c => (c.mode === 'local' ? 'local' : c.mode === 'redis' ? 'redis' : 'jwt');
    let conf = 'worker_processes 1;\nevents { worker_connections 256; }\nhttp {\n  access_log off;\n';
    all.forEach((c, i) => { conf += '  upstream u' + i + ' { ' + PORTS[group(c)].slice(0, c.servers).map(p => 'server ' + hostIp + ':' + p + ';').join(' ') + ' }\n'; });
    conf += '  server {\n    listen 8080;\n';
    all.forEach((c, i) => { conf += '    location /c' + i + '/ { proxy_pass http://u' + i + '/; add_header X-Upstream $upstream_addr always; }\n'; });
    conf += '  }\n}\n';
    fs.writeFileSync(path.join(out, 'nginx.conf'), conf);
    sh('docker', ['run', '-d', '--name', 'labv-auth-nginx', '-p', '127.0.0.1:' + NGINX + ':8080', '-v', path.join(out, 'nginx.conf').replace(/\\/g, '/') + ':/etc/nginx/nginx.conf:ro', 'nginx:1.27-alpine']);
    const jvm = { local: await startJvm('AuthSessionApp', CP.local, path.join(out, 'session'), ['local', String(REDIS)].concat(PORTS.local.map(String))),
      redis: await startJvm('AuthSessionApp', CP.redis, path.join(out, 'session_redis'), ['redis', String(REDIS)].concat(PORTS.redis.map(String))),
      jwt: await startJvm('AuthJwtApp', CP.jwt, path.join(out, 'jwt'), ['jwt', String(REDIS)].concat(PORTS.jwt.map(String))) };
    for (let i = 0; i < 50; i++) { try { if ((await req(NGINX, 'GET', '/c0/lab/version')).status === 200) break; } catch (e) { /* 아직 */ } await sleep(200); }
    const nginxV = cp.spawnSync('docker', ['exec', 'labv-auth-nginx', 'nginx', '-v'], { encoding: 'utf8' }).stderr.trim();
    const redisV = (/redis_version:(\S+)/.exec(await redisCmd('INFO server')) || [])[1];
    lines.push('# 로드밸런서 ' + nginxV + ' (upstream 라운드 로빈, worker_processes 1) | 공용 저장소 redis ' + redisV);
    for (const g of ['local', 'redis', 'jwt']) lines.push('# 서버(' + g + ') ' + (await req(PORTS[g][0], 'GET', '/lab/version')).body);

    for (let i = 0; i < all.length; i++) {
      const c = all[i], g = group(c), ports = PORTS[g], pre = '/c' + i, ops = [], jwtMode = g === 'jwt';
      await redisCmd('FLUSHALL');
      if (jwtMode) await req(ports[0], 'POST', '/lab/clock', null, 'min=0');
      const upName = u => String(ports.indexOf(+String(u || '').split(':').pop()) + 1);
      // 요청 하나를 nginx를 거쳐 보내고 기록한다
      async function send(t, kind, sent, method, p, headers, body) {
        const a = await stats(), r = await req(NGINX, method, pre + p, headers, body), b = await stats();
        const op = { t, kind, sent, srv: r.headers['x-lab-server'], up: upName(r.headers['x-upstream']), status: r.status, redis: delta(a, b) };
        if (r.headers['set-cookie']) op.setCookie = r.headers['set-cookie'].map(x => x.replace(/=[^;]*/, '=…')).join(' / ');
        if (r.headers['www-authenticate']) op.www = r.headers['www-authenticate'].replace(/Jwt expired at [^"]+/, 'Jwt expired at …').replace(/, resource_metadata="[^"]*"/, '');
        ops.push(op); return r;
      }
      let cookie = null, sessionId = null, access = null, refresh = null, loggedOut = false, kicked = false;
      const lr = await send(0, 'login', 'password', 'POST', '/login', null, 'id=' + ID + '&password=' + PW + (jwtMode ? '&exp=' + c.exp + '&refresh=' + (c.mode === 'refresh') : ''));
      if (jwtMode) { access = (/access=(\S+)/.exec(lr.body) || [])[1]; refresh = (/refresh=(\S+)/.exec(lr.body) || [])[1] || null; }
      else { cookie = (lr.headers['set-cookie'] || [''])[0].split(';')[0]; sessionId = (/sessionId=(\S+)/.exec(lr.body) || [])[1]; }
      for (const t of [10, 20, 30, 40, 50]) {
        if (c.kick && !kicked && t > 25) {   // 25분: 관리자의 강제 로그아웃 (로드밸런서를 거치지 않고 서버에 직접)
          kicked = true; if (jwtMode) await req(ports[0], 'POST', '/lab/clock', null, 'min=25');
          const a = await stats(); let did = '지울 것이 없음';
          if (c.mode === 'local') { did = []; for (const p of ports.slice(0, c.servers)) did.push((await req(p, 'POST', '/lab/admin/logout', null, 'sessionId=' + sessionId)).body); did = did.join(' / '); }
          if (c.mode === 'redis') did = (await req(ports[0], 'POST', '/lab/admin/logout-store', null, 'sessionId=' + sessionId)).body;
          if (c.mode === 'refresh') did = (await req(ports[0], 'POST', '/lab/admin/logout', null, 'memberId=7')).body;
          ops.push({ t: 25, kind: 'kick', did, redis: delta(a, await stats()) });
        }
        if (loggedOut) { ops.push({ t, kind: 'none' }); continue; }
        if (jwtMode) await req(ports[0], 'POST', '/lab/clock', null, 'min=' + t);
        if (!jwtMode) { await send(t, 'req', 'cookie', 'GET', '/me', { Cookie: cookie }); continue; }
        const r = await send(t, 'req', 'access', 'GET', '/me', { Authorization: 'Bearer ' + access });
        if (r.status !== 401) continue;
        if (c.mode === 'jwt') { loggedOut = true; continue; }
        const rr = await send(t, 'refresh', 'refresh', 'POST', '/token/refresh', null, 'refreshToken=' + refresh + '&exp=' + c.exp);
        if (rr.status !== 200) { loggedOut = true; continue; }
        access = (/access=(\S+)/.exec(rr.body) || [])[1];
        await send(t, 'retry', 'access', 'GET', '/me', { Authorization: 'Bearer ' + access });
      }
      lines.push(JSON.stringify({ c, ops }));
      process.stdout.write('\r조합 ' + (i + 1) + ' / ' + all.length);
    }
    process.stdout.write('\n');

    // 참고 1: 스프링 부트의 세션 모듈 없이 spring-session-data-redis만 클래스패스에 두면 세션이 Redis로 가는가
    await redisCmd('FLUSHALL');
    const ns = await startJvm('AuthSessionApp', CP.nostarter, path.join(out, 'session'), ['redis-nostarter', String(REDIS), String(NOSTARTER)]);
    { const a = await stats(), r = await req(NOSTARTER, 'POST', '/login', null, 'id=' + ID + '&password=' + PW), b = await stats();
      lines.push('# extra nostarter(spring-session-core, spring-session-data-redis만 추가, 스프링 부트의 세션 모듈 없음): login ' + r.status + ' | Set-Cookie ' + (r.headers['set-cookie'] || ['-'])[0].replace(/=[^;]*/, '=…') + ' | redis ' + (delta(a, b) || '명령 없음') + ' | DBSIZE ' + await redisCmd('DBSIZE')); }
    await stopJvm(ns);
    // 참고 2: Redis 세션 구성에서 로그인한 뒤 저장소에 저장된 것
    { const r = await req(PORTS.redis[0], 'POST', '/login', null, 'id=' + ID + '&password=' + PW);
      const cookie = (r.headers['set-cookie'] || [''])[0].split(';')[0], sid = (/sessionId=(\S+)/.exec(r.body) || [])[1];
      lines.push('# extra redis 세션: 쿠키 값은 세션 ID의 base64: ' + (Buffer.from(decodeURIComponent(cookie.split('=').slice(1).join('=')), 'base64').toString() === sid) + ' | 키 ' + (await redisCmd('KEYS *')).replace(sid, '<세션 ID>').replace(/\r?\n/g, ' ').replace(/^\*\d+ \$\d+ /, ''));
      // 참고 3: 저장소(Redis)가 꺼지면 세션 쿠키를 가진 요청은 어떻게 되는가
      sh('docker', ['stop', 'labv-auth-redis']);
      const t0 = Date.now(); let res; try { const x = await req(PORTS.redis[0], 'GET', '/me', { Cookie: cookie }); res = x.status + ' ' + (/"error":"([^"]*)"/.exec(x.body) || [, ''])[1]; } catch (e) { res = '요청 실패 ' + e.message; }
      lines.push('# extra redis 세션: 저장소를 끈 뒤 세션 쿠키로 GET /me → ' + res.trim() + ' (' + (Date.now() - t0 < 10000 ? '10초 안에 응답' : '10초 넘게 걸림') + ', spring.data.redis.timeout=3s로 둠)');
    }
    await Promise.all(Object.values(jvm).map(stopJvm));
    fs.writeFileSync(path.join(__dirname, 'auth_flow_probe.out.txt'), lines.join('\n') + '\n');
    console.log(lines.filter(l => l[0] === '#').join('\n'));
    console.log('조합 ' + lines.filter(l => l[0] === '{').length + '개 기록');
  } finally {
    procs.forEach(p => { try { p.kill(); } catch (e) { /* 이미 끝남 */ } });
    try { sh('docker', ['rm', '-f', 'labv-auth-redis', 'labv-auth-nginx']); } catch (e) { console.log('컨테이너 지우기 실패: ' + e.message); }
  }
})().catch(e => { console.error(e); process.exit(1); });
