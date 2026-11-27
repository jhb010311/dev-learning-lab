// 기초개념 "로드 밸런서" 실습(nginx + 스프링 부트 서버 두 대)의 네 가지 조합(서버 구성 2 × 서버 A 끄기 2)을 실제 nginx와 실제 스프링 부트로 실행한다.
// (앞선 실행 lb_basic_probe_boot.js는 nginx 자리에 Node로 짠 모형을 두었다. 이 파일은 그 자리에 실제 nginx를 둔다.)
//
// 구성: Docker 컨테이너 하나(labv-lb_basic-pc)가 "컴퓨터 한 대" 노릇을 하고, nginx와 서버 A, 서버 B, 클라이언트(curl)가 모두 그 컨테이너의 네트워크를 함께 쓴다
//       (docker run --network container:labv-lb_basic-pc). 그래서 화면에 적힌 127.0.0.1:8081, 127.0.0.1:8082, localhost:8080이 그대로 통한다. 이 컴퓨터(Windows)의 포트는 하나도 열지 않는다.
//   nginx      : 실제 nginx(nginx:1.27-alpine 이미지). 화면의 nginx 설정 글(주석까지)을 한 글자도 바꾸지 않고 http { } 안에 넣는다.
//                덧붙인 것은 화면에 없는 테두리뿐이다: events {}, http { }, 기록을 남기는 error_log·log_format·access_log 줄.
//                worker_processes는 적지 않았으므로 nginx의 기본값 1이다.
//   서버 A·B   : 실제 스프링 부트 4(내장 톰캣). 화면의 HelloController를 그대로 컴파일하고(이 컴퓨터의 javac 21), eclipse-temurin:21-jre 이미지의 java로
//                화면의 java -jar 줄에 적힌 인자(--server.port, --app.name)를 그대로 주어 켠다(jar로 묶는 대신 컴파일한 클래스로 켠다. 라이브러리 폴더는 읽기 전용으로 붙인다).
//   클라이언트 : 화면의 curl http://localhost:8080/ 을 같은 컴퓨터(컨테이너) 안에서 그대로 6번 실행한다(요청마다 새 연결).
//   서버 A 끄기: 화면의 Ctrl+C와 같은 신호 SIGINT를 서버 A의 자바 프로세스에 보낸다(docker kill -s INT). 프로세스가 끝난 것을 확인한 뒤 다음 요청을 보낸다.
// nginx가 한 일은 nginx 자신의 기록에서 읽는다:
//   access_log의 $upstream_addr|$upstream_status = 그 요청에서 연결을 시도한 서버와 결과(예: "127.0.0.1:8081, 127.0.0.1:8082|502, 200")
//   error_log의 connect() failed (111: Connection refused), upstream server temporarily disabled
// 덤으로 확인하는 것(화면의 요청 6번 밖, "nginx를 두고 서버 A를 끄는" 조합에서만): 6번째 뒤에 곧바로 4번 더 보내 fail_timeout(10초) 안에는 8081에 연결을 시도하지 않는지,
//   10초가 지난 뒤에는 다시 시도하는지.
// 사용: node verify/net/lb_basic_probe_nginx.js     결과: verify/net/lb_basic_probe_nginx.out.txt   (Docker Desktop이 켜져 있어야 한다)
// 한 줄: 구성|끄기 => a=A가 답한 수|b=B가 답한 수|fail=실패한 요청 수|reqs=요청마다의 결과(;로 나눔)|memA=서버 A의 count|memB=...|refused=nginx가 연결 거부를 당한 기록|disabled=쓰지 않는 기간이라 시도하지 않은 서버
//         |turns=nginx가 요청마다 처음 연결을 시도한 서버|bodies=받은 글|ups=요청마다의 $upstream_addr > $upstream_status|errlog=error_log 요약|extra=덤 확인|setup=띄운 구성
// reqs의 한 칸: A#1 = 서버 A가 "받은 요청 1번째"라고 답함, B#3<A거부> = nginx가 A에서 연결 거부를 당하고 B에 넘겨 B가 3번째라고 답함, 오류ECONNREFUSED = 클라이언트(curl)가 연결 거부 오류를 받음
const fs = require('fs'), path = require('path'), cp = require('child_process');
const { load, combos } = require('../model_rows.js');
const lesson = load('lb_basic');
const JDK = 'E:/dev/jdk-21.0.12.1+1/bin/', LIBDIR = 'E:/dev/java-interview-lab/verify/spring/libs';
const NGINX_IMG = 'nginx:1.27-alpine', JRE_IMG = 'eclipse-temurin:21-jre';
const PC = 'labv-lb_basic-pc', NGX = 'labv-lb_basic-ngx', appName = n => 'labv-lb_basic-' + n.toLowerCase();
const work = path.join(__dirname, '..', 'out', 'lb_basic_nginx');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const run = (cmd, args) => new Promise(r => cp.execFile(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 26 }, (e, so, se) => r({ exit: e ? (typeof e.code === 'number' ? e.code : 1) : 0, out: so, err: String(se) })));
const docker = (...a) => run('docker', a);
async function must(...a) { const r = await docker(...a); if (r.exit) throw new Error('docker ' + a.join(' ') + ' 실패:\n' + r.out + r.err); return r.out.trim(); }

