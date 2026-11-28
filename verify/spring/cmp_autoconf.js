// "스프링 부트 자동 설정" 실습을 실제 실행 결과와 대조한다. 사용: node verify/spring/cmp_autoconf.js
// (실행 결과를 새로 만들려면 먼저 node verify/spring/autoconf_run.js. Docker가 필요하고 7분쯤 걸린다)
//  autoconf_probe.out.txt: 화면의 구성(build.gradle의 스타터가 가져오는 jar만 둔 클래스패스, application.yml, MyConfig)으로 스프링 부트 4.1.1 애플리케이션을
//  --debug로 띄운 결과다. 조건 평가 보고서, 빈마다 그것을 만든 설정 클래스, DataSource로 실제 연결한 DB, 8080 포트의 응답이 들어 있다.
//  1. 예순네 조합마다: 실습의 "자동 설정 조건 평가" 표를 실행 결과만으로 다시 만들어(줄마다 등록됨·물러남·실패·건너뜀) 모형의 표와 줄 단위로 비교하고,
//     결과 표 네 칸(기동 결과, 자동 등록된 빈 묶음, 내가 등록해서 대신 쓰인 빈, 적용되지 않은 설정)을 비교한다.
//  2. 글의 근거: 스타터를 빼면 그쪽 자동 설정이 후보 목록에 없음, 후보 수, JMX 자동 설정이 빠지는 이유, 코드 칸의 DataSource 조건,
//     MySQL에 계정 없이 주소만 주면 기동 실패, 직접 등록한 DataSource에는 spring.datasource.* 가 적용되지 않음, 실패 메시지
//  3. 실행한 구성이 지금 화면의 코드와 같은지(코드의 sha256 앞 12자리)
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { load, combos } = require('../model_rows.js');
const lesson = load('autoconf');
let fail = 0; const bad = m => { fail++; console.log('다름: ' + m); };
const lines = fs.readFileSync(path.join(__dirname, 'autoconf_probe.out.txt'), 'utf8').split(/\r?\n/).filter(Boolean);
console.log(lines[0]);
function parse(v) {
  const o = {}; v.split('|').forEach(p => { const i = p.indexOf('='); o[p.slice(0, i)] = p.slice(i + 1); });
  const map = t => { const m = {}; (t && t !== '-' ? t.split(';;') : []).forEach(x => { const i = x.indexOf('{'); m[x.slice(0, i)] = x.slice(i + 1, -1); }); return m; };
  const cand = o.candidates.split(' ');
  return Object.assign(o, { ok: o.started === 'true', cand: new Set((cand[1] || '').split(',')), candN: +cand[0], pos: new Set((o.positive || '').split(',')), neg: map(o.negative), why: map(o.positiveWhy) });
}
const runs = {}, extra = {}, combo = {};
for (const ln of lines) {
  let m;
  if ((m = /^RUN (\d+) => (.*)$/.exec(ln))) runs[m[1]] = parse(m[2]);
  else if ((m = /^EXTRA (\S+) => (.*)$/.exec(ln))) extra[m[1]] = parse(m[2]);
  else if ((m = /^(\S+) => run=(\d+)\|code=(\w+)$/.exec(ln))) combo[m[1]] = { run: m[2], code: m[3] };
}
const any = (set, re) => [...set].some(x => re.test(x));
const WEB = /Tomcat|DispatcherServlet|WebMvc|Jackson|HttpMessageConverters|ServletWebServer|MultipartAuto/, DBS = /DataSource|Hibernate|JpaRepositories|Jdbc|TransactionAuto|PersistenceException/;

