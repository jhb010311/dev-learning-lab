// "복제 지연과 CAP" 실습의 모형 결과를 실제 실행 결과(replica_probe.out.txt)와 모든 조합에서 대조한다.
// 사용: node verify/mysql/cmp_replica.js          (저장된 실행 결과로 대조)
//       node verify/mysql/cmp_replica.js --run    (컨테이너 넷과 Docker 네트워크 둘을 만들어 ReplicaProbe를 다시 실행한 뒤 대조. 끝나면 모두 지운다. 4~6분)
// 실행은 verify/mysql/ReplicaProbe.java가 한다(MySQL 8.4 두 대의 비동기 복제 + 스프링 부트의 서비스 코드, 네트워크 단절은 MySQL과 Redis 8). 방법은 그 파일의 머리말에 있다.
// 대조하는 것
//  1. 화면의 서비스 코드(changeNickname, getMember)가 Probe가 실행한 코드와 같은가(주석만 다름).
//  2. 결과 표 세 열. 조회 결과 = 화면의 getMember가 돌려준 닉네임(단절에서 응답을 거부하면 오류), 최신 값인가 = 그 순간 원본에 있던 값과 같은가, 응답했나.
//     설정 조합은 72개지만 화면에서 숨는 설정만 다른 조합은 같은 실행이므로, 실행은 20가지(복제 지연 18 + 단절 2)다. 72개 모두를 그 실행에 견준다.
//  3. 단계가 보이는 값: 저장 직후 원본은 새 값이고 복제본은 옛 값, 쓰기는 원본으로 가고 조회는 설정한 쪽으로 감,
//     복제본에 새 값이 보인 시각이 설정한 복제 시간 직후인가, 조회와 반영의 앞뒤가 모형과 같은가, 끝에는 둘 다 새 값인가,
//     단절 뒤 원본에는 저장되고 복제본은 옛 값인가, 네트워크를 되돌리면 복제본이 따라오는가.
const fs = require('fs'), path = require('path'), cp = require('child_process');
const { load, combos } = require('../model_rows.js');
const lesson = load('replica');
const ROOT = path.join(__dirname, '..', '..'), OUT = path.join(__dirname, 'replica_probe.out.txt'), SRC = path.join(__dirname, 'ReplicaProbe.java');
if (process.argv.includes('--run')) {
  const JDK = 'E:/dev/jdk-21.0.12.1+1/bin', LIBS = 'E:/dev/java-interview-lab/verify/spring/libs/*', outDir = path.join(ROOT, 'verify/out/replica');
  fs.mkdirSync(outDir, { recursive: true });
  cp.execFileSync(JDK + '/javac', ['-encoding', 'UTF-8', '-parameters', '-proc:none', '-cp', LIBS, '-d', outDir, SRC], { stdio: 'inherit' });
  try { cp.execFileSync(JDK + '/java', ['-Dfile.encoding=UTF-8', '-Dstdout.encoding=UTF-8', '-cp', LIBS + ';' + outDir, 'replicalab.ReplicaProbe', OUT], { stdio: 'ignore' }); }
  finally {
    for (const a of [['rm', '-f', '-v', 'labv-replica-p', 'labv-replica-r', 'labv-replica-redis-p', 'labv-replica-redis-r'], ['network', 'rm', 'labv-replica-rnet'], ['network', 'rm', 'labv-replica-cnet']]) try { cp.execFileSync('docker', a, { stdio: 'ignore' }); } catch (e) { }
  }
}
let fail = 0; const bad = m => { fail++; console.log('다름: ' + m); };

// 1. 화면의 코드와 Probe의 코드
const strip = t => t.split(/\r?\n/).map(l => l.replace(/\s*\/\/.*$/, '').trim()).filter(Boolean);
const probeLines = strip(fs.readFileSync(SRC, 'utf8'));
let codeOk = 0; const codes = new Set();
for (const c of combos(lesson)) if (c.part === 'lag') codes.add(lesson.code(Object.assign({}, c)));
for (const text of codes) {
  const want = strip(text); let at = -1, ok = want.length > 0;
  for (const w of want) { at = probeLines.indexOf(w, at + 1); if (at < 0) { ok = false; bad('화면의 코드 줄이 Probe에 없음: ' + w); break; } }
  if (ok) codeOk++;
}
console.log('화면의 서비스 코드가 Probe가 실행한 코드와 같음(주석 제외): ' + codeOk + ' / ' + codes.size);