// 시험용 시작 클래스(화면에서 생략한 것). 스프링 시큐리티 jar가 클래스패스에 있어 모든 요청을 열어 두고, 서버의 count를 읽는 시험용 주소를 둔다. (lb_basic_probe_boot.js와 같은 글)
const MAIN = `package app;

import java.lang.reflect.Field;
import java.util.concurrent.atomic.AtomicInteger;
import org.springframework.boot.Banner;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.SpringBootConfiguration;
import org.springframework.boot.SpringBootVersion;
import org.springframework.boot.autoconfigure.EnableAutoConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.ComponentScan;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

@SpringBootConfiguration
@EnableAutoConfiguration
@ComponentScan
public class Main {
    @Bean SecurityFilterChain open(HttpSecurity http) throws Exception {
        return http.csrf(c -> c.disable()).authorizeHttpRequests(a -> a.anyRequest().permitAll()).build();
    }
    public static void main(String[] args) {
        SpringApplication app = new SpringApplication(Main.class);
        app.setBannerMode(Banner.Mode.OFF);
        app.setLogStartupInfo(false);
        app.run(args);
    }

    @RestController
    static class ProbeController {
        final HelloController hello;
        ProbeController(HelloController hello) { this.hello = hello; }

        @GetMapping("/probe/count")
        String count() throws ReflectiveOperationException {
            Field f = HelloController.class.getDeclaredField("count"); f.setAccessible(true);
            Field n = HelloController.class.getDeclaredField("name"); n.setAccessible(true);
            return n.get(hello) + "|" + ((AtomicInteger) f.get(hello)).get() + "|" + ProcessHandle.current().pid() + "|boot " + SpringBootVersion.getVersion()
                + "|spring " + org.springframework.core.SpringVersion.getVersion() + "|tomcat " + org.apache.catalina.util.ServerInfo.getServerNumber() + "|java " + System.getProperty("java.version");
        }
    }
}
`;