// 실행 결과만으로 "자동 설정 조건 평가" 표를 다시 만든다: [줄 이름, 결과(good 등록됨, hot 물러남, bad 실패, '' 적용 안 됨)]. 근거가 맞지 않으면 '?'를 붙인다
function actualRows(c, r) {
  const rows = [], yml = r.yml === '-' ? null : r.yml;
  if (c.web) {
    const tomcat = r.pos.has('TomcatServletWebServerAutoConfiguration') && r.tomcatLog === '8080'
      && (!r.ok || (/^tomcatServletWebServerFactory\(TomcatServletWebServerFactory<-TomcatServletWebServerAutoConfiguration#tomcatServletWebServerFactory\)$/.test(r.TomcatServletWebServerFactory) && r.port === '8080' && r.http8080 === '404' && r.context === 'AnnotationConfigServletWebServerApplicationContext'));
    rows.push(['내장 서버 설정', tomcat ? 'good' : '?']);
    const mvc = r.pos.has('DispatcherServletAutoConfiguration') && r.pos.has('WebMvcAutoConfiguration') && (!r.ok || /^dispatcherServlet\(DispatcherServlet<-DispatcherServletAutoConfiguration\$DispatcherServletConfiguration#dispatcherServlet\)$/.test(r.DispatcherServlet));
    rows.push(['DispatcherServlet 설정', mvc ? 'good' : '?']);
    const backed = /@ConditionalOnMissingBean \(types: tools\.jackson\.databind\.json\.JsonMapper; SearchStrategy: all\) found beans of type 'tools\.jackson\.databind\.json\.JsonMapper' jsonMapper/.test(r.neg['JacksonAutoConfiguration#jacksonJsonMapper'] || '');
    const auto = r.pos.has('JacksonAutoConfiguration#jacksonJsonMapper') && r.pos.has('JacksonAutoConfiguration');
    if (backed && !auto && (!r.ok || /^jsonMapper\(JsonMapper<-MyConfig[^#;]*#jsonMapper\)$/.test(r.JsonMapper))) rows.push(['Jackson 설정', 'hot']);
    else if (auto && !backed && (!r.ok || r.JsonMapper === 'jacksonJsonMapper(JsonMapper<-JacksonAutoConfiguration#jacksonJsonMapper)')) rows.push(['Jackson 설정', 'good']);
    else rows.push(['Jackson 설정', '?']);
  } else rows.push(['내장 서버 / MVC 설정', !any(r.cand, WEB) && !any(r.pos, WEB) && r.tomcatLog === '-' && (!r.ok || (r.port === 'null' && r.context === 'AnnotationConfigApplicationContext' && r.TomcatServletWebServerFactory === 'no-class' && r.JsonMapper === 'no-class')) ? '' : '?']);
  let failed = false;
  if (c.jpa) {
    const backed = /@ConditionalOnMissingBean \(types: javax\.sql\.DataSource,javax\.sql\.XADataSource; SearchStrategy: all\) found beans of type 'javax\.sql\.DataSource' dataSource/.test(r.neg['DataSourceAutoConfiguration.PooledDataSourceConfiguration'] || '');
    const pooled = r.pos.has('DataSourceAutoConfiguration.PooledDataSourceConfiguration'), ds = /^dataSource\(HikariDataSource<-([^#]+)#dataSource,([^,]+),([^)]+)\)$/.exec(r.DataSource || '') || [];
    const wantUrl = yml ? (/spring\.datasource\.url: (\S+)/.exec(yml) || [])[1] : null, product = c.db === 'h2' ? 'H2' : 'MySQL';
    if (!r.pos.has('DataSourceAutoConfiguration')) rows.push(['DataSource 설정', '?']);
    else if (c.myDs) rows.push(['DataSource 설정', backed && !pooled && r.ok && /^MyConfig/.test(ds[1]) && ds[2] === product ? 'hot' : '?']);
    else if (c.url) rows.push(['DataSource 설정', pooled && r.ok && ds[1] === 'DataSourceConfiguration$Hikari' && ds[2] === product && ds[3] === wantUrl ? 'good' : '?']);
    else if (c.db === 'h2') rows.push(['DataSource 설정', pooled && r.ok && ds[1] === 'DataSourceConfiguration$Hikari' && ds[2] === 'H2' && /^jdbc:h2:mem:[0-9a-f-]{36}$/.test(ds[3]) ? 'good' : '?']);
    else { failed = !r.ok && /^Failed to configure a DataSource: 'url' attribute is not specified and no embedded datasource could be configured\./.test(r.failure); rows.push(['DataSource 설정', failed ? 'bad' : '?']); }
    if (!failed) {
      rows.push(['JPA(Hibernate) 설정', r.ok && r.pos.has('HibernateJpaAutoConfiguration') && /<-HibernateJpaConfiguration#entityManagerFactory\)$/.test(r.EntityManagerFactory) && r.PlatformTransactionManager === 'transactionManager(JpaTransactionManager<-HibernateJpaConfiguration#transactionManager)' ? 'good' : '?']);
      rows.push(['Spring Data JPA 설정', r.ok && r.pos.has('DataJpaRepositoriesAutoConfiguration') && /^orderRepository\([^)]*<-JpaRepositoryFactoryBean\)$/.test(r.OrderRepository) ? 'good' : '?']);
    }
  } else rows.push(['DataSource / JPA 설정', !any(r.cand, DBS) && !any(r.pos, DBS) && r.ok && r.DataSource === 'none' && r.EntityManagerFactory === 'no-class' ? '' : '?']);
  if (!failed) rows.push(['목록의 나머지 자동 설정', r.ok && r.cand.has('JmxAutoConfiguration') && /@ConditionalOnBooleanProperty \(spring\.jmx\.enabled=true\) did not find property 'spring\.jmx\.enabled'/.test(r.neg.JmxAutoConfiguration || '') && !any(r.cand, /Redis|Kafka/) ? '' : '?']);
  return { rows, failed };
}

// 1. 예순네 조합
let ok = 0; const all = combos(lesson);
for (const c of all) {
  const k = [c.web, c.myOm, c.jpa, c.db, c.url, c.myDs].join('|'), cb = combo[k], errs = [];
  if (!cb || !runs[cb.run]) { bad('실행 결과 없음: ' + k); continue; }
  const r = runs[cb.run], sim = lesson.simulate(Object.assign({}, c)), a = actualRows(c, r);
  const mrows = sim.events[sim.events.length - 1].snap.rows.map(x => [x.cells[0], x.cells[2].cls]);
  if (JSON.stringify(mrows) !== JSON.stringify(a.rows)) errs.push('조건 평가 표\n   모형 ' + JSON.stringify(mrows) + '\n   실제 ' + JSON.stringify(a.rows));
  const n = cls => a.rows.filter(x => x[1] === cls).length, row = [r.ok ? '성공' : '실패', n('good') + '묶음', n('hot') + '개', n('') + '개'];
  if (JSON.stringify(sim.row) !== JSON.stringify(row)) errs.push('표\n   모형 ' + sim.row.join(' | ') + '\n   실제 ' + row.join(' | '));
  if (a.failed !== !r.ok) errs.push('기동 실패의 원인이 모형과 다름: ' + (r.failure || '') + ' ' + (r.root || ''));
  // 3. 실행한 구성 = 지금 화면의 코드
  if (cb.code !== crypto.createHash('sha256').update(lesson.code(c)).digest('hex').slice(0, 12)) errs.push('실행한 구성이 지금 화면의 코드와 다름. autoconf_run.js를 다시 돌려야 한다');
  if (errs.length) bad(k + '\n   ' + errs.join('\n   ')); else ok++;
}

// 2. 글의 근거
const R = Object.values(runs), byDeps = d => R.filter(r => r.deps === d);
const counts = { starter: byDeps('spring-boot-starter'), web: byDeps('spring-boot-starter-webmvc'), jpa: R.filter(r => /^spring-boot-starter-data-jpa\+/.test(r.deps)), both: R.filter(r => /^spring-boot-starter-webmvc\+spring-boot-starter-data-jpa\+/.test(r.deps)) };
const cn = k => [...new Set(counts[k].map(r => r.candN))].join('/');
// assume에 적은 후보 수(12, 30, 30, 48)가 실행에서 센 값과 같은가
const am = /후보는 스타터만 있을 때 (\d+)개, 웹 스타터를 더하면 (\d+)개, JPA 스타터와 드라이버를 더하면 (\d+)개, 둘 다 더하면 (\d+)개/.exec(lesson.assume);
if (!am || am.slice(1).join('/') !== [cn('starter'), cn('web'), cn('jpa'), cn('both')].join('/')) bad('자동 설정 후보 수: 글 ' + (am && am.slice(1).join('/')) + ' / 실제 ' + [cn('starter'), cn('web'), cn('jpa'), cn('both')].join('/'));
// 코드 칸의 조건: DataSourceAutoConfiguration의 @ConditionalOnClass와 중첩 설정 클래스의 @ConditionalOnMissingBean
const full = R.find(r => r.ok && r.pos.has('DataSourceAutoConfiguration.PooledDataSourceConfiguration'));
if (!full || !/@ConditionalOnClass found required classes 'javax\.sql\.DataSource', 'org\.springframework\.jdbc\.datasource\.embedded\.EmbeddedDatabaseType'/.test(full.why.DataSourceAutoConfiguration || '')
  || !/@ConditionalOnMissingBean \(types: javax\.sql\.DataSource,javax\.sql\.XADataSource; SearchStrategy: all\) did not find any beans/.test(full.why['DataSourceAutoConfiguration.PooledDataSourceConfiguration'] || '')) bad('코드 칸의 DataSource 조건이 조건 평가 보고서와 다름: ' + JSON.stringify(full && full.why));
// 조건 평가 표의 "조건 평가" 칸이 말하는 조건: 톰캣 클래스, DispatcherServlet 클래스, Hibernate 클래스와 DataSource 빈, JpaRepository 클래스와 DataSource 빈. 그리고 JPA 자동 설정은 DataSource 자동 설정 뒤에 평가된다
const both = R.find(r => r.ok && /^spring-boot-starter-webmvc\+spring-boot-starter-data-jpa\+/.test(r.deps) && r.myConfig === '-') || { why: {} }, W = both.why;
const reasons = [[W.TomcatServletWebServerAutoConfiguration, /@ConditionalOnClass found required classes .*'org\.apache\.catalina\.startup\.Tomcat'/], [W.DispatcherServletAutoConfiguration, /@ConditionalOnClass found required class 'org\.springframework\.web\.servlet\.DispatcherServlet'/],
  [W.HibernateJpaAutoConfiguration, /@ConditionalOnClass found required classes .*'org\.hibernate\.engine\.spi\.SessionImplementor'/], [W.HibernateJpaConfiguration, /@ConditionalOnSingleCandidate \(types: javax\.sql\.DataSource; SearchStrategy: all\) found a single bean 'dataSource'/],
  [W.DataJpaRepositoriesAutoConfiguration, /@ConditionalOnClass found required class 'org\.springframework\.data\.jpa\.repository\.JpaRepository'/], [W.DataJpaRepositoriesAutoConfiguration, /@ConditionalOnBean \(types: javax\.sql\.DataSource; SearchStrategy: all\) found bean 'dataSource'/],
  [W['JacksonAutoConfiguration#jacksonJsonMapper'], /@ConditionalOnMissingBean \(types: tools\.jackson\.databind\.json\.JsonMapper; SearchStrategy: all\) did not find any beans/]];
reasons.forEach(([t, re], i) => { if (!re.test(t || '')) bad('조건 평가 보고서의 이유 ' + (i + 1) + '번: ' + re + ' / ' + t); });
if (!/(^|,)DataSourceAutoConfiguration(,|$)/.test(both.jpaAfter || '')) bad('JPA 자동 설정의 순서(after): ' + both.jpaAfter);
const code = lesson.code({ web: true, myOm: false, jpa: true, db: 'mysql', url: true, myDs: false });
if (!code.includes('@ConditionalOnClass({DataSource.class, EmbeddedDatabaseType.class})') || !code.includes('@ConditionalOnMissingBean({DataSource.class, XADataSource.class})')) bad('코드 칸의 조건 글이 달라짐');
// MySQL에 계정 없이 주소만: 기동 실패. 직접 등록한 DataSource의 주소가 application.yml과 달라도 직접 등록한 쪽 그대로
const na = extra['no-account'], od = extra['own-ds-url'];
if (!na || na.ok || !/Unable to determine Dialect without JDBC metadata/.test(na.root || '') || na.yml !== 'spring.datasource.url: jdbc:mysql://localhost:3306/shop') bad('계정 없는 MySQL 구성: ' + JSON.stringify(na && [na.started, na.root, na.yml]));
if (!od || !od.ok || od.yml !== 'spring.datasource.url: jdbc:h2:mem:shop' || !/^dataSource\(HikariDataSource<-MyConfig[^#]*#dataSource,H2,jdbc:h2:mem:mine\)$/.test(od.DataSource)) bad('직접 등록한 DataSource: ' + JSON.stringify(od && [od.started, od.yml, od.DataSource]));
console.log('부가 확인: 자동 설정 후보 수 ' + [cn('starter'), cn('web'), cn('jpa'), cn('both')].join(', ') + ' | 실행한 구성 ' + R.length + '가지' + (fail ? '' : ' | 모두 맞음'));
console.log('일치 ' + ok + ' / ' + all.length + (fail ? ' (다른 곳 ' + fail + ')' : ''));
