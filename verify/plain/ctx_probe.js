// "스레드 수와 컨텍스트 스위칭" 실습의 모든 조합(코어 3 x 스레드 수 9 x 작업의 성격 2 = 54가지)을 실제로 잰다.
// 실행: node verify/plain/ctx_probe.js [반복 횟수=3]     (먼저 javac --release 21 -d verify/out/ctx verify/plain/CtxSwitch.java)
// 출력: verify/plain/CtxSwitch.out.txt
// 리눅스 컨테이너(Docker, 공식 이미지 eclipse-temurin:21-jre)에서 CtxSwitch를 돌린다. 코어 수는 --cpuset-cpus로 정한다.
// 이 컴퓨터의 CPU는 물리 코어 하나에 논리 코어가 둘이므로(0-1, 2-3, ...), 서로 다른 물리 코어가 되도록 짝수 번호(2, 4, 6, 8)를 쓴다.
// 다른 프로그램이 함께 돌면 값이 흔들린다. 그래서 CtxSwitch는 조합마다 6초를 재서 끝난 작업이 가장 많았던 연속 3초의 값을 내고,
// 여기서는 그 일을 여러 번 되풀이해 조합마다 처리량이 가장 높았던(방해를 가장 덜 받은) 회차의 값을 적는다.
//   <코어>|<스레드>|<작업> => <초당 처리량>|<CPU 사용률 %>|<작업 하나의 평균 시간 ms>|<초당 자발적 컨텍스트 스위칭>|<초당 비자발적 컨텍스트 스위칭>
const cp = require('child_process'), fs = require('fs'), path = require('path');
const OUT = path.join(__dirname, '..', 'out', 'ctx').replace(/\\/g, '/'), IMAGE = 'eclipse-temurin:21-jre';
const CPUS = { 1: '6', 2: '4,6', 4: '2,4,6,8' }, THREADS = [1, 2, 4, 8, 10, 16, 20, 40, 80], SECONDS = 6, REPS = +process.argv[2] || 3;
const best = {}, all = {}; let head = '';
// 한 번 잴 때마다 원본 출력을 verify/out/ctx/raw_<회차>_<코어>.txt에 남겨, 중간에 끊겨도 잰 데까지는 다시 쓰게 한다(다시 재려면 이 파일들을 지운다)
const rawFile = (rep, core) => path.join(OUT, 'raw_' + rep + '_' + core + '.txt');
function measure(rep, core) {
  if (fs.existsSync(rawFile(rep, core))) return fs.readFileSync(rawFile(rep, core), 'utf8');
  const out = run(core); fs.writeFileSync(rawFile(rep, core), out); return out;
}
function run(core) {
  return cp.execFileSync('docker', ['run', '--rm', '--name', 'labv-ctx-probe', '--cpuset-cpus=' + CPUS[core], '-v', OUT + ':/app:ro', IMAGE, 'java', '-cp', '/app', 'CtxSwitch', String(SECONDS), THREADS.join(',')], { encoding: 'utf8', env: Object.assign({}, process.env, { MSYS_NO_PATHCONV: '1' }) });
}
for (let rep = 1; rep <= REPS; rep++) for (const core of [1, 2, 4]) {
  const out = measure(rep, core);
  for (const ln of out.split(/\r?\n/)) {
    if (ln.startsWith('#')) { if (core === 4) head = ln; continue; }
    const [k, v] = ln.split(' => '); if (!v) continue;
    (all[k] = all[k] || []).push(v);
    if (!best[k] || +v.split('|')[0] > +best[k].split('|')[0]) best[k] = v;
  }
  process.stderr.write('.');
}
const info = cp.execFileSync('docker', ['run', '--rm', IMAGE, 'sh', '-c', 'grep -m1 "model name" /proc/cpuinfo | cut -d: -f2; uname -r'], { encoding: 'utf8' }).trim().split(/\r?\n/).map(s => s.trim()).join(', ');
const lines = ['# ' + head.replace(/^# cores=\d+ /, '') + ', 이미지 ' + IMAGE + ', CPU ' + info + ', 조합마다 ' + SECONDS + '초를 재서 끝난 작업이 가장 많았던 연속 3초의 값, 이를 ' + REPS + '번 되풀이해 처리량이 가장 높은 회차'];
for (const core of [1, 2, 4]) for (const kind of ['cpu', 'io']) for (const th of THREADS) { const k = core + '|' + th + '|' + kind; lines.push(k + ' => ' + best[k]); }
for (const k of Object.keys(all)) lines.push('rep|' + k + ' => ' + all[k].map(v => v.split('|')[0]).join(', '));
fs.writeFileSync(path.join(__dirname, 'CtxSwitch.out.txt'), lines.join('\n') + '\n');
console.log('\n' + lines.slice(0, 55).join('\n'));
