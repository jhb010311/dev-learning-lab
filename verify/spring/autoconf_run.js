// "스프링 부트 자동 설정" 실습(autoconf)의 화면 구성을 실제 스프링 부트 4.1.1 애플리케이션으로 띄운다. 사용: node verify/spring/autoconf_run.js → verify/spring/autoconf_probe.out.txt
// 화면의 세 가지를 실습 파일의 code()에서 그대로 뽑아 쓴다.
//   build.gradle의 의존성 → 그 스타터가 가져오는 jar만으로 클래스패스를 만든다(autoconf_classpath.json: Maven Central의 POM에서 계산한 목록)
//   application.yml       → 그대로 클래스패스 맨 위에 둔다
//   MyConfig.java         → package와 import만 붙여 컴파일한다
// 화면에 없는 것: 시작 클래스 shop.ShopApplication(@SpringBootApplication), JPA 구성에서는 예시 엔티티 shop.Order와 리포지토리 shop.OrderRepository(JpaRepository 상속).
// 실행: eclipse-temurin:21-jre 컨테이너에서 구성마다 자바 프로세스를 새로 띄운다(--debug). MySQL 8.4 컨테이너(labv-autoconf-mysql, DB shop)의 네트워크를 함께 써서
//   화면의 주소 jdbc:mysql://localhost:3306/shop 와 내장 톰캣의 기본 포트 8080을 글자 그대로 쓴다. 밖으로 여는 포트는 없다.
// 화면의 코드가 같은 조합(가려진 설정만 다른 조합)은 같은 프로그램이므로 한 번만 실행하고, 결과 줄은 예순네 조합마다 적는다.
// 구성마다 적는 것: 기동 성공 여부와 실패 원인, 조건 평가 보고서의 맞은 것·안 맞은 것(이유), 빈마다 실제 클래스와 그것을 만든 설정 클래스·메서드, DataSource로 실제 연결한 DB, 8080 포트의 응답.
const fs = require('fs'), path = require('path'), cp = require('child_process'), crypto = require('crypto');
const { load, combos } = require('../model_rows.js');
const JDK = 'E:/dev/jdk-21.0.12.1+1/bin', LIBS = 'E:/dev/java-interview-lab/verify/spring/libs';
const root = path.join(__dirname, '..', '..'), out = path.join(root, 'verify', 'out', 'autoconf'), src = path.join(__dirname, 'src');
const MYSQL = 'labv-autoconf-mysql', JRE = 'eclipse-temurin:21-jre';
const sh = (cmd, args, o) => cp.execFileSync(cmd, args, Object.assign({ encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 }, o || {}));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const lesson = load('autoconf'), CPJ = JSON.parse(fs.readFileSync(path.join(__dirname, 'autoconf_classpath.json'), 'utf8')).jars;

// MySQL 컨테이너의 계정은 화면의 application.yml에 적힌 것 그대로 만든다(예시 계정)
const ymlValue = k => (new RegExp('^spring\\.datasource\\.' + k + ': (\\S+)$', 'm').exec(lesson.code({ web: true, myOm: true, jpa: true, db: 'mysql', url: true, myDs: true })) || [])[1];
const DB_USER = ymlValue('username'), DB_PW = ymlValue('password');
if (!DB_USER || !DB_PW || ymlValue('url') !== 'jdbc:mysql://localhost:3306/shop') throw new Error('화면의 application.yml에서 접속 정보를 읽지 못함');

