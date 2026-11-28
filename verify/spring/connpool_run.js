// "커넥션 풀과 OSIV" 실습(connpool)의 216가지 조합을 실제로 실행한다. 사용: node verify/spring/connpool_run.js → verify/spring/connpool_probe.out.txt (25분쯤 걸린다)
// 실제로 도는 것 (모두 리눅스 컨테이너. MySQL 컨테이너의 네트워크를 함께 써서 서로 localhost로 부른다. 밖으로 여는 포트는 없다)
//   DB           : MySQL 8.4 전용 컨테이너 labv-connpool-mysql, 데이터베이스 lab_connpool. "DB 작업 q초"는 트랜잭션 안의 select sleep이다.
//   애플리케이션 : src/ConnPoolApp.java. 스프링 부트 4.1.1(스프링 MVC, 내장 톰캣) + 스프링 데이터 JPA(Hibernate) + HikariCP. eclipse-temurin:21-jre 컨테이너 labv-connpool-app
//                  클래스패스는 화면의 설정이 전제하는 것만이다: webmvc 스타터 + data-jpa 스타터 + MySQL 드라이버(autoconf_classpath.json의 jar 목록).
//   외부 API와 요청을 보내는 쪽 : connpool_load.js (node:22-alpine 컨테이너). 외부 API는 요청을 받고 정해진 시간 뒤에 응답하는 HTTP 서버이고, 애플리케이션은 RestClient로 호출한다.
// 공용 MySQL(lab-mysql)을 쓰지 않는 이유: 이 PC에서 컨테이너 밖의 프로그램이 컨테이너 안의 MySQL에 가려면 Docker Desktop의 포트 전달을 거치는데, 왕복마다 1ms쯤이 더 든다.
//   그만큼 커넥션을 쥐는 시간이 늘어나 대기 시간이 한도(5초)에 가까운 요청의 성공·실패가 실행마다 달라졌다. 같은 네트워크 안에 두면 그 시간이 0.1ms 안쪽이다.
// 화면에서 그대로 가져오는 것(실습 파일의 code()에서 뽑는다)
//   application.yml(maximum-pool-size, connection-timeout: 5000, open-in-view) → 풀 크기와 OSIV의 조합(여섯 가지)마다 그대로 파일로 두고 애플리케이션을 새로 띄운다
//   컨트롤러 메서드 → src/ConnPoolScreen.java로 만들어 컴파일한다(외부 호출이 있는 것과 없는 것 두 가지)
// 화면에 없어서 실행할 때만 주는 것: 서버 포트, DB 주소와 시험용 계정, ddl-auto=create
// 조합마다: 요청 n건을 0.1초 간격으로 보내고, 요청마다 HikariCP의 관측 지점(IMetricsTracker)이 알려 준 값을 적는다.
//   번호:도착:커넥션을 기다린 시간:얻은 시각:쥐고 있던 시간:돌려준 시각:시간 초과 시각:응답 시각:응답 코드:커넥션을 얻은 횟수 (시각은 시나리오 시작부터의 ms, 없으면 -1)
// 인자를 주면 그 구성만 시험 삼아 돌린다: node connpool_run.js <풀> <osiv> [n] [되풀이 횟수]. 그때의 결과 파일은 verify/out/connpool/partial.out.txt
const fs = require('fs'), path = require('path'), cp = require('child_process'), crypto = require('crypto');
const { load, combos } = require('../model_rows.js');
const JDK = 'E:/dev/jdk-21.0.12.1+1/bin', LIBS = 'E:/dev/java-interview-lab/verify/spring/libs';
const root = path.join(__dirname, '..', '..'), out = path.join(root, 'verify', 'out', 'connpool'), src = path.join(__dirname, 'src');
const MYSQL = 'labv-connpool-mysql', APPC = 'labv-connpool-app', JRE = 'eclipse-temurin:21-jre', NODE = 'node:22-alpine', DB_PW = 'labtest';
const lesson = load('connpool'), CPJ = JSON.parse(fs.readFileSync(path.join(__dirname, 'autoconf_classpath.json'), 'utf8')).jars;
const jars = [...new Set(CPJ.webmvc.concat(CPJ.jpa, CPJ.mysql))].sort();
const sh = (cmd, args, o) => cp.execFileSync(cmd, args, Object.assign({ encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 }, o || {}));
const sleep = ms => new Promise(r => setTimeout(r, ms));

