// "게이트웨이와 점진적 전환" 실습(gateway)을 실제 Spring Cloud Gateway로 실행한다.
// 사용: node verify/spring/gateway_run.js <임시 폴더>  → verify/spring/gateway_probe.out.txt
// 실제로 도는 것 (모두 Docker 네트워크 labv-gateway-net 172.30.110.0/24 안. 호스트 포트는 열지 않는다)
//   게이트웨이 : eclipse-temurin:21-jre 컨테이너(labv-gateway-gw)의 스프링 부트 4.1.1 + Spring Cloud Gateway 5.0.5(WebFlux, Reactor Netty)
//               + 스프링 시큐리티 7.1.1 리소스 서버(JWT). 설정은 실습의 code()가 내는 application.yml 그대로.
//   뒤쪽 서버  : nginx 1.27 컨테이너 하나(labv-gateway-backend)에 네트워크 별칭 legacy-monolith, order-service, payment-service, member-service를 붙이고
//               server_name마다 자기 이름을 돌려준다. 받은 요청은 access log(호스트 이름, 메서드, 경로)로 센다.
//   클라이언트 : node:22-alpine 컨테이너가 gateway_client.js로 요청 10건(실습의 reqs)을 보낸다. 토큰은 RS256 JWT(키는 실행마다 새로 만듦).
// 조합마다 하는 일: 게이트웨이를 그 application.yml로 새로 띄우고, 토큰을 모두 붙인 10건과 2·6번째(0부터)에 토큰을 뺀 10건을 한 번씩 보내
//   응답과 nginx가 받은 요청을 적는다. 이어서 같은 10건을 REPS번 되풀이해 요청마다 어느 서버가 받았는지 센다(Weight 조건의 무작위 배정 확인).
const fs = require('fs'), path = require('path'), cp = require('child_process'), crypto = require('crypto');
const { load, combos } = require('../model_rows.js');
const JDK = 'E:/dev/jdk-21.0.12.1+1/bin', L = 'E:/dev/java-interview-lab/verify/spring';
const root = path.join(__dirname, '..', '..'), classes = path.join(root, 'verify', 'out', 'gateway');
const work = process.argv[2]; if (!work) { console.error('임시 폴더를 주세요'); process.exit(1); }
const NET = 'labv-gateway-net', SUBNET = '172.30.110.0/24', GW = 'labv-gateway-gw', BE = 'labv-gateway-backend', REPS = 500;
const NAMES = ['legacy-monolith', 'order-service', 'payment-service', 'member-service'];
// libs에서 게이트웨이에 필요 없는 것(서블릿·톰캣·웹 MVC·JPA·JDBC 등)을 뺀다. 서블릿 스택이 있으면 스프링 부트가 WebFlux 대신 웹 MVC로 뜬다.
const DROP = /^(spring-webmvc|spring-boot-webmvc|spring-boot-servlet|spring-boot-tomcat|spring-boot-starter-tomcat|spring-boot-starter-webmvc|tomcat-embed-core|tomcat-embed-websocket|spring-boot-starter-data-jpa|spring-boot-data|spring-data|spring-boot-jpa|spring-boot-hibernate|spring-boot-persistence|spring-boot-jdbc|spring-boot-starter-jdbc|spring-boot-sql|spring-jdbc|spring-orm|hibernate|HikariCP|h2-|mysql-|jakarta\.persistence|jakarta\.transaction|kafka|lz4|snappy|zstd|resilience4j|aspectj|spring-aspects|spring-boot-starter-aspectj|antlr|jaxb|istack|txw2|angus|jakarta\.xml|jakarta\.activation|byte-buddy|jakarta\.inject)/;
const sh = (cmd, args, o) => cp.execFileSync(cmd, args, Object.assign({ encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] }, o || {}));
const docker = (...a) => sh('docker', a);
const rmf = n => { try { docker('rm', '-f', n); } catch (e) { /* 없음 */ } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const client = (...a) => docker('run', '--rm', '--network', NET, '-v', path.join(__dirname, 'gateway_client.js') + ':/c/client.js:ro', '-v', path.join(work, 'keys') + ':/keys:ro', 'node:22-alpine', 'node', '/c/client.js', ...a).trim();
const beLog = () => docker('exec', BE, 'cat', '/var/log/nginx/lab.log').split('\n').filter(Boolean);

(async () => {
  const lesson = load('gateway'), all = combos(lesson), lines = [];
  // 1. 컴파일과 클래스패스
  fs.mkdirSync(classes, { recursive: true });
  sh(JDK + '/javac', ['-encoding', 'UTF-8', '-proc:none', '-cp', L + '/libs/*', '-d', classes, path.join(__dirname, 'src', 'GatewayLabApp.java')]);
  const jars = fs.readdirSync(L + '/libs').filter(f => f.endsWith('.jar') && !DROP.test(f)).map(f => '/libs/' + f)
    .concat(fs.readdirSync(L + '/libs-gateway').filter(f => f.endsWith('.jar')).map(f => '/libsg/' + f));
  // 2. 키와 설정 폴더
  fs.mkdirSync(path.join(work, 'keys'), { recursive: true }); fs.mkdirSync(path.join(work, 'cpx'), { recursive: true }); fs.mkdirSync(path.join(work, 'cfg'), { recursive: true });
  const kp = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  fs.writeFileSync(path.join(work, 'keys', 'token-private.pem'), kp.privateKey.export({ type: 'pkcs8', format: 'pem' }));
  fs.writeFileSync(path.join(work, 'cpx', 'token-public.pem'), kp.publicKey.export({ type: 'spki', format: 'pem' }));   // 화면의 classpath:token-public.pem
  fs.writeFileSync(path.join(work, 'cfg', 'args.txt'), '-Dfile.encoding=UTF-8\n-cp\n' + ['/app', '/cpx'].concat(jars).join(':') + '\nGatewayLabApp\n');
  const nginxConf = 'events {}\nhttp {\n  log_format lab \'$host $request_method $request_uri $status\';\n  access_log off;\n'
    + NAMES.map(n => '  server { listen 80; server_name ' + n + '; access_log /var/log/nginx/lab.log lab; location / { default_type text/plain; return 200 "' + n + '"; } }\n').join('') + '}\n';
  fs.writeFileSync(path.join(work, 'nginx.conf'), nginxConf);
  // 3. 네트워크와 뒤쪽 서버
  rmf(GW); rmf(BE); try { docker('network', 'rm', NET); } catch (e) { /* 없음 */ }
  docker('network', 'create', '--subnet', SUBNET, NET);
  docker('run', '-d', '--name', BE, '--network', NET, ...NAMES.flatMap(n => ['--network-alias', n]), '-v', path.join(work, 'nginx.conf') + ':/etc/nginx/nginx.conf:ro', 'nginx:1.27-alpine');
  // nginx -v와 java -version은 표준 오류로 찍는다
  const versions = { nginx: cp.spawnSync('docker', ['exec', BE, 'nginx', '-v'], { encoding: 'utf8' }).stderr.trim(),
    java: cp.spawnSync('docker', ['run', '--rm', 'eclipse-temurin:21-jre', 'java', '-version'], { encoding: 'utf8' }).stderr.split('\n')[0].trim(),
    node: docker('run', '--rm', 'node:22-alpine', 'node', '-v').trim() };
  // 4. 설정(code())이 같은 조합끼리 묶어 게이트웨이를 한 번씩 띄운다
  const groups = new Map();
  for (const c of all) { const y = lesson.code(Object.assign({}, c)); if (!groups.has(y)) groups.set(y, []); groups.get(y).push(c); }
  lines.push('# gateway_run.js: Spring Cloud Gateway 5.0.5(Spring Cloud 2025.1.5), 스프링 부트 4.1.1, 스프링 시큐리티 7.1.1, ' + versions.java + ', ' + versions.nginx + ', 클라이언트 node ' + versions.node + ', 반복 ' + REPS + '회');
  for (const [yml, cs] of groups) {
    fs.writeFileSync(path.join(work, 'cfg', 'application.yml'), yml + '\n');
    rmf(GW);
    docker('run', '-d', '--name', GW, '--network', NET, '-v', L + '/libs:/libs:ro', '-v', L + '/libs-gateway:/libsg:ro', '-v', classes + ':/app:ro',
      '-v', path.join(work, 'cpx') + ':/cpx:ro', '-v', path.join(work, 'cfg') + ':/cfg:ro', 'eclipse-temurin:21-jre',
      'java', '@/cfg/args.txt', '--spring.config.location=file:/cfg/application.yml', '--server.port=8080', '--logging.level.root=WARN',
      '--logging.level.org.springframework.cloud.gateway.handler.RoutePredicateHandlerMapping=DEBUG',
      // CSRF 검사를 요구한 요청을 세려고 스프링 시큐리티의 AndServerWebExchangeMatcher 로그를 켠다(CsrfWebFilter의 기본 조건 AND Bearer 토큰 없음)
      '--logging.level.org.springframework.security.web.server.util.matcher.AndServerWebExchangeMatcher=DEBUG', '--logging.pattern.console=%m%n');
    if (client('wait') !== 'ready') { console.error(docker('logs', GW)); throw new Error('게이트웨이 기동 실패'); }
    const key = 'stage=' + cs[0].stage + (cs[0].stage === '1' ? '|ratio=' + cs[0].ratio : '|ratio=-');
    for (const auth of [false, true]) {
      const b0 = beLog().length, g0 = docker('logs', GW).split('\n').length;
      const res = JSON.parse(client('pass', String(auth)));
      await sleep(300);
      const got = beLog().slice(b0), gl = docker('logs', GW).split('\n').slice(g0 - 1), glog = gl.filter(l => /Route matched/.test(l)).map(l => l.replace(/.*Route matched: (\S+).*/, '$1'));
      // "CsrfWebFilter의 기본 조건(데이터를 바꾸는 메서드)"과 "Bearer 토큰이 없음"이 모두 참이라 CSRF 검사를 요구받은 요청 수
      const csrf = gl.filter((l, j) => /All requestMatchers returned true/.test(l) && gl.slice(Math.max(0, j - 4), j).some(x => /CsrfWebFilter\$DefaultRequireCsrfProtectionMatcher/.test(x))).length;
      const k = key + '|auth=' + auth;
      lines.push('PASS ' + k + ' => ' + res.map(r => r.req + '>' + r.status + ':' + (r.body || '-') + (r.www ? ' [WWW-Authenticate ' + r.www.split(/[ ,]/)[0] + ']' : '')).join(';'));
      lines.push('ROUTE ' + k + ' => ' + glog.join(','));
      lines.push('CSRF ' + k + ' => CSRF 검사를 요구한 요청 ' + csrf + '건');
      const cnt = {}; NAMES.forEach(n => cnt[n] = 0); got.forEach(l => { const h = l.split(' ')[0]; cnt[h] = (cnt[h] || 0) + 1; });
      lines.push('BACKEND ' + k + ' => ' + NAMES.map(n => n + ':' + cnt[n]).join(',') + ' | ' + got.join(';'));
      const reps = JSON.parse(client('reps', String(auth), String(REPS)));
      lines.push('REPS ' + k + ' => ' + reps.map(o => Object.keys(o).sort().map(d => d + ':' + o[d]).join('+')).join(';'));
      console.log(k + ' 끝');
    }
  }
  fs.writeFileSync(path.join(__dirname, 'gateway_probe.out.txt'), lines.join('\n') + '\n');
  rmf(GW); rmf(BE); docker('network', 'rm', NET);
  console.log('끝: ' + lines.length + '줄');
})().catch(e => { console.error(e.stdout || '', e.stderr || '', e); rmf(GW); rmf(BE); try { docker('network', 'rm', NET); } catch (x) { /* 없음 */ } process.exit(1); });
