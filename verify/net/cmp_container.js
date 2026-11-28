// "컨테이너와 가상 머신" 실습을 실제 실행 결과와 대조한다. 사용: node verify/net/cmp_container.js   (실행 결과를 새로 만들려면 먼저 node verify/net/container_run.js)
//  container_probe.out.txt: 화면의 Dockerfile과 docker run 명령 그대로 Docker Desktop 29.8.1에서 컨테이너를 1·3·6개 띄운 기록.
//  컨테이너 조합(아홉 가지)마다 결과 표의 네 칸을 실제 기록에서 다시 만들어 모형과 비교한다.
//   올라간 운영체제(커널): 모든 컨테이너가 본 커널 버전이 하나이고 Docker VM의 커널과 같으면 1개
//   메모리 사용: 운영체제 약 1024MB(예시, 재지 않음) + 정상 실행 중인 컨테이너 수 × 400MB. 컨테이너마다 docker stats의 사용량이 400MB ± 10% 안이어야 한다
//   인스턴스 하나가 뜨는 데 걸리는 일: 컨테이너 안에서 본 자기 PID가 1이고 보이는 프로세스가 자기 하나뿐이면(부팅하는 init이 없다) "프로세스 시작"
//   결과: 모두 OOMKilled(종료 코드 137, 로그에 OutOfMemoryError 없음)이면 "강제 종료 (OOMKilled)", 모두 실행 중이면 "정상 실행"
//  단계: 강제 종료된 컨테이너 수와 실행 중인 컨테이너 수가 모형의 마지막 단계와 같은지.
//  가상 머신 조합(아홉 가지)은 실행하지 못했으므로 세지 않고, 그 사실을 출력한다.
//  그 밖에: 실행한 Dockerfile·docker run 옵션이 지금 화면의 코드와 같은지(영어판은 주석만 다른지), 참고 실행(줄 끝 주석, -Xmx 없음, 스왑)의 결과가 실습의 글과 맞는지.
const fs = require('fs'), path = require('path'), vm = require('vm');
const { load, combos } = require('../model_rows.js');
const l = load('container');
let fail = 0; const bad = m => { fail++; console.log('다름: ' + m); };
const lines = fs.readFileSync(path.join(__dirname, 'container_probe.out.txt'), 'utf8').split(/\r?\n/).filter(Boolean);
lines.filter(x => x[0] === '#' && !/^# (dockerfile|extra)/.test(x)).forEach(x => console.log(x));
const vmKernel = (/Docker VM의 커널 (\S+)/.exec(lines[0]) || [])[1];
const real = {}; lines.filter(x => x[0] === '{').forEach(x => { const o = JSON.parse(x); real[JSON.stringify(o.c)] = o; });
const all = combos(l);
let ok = 0, n = 0, skipped = 0, mems = [];
for (const c of all) {
  const o = real[JSON.stringify(c)], sim = l.simulate(Object.assign({}, c));
  if (c.kind === 'vm') { if (!o || !o.skipped) bad('가상 머신 조합의 기록이 이상함 ' + JSON.stringify(c)); skipped++; continue; }
  n++;
  if (!o || !o.inst) { bad('실행 기록 없음 ' + JSON.stringify(c)); continue; }
  const errs = [], I = o.inst;
  if (I.length !== c.n) errs.push('띄운 컨테이너 수 ' + I.length);
  const kernels = new Set(I.map(x => x.kernel));
  if (kernels.size !== 1 || ![...kernels][0] || [...kernels][0] !== vmKernel) errs.push('커널 ' + [...kernels].join(','));
  const killed = I.filter(x => x.status === 'exited' && x.exit === 137 && x.oom && !x.oome && !x.readyLog), running = I.filter(x => x.status === 'running' && x.readyLog && !x.oom);
  if (killed.length + running.length !== I.length) errs.push('정상도 OOMKilled도 아닌 컨테이너 ' + JSON.stringify(I.filter(x => !killed.includes(x) && !running.includes(x))));
  running.forEach(x => { const mb = x.memMiB * 1.048576; mems.push(mb); if (Math.abs(mb - 400) > 40) errs.push(x.name + ' 메모리 ' + x.memMiB + 'MiB'); });
  const proc = I.every(x => x.pid === 1 && x.procs === 1);
  const row = [kernels.size + '개', '약 ' + (1024 + 400 * running.length) + 'MB', proc ? '프로세스 시작' : '프로세스가 PID 1이 아님', killed.length === I.length ? '강제 종료 (OOMKilled)' : running.length === I.length ? '정상 실행' : '섞임'];
  if (JSON.stringify(row) !== JSON.stringify(sim.row)) errs.push('결과 표 모형 ' + sim.row.join(' | ') + ' / 실제 ' + row.join(' | '));
  const last = sim.events[sim.events.length - 1].snap.inst, simKilled = last.filter(x => x[2] === 'r').length, simRun = last.filter(x => x[2] === 'd').length;
  if (simKilled !== killed.length || simRun !== running.length) errs.push('단계: 모형 강제 종료 ' + simKilled + '·실행 ' + simRun + ' / 실제 ' + killed.length + '·' + running.length);
  if (errs.length) bad(JSON.stringify(c) + '\n  ' + errs.join('\n  ')); else ok++;
}
console.log('일치 ' + ok + ' / ' + n + '  (컨테이너 조합의 결과 표 네 칸과 단계. 컨테이너마다 쓴 메모리 ' + Math.round(Math.min(...mems)) + '~' + Math.round(Math.max(...mems)) + 'MB)');
console.log('실행하지 못한 조합 ' + skipped + '개: 가상 머신 (' + ((lines.find(x => /^# vm/.test(x)) || '').replace(/^# vm /, '')) + ')');

// 실행한 Dockerfile과 docker run 옵션이 지금 화면의 코드와 같은가
const scr = c => { const code = l.code(c); return { df: (/^# Dockerfile\n([\s\S]*?)\n\n/.exec(code) || [])[1] + '\n', run: (/\n\$ docker run (.*)$/.exec(code) || [])[1] }; };
const df = JSON.parse((lines.find(x => /^# dockerfile /.test(x)) || '# dockerfile ""').slice('# dockerfile '.length));
let codeOk = 0, codeN = 0;
for (const c of all.filter(c => c.kind === 'container')) {
  codeN++; const s = scr(c), o = real[JSON.stringify(c)];
  if (s.df !== df) bad('Dockerfile이 실행한 것과 다름 ' + JSON.stringify(c));
  else if (!o || o.run !== 'docker run ' + s.run.replace(/ my-app:1\.0$/, ' labv-container-app:1.0')) bad('docker run 명령이 실행한 것과 다름 ' + JSON.stringify(c) + ' ' + (o && o.run));
  else codeOk++;
}
// 영어판: Dockerfile의 명령 줄(주석 제외)과 docker run 줄이 한국어판과 같아야 한다
const EL = []; const ctx = vm.createContext({ Lab: { register: o => EL.push(o) } });
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'en', 'lessons', '29_container.js'), 'utf8'), ctx);
const strip = t => t.split('\n').filter(x => x && x[0] !== '#').join('\n');
for (const c of all.filter(c => c.kind === 'container')) {
  const k = l.code(c), e = EL[0].code(c), kd = (/^# Dockerfile\n([\s\S]*?)\n\n/.exec(k) || [])[1], ed = (/^# Dockerfile\n([\s\S]*?)\n\n/.exec(e) || [])[1];
  if (!ed || strip(kd) !== strip(ed) || (/\n(\$ docker run .*)$/.exec(k) || [])[1] !== (/\n(\$ docker run .*)$/.exec(e) || [])[1]) { bad('영어판 화면 코드가 한국어판과 명령이 다름 ' + JSON.stringify(c)); codeOk--; }
}
console.log('화면 코드 ' + codeOk + ' / ' + codeN + '  (실행한 Dockerfile·docker run 옵션과 지금 화면이 같고, 영어판은 주석만 다름)');

// 참고 실행이 실습의 글과 맞는가
const ex = lines.filter(x => /^# extra/.test(x)); ex.forEach(x => console.log(x));
const want = [
  [/줄 끝 주석이 있는 Dockerfile: 빌드 실패 dockerfile parse error/, '줄 끝 # 주석은 Dockerfile에서 주석이 아니다(그래서 화면의 주석을 줄 맨 앞으로 옮겼다)'],
  [/-Xmx 없이 --memory=256m --memory-swap=256m: 최대 힙 121MB \| READY false \| 상태 exited 종료 코드 1 OOMKilled false \| 로그의 OutOfMemoryError true/, '-Xmx 없이 256MB: 최대 힙 121MB, OutOfMemoryError로 끝남(OOMKilled 아님)'],
  [/-Xmx 없이 --memory=1024m --memory-swap=1024m: 최대 힙 247MB \| READY false \| 상태 exited 종료 코드 1 OOMKilled false \| 로그의 OutOfMemoryError true/, '-Xmx 없이 1GB: 최대 힙 247MB, OutOfMemoryError로 끝남'],
  [/--memory=256m만 \(스왑 제한 없음\): READY true \| 상태 running 종료 코드 0 OOMKilled false \| 스왑 사용 [1-9]\d*MiB, 스왑 한도 256MiB/, '--memory만 주면 같은 크기의 스왑이 더 허용되어 종료되지 않는다'],
];
let exOk = 0; want.forEach(([re, what]) => { if (ex.some(x => re.test(x))) exOk++; else bad('참고 실행: ' + what); });
const sumKill = l.simulate({ kind: 'container', n: 1, limit: '256' }).summary.join(' ');
[/121MB/, /OutOfMemoryError/, /--memory-swap/, /137/].forEach(re => { if (!re.test(sumKill)) bad('256MB 조합의 요약에 참고 실행의 결과가 없음: ' + re); });
console.log('참고 실행 ' + exOk + ' / ' + want.length);
console.log(fail ? '다른 곳 ' + fail + '개' : '모두 같음 (실행하지 못한 가상 머신 조합 ' + skipped + '개는 빼고)');
