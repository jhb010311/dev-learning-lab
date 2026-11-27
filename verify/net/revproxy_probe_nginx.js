// "프록시와 리버스 프록시" 실습(nginx + 스프링 부트 forward-headers-strategy)의 32가지 조합을 실제 nginx와 실제 스프링 부트로 실행한다.
// (앞선 실행 revproxy_probe_boot.js는 nginx 자리에 Node 프록시를 두고, 주소를 루프백으로 바꾸고, internal-proxies를 좁혀서 썼다.
//  이 파일은 그 자리에 실제 nginx를 두고, 화면의 주소를 그대로 쓰며, internal-proxies는 스프링 부트의 기본값 그대로 둔다.)
// 사용: node verify/net/revproxy_probe_nginx.js   (Docker Desktop이 켜져 있어야 하고, openssl이 PATH에 있어야 함: Git Bash)
// 결과: verify/net/revproxy_probe_nginx.out.txt
//
// 구성(Docker. 이 컴퓨터의 포트는 하나도 열지 않고, 바깥 네트워크로 나가는 요청도 없다):
//   바깥 네트워크 labv-revproxy-out = 203.0.113.0/24(문서용 주소 범위), 내부망 labv-revproxy-in = 10.0.0.0/24(사설 주소 범위)
//   클라이언트 = 컨테이너 labv-revproxy-user, 바깥 네트워크의 203.0.113.7(화면 그대로). curl로 요청한다.
//       shop.example은 화면대로 nginx의 주소 10.0.0.5를 가리키게 했고(/etc/hosts), 10.0.0.5로 가는 길을 nginx 컨테이너의 바깥쪽 주소로 잡았다(ip route add 10.0.0.5/32 via 203.0.113.5).
//       그래서 클라이언트는 10.0.0.5:443에 연결하고, nginx가 보는 연결 상대($remote_addr)는 203.0.113.7이다.
//   nginx = 컨테이너 labv-revproxy-ngx, 실제 nginx(nginx:1.27-alpine 이미지). 내부망의 10.0.0.5(화면 그대로)와 바깥 네트워크의 203.0.113.5를 가진다.
//       화면의 nginx 설정 글(server { } 블록)을 그대로 http { } 안에 넣는다. 바꾼 곳은 한 군데: 화면에서 생략한 인증서 설정 자리에
//       ssl_certificate와 ssl_certificate_key 두 줄을 넣었다(openssl로 만든 시험용 인증서, 이름 shop.example. 클라이언트는 이 인증서를 믿게 해서 검증까지 한다).
//       덧붙인 것은 화면에 없는 테두리(events {}, http { })와 기록을 남기는 error_log·log_format·access_log 줄이다.
//   스프링 부트 = 컨테이너 labv-revproxy-app, 실제 스프링 부트 4(내장 톰캣), eclipse-temurin:21-jre 이미지의 java. 내부망의 10.0.0.8, 내부망에서의 이름 app(화면의 proxy_pass http://app:8080이 그대로 통한다).
//       화면의 WhoAmIController 글을 그대로 컴파일하고(이 컴퓨터의 javac 21), 화면의 application.properties 줄을 그대로 파일로 써서 띄운다. 포트는 기본값 8080.
//       server.tomcat.remoteip.internal-proxies는 적지 않는다(스프링 부트의 기본값). 설정을 아예 적지 않은 서버도 따로 띄워 none과 견준다.
//       "스프링 부트에 바로 연결" 조합에서는 nginx를 없애고 이 컨테이너를 바깥 네트워크에도 붙여(203.0.113.80) 클라이언트가 8080 포트에 바로 연결한다.
//   그러므로 결과에 나오는 주소는 화면과 실행이 같다: 클라이언트 203.0.113.7, nginx 10.0.0.5, 클라이언트가 써넣는 가짜 값 198.51.100.99. 바꿔 적은 값이 없다.
// 톰캣에 도착한 헤더(/raw)는 forward-headers-strategy=none으로 띄운 서버에서 읽는다(native와 framework는 도착한 헤더를 고쳐 보여 주므로).
// 한 줄: 길|nginx|위조|strategy => JSON { raw: 톰캣에 도착한 것, who: 컨트롤러의 답, nginx: nginx의 access_log, client: 클라이언트의 연결 }
const fs = require('fs'), path = require('path'), cp = require('child_process');
const { load, combos } = require('../model_rows.js');
const lesson = load('revproxy');
const JDK = 'E:/dev/jdk-21.0.12.1+1/bin/', LIBDIR = 'E:/dev/java-interview-lab/verify/spring/libs';
const NGINX_IMG = 'nginx:1.27-alpine', JRE_IMG = 'eclipse-temurin:21-jre';
const OUT = 'labv-revproxy-out', IN = 'labv-revproxy-in', USER = 'labv-revproxy-user', NGX = 'labv-revproxy-ngx', APP = 'labv-revproxy-app';
const NGX_OUT_IP = '203.0.113.5', APP_IP = '10.0.0.8', APP_OUT_IP = '203.0.113.80';
const work = path.join(__dirname, '..', 'out', 'revproxy_nginx');
const run = (cmd, args) => new Promise(r => cp.execFile(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 26 }, (e, so, se) => r({ exit: e ? (typeof e.code === 'number' ? e.code : 1) : 0, out: so, err: String(se) })));
const docker = (...a) => run('docker', a);
async function must(...a) { const r = await docker(...a); if (r.exit) throw new Error('docker ' + a.join(' ') + ' 실패:\n' + r.out + r.err); return r.out.trim(); }
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- 화면 글 읽기 ----------
function parseScreen(code) {
  const L = code.split('\n'), r = { nginxText: null, props: [], java: null };
  const ss = L.indexOf('server {');
  if (ss >= 0) { const se = L.findIndex((l, i) => i > ss && l === '}'); r.nginxText = L.slice(ss, se + 1).join('\n'); }
  const pi = L.indexOf('# application.properties (스프링 부트)');
  for (let i = pi + 1; L[i] !== ''; i++) if (!L[i].startsWith('#')) r.props.push(L[i]);
  r.java = 'package app;\n\n' + code.slice(code.indexOf('import jakarta'));
  return r;
}
const CERT_GAP = '    # … 인증서(ssl_certificate) 설정 생략';
const CERT_LINES = '    ssl_certificate /tls/cert.pem;          # 실행을 위해 넣은 줄: 화면에서 생략한 인증서 설정\n    ssl_certificate_key /tls/key.pem;      # 실행을 위해 넣은 줄';
function nginxConf(text) {
  if (text.split(CERT_GAP).length !== 2) throw new Error('화면의 nginx 설정에 인증서 생략 줄이 없음');
  return [
    '# 실행을 위해 덧붙인 줄(화면에 없음): 기록 위치와 형식, events 블록, http 블록의 테두리',
    'error_log /tmp/error.log warn;',
    'events {}',
    'http {',
    "    log_format probe '$msec|$remote_addr|$scheme|$ssl_protocol|$request|$http_host|$host|$http_x_forwarded_for|$proxy_add_x_forwarded_for|$upstream_addr|$upstream_status|$status';",
    '    access_log /tmp/access.log probe;',
    '# ---- 아래는 화면의 nginx 설정 그대로(인증서 두 줄만 넣음) ----',
    text.replace(CERT_GAP, CERT_GAP + '\n' + CERT_LINES),
    '# ---- 화면의 nginx 설정 끝 ----',
    '}', ''].join('\n');
}

