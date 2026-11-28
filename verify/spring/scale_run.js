// "로드밸런서와 스케일 아웃" 실습(scale)의 108가지 조합을 실제로 실행한다. 사용: node verify/spring/scale_run.js → verify/spring/scale_probe.out.txt (15분쯤)
// 실제로 도는 것 (모두 Docker 네트워크 labv-scale-net, 172.30.124.0/24 안의 리눅스 컨테이너. 설정 파일과 프로그램은 docker cp로 넣는다)
//   로드밸런서 : nginx 1.27(labv-scale-lb, .2). 설정은 화면의 nginx 설정(실습 파일의 code()에서 뽑는다)에서 서버 주소만 이 네트워크의 주소로 바꾼 것이다.
//               max_fails와 fail_timeout은 화면처럼 적지 않아 nginx의 기본값(1번, 10초)이 쓰인다. 화면에 없는 것은 upstream keepalive 64와
//               proxy_http_version 1.1뿐이다(초당 4,000건을 3초씩 108번 보내면 nginx가 서버마다 새 연결을 열다 포트가 모자라기 때문).
//               worker_processes 1(라운드 로빈의 차례가 하나).
//   서버       : src/ScaleApp.java(스프링 부트 4.1.1). labv-scale-s1~s8(.11~.18). 서버 1대의 처리 능력은 Bucket4j 토큰 버킷(정각 1초마다 cap개)으로 정한다.
//   죽은 서버  : "서버 1대가 죽는다"이면 마지막 서버(n번)의 주소를 labv-scale-dead(.19)로 둔다. 컨테이너는 있지만 8080에서 듣는 프로그램이 없어 연결이 거부된다.
//   DB         : Redis 8(labv-scale-redis, .3). 요청 1건에 명령 1번. 처리 능력은 Redis 안의 Lua 스크립트가 정각 1초마다 센 수(dbcap)로 정한다.
//   사용자     : scale_agent.js(node:22-alpine, labv-scale-client, .4). 정각 1초부터 3초 동안 초당 rps건을 고르게 보낸다.
// 조합마다 적는 것: 보낸 수, 응답(200, 서버가 거절한 503, DB가 거절한 503, nginx의 502, 연결 오류), 서버마다 받은 요청·거절·처리 수
const fs = require('fs'), path = require('path'), cp = require('child_process'), http = require('http');
const { load, combos } = require('../model_rows.js');
const JDK = 'E:/dev/jdk-21.0.12.1+1/bin', L = 'E:/dev/java-interview-lab/verify/spring';
const root = path.join(__dirname, '..', '..'), out = path.join(root, 'verify', 'out', 'scale');
const NET = 'labv-scale-net', SUBNET = '172.30.124.0/24', LB = 'labv-scale-lb', REDIS = 'labv-scale-redis', CLIENT = 'labv-scale-client', DEAD = 'labv-scale-dead', AGENT = 20112, JRE = 'eclipse-temurin:21-jre', SECS = 3;
const IP = i => '172.30.124.' + (10 + i), SRV = i => 'labv-scale-s' + i, DEAD_IP = '172.30.124.19';
const lesson = load('scale');
const sh = (cmd, args, o) => cp.execFileSync(cmd, args, Object.assign({ encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }, o || {}));
const shr = (cmd, args) => cp.spawnSync(cmd, args, { encoding: 'utf8' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const WEB = ['commons-logging-1.3.6.jar', 'jackson-annotations-2.21.jar', 'jackson-core-3.1.5.jar', 'jackson-databind-3.1.5.jar', 'jakarta.annotation-api-3.0.0.jar', 'jspecify-1.0.1.jar', 'jul-to-slf4j-2.0.18.jar', 'log4j-api-2.25.5.jar', 'log4j-to-slf4j-2.25.5.jar', 'logback-classic-1.5.38.jar', 'logback-core-1.5.38.jar', 'micrometer-commons-1.17.1.jar', 'micrometer-observation-1.17.1.jar', 'slf4j-api-2.0.18.jar', 'snakeyaml-2.6.jar', 'spring-aop-7.0.9.jar', 'spring-beans-7.0.9.jar', 'spring-boot-4.1.1.jar', 'spring-boot-autoconfigure-4.1.1.jar', 'spring-boot-http-converter-4.1.1.jar', 'spring-boot-jackson-4.1.1.jar', 'spring-boot-servlet-4.1.1.jar', 'spring-boot-starter-4.1.1.jar', 'spring-boot-starter-jackson-4.1.1.jar', 'spring-boot-starter-logging-4.1.1.jar', 'spring-boot-starter-tomcat-4.1.1.jar', 'spring-boot-starter-tomcat-runtime-4.1.1.jar', 'spring-boot-starter-webmvc-4.1.1.jar', 'spring-boot-tomcat-4.1.1.jar', 'spring-boot-web-server-4.1.1.jar', 'spring-boot-webmvc-4.1.1.jar', 'spring-context-7.0.9.jar', 'spring-core-7.0.9.jar', 'spring-expression-7.0.9.jar', 'spring-web-7.0.9.jar', 'spring-webmvc-7.0.9.jar', 'tomcat-embed-core-11.0.24.jar', 'tomcat-embed-el-11.0.24.jar', 'tomcat-embed-websocket-11.0.24.jar'];
const RL = ['bucket4j_jdk17-core-8.23.0.jar', 'jedis-8.1.0.jar', 'commons-pool2-2.13.1.jar', 'gson-2.15.0.jar', 'json-20260814.jar', 'redis-authx-core-0.2.0.jar'];
const CP_HOST = WEB.map(j => L + '/libs/' + j).concat(RL.map(j => L + '/libs-ratelimit/' + j)).join(';');
const CP_IN = '/app/classes:/app/lib/*', IMG = 'labv-scale-app:1.0';   // 서버 이미지(jar와 클래스를 넣음). 이 PC의 Docker Desktop은 Windows 폴더를 붙인 채 많이 읽으면 멈춘 일이 있어 바인드 마운트를 쓰지 않는다
const pushConf = () => sh('docker', ['cp', path.join(out, 'nginx', 'nginx.conf'), LB + ':/etc/nginx/lab/nginx.conf']);
function agent(p) { return new Promise((res, rej) => { const r = http.get({ host: '127.0.0.1', port: AGENT, path: p, agent: false }, m => { let b = ''; m.on('data', d => b += d); m.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(new Error(b)); } }); }); r.on('error', rej); r.setTimeout(60000, () => r.destroy(new Error('agent timeout'))); }); }
// 화면의 nginx 설정 → 실제 설정(주소만 바꾸고 keepalive를 더함)
function screenConf(c) {
  const code = lesson.code(c), m = /^# 로드밸런서 설정 \(nginx 예\)\n(upstream app \{\n[\s\S]*?\n\}\nserver \{\n[\s\S]*?\n\})\n/.exec(code);
  if (!m) throw new Error('화면 nginx 설정의 모양이 달라졌다');
  let conf = m[1].replace(/#[^\n]*/g, '').replace(/[ \t]+\n/g, '\n');
  const servers = [...conf.matchAll(/server 10\.0\.0\.(\d+):8080;/g)].map(x => +x[1]);
  conf = conf.replace(/server 10\.0\.0\.(\d+):8080;/g, (x, i) => 'server ' + (c.down && +i === c.n ? DEAD_IP : IP(+i)) + ':8080;');
  conf = conf.replace('upstream app {\n', 'upstream app {\n    keepalive 64;\n').replace('location / { proxy_pass http://app; }', 'location / { proxy_pass http://app; proxy_http_version 1.1; proxy_set_header Connection ""; }');
  return { conf: 'worker_processes 1;\nevents { worker_connections 4096; }\nhttp {\naccess_log off;\n' + conf + '\n}\n', servers };
}

(async () => {
  fs.mkdirSync(path.join(out, 'classes'), { recursive: true }); fs.mkdirSync(path.join(out, 'nginx'), { recursive: true });
  sh(JDK + '/javac', ['-encoding', 'UTF-8', '-parameters', '-proc:none', '-cp', CP_HOST, '-d', path.join(out, 'img', 'classes'), path.join(__dirname, 'src', 'ScaleApp.java')], { stdio: 'inherit' });
  fs.mkdirSync(path.join(out, 'img', 'lib'), { recursive: true }); CP_HOST.split(';').forEach(j => fs.copyFileSync(j, path.join(out, 'img', 'lib', path.basename(j))));
  fs.writeFileSync(path.join(out, 'img', 'Dockerfile'), 'FROM ' + JRE + '\nCOPY lib/ /app/lib/\nCOPY classes/ /app/classes/\n'); sh('docker', ['build', '-q', '-t', IMG, path.join(out, 'img')]);
  const all = combos(lesson), lines = [];
  const cleanup = () => { shr('docker', ['rm', '-f', LB, REDIS, CLIENT, DEAD].concat([1, 2, 3, 4, 5, 6, 7, 8].map(SRV))); shr('docker', ['network', 'rm', NET]); };
  cleanup();
  try {
    sh('docker', ['network', 'create', '--subnet', SUBNET, NET]);
    sh('docker', ['run', '-d', '--name', REDIS, '--network', NET, '--ip', '172.30.124.3', 'redis:8-alpine']);
    sh('docker', ['run', '-d', '--name', DEAD, '--network', NET, '--ip', DEAD_IP, JRE, 'sleep', 'infinity']);
    for (let i = 1; i <= 8; i++) sh('docker', ['run', '-d', '--name', SRV(i), '--network', NET, '--ip', IP(i), IMG,
      'java', '-Dlab.redis=172.30.124.3', '-cp', CP_IN, 'ScaleApp', '--logging.level.root=WARN']);
    fs.writeFileSync(path.join(out, 'nginx', 'nginx.conf'), screenConf({ rps: 100, n: 1, spec: '400', db: '2000', down: false }).conf);
    sh('docker', ['create', '--name', LB, '--network', NET, '--ip', '172.30.124.2', 'nginx:1.27-alpine', 'nginx', '-c', '/etc/nginx/lab/nginx.conf', '-g', 'daemon off;']);
    sh('docker', ['cp', path.join(out, 'nginx'), LB + ':/etc/nginx/lab']); sh('docker', ['start', LB]);
    sh('docker', ['create', '--name', CLIENT, '--network', NET, '--ip', '172.30.124.4', '-p', '127.0.0.1:' + AGENT + ':9000', 'node:22-alpine', 'node', '/agent.js']);
    sh('docker', ['cp', path.join(__dirname, 'scale_agent.js'), CLIENT + ':/agent.js']); sh('docker', ['start', CLIENT]);
    for (let i = 0; i < 100; i++) { try { await agent('/srv?ip=' + IP(8) + '&path=/lab/stats'); break; } catch (e) { await sleep(300); } }
    for (let i = 1; i <= 8; i++) { let ok = false; for (let k = 0; k < 100 && !ok; k++) { const r = await agent('/srv?ip=' + IP(i) + '&path=/lab/stats'); ok = r.status === 200; if (!ok) await sleep(300); } if (!ok) throw new Error('서버 ' + i + ' 기동 실패'); }
    lines.push('# 로드밸런서 ' + shr('docker', ['exec', LB, 'nginx', '-v']).stderr.trim() + ' (worker_processes 1) | 서버 스프링 부트 4.1.1 + Bucket4j 8.23.0 | DB 역할 redis ' + sh('docker', ['exec', REDIS, 'redis-server', '--version']).split(' ')[2].replace('v=', '') + ' + Jedis 8.1.0 | 사용자 node ' + sh('docker', ['exec', CLIENT, 'node', '-v']).trim() + ' | 한 조합 ' + SECS + '초');
    // 데우기: JIT가 돌기 전의 첫 요청들이 느리지 않게
    sh('docker', ['exec', REDIS, 'redis-cli', 'SET', 'dbcap', '100000']);
    fs.writeFileSync(path.join(out, 'nginx', 'nginx.conf'), screenConf({ rps: 100, n: 8, spec: '400', db: '2000', down: false }).conf); pushConf(), sh('docker', ['exec', LB, 'nginx', '-s', 'reload']); await sleep(500);
    for (let i = 1; i <= 8; i++) await agent('/srv?ip=' + IP(i) + '&method=POST&path=' + encodeURIComponent('/lab/config?cap=100000'));
    for (let k = 0; k < 3; k++) await agent('/run?rps=4000&secs=2');
    // 초당 4,000건은 이 PC의 Docker Desktop에서 그대로 보내면 요청이 밀려(응답이 2초를 넘거나 처리가 다음 초로 넘어감) 결과가 실행마다 달라졌다.
    // 그래서 초당 요청이 1,000건을 넘는 조합은 요청 수와 처리 능력(서버, DB)을 모두 4분의 1로 줄여 보내고(비율은 같다), 대조할 때 4를 곱한다.
    // ONLY_RPS=4000이면 그 조합만 다시 하고, 나머지는 있던 결과 파일의 줄을 그대로 쓴다.
    const OLD = {}, ONLY = process.env.ONLY_RPS ? +process.env.ONLY_RPS : null;
    if (ONLY && fs.existsSync(path.join(__dirname, 'scale_probe.out.txt'))) fs.readFileSync(path.join(__dirname, 'scale_probe.out.txt'), 'utf8').split('\n').filter(x => x[0] === '{').forEach(x => { OLD[JSON.stringify(JSON.parse(x).c)] = x; });
    for (const c of all) {
      if (ONLY && c.rps !== ONLY && OLD[JSON.stringify(c)]) { lines.push(OLD[JSON.stringify(c)]); continue; }
      const F = c.rps > 1000 ? 4 : 1;
      const s = screenConf(c);
      if (s.servers.length !== c.n) throw new Error('화면의 서버 수가 다름');
      fs.writeFileSync(path.join(out, 'nginx', 'nginx.conf'), s.conf); pushConf(), sh('docker', ['exec', LB, 'nginx', '-s', 'reload']); await sleep(700);
      sh('docker', ['exec', REDIS, 'redis-cli', 'SET', 'dbcap', String(c.db / F)]);
      for (let i = 1; i <= 8; i++) await agent('/srv?ip=' + IP(i) + '&method=POST&path=' + encodeURIComponent('/lab/config?cap=' + (+c.spec / F)));
      const r = await agent('/run?rps=' + (c.rps / F) + '&secs=' + SECS), st = [];
      for (let i = 1; i <= 8; i++) { const x = (await agent('/srv?ip=' + IP(i) + '&path=/lab/stats')).body, o = {}; x.trim().split(' ').forEach(p => { const [k, v] = p.split('='); o[k] = +v; }); st.push(o); }
      lines.push(JSON.stringify({ c, scale: F, run: r, servers: st.slice(0, c.n), others: st.slice(c.n).reduce((a, x) => a + x.received, 0) }));
      process.stdout.write('\r' + lines.length + ' / ' + all.length + ' ' + JSON.stringify(c) + ' ' + JSON.stringify(r) + '      ');
      await sleep(300);
    }
    process.stdout.write('\n');
    fs.writeFileSync(path.join(__dirname, 'scale_probe.out.txt'), lines.join('\n') + '\n');
  } finally { cleanup(); shr('docker', ['rmi', IMG]); }
})().catch(e => { console.error(e); process.exit(1); });
