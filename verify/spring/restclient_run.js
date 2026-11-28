// "외부 API 호출과 타임아웃" 실습(restclient)의 스물네 가지 조합을 실제로 호출한다. 사용: node verify/spring/restclient_run.js → verify/spring/restclient_probe.out.txt
// 실제로 도는 것 (모두 Docker 네트워크 labv-restclient-net, 172.30.90.0/24 안의 리눅스 컨테이너. 밖으로 여는 포트는 없다)
//   호출하는 쪽 : 화면의 코드 그대로(실습 파일의 code()에서 src/RestClientScreenCalls.java를 만든다). 스프링 프레임워크 7.0.9의 RestClient + SimpleClientHttpRequestFactory,
//                eclipse-temurin:21-jre 컨테이너에서 조합마다 자바 프로세스를 새로 띄운다. 타임아웃과 응답 시간은 화면의 값(2초, 3초, 10초) 그대로다.
//   상대 서버   : 이름 pay-server가 가리키는 컨테이너를 조합에 따라 바꾼다(docker run --add-host).
//     정상·느림·404·500 → labv-restclient-pay    스프링 부트 4.1.1 서버(src/RestClientPayApp.java, 내장 톰캣, 80번 포트)
//     연결 거절         → labv-restclient-off    켜져 있지만 80번 포트에서 듣는 프로그램이 없는 컨테이너
//     답이 없음         → labv-restclient-silent 같은 결제 서버가 떠 있지만, iptables가 80번 포트로 들어오는 패킷을 말없이 버리는(DROP) 컨테이너
//   iptables는 받아 둔 이미지에 없어서, node:22-alpine에 알파인 공식 저장소의 iptables 패키지를 넣은 이미지(labv-fw-iptables)를 만들어 쓴다(이미 있으면 다시 만들지 않는다).
// 조합마다 적는 것: 호출한 코드가 받은 것(돌아온 본문, 잡힌 catch 블록, 예외의 원인), 걸린 시간, 결제 서버 프로그램에 닿은 요청 수와 그 처리 시간.
const fs = require('fs'), path = require('path'), cp = require('child_process'), crypto = require('crypto');
const { load, combos } = require('../model_rows.js');
const JDK = 'E:/dev/jdk-21.0.12.1+1/bin', LIBS = 'E:/dev/java-interview-lab/verify/spring/libs';
const root = path.join(__dirname, '..', '..'), out = path.join(root, 'verify', 'out', 'restclient'), src = path.join(__dirname, 'src');
const NET = 'labv-restclient-net', SUBNET = '172.30.90.0/24', IP = { pay: '172.30.90.10', off: '172.30.90.11', silent: '172.30.90.12' }, JRE = 'eclipse-temurin:21-jre', FW = 'labv-fw-iptables';
const NAMES = ['labv-restclient-pay', 'labv-restclient-off', 'labv-restclient-silent'];
const sh = (cmd, args, o) => cp.execFileSync(cmd, args, Object.assign({ encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }, o || {}));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const lesson = load('restclient');

// 1. 화면의 코드 → RestClientScreenCalls.java. 붙이는 것은 import, 클래스·메서드 선언, 그리고 결과를 알리는 호출(rec.returned, rec.caught)뿐이다.
function screenMethod(ct, rt) {
  const code = lesson.code({ ct, rt }), L = code.split('\n'), o = [];
  let nBody = 0, nCatch = 0;
  for (const ln of L) {
    o.push(ln);
    if (/\.body\(String\.class\);/.test(ln)) { o.push('    rec.returned(body);'); nBody++; }
    const m = /^\} catch \((\w+) e\) \{/.exec(ln);
    if (m) { o.push('    rec.caught("' + m[1] + '", e);'); nCatch++; }
  }
  if (nBody !== 1 || nCatch !== 3 || !code.includes('.uri("http://pay-server/payments/1")')) throw new Error('화면 코드의 모양이 달라졌다');
  return { code, java: '    static void ct' + +ct + 'rt' + +rt + '(RestClientProbe.Rec rec) {\n' + o.map(x => (x ? '        ' + x : x)).join('\n') + '\n    }\n' };
}
const variants = {}; let gen = ['import java.time.Duration;', 'import org.springframework.http.client.SimpleClientHttpRequestFactory;', 'import org.springframework.web.client.HttpClientErrorException;',
  'import org.springframework.web.client.HttpServerErrorException;', 'import org.springframework.web.client.ResourceAccessException;', 'import org.springframework.web.client.RestClient;', '',
  '// restclient_run.js가 실습 파일(src/lessons/113_restclient.js)의 code()에서 만든 파일이다. 손으로 고치지 않는다.', 'public class RestClientScreenCalls {',
  '    public static void call(boolean ct, boolean rt, RestClientProbe.Rec rec) { if (ct && rt) ct1rt1(rec); else if (ct) ct1rt0(rec); else if (rt) ct0rt1(rec); else ct0rt0(rec); }', ''].join('\n');