const MAIN = String.raw`package app;

import jakarta.servlet.http.HttpServletRequest;
import java.util.ArrayList;
import java.util.List;
import org.apache.catalina.Valve;
import org.apache.catalina.valves.RemoteIpValve;
import org.springframework.boot.Banner;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.SpringBootConfiguration;
import org.springframework.boot.SpringBootVersion;
import org.springframework.boot.autoconfigure.EnableAutoConfiguration;
import org.springframework.boot.tomcat.TomcatWebServer;
import org.springframework.boot.tomcat.autoconfigure.TomcatServerProperties;
import org.springframework.boot.web.server.context.WebServerApplicationContext;
import org.springframework.context.ApplicationContext;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.ComponentScan;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.filter.ForwardedHeaderFilter;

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

    // 시험용(화면에 없음): 도착한 헤더 그대로(strategy=none일 때만 그대로다)와 서버 구성 확인
    @RestController
    static class ProbeController {
        final ApplicationContext ctx;
        ProbeController(ApplicationContext ctx) { this.ctx = ctx; }
        static String q(String s) { return s == null ? "null" : "\"" + s.replace("\\", "\\\\").replace("\"", "\\\"") + "\""; }

        @GetMapping("/raw")
        String raw(HttpServletRequest r) {
            return "{\"remote\":" + q(r.getRemoteAddr()) + ",\"xff\":" + q(r.getHeader("X-Forwarded-For")) + ",\"xfp\":" + q(r.getHeader("X-Forwarded-Proto"))
                + ",\"host\":" + q(r.getHeader("Host")) + ",\"connection\":" + q(r.getHeader("Connection")) + ",\"protocol\":" + q(r.getProtocol())
                + ",\"localAddr\":" + q(r.getLocalAddr()) + ",\"scheme\":" + q(r.getScheme()) + "}";
        }

        // 그 internal-proxies 값을 넣은 RemoteIpValve가 그 주소를 믿는 프록시로 보는지 (톰캣의 private isInternalProxy를 부른다)
        static boolean trusted(String proxies, String ip) {
            try {
                RemoteIpValve v = new RemoteIpValve();
                v.setInternalProxies(proxies);
                java.lang.reflect.Method m = RemoteIpValve.class.getDeclaredMethod("isInternalProxy", String.class);
                m.setAccessible(true);
                return (Boolean) m.invoke(v, ip);
            } catch (ReflectiveOperationException e) { throw new IllegalStateException(e); }
        }

        @GetMapping("/info")
        String info() {
            String def = new TomcatServerProperties.Remoteip().getInternalProxies();
            List<String> valves = new ArrayList<>();
            String installed = "null";
            if (ctx instanceof WebServerApplicationContext w && w.getWebServer() instanceof TomcatWebServer t) {
                for (Valve v : t.getTomcat().getEngine().getPipeline().getValves()) {
                    valves.add(v.getClass().getSimpleName());
                    if (v instanceof RemoteIpValve rv) installed = q(rv.getInternalProxies() + " | remoteIpHeader=" + rv.getRemoteIpHeader() + " | protocolHeader=" + rv.getProtocolHeader());
                }
            }
            boolean filter = !ctx.getBeansOfType(ForwardedHeaderFilter.class).isEmpty()
                || ctx.getBeanProvider(org.springframework.boot.web.servlet.FilterRegistrationBean.class).stream().anyMatch(b -> b.getFilter() instanceof ForwardedHeaderFilter);
            return "{\"boot\":" + q(SpringBootVersion.getVersion()) + ",\"tomcat\":" + q(org.apache.catalina.util.ServerInfo.getServerNumber())
                + ",\"spring\":" + q(org.springframework.core.SpringVersion.getVersion()) + ",\"java\":" + q(System.getProperty("java.version"))
                + ",\"strategy\":" + q(ctx.getEnvironment().getProperty("server.forward-headers-strategy"))
                + ",\"internalProxiesProperty\":" + q(ctx.getEnvironment().getProperty("server.tomcat.remoteip.internal-proxies"))
                + ",\"defaultInternalProxies\":" + q(def)
                + ",\"default_10_0_0_5\":" + trusted(def, "10.0.0.5") + ",\"default_203_0_113_7\":" + trusted(def, "203.0.113.7")
                + ",\"default_198_51_100_99\":" + trusted(def, "198.51.100.99")
                + ",\"engineValves\":" + q(String.join(",", valves)) + ",\"remoteIpValve\":" + installed + ",\"forwardedHeaderFilter\":" + filter + "}";
        }
    }
}
`;