// 화면 코드 읽기
function parseScreen(code) {
  const lines = code.split('\n');
  const jStart = lines.findIndex(l => l.startsWith('// HelloController.java'));
  if (jStart < 0) throw new Error('화면 코드에 HelloController.java가 없음');
  const java = lines.slice(jStart).join('\n');
  const conf = lines.slice(0, jStart).join('\n');
  const jars = [...conf.matchAll(/^java -jar app\.jar (--server\.port=(\d+) --app\.name=(\w+))$/gm)].map(m => ({ args: m[1].split(' '), port: +m[2], name: m[3] }));
  // nginx 설정 글: "# nginx 설정" 줄부터 server { } 블록을 닫는 줄까지, 주석까지 그대로
  let nginxText = null, upstream = null, listen = null;
  const ns = lines.findIndex(l => l.startsWith('# nginx 설정'));
  if (ns >= 0) {
    const ss = lines.findIndex((l, i) => i > ns && l === 'server {'), se = lines.findIndex((l, i) => i > ss && l === '}');
    if (ss < 0 || se < 0) throw new Error('화면의 nginx 설정에서 server 블록을 찾지 못함');
    nginxText = lines.slice(ns, se + 1).join('\n');
    const bare = nginxText.split('\n').map(l => l.replace(/#.*$/, '')).join('\n');
    upstream = [...bare.matchAll(/^\s+server\s+([\d.]+:\d+)\s*;/gm)].map(m => m[1]);
    listen = +(/listen\s+(\d+);/.exec(bare) || [])[1];
  }
  const client = /^# 클라이언트: (curl (http:\/\/localhost:(\d+)\/)) 요청을 (\d+)번 보낸다$/m.exec(conf);
  const kill = /^# 요청 (\d+)번 뒤 서버 A를 끈다 \(서버 A를 켠 창에서 Ctrl\+C\)$/m.exec(conf);
  if (!client) throw new Error('화면 코드에 클라이언트 줄이 없음');
  return { java, jars, nginxText, upstream, listen, clientCmd: client[1], url: client[2], clientPort: +client[3], count: +client[4], killAfter: kill ? +kill[1] : null };
}
const nginxConf = text => [
  '# 실행을 위해 덧붙인 줄(화면에 없음): 기록 위치와 형식, events 블록, http 블록의 테두리',
  'error_log /tmp/error.log warn;',
  'events {}',
  'http {',
  "    log_format probe '$msec|$remote_addr|$request|$upstream_addr|$upstream_status|$status';",
  '    access_log /tmp/access.log probe;',
  '# ---- 아래는 화면의 nginx 설정 그대로 ----',
  text,
  '# ---- 화면의 nginx 설정 끝 ----',
  '}', ''].join('\n');

// 클라이언트: "컴퓨터" 컨테이너 안에서 curl을 실행한다. 요청 한 번이 curl 한 번(새 연결)이다.
async function curl(url) {
  const r = await docker('exec', PC, 'curl', '-sS', '-v', '--max-time', '15', '-o', '-', '-w', '\n@@%{http_code}@@', url);
  if (r.exit === 0) { const m = /^([\s\S]*)\n@@(\d+)@@$/.exec(r.out); return { status: +m[2], body: m[1], server: (/^< Server: (.*)$/m.exec(r.err) || [])[1] || null }; }
  const tries = [...r.err.matchAll(/^\* connect to (\S+) port (\d+) from \S+ port \d+ failed: (.*)$/gm)].map(m => m[1] + ':' + m[2] + ' ' + m[3].trim());
  const refused = r.exit === 7 && tries.length > 0 && tries.every(t => /Connection refused$/.test(t));
  return { err: refused ? 'ECONNREFUSED' : 'curl' + r.exit, tries };
}
const inside = async url => (await docker('exec', PC, 'curl', '-s', '--max-time', '5', url));
const listening = async () => (await must('exec', PC, 'netstat', '-ltn')).split('\n').filter(l => /LISTEN/.test(l)).map(l => l.trim().split(/\s+/)[3]);
async function cleanup() { await docker('rm', '-f', NGX, appName('A'), appName('B'), PC); }

async function startBoot(j) {
  const name = appName(j.name);
  await must('run', '-d', '--name', name, '--network', 'container:' + PC, '-v', LIBDIR + ':/libs:ro', '-v', path.join(work, 'classes') + ':/app:ro', JRE_IMG,
    'java', '-Dfile.encoding=UTF-8', '-cp', '/app:/libs/*', 'app.Main', ...j.args, '--logging.level.root=WARN');
  const count = async () => { const r = await inside('http://127.0.0.1:' + j.port + '/probe/count'); return r.exit ? null : r.out; };
  for (let i = 0; ; i++) {
    const r = await count();
    if (r && r.startsWith(j.name + '|')) return { name: j.name, cname: name, port: j.port, info: r, count: async () => (await count()).split('|')[1] };
    if (i > 120) { console.log((await docker('logs', name)).out); throw new Error(j.name + ' 서버가 뜨지 않음'); }
    await sleep(500);
  }
}

async function runCombo(c) {
  const code = lesson.code(Object.assign({}, c)), sc = parseScreen(code);
  await cleanup();
  await must('run', '-d', '--name', PC, NGINX_IMG, 'sleep', '3600');           // "컴퓨터 한 대": 네트워크를 함께 쓸 컨테이너(여기서 curl도 실행한다)
  const servers = [];
  for (const j of sc.jars) servers.push(await startBoot(j));
  const byName = Object.fromEntries(servers.map(s => [s.name, s]));
  const nameOf = Object.fromEntries(sc.jars.map(j => ['127.0.0.1:' + j.port, j.name]));
  let conf = null, nginxVer = null, workers = 0;
  if (sc.nginxText) {
    conf = nginxConf(sc.nginxText);
    const cf = path.join(work, 'nginx_' + c.servers + '_' + c.down + '.conf'); fs.writeFileSync(cf, conf);
    await must('run', '-d', '--name', NGX, '--network', 'container:' + PC, '-v', cf + ':/etc/nginx/nginx.conf:ro', NGINX_IMG);
    for (let i = 0; ; i++) {                                                     // 요청을 보내 보지 않고(라운드 로빈 차례를 쓰지 않게) 포트가 열렸는지만 본다
      if ((await listening()).includes('0.0.0.0:' + sc.listen)) break;
      if (i > 40) { console.log((await docker('logs', NGX)).out + (await docker('logs', NGX)).err); throw new Error('nginx가 뜨지 않음'); }
      await sleep(250);
    }
    nginxVer = (await docker('exec', NGX, 'nginx', '-v')).err.trim().replace('nginx version: ', '');
    workers = (await must('exec', NGX, 'ps')).split('\n').filter(l => /nginx: worker process/.test(l)).length;   // 작업 프로세스 수(라운드 로빈 차례는 작업 프로세스마다 따로 센다)
  }
  const accessLog = async () => !sc.nginxText ? [] : (await must('exec', NGX, 'cat', '/tmp/access.log')).split('\n').filter(Boolean).map(l => { const f = l.split('|'); return { msec: +f[0], remote: f[1], request: f[2], addr: f[3].split(', '), st: f[4].split(', '), status: f[5] }; });
  const errorLog = async () => !sc.nginxText ? [] : (await must('exec', NGX, 'cat', '/tmp/error.log')).split('\n').filter(Boolean);
  const reqs = [], bodies = []; let a = 0, b = 0, fail = 0, memAatKill = null, killed = '안 함', t5 = 0;
  for (let i = 1; i <= sc.count; i++) {
    if (sc.killAfter && i === sc.killAfter + 1) {
      memAatKill = await byName.A.count();
      await must('kill', '-s', 'INT', byName.A.cname);                           // Ctrl+C와 같은 신호
      const code = await must('wait', byName.A.cname);
      const still = (await listening()).filter(x => x.endsWith(':' + byName.A.port));
      if (still.length) throw new Error('서버 A를 껐는데 포트가 아직 열려 있음: ' + still);
      killed = 'SIGINT, 종료 코드 ' + code + ', ' + byName.A.port + ' 포트 닫힘';
      byName.A.dead = true;
    }
    const r = await curl(sc.url);
    if (i === 5) t5 = Date.now();
    if (r.err) { fail++; reqs.push('오류' + r.err); bodies.push('(' + r.err + ')'); continue; }
    bodies.push(r.status + ' ' + r.body);
    const m = /^나는 ([AB]), 받은 요청 (\d+)번째$/.exec(r.body);
    if (r.status !== 200 || !m) { fail++; reqs.push('상태' + r.status + ':' + r.body); continue; }
    if (m[1] === 'A') a++; else b++;
    reqs.push(m[1] + '#' + m[2]);
  }
  const memA = byName.A.dead ? memAatKill : await byName.A.count(), memB = byName.B ? await byName.B.count() : '(서버 B 없음)';
  // nginx 자신의 기록에서: 요청마다 연결을 시도한 서버와 결과
  const log = await accessLog(), err = await errorLog();
  if (sc.nginxText && log.length !== sc.count) throw new Error('access_log 줄 수 ' + log.length + ' ≠ 요청 수 ' + sc.count);
  const refusedLines = err.filter(l => /connect\(\) failed \(111: Connection refused\) while connecting to upstream/.test(l));
  const disabledLines = err.filter(l => /upstream server temporarily disabled while connecting to upstream/.test(l));
  const refused = [], disabled = [], off = {};
  log.forEach((e, i) => {
    const ref = e.addr.filter((x, k) => e.st[k] === '502').map(x => nameOf[x]);
    if (ref.length) { refused.push((i + 1) + '번째 요청: ' + ref.join(',')); if (reqs[i] && /^[AB]#/.test(reqs[i])) reqs[i] += '<' + ref.join(',') + '거부>'; }
    // 앞선 요청에서 "temporarily disabled"가 기록된 서버인데 이 요청에서 연결을 시도하지 않았으면 적는다
    const skip = Object.keys(off).filter(n => !e.addr.map(x => nameOf[x]).includes(n) && e.msec - off[n] <= 10);
    if (skip.length) disabled.push((i + 1) + '번째 요청: ' + skip.join(','));
    ref.forEach(n => { if (disabledLines.some(l => l.includes('upstream: "http://127.0.0.1:' + byName[n].port + '/'))) off[n] = e.msec; });
  });
  // 덤: fail_timeout 안과 밖
  let extra = '(해당 없음)';
  if (sc.nginxText && sc.killAfter) {
    const more = []; for (let i = 0; i < 4; i++) more.push(await curl(sc.url));
    const l1 = await accessLog(), inWin = l1.slice(sc.count);
    const base = l1[4].msec, late = inWin.filter(e => e.msec - base > 10).length;
    const wait = 11500 - (Date.now() - t5); if (wait > 0) await sleep(wait);
    let after = -1, tried = 0;
    for (let i = 1; i <= 8 && after < 0; i++) { await curl(sc.url); tried = i; const l2 = await accessLog(); if (l2[l2.length - 1].addr.includes('127.0.0.1:' + byName.A.port)) after = i; }
    const l3 = await accessLog(), lastE = l3[l3.length - 1];
    extra = '10초 안에 4번 더: ' + inWin.map(e => e.addr.map(x => nameOf[x]).join('>') + '(' + (e.msec - base).toFixed(1) + '초 뒤)').join(' ') + (late ? ' [10초를 넘긴 요청 ' + late + '개]' : '') + ' 답 ' + more.map(x => x.err || x.body.replace(/^나는 ([AB]), 받은 요청 (\d+)번째$/, '$1#$2')).join(',')
      + ' / 10초 지난 뒤: ' + (after < 0 ? tried + '번 보내도 A에 다시 시도하지 않음' : after + '번째 요청에서 A에 다시 연결 시도 ' + lastE.addr.map(x => nameOf[x]).join('>') + ' ' + lastE.st.join('>') + '(' + (lastE.msec - base).toFixed(1) + '초 뒤)');
  }
  const info = servers[0].info;
  const setup = 'jar ' + sc.jars.map(j => j.name + ':' + j.args.join(' ')).join(',') + '|nginx ' + (sc.nginxText ? nginxVer + ' 작업 프로세스 ' + workers + '개 upstream ' + sc.upstream.join(',') + ' listen ' + sc.listen : '없음') + '|클라이언트 ' + sc.clientCmd + ' ' + sc.count + '번|끄기 ' + (sc.killAfter ? sc.killAfter + '번 뒤 ' + killed : '안 함');
  await cleanup();
  return { info, nginxVer, conf, line: ['a=' + a, 'b=' + (byName.B ? b : '(서버 B 없음)'), 'fail=' + fail, 'reqs=' + reqs.join(';'), 'memA=' + memA, 'memB=' + memB,
    'refused=' + (refused.length ? refused.join(' / ') : '(없음)'), 'disabled=' + (disabled.length ? disabled.join(' / ') : '(없음)'),
    'turns=' + (sc.nginxText ? log.map(e => nameOf[e.addr[0]]).join('') : '(nginx 없음)'), 'bodies=' + bodies.join(' / '),
    'ups=' + (sc.nginxText ? log.map(e => e.addr.join(',') + '>' + e.st.join(',')).join(' ; ') : '(nginx 없음)'),
    'errlog=' + (sc.nginxText ? 'connect() failed (111: Connection refused) ' + refusedLines.length + '줄, upstream server temporarily disabled ' + disabledLines.length + '줄 (화면의 요청 ' + sc.count + '번 동안)' : '(nginx 없음)'),
    'extra=' + extra, 'setup=' + setup].join('|') };
}

(async () => {
  // 1. 화면의 HelloController 컴파일 (네 조합의 자바 부분이 같은 글인지도 확인)
  const all = combos(lesson).map(c => parseScreen(lesson.code(Object.assign({}, c))).java);
  if (new Set(all).size !== 1) throw new Error('조합마다 화면의 자바 코드가 다름');
  const sd = path.join(work, 'src', 'app'), classes = path.join(work, 'classes');
  fs.rmSync(classes, { recursive: true, force: true });
  fs.mkdirSync(sd, { recursive: true }); fs.mkdirSync(classes, { recursive: true });
  fs.writeFileSync(path.join(sd, 'HelloController.java'), 'package app;\n\n' + all[0] + '\n');
  fs.writeFileSync(path.join(sd, 'Main.java'), MAIN);
  const r = await run(JDK + 'javac', ['-encoding', 'UTF-8', '-proc:none', '-parameters', '-cp', LIBDIR + '/*', '-d', classes, path.join(sd, 'HelloController.java'), path.join(sd, 'Main.java')]);
  if (r.exit) throw new Error('javac 실패:\n' + r.out + r.err);
  // 2. 조합 실행
  const out = [], body = [], confs = []; let nginxVer = null, info = null;
  for (const c of combos(lesson)) {
    const res = await runCombo(c);
    info = info || res.info; nginxVer = nginxVer || res.nginxVer;
    if (res.conf) confs.push('# nginx.conf(' + c.servers + '|' + c.down + ' 조합에서 실행한 그대로) ' + JSON.stringify(res.conf));
    body.push(c.servers + '|' + c.down + ' => ' + res.line);
    console.log(body[body.length - 1]);
  }
  const curlVer = (await docker('run', '--rm', NGINX_IMG, 'curl', '--version')).out.split('\n')[0].split(' ').slice(0, 2).join(' ');
  const dockerVer = (await docker('version', '--format', '{{.Server.Version}}')).out.trim();
  out.push('# 앞단: 실제 ' + nginxVer + ' (' + NGINX_IMG + ' 이미지) · 서버: 스프링 부트(' + info.split('|').slice(3).join(', ') + ', ' + JRE_IMG + ' 이미지), 화면의 HelloController를 그대로 컴파일 · 클라이언트: ' + curlVer
    + ' · Docker ' + dockerVer + ', 컨테이너 하나의 네트워크를 nginx·서버 A·서버 B·curl이 함께 씀(화면의 127.0.0.1과 포트 번호 그대로) · node ' + process.version);
  confs.forEach(l => out.push(l));
  fs.writeFileSync(path.join(__dirname, 'lb_basic_probe_nginx.out.txt'), out.concat(body).join('\n') + '\n');
  console.log(out[0]);
  process.exit(0);
})().catch(async e => { console.error(e); await cleanup(); process.exit(1); });
