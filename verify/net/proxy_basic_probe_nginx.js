// 기초개념 "프록시 서버" 실습(nginx + 스프링 부트)의 모든 설정 조합(부르는 주소 2 x server.address 줄 2 x 켜 둔 프로그램 3 = 12)을 실제 nginx와 실제 스프링 부트로 실행한다.
// (앞선 실행 proxy_basic_probe_boot.js는 nginx 자리에 Node.js 모형을 두고 주소를 루프백으로 바꿔 썼다. 이 파일은 그 자리에 실제 nginx를 두고, 화면의 주소를 그대로 쓴다.)
// 사용: node verify/net/proxy_basic_probe_nginx.js      결과: verify/net/proxy_basic_probe_nginx.out.txt   (Docker Desktop이 켜져 있어야 한다)
//
// 구성(Docker. 이 컴퓨터의 포트는 하나도 열지 않고, 바깥 네트워크로 나가는 요청도 없다):
//   Docker 네트워크 labv-proxy_basic-net = 203.0.113.0/24 (문서용 주소 범위 TEST-NET-3)
//   "서버 컴퓨터" = 컨테이너 labv-proxy_basic-host. 이 컨테이너의 네트워크를 nginx 컨테이너와 스프링 부트 컨테이너가 함께 쓴다(--network container:...).
//       그래서 둘은 한 컴퓨터의 두 프로그램이고, 화면의 127.0.0.1:8080이 그대로 통한다.
//       주소: Docker가 준 203.0.113.10에 더해, 화면의 서버 주소 192.0.2.10을 같은 네트워크 장치에 붙였다(ip addr add 192.0.2.10/32 dev eth0).
//   "사용자의 컴퓨터" = 컨테이너 labv-proxy_basic-user, 주소 203.0.113.7(화면 그대로). 192.0.2.10으로 가는 길을 서버 컴퓨터로 잡았다(ip route add 192.0.2.10/32 via 203.0.113.10).
//       사용자는 서버 컴퓨터와 다른 컴퓨터(다른 네트워크 공간)이므로 서버 컴퓨터의 127.0.0.1에는 닿을 수 없다.
//   그러므로 주소와 포트는 화면과 실행이 같다: 사용자 203.0.113.7, 서버 컴퓨터 192.0.2.10, nginx 80, 스프링 부트 8080, proxy_pass의 127.0.0.1:8080. 바꿔 적은 값이 없다.
// 화면의 코드(lesson.code())를 그대로 읽어 실행한다.
//   - nginx: 실제 nginx(nginx:1.27-alpine 이미지). 화면의 nginx 설정 글(server { } 블록)을 한 글자도 바꾸지 않고 http { } 안에 넣는다.
//     덧붙인 것은 화면에 없는 테두리뿐이다: events {}, http { }, 기록을 남기는 error_log·log_format·access_log 줄.
//   - 스프링 부트: 실제 스프링 부트 4(내장 톰캣). 화면의 HelloController 글에 "package app;" 한 줄만 붙여 컴파일하고(이 컴퓨터의 javac 21),
//     화면의 application.properties 줄을 그대로 파일로 써서 eclipse-temurin:21-jre 이미지의 java로 띄운다(server.port=8080도 그대로).
//     실행용 Main(@SpringBootApplication)과 /hello 요청을 세고 받은 헤더를 적어 두는 필터, /_probe는 이 파일이 덧붙인 것이며 화면에 없다.
//   - 사용자: 사용자 컴퓨터(컨테이너)에서 curl로 화면의 주소를 그대로 부른다.
//   - 꺼진 프로그램: 그 컨테이너를 없앤다. 그러면 그 포트에서 기다리는 프로그램이 없다.
// nginx가 한 일은 nginx 자신의 기록(access_log, error_log)에서, 스프링 부트에 도착한 것은 스프링 부트가 적어 둔 것(/_probe)에서 읽는다.
// 한 줄: via|bind|up => JSON
const fs = require('fs'), path = require('path'), cp = require('child_process');
const { load, combos } = require('../model_rows.js');
const lesson = load('proxy_basic');
const JDK = 'E:/dev/jdk-21.0.12.1+1/bin/', LIBDIR = 'E:/dev/java-interview-lab/verify/spring/libs';
const NGINX_IMG = 'nginx:1.27-alpine', JRE_IMG = 'eclipse-temurin:21-jre';
const NET = 'labv-proxy_basic-net', HOST = 'labv-proxy_basic-host', USER = 'labv-proxy_basic-user', NGX = 'labv-proxy_basic-ngx', APP = 'labv-proxy_basic-app';
const SUBNET = '203.0.113.0/24', HOST_DOCKER_IP = '203.0.113.10';
const work = path.join(__dirname, '..', 'out', 'proxy_basic_nginx');
const run = (cmd, args) => new Promise(r => cp.execFile(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 26 }, (e, so, se) => r({ exit: e ? (typeof e.code === 'number' ? e.code : 1) : 0, out: so, err: String(se) })));
const docker = (...a) => run('docker', a);
async function must(...a) { const r = await docker(...a); if (r.exit) throw new Error('docker ' + a.join(' ') + ' 실패:\n' + r.out + r.err); return r.out.trim(); }
const sleep = ms => new Promise(r => setTimeout(r, ms));