async function cleanup() { await docker('rm', '-f', NGX, APP, USER); await docker('network', 'rm', OUT); await docker('network', 'rm', IN); }

// 클라이언트: 클라이언트 컨테이너에서 curl로 요청한다
async function curl(url, spoof) {
  const a = ['exec', USER, 'curl', '-sS', '-v', '--max-time', '15', '--cacert', '/tls/cert.pem'];
  if (spoof) a.push('-H', 'X-Forwarded-For: ' + lesson.FG);
  a.push('-o', '-', '-w', '\n@@%{http_code}|%{remote_ip}:%{remote_port}|%{local_ip}|%{ssl_verify_result}@@', url);
  const r = await docker(...a);
  if (r.exit) throw new Error('curl ' + url + ' 실패(' + r.exit + '):\n' + r.err);
  const m = /^([\s\S]*)\n@@(\d+)\|([^|]*)\|([^|]*)\|([^|]*)@@$/.exec(r.out);
  return { status: +m[2], body: m[1], connectedTo: m[3], from: m[4], certVerified: /^https:/.test(url) ? m[5] === '0' && /SSL certificate verify ok/.test(r.err) : null,
    tls: (/SSL connection using (\S+)/.exec(r.err) || [])[1] || null, sent: [...r.err.matchAll(/^> (Host|X-Forwarded-For): (.*)$/gm)].map(x => x[1] + ': ' + x[2].trim()) };
}