for (const ct of [false, true]) for (const rt of [false, true]) { const v = screenMethod(ct, rt); variants[ct + '|' + rt] = crypto.createHash('sha256').update(v.code).digest('hex'); gen += v.java + '\n'; }
fs.writeFileSync(path.join(src, 'RestClientScreenCalls.java'), gen + '}\n');
fs.mkdirSync(out, { recursive: true });
sh(JDK + '/javac', ['-encoding', 'UTF-8', '-parameters', '-proc:none', '-cp', LIBS + '/*', '-d', out, path.join(src, 'RestClientPayApp.java'), path.join(src, 'RestClientScreenCalls.java'), path.join(src, 'RestClientProbe.java')], { stdio: 'inherit' });

const MOUNT = ['-v', LIBS + ':/libs:ro', '-v', out.replace(/\\/g, '/') + ':/classes:ro'], JAVA = ['java', '-Dfile.encoding=UTF-8', '-Dstdout.encoding=UTF-8', '-cp', '/libs/*:/classes'];
const cleanup = () => { try { sh('docker', ['rm', '-f'].concat(NAMES)); } catch (e) { /* 없으면 그만 */ } try { sh('docker', ['network', 'rm', NET]); } catch (e) { /* 없으면 그만 */ } };
const inside = (name, url) => sh('docker', ['exec', name, 'curl', '-s', '--max-time', '5', url]).trim();
const stats = name => { const o = {}; inside(name, 'http://localhost/admin/stats').split('|').forEach(p => { const i = p.indexOf('='); o[p.slice(0, i)] = p.slice(i + 1); }); return o; };
const client = (ip, args, timeout) => sh('docker', ['run', '--rm', '--network', NET, '--add-host', 'pay-server:' + ip].concat(MOUNT, [JRE], JAVA.slice(0, 1), ['-Dhttp.keepAlive=false'], JAVA.slice(1), ['RestClientProbe'], args), { timeout });