// 화면의 코드를 세 조각으로 나눈다
function screen(c) {
  const code = lesson.code(c), g = /^\/\/ build\.gradle\ndependencies \{\n([\s\S]*?)\n\}\n/.exec(code);
  if (!g) throw new Error('화면 코드의 모양이 달라졌다');
  const deps = g[1].split('\n').map(x => /'([^']+)'/.exec(x)[1]);
  const y = /\n# application\.yml\n([\s\S]*?)\n(\n|$)/.exec(code), m = /\n\/\/ MyConfig\.java[^\n]*\n(@Configuration\nclass MyConfig \{\n[\s\S]*?\n\}\n)/.exec(code);
  return { code, deps, yml: y ? y[1] + '\n' : null, myConfig: m ? m[1] : null };
}
const DEP = { 'org.springframework.boot:spring-boot-starter': 'starter', 'org.springframework.boot:spring-boot-starter-webmvc': 'webmvc', 'org.springframework.boot:spring-boot-starter-data-jpa': 'jpa', 'com.h2database:h2': 'h2', 'com.mysql:mysql-connector-j': 'mysql' };
const jarsOf = deps => [...new Set([].concat(...deps.map(d => { if (!DEP[d]) throw new Error('모르는 의존성 ' + d); return CPJ[DEP[d]]; })))].sort();
const IMPORTS = [['@Configuration', 'org.springframework.context.annotation.Configuration'], ['@Bean', 'org.springframework.context.annotation.Bean'], ['DataSource dataSource', 'javax.sql.DataSource'],
  ['HikariDataSource', 'com.zaxxer.hikari.HikariDataSource'], ['JsonMapper', 'tools.jackson.databind.json.JsonMapper']];

function build(key, s) {
  const dir = path.join(out, key), sdir = path.join(dir, 'src', 'shop'), cdir = path.join(dir, 'classes'), jars = jarsOf(s.deps), jpa = s.deps.includes('org.springframework.boot:spring-boot-starter-data-jpa');
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(sdir, { recursive: true }); fs.mkdirSync(cdir, { recursive: true });
  const files = { 'ShopApplication.java': 'package shop;\n\nimport org.springframework.boot.SpringApplication;\nimport org.springframework.boot.autoconfigure.SpringBootApplication;\n\n@SpringBootApplication\npublic class ShopApplication {\n    public static void main(String[] args) { SpringApplication.run(ShopApplication.class, args); }\n}\n' };
  if (s.myConfig) files['MyConfig.java'] = 'package shop;\n\n' + IMPORTS.filter(i => s.myConfig.includes(i[0])).map(i => 'import ' + i[1] + ';\n').join('') + '\n// autoconf_run.js가 화면의 코드에서 만든 파일이다\n' + s.myConfig;
  if (jpa) {
    files['Order.java'] = 'package shop;\n\nimport jakarta.persistence.Entity;\nimport jakarta.persistence.GeneratedValue;\nimport jakarta.persistence.Id;\nimport jakarta.persistence.Table;\n\n@Entity\n@Table(name = "orders")\npublic class Order {\n    @Id @GeneratedValue Long id;\n    String item;\n}\n';
    files['OrderRepository.java'] = 'package shop;\n\nimport org.springframework.data.jpa.repository.JpaRepository;\n\npublic interface OrderRepository extends JpaRepository<Order, Long> {\n}\n';
  }
  for (const f of Object.keys(files)) fs.writeFileSync(path.join(sdir, f), files[f]);
  sh(JDK + '/javac', ['-encoding', 'UTF-8', '-parameters', '-proc:none', '-cp', jars.map(j => LIBS + '/' + j).join(';'), '-d', cdir].concat(Object.keys(files).map(f => path.join(sdir, f)), [path.join(src, 'AutoconfProbe.java')]), { stdio: 'inherit' });
  if (s.yml) fs.writeFileSync(path.join(cdir, 'application.yml'), s.yml);
  return { jars, files: Object.keys(files) };
}