(async () => {
  // 1. 화면 글: 컨트롤러 두 가지(getRemoteAddr()를 쓰는 것, 직접 split하는 것), nginx 설정 세 가지, application.properties
  const scr = {}; const seen = new Set(), list = [];
  for (const c of combos(lesson)) { const k = [c.path, c.ngx, c.spoof, c.fhs].join('|'); if (seen.has(k)) continue; seen.add(k); list.push(c); scr[k] = parseScreen(lesson.code(Object.assign({}, c))); }
  const pick = (f, sel) => { const s = new Set(list.filter(f).map(c => sel(scr[[c.path, c.ngx, c.spoof, c.fhs].join('|')]))); if (s.size !== 1) throw new Error('같아야 할 화면 글이 조합마다 다름'); return [...s][0]; };
  const apps = { std: pick(c => c.fhs !== 'manual', s => s.java), manual: pick(c => c.fhs === 'manual', s => s.java) };
  const confs = {}; for (const g of ['append', 'set', 'none']) confs[g] = nginxConf(pick(c => c.path === 'reverse' && c.ngx === g, s => s.nginxText));
  if (list.some(c => c.path === 'direct' && scr[[c.path, c.ngx, c.spoof, c.fhs].join('|')].nginxText !== null)) throw new Error('바로 연결하는 조합의 화면에 nginx 설정이 있음');
  const props = {}; for (const f of ['none', 'native', 'framework', 'manual']) props[f] = pick(c => c.fhs === f, s => s.props.join('\n'));
  // 띄울 서버: [컨트롤러, application.properties]. unset은 설정을 아예 적지 않은 서버(none과 같은 값을 돌려주는지 본다)
  const inst = { none: ['std', props.none], native: ['std', props.native], framework: ['std', props.framework], unset: ['std', ''], manual: ['manual', props.manual] };
  for (const [k, src] of Object.entries(apps)) {
    const d = path.join(work, k), sd = path.join(d, 'src', 'app'), cd = path.join(d, 'classes');
    fs.rmSync(cd, { recursive: true, force: true });
    fs.mkdirSync(sd, { recursive: true }); fs.mkdirSync(cd, { recursive: true });
    fs.writeFileSync(path.join(sd, 'WhoAmIController.java'), src); fs.writeFileSync(path.join(sd, 'Main.java'), MAIN);
    const r = await run(JDK + 'javac', ['-encoding', 'UTF-8', '-proc:none', '-parameters', '-cp', LIBDIR + '/*', '-d', cd, path.join(sd, 'WhoAmIController.java'), path.join(sd, 'Main.java')]);
    if (r.exit) throw new Error('javac 실패 (' + k + '):\n' + r.out + r.err);
  }
  // 2. 시험용 인증서 (이름 shop.example)
  const tdir = path.join(work, 'tls'); fs.mkdirSync(tdir, { recursive: true });
  const g = await run('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(tdir, 'key.pem'), '-out', path.join(tdir, 'cert.pem'), '-days', '2', '-subj', '/CN=shop.example', '-addext', 'subjectAltName=DNS:shop.example']);
  if (g.exit) throw new Error('openssl 실패: ' + g.err);
  for (const gk of Object.keys(confs)) fs.writeFileSync(path.join(work, 'nginx_' + gk + '.conf'), confs[gk]);
  // 3. 네트워크와 클라이언트
  await cleanup();
  await must('network', 'create', '--subnet', '203.0.113.0/24', OUT);
  await must('network', 'create', '--subnet', '10.0.0.0/24', IN);
  await must('run', '-d', '--name', USER, '--network', OUT, '--ip', lesson.CL, '--cap-add', 'NET_ADMIN', '--add-host', 'shop.example:' + lesson.PX, '-v', path.join(tdir, 'cert.pem') + ':/tls/cert.pem:ro', NGINX_IMG, 'sleep', '3600');
  await must('exec', USER, 'ip', 'route', 'add', lesson.PX + '/32', 'via', NGX_OUT_IP);
  const userAddrs = (await must('exec', USER, 'ip', '-4', '-o', 'addr', 'show')).split('\n').map(l => l.trim().split(/\s+/)).map(f => f[1] + ' ' + f[3]).join(', ');
  let nginxVer = null, ngxAddrs = null, appAddrs = null, workers = 0;
  async function startNginx(gk) {
    await must('create', '--name', NGX, '--network', IN, '--ip', lesson.PX, '-v', path.join(work, 'nginx_' + gk + '.conf') + ':/etc/nginx/nginx.conf:ro', '-v', tdir + ':/tls:ro', NGINX_IMG);
    await must('network', 'connect', '--ip', NGX_OUT_IP, OUT, NGX);
    await must('start', NGX);
    for (let i = 0; ; i++) {
      const r = await docker('exec', NGX, 'netstat', '-ltn');
      if (r.exit === 0 && /0\.0\.0\.0:443\s/.test(r.out)) break;
      if (i > 40) { const l = await docker('logs', NGX); throw new Error('nginx가 뜨지 않음\n' + l.out + l.err); }
      await sleep(250);
    }
    if (!nginxVer) {
      nginxVer = (await docker('exec', NGX, 'nginx', '-v')).err.trim().replace('nginx version: ', '');
      ngxAddrs = (await must('exec', NGX, 'ip', '-4', '-o', 'addr', 'show')).split('\n').map(l => l.trim().split(/\s+/)).map(f => f[1] + ' ' + f[3]).join(', ');
      workers = (await must('exec', NGX, 'ps')).split('\n').filter(l => /nginx: worker process/.test(l)).length;
    }
  }
  const nginxLast = async () => { const l = (await must('exec', NGX, 'cat', '/tmp/access.log')).split('\n').filter(Boolean); const f = l[l.length - 1].split('|');
    return { lines: l.length, remote_addr: f[1], scheme: f[2], ssl_protocol: f[3], request: f[4], http_host: f[5], host: f[6], http_x_forwarded_for: f[7], proxy_add_x_forwarded_for: f[8], upstream_addr: f[9], upstream_status: f[10], status: f[11] }; };
  const info = {}, res = {}, rawOf = {}, whoNone = {};
  for (const [k, [app, ps]] of Object.entries(inst)) {
    // 스프링 부트 띄우기 (내부망에만, 이름 app)
    const dir = path.join(work, 'run_' + k); fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'application.properties'), ps ? ps + '\n' : '');
    await must('run', '-d', '--name', APP, '--network', IN, '--ip', APP_IP, '--network-alias', 'app', '-v', LIBDIR + ':/libs:ro', '-v', path.join(work, app, 'classes') + ':/app:ro', '-v', dir + ':/work:ro', '-w', '/work', JRE_IMG,
      'java', '-Dfile.encoding=UTF-8', '-cp', '/app:/libs/*', 'app.Main', '--logging.level.root=WARN');
    for (let i = 0; ; i++) {
      const r = await docker('exec', APP, 'curl', '-s', '--max-time', '5', 'http://127.0.0.1:8080/info');
      if (r.exit === 0 && r.out.startsWith('{')) { info[k] = JSON.parse(r.out); info[k].applicationProperties = ps; break; }
      if (i > 120) { const l = await docker('logs', APP); throw new Error(k + ' 서버가 뜨지 않음\n' + l.out + l.err); }
      await sleep(500);
    }
    if (!appAddrs) appAddrs = await must('inspect', '-f', '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}', APP);
    const todo = list.filter(c => k === 'unset' ? c.fhs === 'none' : c.fhs === k);
    // nginx를 거치는 조합: nginx 설정마다 nginx를 새로 띄운다
    for (const gk of ['append', 'set', 'none']) {
      await startNginx(gk);
      for (const c of todo.filter(c => c.path === 'reverse' && c.ngx === gk)) {
        const key = [c.path, c.ngx, c.spoof, c.fhs].join('|'), pair = [c.path, c.ngx, c.spoof].join('|');
        if (k === 'none') { const rw = await curl('https://shop.example/raw', c.spoof); rawOf[pair] = { raw: JSON.parse(rw.body), nginxRaw: await nginxLast() }; }
        const who = await curl('https://shop.example/whoami', c.spoof);
        if (who.status !== 200) throw new Error(key + ' 응답 ' + who.status + ' ' + who.body);
        const ng = await nginxLast();
        if (k === 'unset') { whoNone[pair] = who.body.trim(); continue; }
        res[key] = { who: who.body.trim(), nginx: ng, client: { called: 'https://shop.example/whoami', connectedTo: who.connectedTo, from: who.from, certVerified: who.certVerified, tls: who.tls, sent: who.sent } };
        console.log(key + ' => ' + who.body.trim());
      }
      await must('rm', '-f', NGX);
    }
    // 스프링 부트에 바로 연결하는 조합: nginx가 없는 상태에서 서버를 바깥 네트워크에도 붙인다
    await must('network', 'connect', '--ip', APP_OUT_IP, OUT, APP);
    for (const c of todo.filter(c => c.path === 'direct')) {
      const key = [c.path, c.ngx, c.spoof, c.fhs].join('|'), pair = [c.path, c.ngx, c.spoof].join('|'), base = 'http://' + APP_OUT_IP + ':8080';
      if (k === 'none') { const rw = await curl(base + '/raw', c.spoof); rawOf[pair] = { raw: JSON.parse(rw.body), nginxRaw: null }; }
      const who = await curl(base + '/whoami', c.spoof);
      if (who.status !== 200) throw new Error(key + ' 응답 ' + who.status + ' ' + who.body);
      if (k === 'unset') { whoNone[pair] = who.body.trim(); continue; }
      res[key] = { who: who.body.trim(), nginx: null, client: { called: base + '/whoami', connectedTo: who.connectedTo, from: who.from, certVerified: null, tls: null, sent: who.sent } };
      console.log(key + ' => ' + who.body.trim());
    }
    await must('rm', '-f', APP);
  }
  const curlVer = (await docker('exec', USER, 'curl', '--version')).out.split('\n')[0].split(' ').slice(0, 2).join(' ');
  const dockerVer = (await docker('version', '--format', '{{.Server.Version}}')).out.trim();
  await cleanup();
  const out = ['# 실제 ' + nginxVer + ' (' + NGINX_IMG + ' 이미지, 작업 프로세스 ' + workers + '개) · spring boot ' + info.none.boot + ' · spring ' + info.none.spring + ' · tomcat ' + info.none.tomcat + ' · java ' + info.none.java + ' (' + JRE_IMG + ' 이미지) · 클라이언트: ' + curlVer
    + ' · Docker ' + dockerVer + ' · 주소는 화면 그대로(클라이언트 ' + lesson.CL + ', nginx ' + lesson.PX + ', 가짜 값 ' + lesson.FG + ') · node ' + process.version];
  out.push('# 주소(ip addr): 클라이언트 ' + userAddrs + ' · nginx ' + ngxAddrs + ' · 스프링 부트(내부망) ' + appAddrs + ', 바로 연결할 때 바깥 네트워크 ' + APP_OUT_IP);
  for (const gk of Object.keys(confs)) out.push('# nginx.conf ' + gk + ': ' + JSON.stringify(confs[gk]));
  for (const k of Object.keys(inst)) out.push('# info ' + k + ': ' + JSON.stringify(info[k]));
  for (const c of list) {
    const key = [c.path, c.ngx, c.spoof, c.fhs].join('|'), pair = [c.path, c.ngx, c.spoof].join('|');
    const o = Object.assign({ raw: rawOf[pair].raw, nginxRaw: rawOf[pair].nginxRaw }, res[key]);
    if (c.fhs === 'none') o.unsetWho = whoNone[pair];
    out.push(key + ' => ' + JSON.stringify(o));
  }
  fs.writeFileSync(path.join(__dirname, 'revproxy_probe_nginx.out.txt'), out.join('\n') + '\n');
  console.log(out.slice(0, 2).join('\n'));
  process.exit(0);
})().catch(async e => { console.error(e); await cleanup(); process.exit(1); });