// 화면의 코드 → application.yml과 컨트롤러 메서드
function screen(c) {
  const code = lesson.code(c), y = /^# application\.yml\n([\s\S]*?)\n\n/.exec(code), m = /\n(OrderDto get\(long id\) \{\n[\s\S]*?\n\})$/.exec(code);
  if (!y || !m) throw new Error('화면 코드의 모양이 달라졌다');
  return { yml: y[1] + '\n', method: m[1] };
}
const strip = x => x.split('\n').map(l => l.replace(/\s*\/\/.*$/, '')).join('\n');
const indent = (t, n) => t.split('\n').map(x => (x ? ' '.repeat(n) + x : x)).join('\n');
const sha = t => crypto.createHash('sha256').update(t).digest('hex');
const withExt = screen({ pool: 3, n: 8, q: '0.5', ext: '2', osiv: true }).method, noExt = screen({ pool: 3, n: 8, q: '0.5', ext: '0', osiv: true }).method;
fs.mkdirSync(path.join(out, 'classes'), { recursive: true });
fs.writeFileSync(path.join(src, 'ConnPoolScreen.java'), ['package labconnpool;', '', 'import org.springframework.beans.factory.annotation.Autowired;', 'import org.springframework.web.bind.annotation.GetMapping;', 'import org.springframework.web.bind.annotation.PathVariable;',
  'import org.springframework.web.bind.annotation.RestController;', '', '// connpool_run.js가 실습 파일(src/lessons/25_connpool.js)의 code()에서 만든 파일이다. 손으로 고치지 않는다.',
  '// 화면의 컨트롤러 메서드 두 가지(외부 API 호출이 있는 것, 없는 것)를 그대로 안쪽 클래스에 두고, 주소 두 개가 각각을 부른다.', '@RestController', 'class ConnPoolScreen {', '    @Autowired OrderService orderService;', '    @Autowired DeliveryApi deliveryApi;', '',
  '    @GetMapping("/ext/orders/{id}") OrderDto ext(@PathVariable("id") long id) { return new WithExt().get(id); }', '    @GetMapping("/noext/orders/{id}") OrderDto noext(@PathVariable("id") long id) { return new NoExt().get(id); }', '',
  '    class WithExt {', indent(withExt, 8), '    }', '', '    class NoExt {', indent(noExt, 8), '    }', '}', ''].join('\n'));
sh(JDK + '/javac', ['-encoding', 'UTF-8', '-parameters', '-proc:none', '-cp', jars.map(j => LIBS + '/' + j).join(';'), '-d', path.join(out, 'classes'), path.join(src, 'ConnPoolApp.java'), path.join(src, 'ConnPoolScreen.java')], { stdio: 'inherit' });

const rm = names => { try { sh('docker', ['rm', '-f'].concat(names)); } catch (e) { /* 없으면 그만 */ } };
const MOUNT = ['-v', LIBS + ':/libs:ro', '-v', out.replace(/\\/g, '/') + ':/work:ro', '-v', __dirname.replace(/\\/g, '/') + ':/probe:ro'];