// 스프링 부트 웹(spring-boot-starter-webmvc에 해당하는 jar)만 쓴다. 시큐리티·JPA·JDBC는 넣지 않는다. (proxy_basic_probe_boot.js와 같은 목록)
const JARS = fs.readdirSync(LIBDIR).filter(f => /^(spring-(core|beans|context|aop|expression|web|webmvc|jcl)-|spring-boot-(4|autoconfigure|servlet|tomcat-4|web-server|webmvc|http-converter|jackson-4)|tomcat-embed-|jackson-|logback-|slf4j-|jul-to-slf4j|log4j-|micrometer-|jspecify|commons-logging|snakeyaml|jakarta\.annotation)/.test(f));

// ---------- 화면 글 읽기 ----------
function parseScreen(text) {
  const L = text.split('\n'), r = { url: null, nginxText: null, nginxOn: true, props: [], springOn: true, java: null };
  r.url = L.find(l => /^http:\/\//.test(l));
  const ni = L.findIndex(l => l.startsWith('# nginx 설정')); r.nginxOn = !/지금은 nginx를 껐다/.test(L[ni]);
  const ss = L.findIndex((l, i) => i > ni && l === 'server {'), se = L.findIndex((l, i) => i > ss && l === '}');
  if (ss !== ni + 1 || se < 0) throw new Error('화면의 nginx 설정에서 server 블록을 찾지 못함');
  r.nginxText = L.slice(ss, se + 1).join('\n');
  const pi = L.findIndex(l => l.startsWith('# application.properties')); r.springOn = !/지금은 껐다/.test(L[pi]);
  for (let i = pi + 1; L[i] !== ''; i++) if (!L[i].startsWith('#')) r.props.push(L[i]);
  r.java = L.slice(L.indexOf('// HelloController.java')).join('\n');
  return r;
}
const nginxConf = text => [
  '# 실행을 위해 덧붙인 줄(화면에 없음): 기록 위치와 형식, events 블록, http 블록의 테두리',
  'error_log /tmp/error.log warn;',
  'events {}',
  'http {',
  "    log_format probe '$msec|$remote_addr|$request|$http_host|$host|$http_x_forwarded_for|$proxy_add_x_forwarded_for|$upstream_addr|$upstream_status|$status';",
  '    access_log /tmp/access.log probe;',
  '# ---- 아래는 화면의 nginx 설정 그대로 ----',
  text,
  '# ---- 화면의 nginx 설정 끝 ----',
  '}', ''].join('\n');

const MAIN = String.raw`package app;

import jakarta.servlet.Filter;
import jakarta.servlet.http.HttpServletRequest;
import java.util.concurrent.atomic.AtomicInteger;
import org.springframework.boot.Banner;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.SpringBootVersion;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.context.annotation.Bean;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

// 실행용(화면에 없음): 스프링 부트를 띄우고, /hello 요청 수를 세고, 마지막 /hello 요청이 어떻게 도착했는지 적어 둔다
@SpringBootApplication
public class Main {
    static final AtomicInteger HITS = new AtomicInteger();
    static volatile String last = "null";

    static String q(String s) { return s == null ? "null" : "\"" + s.replace("\\", "\\\\").replace("\"", "\\\"") + "\""; }

    @Bean Filter hitCounter() {
        return (req, res, chain) -> {
            HttpServletRequest r = (HttpServletRequest) req;
            if ("/hello".equals(r.getRequestURI())) {
                HITS.incrementAndGet();
                last = "{\"remoteAddr\":" + q(r.getRemoteAddr()) + ",\"localAddr\":" + q(r.getLocalAddr()) + ",\"localPort\":" + r.getLocalPort() + ",\"protocol\":" + q(r.getProtocol())
                    + ",\"host\":" + q(r.getHeader("Host")) + ",\"x-forwarded-for\":" + q(r.getHeader("X-Forwarded-For")) + ",\"connection\":" + q(r.getHeader("Connection")) + "}";
            }
            chain.doFilter(req, res);
        };
    }

    public static void main(String[] args) {
        SpringApplication app = new SpringApplication(Main.class);
        app.setBannerMode(Banner.Mode.OFF);
        app.setLogStartupInfo(false);
        app.run(args);
    }

    @RestController
    static class ProbeInfo {
        @GetMapping("/_probe")
        String info() {
            return "{\"boot\":\"" + SpringBootVersion.getVersion() + "\",\"spring\":\"" + org.springframework.core.SpringVersion.getVersion()
                + "\",\"tomcat\":\"" + org.apache.catalina.util.ServerInfo.getServerNumber() + "\",\"java\":\"" + System.getProperty("java.version")
                + "\",\"hits\":" + HITS.get() + ",\"last\":" + last + "}";
        }
    }
}
`;

async function cleanup() { await docker('rm', '-f', NGX, APP, USER, HOST); await docker('network', 'rm', NET); }
const listening = async () => (await must('exec', HOST, 'netstat', '-ltn')).split('\n').filter(l => /LISTEN/.test(l)).map(l => l.trim().split(/\s+/)[3]).filter(a => !a.startsWith('127.0.0.11:')).sort();   // 127.0.0.11은 Docker의 이름 풀이용
const probe = async () => { const r = await docker('exec', HOST, 'curl', '-s', '--max-time', '5', 'http://127.0.0.1:8080/_probe'); try { return r.exit ? null : JSON.parse(r.out); } catch (e) { return null; } };

// 사용자: 사용자 컴퓨터(컨테이너)에서 curl로 부른다
async function curl(url) {
  const r = await docker('exec', USER, 'curl', '-sS', '-v', '--max-time', '15', '-o', '-', '-w', '\n@@%{http_code}|%{content_type}|%{remote_ip}:%{remote_port}|%{local_ip}@@', url);
  const hdr = n => (new RegExp('^< ' + n + ': (.*)$', 'mi').exec(r.err) || [])[1] || null;
  if (r.exit === 0) {
    const m = /^([\s\S]*)\n@@(\d+)\|([^|]*)\|([^|]*)\|([^|]*)@@$/.exec(r.out);
    return { ok: true, status: +m[2], statusLine: (/^< (HTTP\/\S+ \d+.*)$/m.exec(r.err) || [])[1].trimEnd(), contentType: m[3] || null, server: hdr('Server'), body: m[1], connectedTo: m[4], from: m[5] };
  }
  const tries = [...r.err.matchAll(/^\* connect to (\S+) port (\d+) from (\S+) port \d+ failed: (.*)$/gm)].map(m => ({ to: m[1] + ':' + m[2], from: m[3], why: m[4].trim() }));
  const refused = r.exit === 7 && tries.length > 0 && tries.every(t => t.why === 'Connection refused');
  return { ok: false, errCode: refused ? 'ECONNREFUSED' : 'curl' + r.exit, curlExit: r.exit, tries };
}

(async () => {
  const all = combos(lesson);
  const scr = all.map(c => ({ c, text: lesson.code(Object.assign({}, c)) })).map(x => Object.assign(x, { s: parseScreen(x.text) }));
  // 1. 컴파일 (화면의 컨트롤러와 nginx 설정은 모든 조합에서 같은 글이어야 한다)
  const javas = new Set(scr.map(x => x.s.java)); if (javas.size !== 1) throw new Error('조합마다 컨트롤러 글이 다름');
  const ngs = new Set(scr.map(x => x.s.nginxText)); if (ngs.size !== 1) throw new Error('조합마다 nginx 설정 글이 다름');
  const sd = path.join(work, 'src', 'app'), cd = path.join(work, 'classes');
  fs.rmSync(cd, { recursive: true, force: true });
  fs.mkdirSync(sd, { recursive: true }); fs.mkdirSync(cd, { recursive: true });
  fs.writeFileSync(path.join(sd, 'HelloController.java'), 'package app;\n\n' + [...javas][0]); fs.writeFileSync(path.join(sd, 'Main.java'), MAIN);
  const jc = await run(JDK + 'javac', ['-encoding', 'UTF-8', '-proc:none', '-parameters', '-cp', JARS.map(f => LIBDIR + '/' + f).join(';'), '-d', cd, path.join(sd, 'HelloController.java'), path.join(sd, 'Main.java')]);
  if (jc.exit) throw new Error('javac 실패:\n' + jc.out + jc.err);
  const conf = nginxConf([...ngs][0]), confFile = path.join(work, 'nginx.conf'); fs.writeFileSync(confFile, conf);
  // 2. 네트워크와 두 "컴퓨터"
  await cleanup();
  await must('network', 'create', '--subnet', SUBNET, NET);
  await must('run', '-d', '--name', HOST, '--network', NET, '--ip', HOST_DOCKER_IP, '--cap-add', 'NET_ADMIN', NGINX_IMG, 'sleep', '3600');
  await must('exec', HOST, 'ip', 'addr', 'add', lesson.HOST + '/32', 'dev', 'eth0');
  await must('run', '-d', '--name', USER, '--network', NET, '--ip', lesson.CL, '--cap-add', 'NET_ADMIN', NGINX_IMG, 'sleep', '3600');
  await must('exec', USER, 'ip', 'route', 'add', lesson.HOST + '/32', 'via', HOST_DOCKER_IP);
  const hostAddrs = (await must('exec', HOST, 'ip', '-4', '-o', 'addr', 'show')).split('\n').map(l => l.trim().split(/\s+/)).map(f => f[1] + ' ' + f[3]).join(', ');
  const userAddrs = (await must('exec', USER, 'ip', '-4', '-o', 'addr', 'show')).split('\n').map(l => l.trim().split(/\s+/)).map(f => f[1] + ' ' + f[3]).join(', ');
  // 3. 켜고 끄기
  const st = { nginx: false, spring: null }; let nginxVer = null, info = null, runNo = 0; const bound = {};
  async function setNginx(on) {
    if (st.nginx === on) return;
    if (on) {
      await must('run', '-d', '--name', NGX, '--network', 'container:' + HOST, '-v', confFile + ':/etc/nginx/nginx.conf:ro', NGINX_IMG);
      for (let i = 0; !(await listening()).includes('0.0.0.0:80'); i++) { if (i > 40) { const l = await docker('logs', NGX); throw new Error('nginx가 뜨지 않음\n' + l.out + l.err); } await sleep(250); }
      nginxVer = (await docker('exec', NGX, 'nginx', '-v')).err.trim().replace('nginx version: ', '');
    } else { await must('rm', '-f', NGX); if ((await listening()).some(a => a.endsWith(':80'))) throw new Error('nginx를 껐는데 80번이 열려 있음'); }
    st.nginx = on;
  }
  async function setSpring(props) {
    if (st.spring === props) return;
    if (st.spring !== null) { await must('rm', '-f', APP); if ((await listening()).some(a => a.endsWith(':8080'))) throw new Error('스프링 부트를 껐는데 8080번이 열려 있음'); }
    if (props !== null) {
      const dir = path.join(work, 'run' + runNo++); fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'application.properties'), props + '\n');                            // 화면의 줄 그대로
      await must('run', '-d', '--name', APP, '--network', 'container:' + HOST, '-v', LIBDIR + ':/libs:ro', '-v', cd + ':/app:ro', '-v', dir + ':/work:ro', '-w', '/work', JRE_IMG,
        'java', '-Dfile.encoding=UTF-8', '-cp', '/app:' + JARS.map(f => '/libs/' + f).join(':'), 'app.Main', '--logging.level.root=WARN');
      for (let i = 0; ; i++) { const p = await probe(); if (p) { info = p; break; } if (i > 120) { const l = await docker('logs', APP); throw new Error('스프링 부트가 뜨지 않음\n' + l.out + l.err); } await sleep(500); }
      bound[props] = (await listening()).filter(a => a.endsWith(':8080'));
    }
    st.spring = props;
  }
  const accessLog = async () => !st.nginx ? [] : (await must('exec', NGX, 'cat', '/tmp/access.log')).split('\n').filter(Boolean).map(l => { const f = l.split('|'); return { remote_addr: f[1], request: f[2], http_host: f[3], host: f[4], http_x_forwarded_for: f[5], proxy_add_x_forwarded_for: f[6], upstream_addr: f[7], upstream_status: f[8], status: f[9] }; });
  const errorLog = async () => !st.nginx ? [] : (await must('exec', NGX, 'cat', '/tmp/error.log')).split('\n').filter(Boolean);
  // 4. 조합 실행 (스프링 부트를 다시 띄우는 횟수가 적도록 server.address 줄, 켜 둔 프로그램 순으로 돈다)
  const order = scr.slice().sort((a, b) => (a.c.bind - b.c.bind) || (['both', 'noproxy', 'noserver'].indexOf(a.c.up) - ['both', 'noproxy', 'noserver'].indexOf(b.c.up)));
  const result = {};
  for (const x of order) {
    const s = x.s, ps = s.props.join('\n');
    await setSpring(s.springOn ? ps : null);
    await setNginx(s.nginxOn);
    const listen = await listening();
    const a0 = (await accessLog()).length, e0 = (await errorLog()).length, h0 = s.springOn ? (await probe()).hits : 0;
    const cl = await curl(s.url);
    await sleep(100);
    const p1 = s.springOn ? await probe() : null, h1 = p1 ? p1.hits : 0;
    result[[x.c.via, x.c.bind, x.c.up].join('|')] = {
      text: x.text, nginxOn: s.nginxOn, springOn: s.springOn, listening: listen, called: s.url, client: cl,
      nginxLog: (await accessLog()).slice(a0), nginxErr: (await errorLog()).slice(e0).map(l => l.replace(/^\S+ \S+ /, '').replace(/ \d+#\d+: \*\d+/, '')),
      springHelloRequests: h1 - h0, springGot: h1 - h0 > 0 ? p1.last : null,
    };
    console.log([x.c.via, x.c.bind, x.c.up].join('|') + ' => ' + (cl.ok ? cl.status + ' ' + cl.body.split('\n')[0] : cl.errCode));
  }
  const curlVer = (await docker('exec', USER, 'curl', '--version')).out.split('\n')[0].split(' ').slice(0, 2).join(' ');
  const dockerVer = (await docker('version', '--format', '{{.Server.Version}}')).out.trim();
  await cleanup();
  const out = ['# 실제 ' + nginxVer + ' (' + NGINX_IMG + ' 이미지) · spring boot ' + info.boot + ' · spring ' + info.spring + ' · tomcat ' + info.tomcat + ' · java ' + info.java + ' (' + JRE_IMG + ' 이미지) · 사용자: ' + curlVer
    + ' · Docker ' + dockerVer + ' · 주소는 화면 그대로(사용자 ' + lesson.CL + ', 서버 컴퓨터 ' + lesson.HOST + ') · node ' + process.version + ' · 형식: via|bind|up => JSON'];
  out.push('# 서버 컴퓨터의 주소(ip addr) ' + hostAddrs + ' · 사용자 컴퓨터의 주소 ' + userAddrs);
  out.push('# nginx.conf(실행한 그대로) ' + JSON.stringify(conf));
  for (const ps of Object.keys(bound)) out.push('# application.properties(실행한 그대로) ' + JSON.stringify(ps + '\n') + ' → 기다리는 주소(netstat) ' + JSON.stringify(bound[ps]));
  for (const x of scr) { const k = [x.c.via, x.c.bind, x.c.up].join('|'); out.push(k + ' => ' + JSON.stringify(result[k])); }
  fs.writeFileSync(path.join(__dirname, 'proxy_basic_probe_nginx.out.txt'), out.join('\n') + '\n');
  console.log(out.slice(0, 5).join('\n'));
  process.exit(0);
})().catch(async e => { console.error(e); await cleanup(); process.exit(1); });
