// "스프링 부트 자동 설정" 실습(autoconf)의 화면에 나오는 의존성(스타터)이 실제로 어떤 jar를 가져오는지 계산한다.
// 사용: node verify/spring/autoconf_classpath.js → verify/spring/autoconf_classpath.json (autoconf_run.js가 이 파일로 조합마다 클래스패스를 만든다)
// 방법: Maven Central에 올라 있는 각 jar의 POM을 받아(E:/dev/java-interview-lab/verify/spring/libs-autoconf-pom/, sha1 확인) 의존성을 따라간다.
//       compile·runtime 범위이고 optional이 아닌 것만 따르고, exclusions를 지킨다. 버전은 이미 받아 둔 libs/의 jar 것을 쓴다(스프링 부트 4.1.1의 의존성 관리가 정한 버전).
//       POM이 가리키는 jar가 libs/에 없으면 그 이름을 missing에 적는다(비어 있어야 한다).
// 이미 받아 둔 POM이 있으면 다시 받지 않는다.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const LIBS = 'E:/dev/java-interview-lab/verify/spring/libs', POMS = 'E:/dev/java-interview-lab/verify/spring/libs-autoconf-pom';
const jars = fs.readdirSync(LIBS).filter(f => f.endsWith('.jar'));
const ROOTS = { starter: 'org.springframework.boot:spring-boot-starter', webmvc: 'org.springframework.boot:spring-boot-starter-webmvc', jpa: 'org.springframework.boot:spring-boot-starter-data-jpa', h2: 'com.h2database:h2', mysql: 'com.mysql:mysql-connector-j' };
const jarOf = a => jars.filter(f => f.startsWith(a + '-') && /^\d/.test(f.slice(a.length + 1))).sort((x, y) => x.length - y.length)[0];
const downloaded = [];

async function pom(g, a, v) {
  const name = a + '-' + v + '.pom', file = path.join(POMS, name);
  if (!fs.existsSync(file)) {
    const base = 'https://repo1.maven.org/maven2/' + g.replace(/\./g, '/') + '/' + a + '/' + v + '/' + name;
    const r = await fetch(base); if (!r.ok) throw new Error(r.status + ' ' + base);
    const buf = Buffer.from(await r.arrayBuffer()), want = (await (await fetch(base + '.sha1')).text()).trim().split(/\s+/)[0], got = crypto.createHash('sha1').update(buf).digest('hex');
    if (want !== got) throw new Error('sha1 다름 ' + name);
    fs.writeFileSync(file, buf); downloaded.push(name + ' ' + buf.length + ' sha1=' + got + ' ' + base);
  }
  return fs.readFileSync(file, 'utf8');
}
function deps(xml) {
  xml = xml.replace(/<!--[\s\S]*?-->/g, '').replace(/<dependencyManagement>[\s\S]*?<\/dependencyManagement>/g, '').replace(/<build>[\s\S]*?<\/build>/g, '').replace(/<profiles>[\s\S]*?<\/profiles>/g, '').replace(/<parent>[\s\S]*?<\/parent>/g, '');
  const m = /<dependencies>([\s\S]*?)<\/dependencies>/.exec(xml); if (!m) return [];
  const tag = (s, t) => (new RegExp('<' + t + '>\\s*([^<]*?)\\s*</' + t + '>').exec(s) || [])[1];
  return (m[1].match(/<dependency>[\s\S]*?<\/dependency>/g) || []).map(d => {
    const ex = (d.match(/<exclusion>[\s\S]*?<\/exclusion>/g) || []).map(e => tag(e, 'groupId') + ':' + tag(e, 'artifactId')), main = d.replace(/<exclusions>[\s\S]*?<\/exclusions>/, '');
    return { g: tag(main, 'groupId'), a: tag(main, 'artifactId'), scope: tag(main, 'scope') || 'compile', optional: tag(main, 'optional') === 'true', ex };
  });
}
(async () => {
  fs.mkdirSync(POMS, { recursive: true });
  const result = {}, missing = [], tree = {};
  // 스프링 부트의 의존성 관리(spring-boot-dependencies)가 정해 둔 exclusions도 지킨다(예: mysql-connector-j에서 protobuf-java를 뺀다)
  const bomEx = {}, bomXml = (await pom('org.springframework.boot', 'spring-boot-dependencies', jarOf('spring-boot').slice('spring-boot-'.length, -4))).replace(/<!--[\s\S]*?-->/g, '');
  for (const d of (/<dependencyManagement>([\s\S]*?)<\/dependencyManagement>/.exec(bomXml) || ['', ''])[1].match(/<dependency>[\s\S]*?<\/dependency>/g) || []) {
    const one = deps('<dependencies>' + d + '</dependencies>')[0]; if (one && one.ex.length) bomEx[one.g + ':' + one.a] = one.ex;
  }
  for (const [name, root] of Object.entries(ROOTS)) {
    const seen = new Map(), queue = [{ ga: root, ex: bomEx[root] || [] }];
    while (queue.length) {
      const { ga, ex } = queue.shift(); if (seen.has(ga)) continue;
      const [g, a] = ga.split(':'), jar = jarOf(a);
      if (!jar) { missing.push(name + ': ' + ga); seen.set(ga, null); continue; }
      seen.set(ga, jar);
      const v = jar.slice(a.length + 1, -4), ds = deps(await pom(g, a, v)).map(d => Object.assign(d, { g: d.g.replace(/\$\{(project|pom)\.groupId\}/, g) })).filter(d => (d.scope === 'compile' || d.scope === 'runtime') && !d.optional && !ex.includes(d.g + ':' + d.a) && !ex.includes(d.g + ':*'));
      tree[ga + ':' + v] = ds.map(d => d.g + ':' + d.a + (d.scope === 'runtime' ? ' (runtime)' : ''));
      ds.forEach(d => queue.push({ ga: d.g + ':' + d.a, ex: ex.concat(d.ex, bomEx[d.g + ':' + d.a] || []) }));
    }
    result[name] = [...seen.values()].filter(Boolean).sort();
  }
  const used = new Set([].concat(...Object.values(result)));
  const outFile = path.join(__dirname, 'autoconf_classpath.json');
  fs.writeFileSync(outFile, JSON.stringify({ note: 'autoconf_classpath.js가 Maven Central의 POM에서 계산한 것. 손으로 고치지 않는다.', roots: ROOTS, jars: result, missing, notUsed: jars.filter(j => !used.has(j)), tree }, null, 1) + '\n');
  for (const k of Object.keys(result)) console.log(k + ': ' + result[k].length + '개');
  console.log('libs에 없는 것: ' + (missing.join(', ') || '없음'));
  console.log('어느 스타터에도 들지 않는 libs의 jar: ' + jars.filter(j => !used.has(j)).join(' '));
  if (downloaded.length) console.log('새로 받은 POM ' + downloaded.length + '개\n' + downloaded.join('\n'));
})().catch(e => { console.error(e); process.exit(1); });
