// "요청 수 제한" 실습(ratelimit)의 아홉 가지 조합을 실제 소프트웨어로 실행한다. 사용: node verify/spring/ratelimit_run.js → verify/spring/ratelimit_probe.out.txt
// 실제로 도는 것
//   Redis 8(컨테이너 labv-ratelimit-redis), Jedis 8.1.0(고정 윈도·슬라이딩 윈도), Bucket4j 8.23.0(토큰 버킷)
//   자바 프로그램(RateLimitProbe)은 Redis와 같은 Docker 네트워크(labv-ratelimit-net, 172.30.102.0/24)의 eclipse-temurin:21-jre 컨테이너 안에서 돈다.
//   (이 컴퓨터에서 127.0.0.1로 포트를 전달해 쓰면 왕복이 길고 들쭉날쭉해, 요청이 정한 밀리초보다 수십 밀리초씩 늦게 처리되었다.)
//   화면의 코드(실습 파일의 codeBody)를 그대로 메서드 본문에 넣어 RateLimitScreen.java를 만든다. 붙이는 것은 import, 클래스·메서드 선언, 통과했을 때의 return뿐이다.
//   토큰 버킷은 화면의 코드가 "버킷을 만드는 문장"과 "요청마다 실행하는 if 문"으로 되어 있어, 앞의 것은 버킷을 만드는 메서드에, 뒤의 것은 요청을 처리하는 메서드에 넣는다.
// 세 가지로 실행한다(RateLimitProbe.java 참고)
//   logical : 요청을 실제로 그 시각에 보내되, 코드의 now와 Bucket4j의 시계에는 "시각표의 시각"을 넣는다(Bucket4j는 .withCustomTimePrecision 한 줄을 끼워 넣음).
//             모형에는 두 시각이 정확히 1초 차이 나거나 토큰이 정확히 1개가 되는 순간이 있어, 실제 시계로는 그 순간의 결과가 실행마다 갈리기 때문이다.
//   real    : 화면의 코드 그대로, now = System.currentTimeMillis(), Bucket4j는 기본 시계(밀리초). ROUNDS번 실행해 요청마다 결과와 늦은 정도를 적는다.
//   par     : logical과 같되, 같은 시각의 요청("한순간에 12건")을 스레드 12개가 각자의 연결로 동시에 처리한다. 시각마다 통과한 수를 적는다.
//   concurrent : 빈 상태에서 12건을 스레드 12개(연결 12개)로 동시에 처리했을 때 통과한 수(20번 반복). 화면의 코드와, 비교용으로 명령 세 개를 따로 보내는 슬라이딩 윈도.
const fs = require('fs'), path = require('path'), cp = require('child_process'), crypto = require('crypto');
const { load, combos } = require('../model_rows.js');
const JDK = 'E:/dev/jdk-21.0.12.1+1/bin', L = 'E:/dev/java-interview-lab/verify/spring';
const CP = L + '/libs-ratelimit/*;' + L + '/libs/slf4j-api-2.0.18.jar';
const root = path.join(__dirname, '..', '..'), outDir = path.join(root, 'verify', 'out', 'ratelimit'), NAME = 'labv-ratelimit-redis', JVM = 'labv-ratelimit-jvm', NET = 'labv-ratelimit-net', ROUNDS = 10;
const sh = (cmd, args, o) => cp.execFileSync(cmd, args, Object.assign({ encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }, o || {}));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const quiet = (cmd, args) => { try { sh(cmd, args); } catch (e) { /* 없으면 그만 */ } };
const ping = () => { try { return /PONG/.test(sh('docker', ['exec', NAME, 'redis-cli', 'PING'])); } catch (e) { return false; } };