(async () => {
  const lines = [], t00 = Date.now();
  cleanup();
  try {
    if (!sh('docker', ['images', '-q', FW]).trim()) sh('docker', ['build', '-t', FW, '-'], { input: 'FROM node:22-alpine\nRUN apk add --no-cache iptables\n', stdio: ['pipe', 'pipe', 'pipe'] });
    sh('docker', ['network', 'create', '--subnet', SUBNET, NET]);
    sh('docker', ['run', '-d', '--name', NAMES[0], '--network', NET, '--ip', IP.pay].concat(MOUNT, [JRE], JAVA, ['RestClientPayApp']));
    sh('docker', ['run', '-d', '--name', NAMES[1], '--network', NET, '--ip', IP.off, JRE, 'sleep', 'infinity']);
    sh('docker', ['run', '-d', '--name', NAMES[2], '--network', NET, '--ip', IP.silent].concat(MOUNT, [JRE], JAVA, ['RestClientPayApp']));
    for (const n of [NAMES[0], NAMES[2]]) { let up = false; for (let i = 0; i < 120 && !up; i++) { try { up = /arrived=0/.test(inside(n, 'http://localhost/admin/stats')); } catch (e) { await sleep(500); } } if (!up) throw new Error(n + ' 기동 실패\n' + sh('docker', ['logs', n])); }
    // 방화벽: silent 컨테이너의 네트워크 안에서 80번 포트로 들어오는 TCP 패킷을 버린다(거절 응답을 보내는 REJECT가 아니라 DROP)
    const fw = a => sh('docker', ['run', '--rm', '--network', 'container:' + NAMES[2], '--cap-add', 'NET_ADMIN', FW, 'iptables'].concat(a)).trim();
    fw(['-A', 'INPUT', '-i', 'eth0', '-p', 'tcp', '--dport', '80', '-j', 'DROP']);
    const jre = sh('docker', ['run', '--rm', JRE, 'sh', '-c', 'java -version 2>&1 | head -1; uname -sr; sysctl -n net.ipv4.tcp_syn_retries']).trim().split('\n');

    let meta = '';
    for (const c of combos(lesson)) {
      const k = c.server + '|' + c.ct + '|' + c.rt, target = c.server === 'refused' ? 'off' : c.server === 'noanswer' ? 'silent' : 'pay', app = target === 'off' ? null : 'labv-restclient-' + target;
      if (target === 'pay') inside(app, 'http://localhost/admin/mode/' + c.server);
      const before = app ? stats(app) : null;
      const o = client(IP[target], ['combo', String(c.ct), String(c.rt), 'http://' + IP.pay + '/warmup'], 400000);
      const res = (/^RESULT (.*)$/m.exec(o) || [])[1]; meta = (/^META (.*)$/m.exec(o) || [])[1] || meta;
      if (!res) throw new Error('결과 없음 ' + k + '\n' + o);
      let after = app ? stats(app) : null;
      // 호출한 쪽이 타임아웃으로 포기한 뒤에도 서버가 그 요청을 끝까지 처리하는지 보려고, 처리 완료 수가 따라올 때까지 기다린다
      for (let i = 0; app && i < 150 && after.completed !== after.arrived; i++) { await sleep(100); after = stats(app); }
      const served = app ? +after.arrived - +before.arrived : 0;
      lines.push(k + ' => ' + res + '|served=' + served + '|serverTookMs=' + (served ? after.lastTookMs : '-') + '|program=' + (app ? 'RestClientPayApp' : 'none'));
      console.log('[' + Math.round((Date.now() - t00) / 1000) + 's] ' + lines[lines.length - 1]);
    }
    // 부가 확인: 타임아웃을 정하지 않았을 때 연결에 들어가는 값, 조금씩 오는 응답과 읽기 타임아웃, 스레드가 모두 묶인 주문 서버
    inside(NAMES[0], 'http://localhost/admin/mode/slow');
    const ex = client(IP.pay, ['extras', 'http://pay-server'], 120000).split(/\r?\n/).filter(x => /^EXTRA /.test(x)).map(x => '# ' + x);
    ex.forEach(x => console.log(x));
    const rules = fw(['-S', 'INPUT']).replace(/\n/g, ' ; '), counters = (fw(['-L', 'INPUT', '-v', '-n', '-x']).split('\n').find(x => /DROP/.test(x)) || '').trim().split(/\s+/);
    const head = ['# ' + meta + ' | client image ' + JRE + ' (' + jre[0] + ') | kernel ' + jre[1] + ' | tcp_syn_retries=' + jre[2] + ' | connect=2000ms read=3000ms slow=10000ms',
      '# network ' + NET + ' ' + SUBNET + ' | pay ' + IP.pay + ' | off(no listener) ' + IP.off + ' | silent(firewall) ' + IP.silent + ' | ' + fw(['--version']) + ' | rule: ' + rules + ' | dropped packets=' + counters[0] + ' | silent app arrived=' + stats(NAMES[2]).arrived]
      .concat(Object.keys(variants).map(k => '# code ' + k + ' ' + variants[k]));
    fs.writeFileSync(path.join(__dirname, 'restclient_probe.out.txt'), head.concat(lines, ex).join('\n') + '\n');
    console.log(head.join('\n') + '\n' + lines.length + ' combos');
  } finally { cleanup(); }
})().catch(e => { console.error(e); process.exit(1); });
