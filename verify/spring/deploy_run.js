// "배포 전략" 실습(deploy)의 열여섯 가지 조합을 실제로 배포해 본다. 사용: node verify/spring/deploy_run.js → verify/spring/deploy_probe.out.txt (25분쯤)
// 실제로 도는 것 (모두 Docker 네트워크 labv-deploy-net, 172.30.122.0/24 안의 리눅스 컨테이너)
//   로드밸런서 : nginx 1.27(labv-deploy-lb, 172.30.122.2). upstream에 지금 요청을 받을 서버만 적고, 바꿀 때마다 nginx -s reload(처리 중인 요청은 옛 작업 프로세스가 끝까지 처리)
//               /direct/sN/ 은 서버 sN 하나로만 보내는 주소다(처리 중인 요청을 특정 서버에 만들 때와 준비 상태를 물을 때 쓴다). proxy_next_upstream off.
//   서버       : src/DeployApp.java(스프링 부트 4.1.1, 내장 톰캣, 액추에이터). eclipse-temurin:21-jre 컨테이너 labv-deploy-s1~s8(172.30.122.11~18).
//               s1~s4가 처음의 v1 4대(블루), s5~s8은 블루-그린의 그린. 롤링·카나리·전부 내리고 올리기는 같은 자리(sN)의 컨테이너를 내리고 새 버전으로 다시 띄운다.
//   사용자     : deploy_agent.js(node:22-alpine 컨테이너 labv-deploy-client). 25ms마다 GET /api를 보내고(배포 내내), 서버를 내리기 직전에는 그 서버가 처리 중일 요청 2건
//               (POST /api/slow, 10초 걸림)을 보낸다(실습의 가정 "서버를 내릴 때 처리 중인 요청은 서버당 2건").
// 화면에서 그대로 가져오는 것(실습 파일의 code()): application.yml의 server.shutdown과 spring.lifecycle.timeout-per-shutdown-phase → 서버의 실행 인자.
//   Deployment의 strategy(Recreate / RollingUpdate maxUnavailable 1, maxSurge 0)와 블루-그린·카나리의 설명은 쿠버네티스가 아니라 이 파일이 같은 순서로 실행한다:
//   서버를 내릴 때: 처리 중인 요청 2건을 보냄 → upstream에서 뺌(reload) → docker stop(SIGTERM, 40초까지 기다림)
//   서버를 올릴 때: docker run → /actuator/health/readiness가 UP이 될 때까지 기다림 → upstream에 넣음(reload). 블루-그린은 upstream을 그린 4대로 한 번에 바꾼다.
//   버그 확인: 바꾼 뒤마다 GET /api를 100번 보내 500의 비율을 잰다. 롤링은 2대를 바꾼 뒤에 버그를 알아챈다(실습의 가정). 버그가 있으면 실습이 말하는 방법으로 되돌린다.
// 조합마다 적는 것: 단계마다 떠 있는 서버 수(docker ps)와 upstream, 100번 요청의 응답 코드·버전, 사용자 요청(25ms마다)의 결과, 처리 중이던 요청의 결과, 되돌리는 데 걸린 시간.
const fs = require('fs'), path = require('path'), cp = require('child_process'), http = require('http');
const { load, combos } = require('../model_rows.js');
const JDK = 'E:/dev/jdk-21.0.12.1+1/bin', L = 'E:/dev/java-interview-lab/verify/spring';
const root = path.join(__dirname, '..', '..'), out = path.join(root, 'verify', 'out', 'deploy');
const NET = 'labv-deploy-net', SUBNET = '172.30.122.0/24', LB = 'labv-deploy-lb', CLIENT = 'labv-deploy-client', AGENT = 20111, JRE = 'eclipse-temurin:21-jre';
const IP = i => '172.30.122.' + (10 + i), SRV = i => 'labv-deploy-s' + i;
const lesson = load('deploy');
const sh = (cmd, args, o) => cp.execFileSync(cmd, args, Object.assign({ encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }, o || {}));
const shr = (cmd, args) => cp.spawnSync(cmd, args, { encoding: 'utf8' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const WEB = ['commons-logging-1.3.6.jar', 'jackson-annotations-2.21.jar', 'jackson-core-3.1.5.jar', 'jackson-databind-3.1.5.jar', 'jakarta.annotation-api-3.0.0.jar', 'jspecify-1.0.1.jar', 'jul-to-slf4j-2.0.18.jar', 'log4j-api-2.25.5.jar', 'log4j-to-slf4j-2.25.5.jar', 'logback-classic-1.5.38.jar', 'logback-core-1.5.38.jar', 'micrometer-commons-1.17.1.jar', 'micrometer-observation-1.17.1.jar', 'slf4j-api-2.0.18.jar', 'snakeyaml-2.6.jar', 'spring-aop-7.0.9.jar', 'spring-beans-7.0.9.jar', 'spring-boot-4.1.1.jar', 'spring-boot-autoconfigure-4.1.1.jar', 'spring-boot-http-converter-4.1.1.jar', 'spring-boot-jackson-4.1.1.jar', 'spring-boot-servlet-4.1.1.jar', 'spring-boot-starter-4.1.1.jar', 'spring-boot-starter-jackson-4.1.1.jar', 'spring-boot-starter-logging-4.1.1.jar', 'spring-boot-starter-tomcat-4.1.1.jar', 'spring-boot-starter-tomcat-runtime-4.1.1.jar', 'spring-boot-starter-webmvc-4.1.1.jar', 'spring-boot-tomcat-4.1.1.jar', 'spring-boot-web-server-4.1.1.jar', 'spring-boot-webmvc-4.1.1.jar', 'spring-context-7.0.9.jar', 'spring-core-7.0.9.jar', 'spring-expression-7.0.9.jar', 'spring-web-7.0.9.jar', 'spring-webmvc-7.0.9.jar', 'tomcat-embed-core-11.0.24.jar', 'tomcat-embed-el-11.0.24.jar', 'tomcat-embed-websocket-11.0.24.jar'];
const ACT = ['spring-boot-actuator-4.1.1.jar', 'spring-boot-actuator-autoconfigure-4.1.1.jar', 'spring-boot-health-4.1.1.jar', 'spring-boot-micrometer-metrics-4.1.1.jar', 'spring-boot-micrometer-observation-4.1.1.jar', 'spring-boot-starter-actuator-4.1.1.jar', 'spring-boot-starter-micrometer-metrics-4.1.1.jar', 'micrometer-core-1.17.1.jar', 'micrometer-jakarta9-1.17.1.jar', 'HdrHistogram-2.2.2.jar'];
const CP_HOST = WEB.map(j => L + '/libs/' + j).concat(ACT.map(j => L + '/libs-extra/' + j)).join(';');
const CP_IN = '/app/classes:/app/lib/*', IMG = 'labv-deploy-app:1.0';   // 서버 이미지: jar와 클래스를 넣어 둔다(Windows 폴더를 붙이면 기동이 수십 초 걸린다)

// 화면의 코드 → 종료 설정과 배포 방식
function screen(c) {
  const code = lesson.code(c), sd = /\nserver\.shutdown: (\w+)/.exec(code), to = /\nspring\.lifecycle\.timeout-per-shutdown-phase: (\w+)/.exec(code);
  if (!sd) throw new Error('화면 코드에 server.shutdown이 없다');
  const st = /type: Recreate/.test(code) ? 'recreate' : /type: RollingUpdate[\s\S]*maxUnavailable: 1[\s\S]*maxSurge: 0/.test(code) ? 'rolling' : /selector를 version: v2로 바꿔 한 번에 전환/.test(code) ? 'bluegreen' : /v2를 1대만 띄워 전체 요청의 25%만/.test(code) ? 'canary' : '?';
  return { shutdown: sd[1], timeout: to ? to[1] : null, strategy: st };
}
function agent(p) {
  return new Promise((res, rej) => { const r = http.get({ host: '127.0.0.1', port: AGENT, path: p, agent: false }, m => { let b = ''; m.on('data', d => b += d); m.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } }); }); r.on('error', rej); r.setTimeout(120000, () => r.destroy(new Error('agent timeout'))); });
}
let upstream = [];
function writeConf() {
  let c = 'worker_processes 1;\nevents { worker_connections 1024; }\nhttp {\n  access_log off;\n  upstream app { ' + (upstream.length ? upstream.map(i => 'server ' + IP(i) + ':8080;').join(' ') : 'server 127.0.0.1:1 down;') + ' }\n';
  c += '  server {\n    listen 80;\n    proxy_connect_timeout 1s; proxy_read_timeout 60s; proxy_next_upstream off;\n    location /api { proxy_pass http://app; }\n';
  for (let i = 1; i <= 8; i++) c += '    location /direct/s' + i + '/ { proxy_pass http://' + IP(i) + ':8080/; }\n';
  fs.writeFileSync(path.join(out, 'nginx', 'nginx.conf'), c + '  }\n}\n');
}
const pushConf = () => sh('docker', ['cp', path.join(out, 'nginx', 'nginx.conf'), LB + ':/etc/nginx/lab/nginx.conf']);   // 바인드 마운트 대신 복사(이 PC의 Docker Desktop이 Windows 폴더를 붙인 채 많이 읽고 쓰면 멈춘 일이 있었다)
async function setUpstream(list) { upstream = list.slice(); writeConf(); pushConf(); sh('docker', ['exec', LB, 'nginx', '-s', 'reload']); await sleep(500); }
const running = () => sh('docker', ['ps', '--filter', 'name=labv-deploy-s', '--format', '{{.Names}}']).split('\n').filter(Boolean).length;