// 실행 결과
const all = fs.readFileSync(OUT, 'utf8').split(/\r?\n/).filter(Boolean);
all.filter(l => l.startsWith('#')).forEach(l => console.log(l));
const real = {};
for (const ln of all.filter(l => !l.startsWith('#') && l.includes(' => '))) { const i = ln.indexOf(' => '); real[ln.slice(0, i)] = Object.fromEntries(ln.slice(i + 4).split('|').map(x => { const j = x.indexOf('='); return j < 0 ? [x, ''] : [x.slice(0, j), x.slice(j + 1)]; })); }
if (real['extra natural']) console.log('참고: ' + all.find(l => l.startsWith('extra natural')).split(' => ')[1]);
const OLD = '철수', NEW = '민수';
function rowOf(r) {
  const refused = /^MASTERDOWN /.test(r.got) || (r.error && r.error !== '0');
  return refused ? ['오류', '(응답 없음)', '아니오'] : ['"' + r.got + '"', r.got === r.primaryAtRead ? '예' : '아니오', '예'];
}
let ok = 0, n = 0; const runs = new Set();
for (const c of combos(lesson)) {
  n++;
  const sim = lesson.simulate(Object.assign({}, c)), errs = [];
  const keys = c.part === 'lag' ? ['lag|' + c.lag + '|' + c.when + '|' + c.from] : c.choice === 'ap' ? ['cut|ap|mysql', 'cut|ap|redis'] : ['cut|cp|redis'];
  for (const key of keys) {
    const r = real[key]; runs.add(key);
    if (!r) { errs.push(key + '  실제 실행 결과가 없음'); continue; }
    const want = rowOf(r);
    if (JSON.stringify(sim.row) !== JSON.stringify(want)) errs.push(key + '  결과 표  모형 ' + sim.row.join(' | ') + '  실제 ' + want.join(' | '));
    if (c.part === 'lag') {
      const lag = +c.lag, when = +c.when, seen = +r.replicaShowedNewAt, readAt = +r.readAt;
      if (r.before !== OLD + '/' + OLD) errs.push(key + '  처음 값 ' + r.before);
      if (r.afterWrite !== NEW + '/' + OLD) errs.push(key + '  저장 직후(원본/복제본) ' + r.afterWrite);
      if (r.writeRoute !== 'primary') errs.push(key + '  쓰기가 간 곳 ' + r.writeRoute);
      if (r.readRoute !== (c.from === 'replica' ? 'replica(readOnly)' : 'primary(readOnly)')) errs.push(key + '  조회가 간 곳 ' + r.readRoute);
      if (!(seen >= lag && seen <= lag + 0.3)) errs.push(key + '  복제본에 새 값이 보인 시각 ' + seen + '초 (설정 ' + lag + '초)');
      if (!(readAt >= when && readAt <= when + 0.1)) errs.push(key + '  조회한 시각 ' + readAt + '초 (설정 ' + when + '초)');
      if ((seen < readAt) !== (lag < when)) errs.push(key + '  조회와 반영의 앞뒤가 모형과 다름');
      if (lag >= 1 && r.applierLockWaits !== '1') errs.push(key + '  적용 스레드가 락을 기다리는 수 ' + r.applierLockWaits);
      if (r.end !== NEW + '/' + NEW) errs.push(key + '  끝난 뒤(원본/복제본) ' + r.end);
      // 모형의 단계 순서: 조회 단계와 "복제본 반영" 단계의 앞뒤
      const iRead = sim.events.findIndex(e => e.snap.read !== '-'), iRep = sim.events.findIndex(e => e.snap.r.indexOf(NEW) >= 0);
      if ((iRep <= iRead && iRep >= 0) !== (seen < readAt)) errs.push(key + '  모형의 단계 순서(반영 ' + iRep + ', 조회 ' + iRead + ')가 실행과 다름');
    } else {
      if (r.primaryAtRead !== NEW) errs.push(key + '  단절 뒤 원본의 값 ' + r.primaryAtRead);
      if (!/^(down|CONNECTING|OFF)$/.test(r.linkAfterCut)) errs.push(key + '  단절 뒤 복제 연결 상태 ' + r.linkAfterCut);
      if (r.afterReconnect !== NEW + '/' + NEW) errs.push(key + '  네트워크를 되돌린 뒤(원본/복제본) ' + r.afterReconnect);
      if (!/^(up|ON)$/.test(r.linkEnd)) errs.push(key + '  되돌린 뒤 복제 연결 상태 ' + r.linkEnd);
      if (key === 'cut|ap|mysql' && r.primaryReachableFromReplica !== 'unreachable') errs.push(key + '  복제본에서 원본으로 여전히 연결됨');
      if (key === 'cut|cp|redis' && r['replica-serve-stale-data'] !== 'no') errs.push(key + '  설정이 no가 아님');
      if (key === 'cut|ap|redis' && r['replica-serve-stale-data'] !== 'yes') errs.push(key + '  설정이 yes가 아님');
    }
  }
  if (errs.length) errs.forEach(bad); else ok++;
}
console.log('일치 ' + ok + ' / ' + n + '  (설정 조합 ' + n + '개. 화면에서 숨는 설정만 다른 조합은 같은 실행이라 서로 다른 실행은 ' + new Set([...runs].map(k => k.replace(/\|(mysql|redis)$/, ''))).size + '가지)');
const cp2 = real['cut|cp|redis'] || {}, ap2 = real['cut|ap|redis'] || {}, apm = real['cut|ap|mysql'] || {};
console.log('단절: MySQL 복제본은 끊긴 뒤에도 "' + apm.got + '"로 응답(연결 상태 ' + apm.linkAfterCut + '), Redis 복제본은 replica-serve-stale-data yes면 "' + ap2.got + '", no면 ' + String(cp2.got).slice(0, 60) + ' …');
if (fail || ok !== n || codeOk !== codes.size) process.exitCode = 1;
