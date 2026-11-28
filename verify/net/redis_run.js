// "Redis의 한 줄 처리" 실습(redis)의 여덟 조합을 실제 Redis 8에서 실행해 잰다. 사용: node verify/net/redis_run.js → verify/net/redis_probe.out.txt
// 실제로 도는 것
//   Redis 8(컨테이너 labv-redis-server, 기본 설정). 키 user:1 ~ user:1000000(100만 개), 원소 50만 개짜리 리스트 events, product:1~4, view:1을 넣어 둔다.
//   클라이언트: node:22-alpine 컨테이너(labv-redis-client) 안의 redis_probe_client.js. Redis와 같은 Docker 네트워크(labv-redis-net, 172.30.100.0/24)에 둔다.
//   (이 컴퓨터의 127.0.0.1로 포트를 열어 재면 Docker Desktop의 포트 전달 시간이 명령 하나의 시간보다 커서 섞인다. 그래서 시간은 컨테이너 안에서 잰다.)
//   화면의 자바 코드: 실습 파일의 code()를 그대로 메서드 본문에 넣어(verify/spring/src/RedisScreen.java) 스프링 데이터 Redis 4.1.1(Lettuce)로 실행하고,
//   그 코드가 서버에 보낸 명령을 SLOWLOG로 읽는다(verify/spring/src/RedisCmdProbe.java, 127.0.0.1:19820). 시간을 재는 실행이 끝난 뒤에 따로 한다.
// 조합마다 다섯 번 실행한다. 실습에는 조합마다 서비스 명령의 가장 긴 응답 시간이 가운데인 실행의 값을 넣고(cmp_redis.js --write), 다섯 번 모두에서 성립해야 하는 것은 cmp_redis.js가 따로 확인한다.
const fs = require('fs'), path = require('path'), cp = require('child_process');
const { load, combos } = require('../model_rows.js');
const JDK = 'E:/dev/jdk-21.0.12.1+1/bin', L = 'E:/dev/java-interview-lab/verify/spring', JCP = L + '/libs/*;' + L + '/libs-auth-redis/*', PORT = 19820;
const root = path.join(__dirname, '..', '..'), jout = path.join(root, 'verify', 'out', 'redis'), jsrc = path.join(root, 'verify', 'spring', 'src');
const NET = 'labv-redis-net', SRV = 'labv-redis-server', CLI = 'labv-redis-client', REPS = 5;
const sh = (cmd, args, o) => cp.execFileSync(cmd, args, Object.assign({ encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 28 }, o || {}));
const quiet = (cmd, args) => { try { sh(cmd, args); } catch (e) { /* 없으면 그만 */ } };
const rcli = (...a) => sh('docker', ['exec', SRV, 'redis-cli', ...a]).trim();
quiet('docker', ['rm', '-f', SRV, CLI]); quiet('docker', ['network', 'rm', NET]);
try {
  sh('docker', ['network', 'create', '--subnet', '172.30.100.0/24', NET]);
  sh('docker', ['run', '-d', '--name', SRV, '--network', NET, '-p', '127.0.0.1:' + PORT + ':6379', 'redis:8-alpine']);
  for (let i = 0; i < 50; i++) { try { if (rcli('PING') === 'PONG') break; } catch (e) { /* 아직 */ } cp.execFileSync('docker', ['exec', SRV, 'sleep', '0.2'], { stdio: 'ignore' }); }
  rcli('EVAL', "for i=1,1000000 do redis.call('SET','user:'..i,'v') end return 1", '0');
  rcli('EVAL', "for i=1,500000 do redis.call('RPUSH','events','item'..i) end return 1", '0');
  for (let i = 1; i <= 4; i++) rcli('SET', 'product:' + i, 'p' + i);
  rcli('SET', 'view:1', '10');
  const out = sh('docker', ['run', '--rm', '--name', CLI, '--network', NET, '-v', __dirname + ':/probe:ro', 'node:22-alpine', 'node', '/probe/redis_probe_client.js', SRV, '6379', String(REPS)], { stdio: ['ignore', 'pipe', 'inherit'] });
  const file = path.join(__dirname, 'redis_probe.out.txt');
  fs.writeFileSync(file, out);

  // 화면의 자바 코드가 서버에 보내는 명령. 조합마다 code()를 메서드 하나의 본문으로 넣는다
  const l = load('redis'), indent = t => t.split('\n').map(x => (x ? '        ' + x : x)).join('\n'), seen = new Set();
  let java = ['import java.util.List;', 'import java.util.Set;', 'import org.springframework.data.redis.core.Cursor;', 'import org.springframework.data.redis.core.ScanOptions;', 'import org.springframework.data.redis.core.StringRedisTemplate;', '',
    '// redis_run.js가 실습 파일(src/lessons/63_redis.js)의 code()에서 만든 파일이다. 손으로 고치지 않는다.', 'class RedisScreen {', '    final StringRedisTemplate redis;', '    long handled;',
    '    RedisScreen(StringRedisTemplate redis) { this.redis = redis; }', '    void handle(String key) { handled++; }   // 예시로 만든 메서드', ''].join('\n');
  for (const c of combos(l)) { const name = c.slow + '_' + (c.incr ? 1 : 0); if (seen.has(name)) continue; seen.add(name); java += '\n    void ' + name + '() {\n' + indent(l.code(c)) + '\n    }\n'; }
  fs.writeFileSync(path.join(jsrc, 'RedisScreen.java'), java + '}\n');
  fs.mkdirSync(jout, { recursive: true });
  sh(JDK + '/javac', ['-encoding', 'UTF-8', '-proc:none', '-cp', JCP, '-d', jout, path.join(jsrc, 'RedisScreen.java'), path.join(jsrc, 'RedisCmdProbe.java')], { stdio: 'inherit' });
  sh(JDK + '/java', ['-Dfile.encoding=UTF-8', '-cp', JCP + ';' + jout, 'RedisCmdProbe', String(PORT), file], { stdio: ['ignore', 'ignore', 'inherit'] });

  const lines = fs.readFileSync(file, 'utf8').split('\n');
  console.log(lines.filter(x => x[0] === '#').join('\n'));
  console.log('기록 ' + lines.filter(x => x[0] === '{').length + '줄 (조합 8개 × ' + REPS + '번)');
} finally {
  quiet('docker', ['rm', '-f', SRV, CLI]); quiet('docker', ['network', 'rm', NET]);
}
