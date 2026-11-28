// "캐시와 TTL" 실습(cache)의 모든 조합을 실제 소프트웨어로 30초씩 실행한다. 사용: node verify/spring/cache_run.js → verify/spring/cache_run_probe.out.txt
// 실제로 도는 것(모두 같은 Docker 네트워크 labv-cache-net, 172.30.101.0/24 안의 컨테이너. 호스트 포트는 열지 않는다)
//   Redis 8(labv-cache-redis, DB 번호를 64개로 늘림), MySQL 8.4(labv-cache-mysql, 조회 시간은 SLEEP으로 만든다),
//   스프링 부트 4.1.1 + 스프링 데이터 Redis 4.1.1 애플리케이션(labv-cache-jvm-N, eclipse-temurin:21-jre). src/app/CacheLoadApp.java 참고.
//   애플리케이션까지 컨테이너에 넣는 까닭: 이 컴퓨터의 127.0.0.1로 포트를 전달해 쓰면 Redis 명령 하나의 왕복이 수십 밀리초씩 튀어(다른 작업으로 바쁠 때 잼),
//   초당 20건(0.05초 간격)에서 요청과 저장의 앞뒤가 실행마다 달라진다. 같은 네트워크 안에서는 왕복이 보통 1밀리초 아래다.
//   화면의 코드(CacheConfig, ProductService)는 실습 파일의 code()에서 그대로 뽑아 package/import 머리글만 붙여 컴파일한다(조합마다 다른 것은 impl과 TTL뿐이라 13가지).
// 조합 270개 가운데 @Cacheable이 없는 구성은 TTL 설정이 화면에 나오지 않으므로(show) 한 번만 실행한다. 그래서 실행하는 "세계"는 234개다.
// 한 JVM이 세계 18개(초당 요청 수 3 × DB 조회 시간 3 × 가격 변경 2)를 동시에 돌리고, JVM은 3개까지 함께 띄운다.
// 줄거리가 지켜지지 않은 세계(valid=false. 컴퓨터가 바빠 요청이나 저장이 늦어 앞뒤가 바뀐 것)는 버리고 그 세계만 다시 실행한다(최대 6번). 판정은 결과가 아니라 시각만 본다.
const fs = require('fs'), path = require('path'), cp = require('child_process'), crypto = require('crypto');
const { load, combos } = require('../model_rows.js');
const JDK = 'E:/dev/jdk-21.0.12.1+1/bin', L = 'E:\\dev\\java-interview-lab\\verify\\spring';
const root = path.join(__dirname, '..', '..'), outDir = path.join(root, 'verify', 'out', 'cache_run');
const NET = 'labv-cache-net', REDIS = 'labv-cache-redis', MYSQL = 'labv-cache-mysql', JVM = 'labv-cache-jvm-', PW = 'labv-cache-test-only', PAR = 3, TRIES = 6;
const sh = (cmd, args, o) => cp.execFileSync(cmd, args, Object.assign({ encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }, o || {}));
const quiet = (cmd, args) => { try { sh(cmd, args); } catch (e) { /* 없으면 그만 */ } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const l = load('cache');
const HEAD = ['package app;', '', 'import java.time.Duration;', 'import org.springframework.cache.annotation.Cacheable;', 'import org.springframework.cache.annotation.EnableCaching;',
  'import org.springframework.context.annotation.Bean;', 'import org.springframework.context.annotation.Configuration;', 'import org.springframework.stereotype.Service;',
  'import org.springframework.data.redis.cache.RedisCacheConfiguration;', 'import org.springframework.data.redis.cache.RedisCacheManager;', 'import org.springframework.data.redis.cache.RedisCacheWriter;',
  'import org.springframework.data.redis.connection.RedisConnectionFactory;', 'import org.springframework.data.redis.core.RedisTemplate;', '',
  '// cache_run.js가 실습 파일(src/lessons/19_cache.js)의 code()에서 만든 파일이다. 손으로 고치지 않는다.', ''].join('\n');

// 1. 화면 코드를 구성마다 컴파일한다
const variants = [];
for (const impl of ['plain', 'sync', 'lockw', 'aside']) for (const ttl of ['5', '10', 'inf']) variants.push({ impl, ttl });
variants.push({ impl: 'none', ttl: '-' });
if (process.env.LAB_ONLY) { const re = new RegExp(process.env.LAB_ONLY), keep = variants.filter(v => re.test(v.impl + '|' + v.ttl)); variants.length = 0; variants.push(...keep); }   // 시험용: 일부 구성만
const dirOf = v => path.join(outDir, v.impl + '_' + (v.ttl === '-' ? 'x' : v.ttl));
fs.rmSync(outDir, { recursive: true, force: true });
for (const v of variants) {
  const d = dirOf(v), c = { impl: v.impl, ttl: v.ttl === '-' ? '10' : v.ttl, rps: 5, dbt: '1', chg: false };
  fs.mkdirSync(path.join(d, 'src', 'app'), { recursive: true }); fs.mkdirSync(path.join(d, 'classes'), { recursive: true }); fs.mkdirSync(path.join(d, 'out'), { recursive: true });
  // 화면의 코드에서 설정에 따라 달라지는 것 가운데 DB 조회 시간은 주석에만 있다(컴파일 결과는 같다)
  fs.writeFileSync(path.join(d, 'src', 'app', 'Demo.java'), HEAD + l.code(c) + '\n');
  sh(JDK + '/javac', ['-encoding', 'UTF-8', '-parameters', '-proc:none', '-cp', L + '\\libs\\*;' + L + '\\libs-auth-redis\\*', '-d', path.join(d, 'classes'), path.join(d, 'src', 'app', 'Demo.java'), path.join(__dirname, 'src', 'app', 'CacheLoadApp.java')], { stdio: 'inherit' });
}
console.log('화면 코드 컴파일(스프링 데이터 Redis 4.1.1의 실제 클래스와 함께): ' + variants.length + ' / ' + variants.length);
const sha = crypto.createHash('sha256').update([...new Set(combos(l).map(c => l.code(c)))].join('\n---\n')).digest('hex');

const WORLDS = [];
for (const rps of [1, 5, 20]) for (const dbt of ['0.2', '1', '2']) for (const chg of [false, true]) WORLDS.push(rps + ':' + dbt + ':' + chg);
const keyOf = (v, w) => { const p = w.split(':'); return v.impl + '|' + v.ttl + '|' + p[0] + '|' + p[1] + '|' + p[2]; };

function runJvm(slot, v, worlds, tag) {
  return new Promise((res, rej) => {
    const d = dirOf(v), file = 'r' + tag + '.txt';
    const args = ['run', '--rm', '--name', JVM + slot, '--network', NET, '-v', L + '\\libs:/libs:ro', '-v', L + '\\libs-auth-redis:/libsr:ro', '-v', path.join(d, 'classes') + ':/classes:ro', '-v', path.join(d, 'out') + ':/out',
      'eclipse-temurin:21-jre', 'java', '-cp', '/libs/*:/libsr/*:/classes', 'app.CacheLoadApp', REDIS, MYSQL, PW, '/out/' + file, v.impl, v.ttl === '-' ? '10' : v.ttl, String(slot * 18), String(slot * 1000 + 1)].concat(worlds);
    const p = cp.spawn('docker', args, { stdio: ['ignore', 'pipe', 'pipe'] }); let err = '';
    p.stderr.on('data', x => { err += x; }); p.stdout.on('data', () => { });
    p.on('exit', code => { try { res(fs.readFileSync(path.join(d, 'out', file), 'utf8').split(/\r?\n/).filter(Boolean)); } catch (e) { rej(new Error('JVM ' + v.impl + '|' + v.ttl + ' 실패(' + code + ')\n' + err.slice(-3000))); } });
  });
}

(async () => {
  for (let s = 0; s < PAR; s++) quiet('docker', ['rm', '-f', JVM + s]);
  quiet('docker', ['rm', '-f', REDIS, MYSQL]); quiet('docker', ['network', 'rm', NET]);
  try {
    sh('docker', ['network', 'create', '--subnet', '172.30.101.0/24', NET]);
    sh('docker', ['run', '-d', '--name', REDIS, '--network', NET, 'redis:8-alpine', 'redis-server', '--databases', '64', '--save', '']);
    sh('docker', ['run', '-d', '--name', MYSQL, '--network', NET, '-e', 'MYSQL_ROOT_PASSWORD=' + PW, '-e', 'MYSQL_DATABASE=lab_cache', 'mysql:8.4', '--max-connections=1000']);
    // MySQL은 처음 뜰 때 한 번 내렸다가 다시 올라온다. 테이블을 만드는 명령이 될 때까지 기다린다
    let ready = false;
    for (let i = 0; i < 180 && !ready; i++) { await sleep(1000); try { sh('docker', ['exec', MYSQL, 'mysql', '-uroot', '-p' + PW, '-h127.0.0.1', 'lab_cache', '-e', 'create table if not exists product(id bigint primary key, name varchar(50), price int)']); ready = true; } catch (e) { /* 아직 */ } }
    if (!ready) throw new Error('MySQL이 뜨지 않음');
    await sleep(2000);

    const results = {}, queue = variants.map(v => ({ v, worlds: WORLDS.slice(), attempt: 1 })); let head = '', reruns = 0, tag = 0; const retried = {}, extras = {};
    async function worker(slot) {
      for (;;) {
        const job = queue.shift(); if (!job) return;
        const lines = await runJvm(slot, job.v, job.worlds, ++tag);
        head = lines.find(x => x[0] === '#' && !x.startsWith('# extra')) || head;
        lines.filter(x => x.startsWith('# extra')).forEach(x => { extras[x.split(' => ')[0]] = x; });
        const again = [];
        for (const w of job.worlds) {
          const k = keyOf(job.v, w), line = lines.find(x => x.startsWith(k + ' => '));
          if (line && /=> valid=true\|/.test(line)) results[k] = line + '|attempt=' + job.attempt;
          else if (job.attempt < TRIES) { again.push(w); reruns++; retried[k] = (line || '기록 없음').replace(/\|kinds=.*?\|peak/, '|…|peak').slice(0, 300); }
          else results[k] = (line || k + ' => valid=false|why=기록 없음') + '|attempt=' + job.attempt;
        }
        if (again.length) queue.push({ v: job.v, worlds: again, attempt: job.attempt + 1 });
        console.log(job.v.impl + '|' + job.v.ttl + ' ' + job.attempt + '번째: 세계 ' + job.worlds.length + '개 가운데 다시 할 것 ' + again.length + '개 (끝난 세계 ' + Object.keys(results).length + ' / 234)');
      }
    }
    await Promise.all(Array.from({ length: PAR }, (x, s) => worker(s)));
    const keys = Object.keys(results).sort();
    const out = [head + ' | code ' + sha, '# 다시 실행한 세계(줄거리가 지켜지지 않아 버린 실행) ' + reruns + '번'].concat(Object.keys(retried).map(k => '# 버린 실행의 예: ' + retried[k]).slice(0, 12), Object.keys(extras).sort().map(k => extras[k]), keys.map(k => results[k]));
    fs.writeFileSync(path.join(__dirname, 'cache_run_probe.out.txt'), out.join('\n') + '\n');
    console.log(out[0]); console.log(out[1]);
    console.log('세계 ' + keys.length + '개 기록, 그 가운데 valid=true ' + keys.filter(k => /valid=true/.test(results[k])).length + '개');
  } finally {
    for (let s = 0; s < PAR; s++) quiet('docker', ['rm', '-f', JVM + s]);
    quiet('docker', ['rm', '-f', REDIS, MYSQL]); quiet('docker', ['network', 'rm', NET]);
  }
})().catch(e => { console.error(e); process.exit(1); });