// --debug가 찍는 조건 평가 보고서를 읽는다
function report(log) {
  const i = log.indexOf('CONDITIONS EVALUATION REPORT'); if (i < 0) return null;
  const t = log.slice(i), sec = (a, b) => { const x = t.indexOf(a); if (x < 0) return ''; const y = b ? t.indexOf(b, x) : -1; return t.slice(x + a.length, y < 0 ? t.length : y); };
  const pos = (sec('Positive matches:', 'Negative matches:').match(/^ {3}(\S+) matched:$/gm) || []).map(x => x.trim().replace(/ matched:$/, ''));
  const why = {}; let cur = null;
  for (const ln of sec('Positive matches:', 'Negative matches:').split(/\r?\n/)) {
    let m; if ((m = /^ {3}(\S+) matched:$/.exec(ln))) { cur = m[1]; why[cur] = []; }
    else if (cur && (m = /^ {6}- (.*)$/.exec(ln))) why[cur].push(m[1].trim());
  }
  const neg = {}; cur = null;
  for (const ln of sec('Negative matches:', 'Exclusions:').split(/\r?\n/)) {
    let m; if ((m = /^ {3}(\S+):$/.exec(ln))) { cur = m[1]; neg[cur] = []; }
    else if (cur && (m = /^ {9}- (.*)$/.exec(ln))) neg[cur].push(m[1].trim());
  }
  const uncond = (sec('Unconditional classes:').match(/^ {4}(\S+)$/gm) || []).map(x => x.trim().split('.').pop());
  return { pos, neg, uncond, why };
}
// 맞은 이유까지 적어 둘 항목(화면의 코드 칸과 단계 글이 말하는 조건)
const WHY = ['DataSourceAutoConfiguration', 'DataSourceAutoConfiguration.PooledDataSourceConfiguration', 'JacksonAutoConfiguration#jacksonJsonMapper', 'TomcatServletWebServerAutoConfiguration', 'DispatcherServletAutoConfiguration', 'HibernateJpaAutoConfiguration', 'HibernateJpaConfiguration', 'DataJpaRepositoriesAutoConfiguration'];