const l = load('ratelimit');
const body = a => l.codeBody({ algo: a });
const sha = crypto.createHash('sha256').update(['fixed', 'sliding', 'bucket'].map(body).join('\n---\n')).digest('hex');   // cmp_ratelimit.js가 결과 파일과 화면 코드를 맞춰 본다
const indent = (t, n) => t.split('\n').map(x => (x ? ' '.repeat(n) + x : x)).join('\n');
const bucket = body('bucket').split('\n\n');
if (bucket.length !== 2 || !/^\/\/[^\n]*\nBucket bucket = Bucket\.builder\(\)[\s\S]*\.build\(\);$/.test(bucket[0]) || !/^if \(!bucket\.tryConsume\(1\)\) return tooManyRequests\(\);/.test(bucket[1])) throw new Error('토큰 버킷 화면 코드의 모양이 달라졌다');
const src = ['import java.time.Duration;', 'import java.util.List;', 'import io.github.bucket4j.Bucket;', 'import io.github.bucket4j.TimeMeter;', 'import redis.clients.jedis.Jedis;', '',
  '// ratelimit_run.js가 실습 파일(src/lessons/40_ratelimit.js)의 codeBody()에서 만든 파일이다. 손으로 고치지 않는다.',
  'class RateLimitScreen {', '    static String tooManyRequests() { return "429"; }   // 예시로 만든 메서드', '',
  '    static String fixed(Jedis redis, String userId, long now) {', indent(body('fixed'), 8), '        return "200";', '    }', '',
  '    static String sliding(Jedis redis, String userId, long now, String requestId) {', indent(body('sliding'), 8), '        return "200";', '    }', '',
  '    static Bucket newBucket() {', indent(bucket[0], 8), '        return bucket;', '    }', '',
  '    // 위와 같은 문장에 시계를 바꾸는 한 줄(.withCustomTimePrecision)만 끼워 넣은 것. logical 실행에서만 쓴다',
  '    static Bucket newBucket(TimeMeter clock) {', indent(bucket[0].replace(/\n    \.build\(\);$/, '\n    .withCustomTimePrecision(clock)\n    .build();'), 8), '        return bucket;', '    }', '',
  '    static String bucket(Bucket bucket) {', indent(bucket[1], 8), '        return "200";', '    }', '}', ''].join('\n');
if (!src.includes('.withCustomTimePrecision(clock)')) throw new Error('시계를 끼워 넣지 못했다');
const gen = path.join(__dirname, 'src', 'RateLimitScreen.java');
fs.writeFileSync(gen, src);
fs.mkdirSync(outDir, { recursive: true });
sh(JDK + '/javac', ['-encoding', 'UTF-8', '-parameters', '-proc:none', '-cp', CP, '-d', outDir, gen, path.join(__dirname, 'src', 'RateLimitProbe.java')], { stdio: 'inherit' });

(async () => {
  quiet('docker', ['rm', '-f', NAME, JVM]); quiet('docker', ['network', 'rm', NET]);
  try {
    sh('docker', ['network', 'create', '--subnet', '172.30.102.0/24', NET]);
    sh('docker', ['run', '-d', '--name', NAME, '--network', NET, 'redis:8-alpine']);
    for (let i = 0; i < 50 && !ping(); i++) await sleep(200);
    // 요청 시각표: 모형의 times()를 그대로 밀리초로 넘긴다
    const plan = path.join(outDir, 'plan.txt');
    fs.writeFileSync(plan, ['even', 'edge', 'burst'].map(p => p + ' ' + l.times(p).map(t => Math.round(t * 1000)).join(',')).join('\n') + '\n');
    const out = path.join(__dirname, 'ratelimit_probe.out.txt');
    sh('docker', ['run', '--rm', '--name', JVM, '--network', NET, '-v', L + '/libs-ratelimit:/libsr:ro', '-v', L + '/libs/slf4j-api-2.0.18.jar:/slf4j.jar:ro', '-v', outDir + ':/work',
      'eclipse-temurin:21-jre', 'java', '-Dfile.encoding=UTF-8', '-Dstdout.encoding=UTF-8', '-cp', '/libsr/*:/slf4j.jar:/work', 'RateLimitProbe', NAME, '6379', '/work/plan.txt', '/work/probe.out.txt', sha, String(ROUNDS)], { stdio: 'inherit' });
    fs.copyFileSync(path.join(outDir, 'probe.out.txt'), out);
    console.log(fs.readFileSync(out, 'utf8').split('\n').filter(x => x[0] === '#').join('\n'));
    console.log('조합 ' + combos(l).length + '개 실행');
  } finally {
    quiet('docker', ['rm', '-f', NAME, JVM]); quiet('docker', ['network', 'rm', NET]);
  }
})().catch(e => { console.error(e); process.exit(1); });