(async () => {
  fs.mkdirSync(path.join(out, 'classes'), { recursive: true }); fs.mkdirSync(path.join(out, 'nginx'), { recursive: true });
  sh(JDK + '/javac', ['-encoding', 'UTF-8', '-parameters', '-proc:none', '-cp', CP_HOST, '-d', path.join(out, 'img', 'classes'), path.join(__dirname, 'src', 'DeployApp.java')], { stdio: 'inherit' });
  fs.mkdirSync(path.join(out, 'img', 'lib'), { recursive: true }); CP_HOST.split(';').forEach(j => fs.copyFileSync(j, path.join(out, 'img', 'lib', path.basename(j))));
  fs.writeFileSync(path.join(out, 'img', 'Dockerfile'), 'FROM ' + JRE + '\nCOPY lib/ /app/lib/\nCOPY classes/ /app/classes/\n'); sh('docker', ['build', '-q', '-t', IMG, path.join(out, 'img')]);
  const all = combos(lesson), lines = [];
  const cleanup = () => { shr('docker', ['rm', '-f', LB, CLIENT].concat([1, 2, 3, 4, 5, 6, 7, 8].map(SRV))); shr('docker', ['network', 'rm', NET]); };
  cleanup();
  try {
    sh('docker', ['network', 'create', '--subnet', SUBNET, NET]);
    writeConf();
    sh('docker', ['create', '--name', LB, '--network', NET, '--ip', '172.30.122.2', 'nginx:1.27-alpine', 'nginx', '-c', '/etc/nginx/lab/nginx.conf', '-g', 'daemon off;']);
    sh('docker', ['cp', path.join(out, 'nginx'), LB + ':/etc/nginx/lab']); sh('docker', ['start', LB]);
    sh('docker', ['create', '--name', CLIENT, '--network', NET, '--ip', '172.30.122.3', '-p', '127.0.0.1:' + AGENT + ':9000', 'node:22-alpine', 'node', '/agent.js']);
    sh('docker', ['cp', path.join(__dirname, 'deploy_agent.js'), CLIENT + ':/agent.js']); sh('docker', ['start', CLIENT]);
    for (let i = 0; i < 100; i++) { try { await agent('/slow/results'); break; } catch (e) { await sleep(200); } }
    lines.push('# 로드밸런서 ' + shr('docker', ['exec', LB, 'nginx', '-v']).stderr.trim() + ' | 서버 스프링 부트 4.1.1 (' + JRE + ': ' + (shr('docker', ['run', '--rm', JRE, 'java', '-version']).stderr.split('\n')[1] || '').trim() + ') | 사용자 node ' + sh('docker', ['exec', CLIENT, 'node', '-v']).trim());

    const PART = path.join(out, 'partial.out.txt'), done = {};   // 중간에 끊기면 끝난 조합은 다시 하지 않는다
    if (fs.existsSync(PART)) fs.readFileSync(PART, 'utf8').split('\n').filter(x => x[0] === '{').forEach(x => { done[JSON.stringify(JSON.parse(x).c)] = x; });
    for (const c of all) {
      if (done[JSON.stringify(c)]) { lines.push(done[JSON.stringify(c)]); continue; }
      const s = screen(c), rec = { c, screen: s, steps: [], maxRunning: 0 };
      if (s.strategy !== c.st) throw new Error('화면의 배포 방식이 설정과 다름 ' + JSON.stringify(c) + ' ' + s.strategy);
      const step = (what, extra) => { const r = running(); if (r > rec.maxRunning) rec.maxRunning = r; rec.steps.push(Object.assign({ what, running: r, upstream: upstream.map(i => 's' + i).join(',') }, extra || {})); };
      const measure = async what => { const m = await agent('/measure?n=100'); step(what, { measure: m }); return m; };
      async function start(list, ver, bug) {   // 여러 대를 함께 띄우고 모두 준비될 때까지 기다린다
        for (const i of list) {
          const args = ['run', '-d', '--name', SRV(i), '--network', NET, '--ip', IP(i), IMG,
            'java', '-cp', CP_IN, 'DeployApp', '--lab.version=' + ver, '--lab.bug=' + bug, '--server.shutdown=' + s.shutdown, '--management.endpoint.health.probes.enabled=true', '--logging.level.root=WARN'];
          if (s.timeout) args.push('--spring.lifecycle.timeout-per-shutdown-phase=' + s.timeout);
          sh('docker', args);
        }
        step('기동 ' + list.map(i => 's' + i).join(',') + ' ' + ver);
        for (const i of list) { let ok = false; for (let k = 0; k < 120 && !ok; k++) { const r = await agent('/ready?srv=s' + i); ok = r.status === 200 && /"UP"/.test(r.body || ''); if (!ok) await sleep(250); } if (!ok) throw new Error('준비 안 됨 s' + i); }
      }
      async function stop(list, plant) {       // 처리 중인 요청을 만들고(plant), upstream에서 빼고, 내린다
        if (plant) { for (const i of list) await agent('/slow?srv=s' + i + '&n=2&ms=10000'); await sleep(300); }
        await setUpstream(upstream.filter(i => !list.includes(i))); await sleep(300);
        step('내리기 ' + list.map(i => 's' + i).join(',') + (plant ? ' (처리 중 2건씩)' : ''));
        sh('docker', ['stop', '-t', '40'].concat(list.map(SRV))); sh('docker', ['rm'].concat(list.map(SRV)));
      }
      const replace = async (i, ver, bug) => { await stop([i], true); await start([i], ver, bug); await setUpstream(upstream.concat([i]).sort()); step('s' + i + ' → ' + ver + ' 준비 완료, upstream에 넣음'); };
      shr('docker', ['rm', '-f'].concat([1, 2, 3, 4, 5, 6, 7, 8].map(SRV)));
      await agent('/slow/results?reset=1');
      await start([1, 2, 3, 4], 'v1', false); await setUpstream([1, 2, 3, 4]); await measure('처음 상태');
      await agent('/bg/start?ms=25');
      if (c.st === 'recreate') {
        await stop([1, 2, 3, 4], true); await start([1, 2, 3, 4], 'v2', c.bug); await setUpstream([1, 2, 3, 4]); await measure('v2 4대');
        if (c.bug) { const t = Date.now(); await stop([1, 2, 3, 4], true); await start([1, 2, 3, 4], 'v1', false); await setUpstream([1, 2, 3, 4]); rec.rollbackMs = Date.now() - t; await measure('되돌린 뒤'); }
      }
      if (c.st === 'rolling') {
        for (let r = 1; r <= (c.bug ? 2 : 4); r++) { await replace(r, 'v2', c.bug); await measure(r + '대 교체 뒤'); }
        if (c.bug) { const t = Date.now(); for (const r of [1, 2]) await replace(r, 'v1', false); rec.rollbackMs = Date.now() - t; await measure('되돌린 뒤'); }
      }
      if (c.st === 'bluegreen') {
        await start([5, 6, 7, 8], 'v2', c.bug); await measure('그린 준비 (아직 블루가 받음)');
        for (const i of [1, 2, 3, 4]) await agent('/slow?srv=s' + i + '&n=2&ms=10000'); await sleep(300);
        await setUpstream([5, 6, 7, 8]); await measure('그린으로 전환');
        if (c.bug) {
          for (const i of [5, 6, 7, 8]) await agent('/slow?srv=s' + i + '&n=2&ms=10000'); await sleep(300);
          const t = Date.now(); await setUpstream([1, 2, 3, 4]); rec.rollbackMs = Date.now() - t; await measure('블루로 되돌림');
          await sleep(10500); await stop([5, 6, 7, 8], false);
        } else { await sleep(10500); await stop([1, 2, 3, 4], false); }
        step('끝');
      }
      if (c.st === 'canary') {
        await replace(1, 'v2', c.bug); await measure('카나리 1대');
        if (c.bug) { const t = Date.now(); await replace(1, 'v1', false); rec.rollbackMs = Date.now() - t; await measure('되돌린 뒤'); }
        else { for (const q of [2, 3, 4]) await replace(q, 'v2', false); await measure('4대 모두 v2'); }
      }
      const bg = await agent('/bg/stop'), slow = await agent('/slow/results');
      rec.bg = { n: bg.length, byStatus: bg.reduce((m, x) => (m[x.status + (x.err ? ':' + x.err : '')] = (m[x.status + (x.err ? ':' + x.err : '')] || 0) + 1, m), {}), fails: bg.filter(x => x.status !== 200 && x.status !== 500).map(x => x.t) };
      rec.slow = slow.map(x => ({ srv: x.srv, status: x.status, err: x.err, ms: x.ms, pending: x.pending }));
      lines.push(JSON.stringify(rec)); fs.writeFileSync(PART, lines.filter(x => x[0] === '{').join('\n') + '\n');
      shr('docker', ['rm', '-f'].concat([1, 2, 3, 4, 5, 6, 7, 8].map(SRV)));
      console.log(JSON.stringify(c) + ' 끝: 떠 있던 서버 최대 ' + rec.maxRunning + ', 사용자 요청 ' + rec.bg.n + '건 ' + JSON.stringify(rec.bg.byStatus) + ', 처리 중이던 요청 ' + slow.length + '건 중 끊김 ' + slow.filter(x => x.status !== 200).length);
    }
    fs.writeFileSync(path.join(__dirname, 'deploy_probe.out.txt'), lines.join('\n') + '\n');
  } finally { cleanup(); shr('docker', ['rmi', IMG]); }
})().catch(e => { console.error(e); process.exit(1); });