(async () => {
  fs.mkdirSync(out, { recursive: true });
  try { sh('docker', ['rm', '-f', MYSQL]); } catch (e) { /* 없으면 그만 */ }
  const lines = [], t00 = Date.now(), runs = new Map();
  try {
    sh('docker', ['run', '-d', '--name', MYSQL, '-e', 'MYSQL_RANDOM_ROOT_PASSWORD=yes', '-e', 'MYSQL_DATABASE=shop', '-e', 'MYSQL_USER=' + DB_USER, '-e', 'MYSQL_PASSWORD=' + DB_PW, 'mysql:8.4']);
    let up = 0; for (let i = 0; i < 180 && up < 3; i++) { try { sh('docker', ['exec', MYSQL, 'mysql', '-h127.0.0.1', '-u' + DB_USER, '-p' + DB_PW, 'shop', '-N', '-e', 'select 1']); up++; } catch (e) { up = 0; } await sleep(1000); }
    if (up < 3) throw new Error('MySQL 기동 실패');
    const mysqlV = sh('docker', ['exec', MYSQL, 'mysql', '-h127.0.0.1', '-u' + DB_USER, '-p' + DB_PW, '-N', '-e', 'select version()']).trim();
    const jre = sh('docker', ['run', '--rm', JRE, 'sh', '-c', 'java -version 2>&1 | head -1; uname -sr']).trim().split('\n');
    const runOne = (key, s, what) => {
      const b = build(key, s);
      const cpath = b.jars.map(j => '/libs/' + j).concat(['/work/' + key + '/classes']).join(':');
      const r = cp.spawnSync('docker', ['run', '--rm', '--network', 'container:' + MYSQL, '-v', LIBS + ':/libs:ro', '-v', out.replace(/\\/g, '/') + ':/work:ro', JRE, 'java', '-Dfile.encoding=UTF-8', '-Dstdout.encoding=UTF-8', '-cp', cpath, 'AutoconfProbe', '--debug'], { encoding: 'utf8', timeout: 180000, maxBuffer: 64 << 20 });
      const log = r.stdout + '\n' + r.stderr; fs.writeFileSync(path.join(out, key, 'run.log'), log);
      const probe = (/^PROBE (.*)$/m.exec(log) || [])[1]; if (!probe) throw new Error('결과 없음 ' + what + '\n' + log.slice(-3000));
      const rep = report(log), desc = (/\nDescription:\s*\n\s*\n([\s\S]*?)\n\s*\nAction:/.exec(log) || [])[1];
      const tomcat = (/Tomcat started on port (\d+) \(http\)/.exec(log) || [])[1] || (/Tomcat initialized with port (\d+) \(http\)/.exec(log) || [])[1];
      console.log('[' + Math.round((Date.now() - t00) / 1000) + 's] ' + what + ' ' + probe.slice(0, 160));
      return 'deps=' + s.deps.map(d => d.split(':')[1]).join('+') + '|jars=' + b.jars.length + '|yml=' + (s.yml ? s.yml.trim().replace(/\n/g, ' ; ') : '-') + '|myConfig=' + (s.myConfig ? (s.myConfig.match(/@Bean \w+ \w+\(\)/g) || []).join(',') : '-')
        + '|candidates=' + ((/^CANDIDATES (.*)$/m.exec(log) || [])[1] || '-') + '|jpaAfter=' + ((/^JPA_AFTER (.*)$/m.exec(log) || [])[1] || '-') + '|' + probe + '|tomcatLog=' + (tomcat || '-') + '|failure=' + (desc ? desc.replace(/\s+/g, ' ').trim() : '-')
        + '|positive=' + (rep ? rep.pos.join(',') : '-') + '|positiveWhy=' + (rep ? WHY.filter(k => rep.why[k]).map(k => k + '{' + rep.why[k].join(' // ').replace(/\|/g, '/') + '}').join(';;') : '-') + '|negative=' + (rep ? Object.keys(rep.neg).map(k => k + '{' + rep.neg[k].join(' // ').replace(/\|/g, '/') + '}').join(';;') : '-') + '|unconditional=' + (rep ? rep.uncond.join(',') : '-');
    };
    for (const c of combos(lesson)) {
      const s = screen(c), key = crypto.createHash('sha256').update(s.code).digest('hex').slice(0, 12);
      if (!runs.has(key)) runs.set(key, { n: runs.size + 1, line: runOne(key, s, 'run ' + (runs.size + 1) + ' ' + JSON.stringify(c)) });
      lines.push([c.web, c.myOm, c.jpa, c.db, c.url, c.myDs].join('|') + ' => run=' + runs.get(key).n + '|code=' + key);
    }
    // 부가 확인 (화면의 구성을 한 군데씩 바꾼 것)
    //  no-account : MySQL 구성에서 계정 두 줄을 빼고 접속 주소만 둔다 → 기동에 실패하는가
    //  own-ds-url : H2 구성에서 직접 등록한 DataSource의 주소만 jdbc:h2:mem:mine으로 바꾼다(application.yml은 jdbc:h2:mem:shop 그대로) → 어느 주소로 연결되는가
    const extras = [];
    { const s = screen({ web: false, myOm: false, jpa: true, db: 'mysql', url: true, myDs: false }); s.yml = s.yml.split('\n').filter(x => /\.url: /.test(x)).join('\n') + '\n'; extras.push('EXTRA no-account => ' + runOne('x_noaccount', s, 'no-account')); }
    { const s = screen({ web: false, myOm: false, jpa: true, db: 'h2', url: true, myDs: true }); if (!s.myConfig.includes('"jdbc:h2:mem:shop"')) throw new Error('화면 코드의 모양이 달라졌다'); s.myConfig = s.myConfig.replace('"jdbc:h2:mem:shop"', '"jdbc:h2:mem:mine"'); extras.push('EXTRA own-ds-url => ' + runOne('x_owndsurl', s, 'own-ds-url')); }
    const head = ['# spring boot 4.1.1 (jars from libs/, classpath per screen configuration) | image ' + JRE + ' (' + jre[0] + ') | kernel ' + jre[1] + ' | mysql ' + mysqlV + ' (container ' + MYSQL + ', database shop, user ' + DB_USER + ') | ' + runs.size + ' distinct screen configurations for ' + lines.length + ' combinations'];
    fs.writeFileSync(path.join(__dirname, 'autoconf_probe.out.txt'), head.concat([...runs.values()].map(r => 'RUN ' + r.n + ' => ' + r.line), extras, lines).join('\n') + '\n');
    console.log(head[0]);
  } finally { try { sh('docker', ['rm', '-f', MYSQL]); } catch (e) { /* 없으면 그만 */ } }
})().catch(e => { console.error(e); process.exit(1); });