(async () => {
  const only = process.argv.slice(2), all = combos(lesson).filter(c => !only.length || (String(c.pool) === only[0] && String(c.osiv) === only[1] && (!only[2] || String(c.n) === only[2])));
  const lines = [], head = [], t00 = Date.now();
  rm([APPC, MYSQL]);
  try {
    sh('docker', ['run', '-d', '--name', MYSQL, '-e', 'MYSQL_ROOT_PASSWORD=' + DB_PW, '-e', 'MYSQL_DATABASE=lab_connpool', 'mysql:8.4']);
    let up = 0; for (let i = 0; i < 180 && up < 3; i++) { try { sh('docker', ['exec', MYSQL, 'mysql', '-h127.0.0.1', '-uroot', '-p' + DB_PW, 'lab_connpool', '-N', '-e', 'select 1']); up++; } catch (e) { up = 0; } await sleep(1000); }
    if (up < 3) throw new Error('MySQL 기동 실패');
    const env = sh('docker', ['run', '--rm', JRE, 'sh', '-c', 'java -version 2>&1 | head -1; uname -sr']).trim().split('\n');
    for (const pool of [...new Set(all.map(c => c.pool))]) for (const osiv of [true, false]) {
      const list = all.filter(x => x.pool === pool && x.osiv === osiv); if (!list.length) continue;
      const cfg = 'cfg_' + pool + '_' + osiv; fs.mkdirSync(path.join(out, cfg), { recursive: true });
      const yml = screen({ pool, n: 8, q: '0.5', ext: '2', osiv }).yml; fs.writeFileSync(path.join(out, cfg, 'application.yml'), yml);
      fs.writeFileSync(path.join(out, cfg, 'scenarios.json'), JSON.stringify({ pool, osiv, repeat: +(only[3] || 1), scenarios: list.map(c => ({ n: c.n, q: c.q, ext: c.ext })) }));
      rm([APPC]);
      sh('docker', ['run', '-d', '--name', APPC, '--network', 'container:' + MYSQL].concat(MOUNT, [JRE, 'java', '-Dfile.encoding=UTF-8', '-Dstdout.encoding=UTF-8', '-Dlab.extPort=19721', '-cp', jars.map(j => '/libs/' + j).concat(['/work/classes', '/work/' + cfg]).join(':'), 'labconnpool.ConnPoolApp',
        '--server.port=19720', '--server.address=127.0.0.1', '--spring.jpa.hibernate.ddl-auto=create', '--logging.level.root=OFF', '--spring.datasource.url=jdbc:mysql://localhost:3306/lab_connpool', '--spring.datasource.username=root', '--spring.datasource.password=' + DB_PW]));
      let ready = false; for (let i = 0; i < 240 && !ready; i++) { await sleep(500); const lg = sh('docker', ['logs', APPC]); ready = /READY/.test(lg); if (!ready && !sh('docker', ['ps', '-q', '-f', 'name=' + APPC]).trim()) throw new Error('애플리케이션 기동 실패\n' + lg + sh('docker', ['logs', APPC], { stdio: ['ignore', 'ignore', 'pipe'] })); }
      if (!ready) throw new Error('애플리케이션이 뜨지 않음');
      const o = await new Promise((res, rej) => {
        const p = cp.spawn('docker', ['run', '--rm', '--network', 'container:' + MYSQL].concat(MOUNT, [NODE, 'node', '/probe/connpool_load.js', '/work/' + cfg + '/scenarios.json']), { stdio: ['ignore', 'pipe', 'pipe'] });
        let t = '', e = '', shown = 0;
        p.stdout.on('data', d => { t += d; const done = t.slice(0, t.lastIndexOf('\n') + 1).split('\n').filter(x => /^LINE /.test(x)); for (; shown < done.length; shown++) console.log('[' + Math.round((Date.now() - t00) / 1000) + 's] ' + done[shown].slice(5, 200)); });
        p.stderr.on('data', d => { e += d; });
        p.on('exit', code => (code === 0 ? res(t) : rej(new Error('요청을 보내는 쪽 실패 ' + code + '\n' + e.slice(-3000)))));
      });
      head.push('# cfg pool=' + pool + ' osiv=' + osiv + ' | yml: ' + yml.trim().replace(/\s*#[^\n]*/g, '').replace(/\n/g, ' ; ') + ' | ' + (/^INFO (.*)$/m.exec(o) || [])[1].replace('hikari=null', 'hikari=' + (jars.map(j => /HikariCP-([\d.]+)\.jar$/.exec(j)).find(Boolean) || [])[1]));
      o.split('\n').filter(x => /^LINE /.test(x)).forEach(x => lines.push(x.slice(5)));
      rm([APPC]);
    }
    head.push('# code withExt ' + sha(strip(withExt)) + ' | noExt ' + sha(strip(noExt)) + ' | images ' + JRE + ' (' + env[0] + '), mysql:8.4, ' + NODE + ' | kernel ' + env[1] + ' | requests 0.1s apart | ' + new Date().toISOString().slice(0, 10));
    fs.writeFileSync(only.length ? path.join(out, 'partial.out.txt') : path.join(__dirname, 'connpool_probe.out.txt'), head.concat(lines).join('\n') + '\n');
    console.log(head.join('\n') + '\n' + lines.length + ' lines');
  } finally { rm([APPC, MYSQL]); }
})().catch(e => { console.error(e); process.exit(1); });
