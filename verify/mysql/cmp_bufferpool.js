// "버퍼 풀과 페이지" 실습의 모형 결과를 실제 MySQL 8.4 실행 결과(bufferpool_probe.out.txt)와 열네 조합 모두에서 대조한다.
// 사용: node verify/mysql/cmp_bufferpool.js          (저장된 실행 결과로 대조)
//       node verify/mysql/cmp_bufferpool.js --run    (전용 컨테이너 labv-bufferpool-db를 띄워 BufferPoolProbe를 다시 실행한 뒤 대조. 끝나면 컨테이너를 지운다. 10~20분)
// 실행은 verify/mysql/BufferPoolProbe.java가 한다. 방법은 그 파일의 머리말에 있다.
//  [가] 실제 페이지 단위: 밀려남이 없는 여섯 조합을 화면의 SQL 그대로 실행한 결과(조회 순서|수정 여부 => …).
//       조회마다 디스크에서 읽었는지(새 잎 페이지가 올라왔는지)와, 고친 뒤 데이터 파일 쓰기가 미뤄지는지를 견준다.
//  [나] 묶음 단위: 화면의 페이지 하나를 실제 페이지 K개의 묶음으로, 칸 하나를 페이지 K개 분량으로 키워 열네 조합을 모두 실행한 결과(scaled|조회 순서|칸 수|수정 여부 => …).
//       결과 표의 네 열을 실행에서 따로 만든다. 디스크에서 읽은 횟수 = M의 수, 디스크에 가지 않은 조회 = H의 수,
//       밀려난 페이지 = 조회 앞뒤로 버퍼 풀에서 사라진 묶음(순서대로).
//       고친 페이지를 데이터 파일에 쓴 때 = 그 묶음이 밀려났으면 "고친 페이지가 버퍼 풀에서 나가기 전에 파일 쓰기가 있었는가"(밀려나기 전에),
//       밀려나지 않았으면 "버퍼 풀에 남은 채로 나중에 쓰였는가"(커밋 뒤 나중에). 누가 썼는지(LRU 플러시, 백그라운드 플러시)는 실행마다 달라질 수 있어 적어만 둔다.
//  [다] innodb_old_blocks_time을 기본값으로 둔 실행(default|…)은 대조에 쓰지 않고, 모형과 얼마나 같은지만 적는다.
const fs = require('fs'), path = require('path'), cp = require('child_process');
const { load, combos } = require('../model_rows.js');
const lesson = load('bufferpool');
const ROOT = path.join(__dirname, '..', '..'), OUT = path.join(__dirname, 'bufferpool_probe.out.txt');
if (process.argv.includes('--run')) {
  const JDK = 'E:/dev/jdk-21.0.12.1+1/bin', JAR = 'E:/dev/java-interview-lab/verify/spring/libs/mysql-connector-j-9.7.0.jar', outDir = path.join(ROOT, 'verify/out/bufferpool');
  fs.mkdirSync(outDir, { recursive: true });
  cp.execFileSync(JDK + '/javac', ['-encoding', 'UTF-8', '-cp', JAR, '-d', outDir, path.join(__dirname, 'BufferPoolProbe.java')], { stdio: 'inherit' });
  try { cp.execFileSync(JDK + '/java', ['-Dfile.encoding=UTF-8', '-Dstdout.encoding=UTF-8', '-cp', JAR + ';' + outDir, 'BufferPoolProbe', OUT], { stdio: 'ignore' }); }
  finally { try { cp.execFileSync('docker', ['rm', '-f', '-v', 'labv-bufferpool-db'], { stdio: 'ignore' }); } catch (e) { } }
}
const all = fs.readFileSync(OUT, 'utf8').split(/\r?\n/).filter(Boolean);
all.filter(l => l.startsWith('#')).forEach(l => console.log(l));
const real = {};
for (const ln of all.filter(l => !l.startsWith('#') && l.includes(' => '))) { const i = ln.indexOf(' => '); real[ln.slice(0, i)] = ln.slice(i + 4).split('|'); }
const head = all[0], layout = (all.find(l => l.includes('잎 페이지마다 든 행 수')) || ': ').split(': ')[1].trim().split(' ');
const pageOk = /innodb_page_size=16384 /.test(head) && /페이지 수 x 페이지 크기=(\d+)/.exec(head)[1] === /innodb_buffer_pool_size=(\d+)/.exec(head)[1] && layout.length === 6 && layout.every(x => x.endsWith('=4,4,4,4'));
console.log('페이지 크기 16KB, 버퍼 풀 크기 = 페이지 수 x 페이지 크기, 잎 페이지마다 4행: ' + (pageOk ? '확인' : '다름'));
const count = (s, ch) => (s.match(new RegExp(ch, 'g')) || []).length;
const rowOfScaled = (r, c) => [count(r[0], 'M') + '번', count(r[0], 'H') + '번', r[1] === '-' ? '없음' : r[1].split(',').map(x => '페이지 ' + x).join(', '), r[2]];
const mech = [];
const seen = new Set(); let okS = 0, nS = 0, okE = 0, nE = 0, okD = 0, nD = 0; const bad = [], diffD = [];
for (const c of combos(lesson)) {
  const key = JSON.stringify(c); if (seen.has(key)) continue; seen.add(key);
  const sim = lesson.simulate(Object.assign({}, c));
  // [나] 묶음 단위
  nS++;
  const k = c.seq + '|' + c.size + '|' + c.upd, r = real['scaled|' + k];
  if (!r) bad.push('scaled|' + k + '  실제 실행 결과가 없음');
  else {
    const row = rowOfScaled(r, c), log = r.slice(3).join('|'), errs = [];
    if (JSON.stringify(sim.row) !== JSON.stringify(row) || sim.trace !== r[0]) errs.push('모형 ' + sim.row.join(' / ') + ' [' + sim.trace + ']\n   실제 ' + row.join(' / ') + ' [' + r[0] + ']');
    if (/일부만/.test(log)) errs.push('묶음이 일부만 밀려난 조회가 있음');
    if (!/시작할 때 버퍼 풀에 남은 big_\* 페이지\(가장 많은 묶음\)=\d{1,2}[, ]/.test(log)) errs.push('시작할 때 big_* 페이지가 버퍼 풀에 남아 있었음');
    if (c.upd && !/UPDATE\+COMMIT\(파일 읽기\+0,파일 쓰기\+0,더티 페이지=1\)/.test(log)) errs.push('UPDATE와 COMMIT 직후에 파일 읽기 0, 쓰기 0, 더티 페이지 1이 아님');
    if (c.upd && !/마지막에 읽은 A의 1번 행=\d+행,changed /.test(log)) errs.push('고친 뒤 A에서 읽은 값이 changed가 아님');
    if (c.upd && sim.row[3] === '밀려나기 전에') {
      // 고친 페이지가 버퍼 풀에서 나갔다면 그 전에 파일 쓰기가 있었어야 한다. 묶음의 다른 페이지가 다 나간 뒤에도 그 페이지만 버퍼 풀에 남아 있다가(더티 페이지는 그냥 내보낼 수 없다) 나중에 쓰인 경우도 있다.
      const gone = /\[고친 페이지가 버퍼 풀에서 나감: 그때까지 파일 쓰기 (\d+)번\]/.exec(log);
      if (gone && +gone[1] < 1) errs.push('고친 페이지가 쓰이지 않은 채 버퍼 풀에서 나감');
      mech.push(k + ': ' + ((/\[쓴 것: ([^\]]*)\]/.exec(log) || [])[1] || '?') + (gone ? ' → 쓰인 뒤 버퍼 풀에서 나감' : ' → 쓰일 때까지 버퍼 풀에 남음'));
    }
    if (errs.length) bad.push('scaled|' + k + '\n   ' + errs.join('\n   ')); else okS++;
  }
  // [다] 기본 설정
  const d = real['default|' + k];
  if (d) { nD++; const row = rowOfScaled(d, c); if (JSON.stringify(sim.row) === JSON.stringify(row)) okD++; else diffD.push(k + ': 모형 ' + sim.row.slice(0, 3).join(' / ') + ' → 기본 설정 ' + row.slice(0, 3).join(' / ') + ' [' + d[0] + ']'); }
  // [가] 실제 페이지 단위 (밀려남이 없는 조합)
  if (sim.row[2] === '없음') {
    nE++;
    const e = real[c.seq + '|' + c.upd];
    if (!e) { bad.push(key + '  [가]의 실행 결과가 없음'); continue; }
    const [pat, updRead, dirtyNow, writesNow, later] = e;
    const deferred = updRead === '0' && +dirtyNow >= 1 && writesNow === '0' && /파일 쓰기\+[1-9]/.test(later) && /더티 페이지=0/.test(later);
    const row = [count(pat, 'M') + '번', count(pat, 'H') + '번', '없음', c.upd ? (deferred ? '커밋 뒤 나중에 (백그라운드)' : '다름: ' + e.slice(1, 5).join('|')) : '고치지 않음'];
    const zero = /시작할 때 버퍼 풀 안 잎 페이지=0,/.test(e.slice(5).join('|'));
    if (JSON.stringify(sim.row) === JSON.stringify(row) && sim.trace === pat && zero) okE++; else bad.push(key + '\n   [가] 모형 ' + sim.row.join(' / ') + ' [' + sim.trace + ']\n   [가] 실제 ' + row.join(' / ') + ' [' + pat + ']' + (zero ? '' : ' (시작할 때 버퍼 풀이 비어 있지 않음)'));
  }
}
console.log('일치 ' + okS + ' / ' + nS + '  (묶음 단위로 키운 실행: 결과 표의 네 열과 조회마다의 M/H)');
console.log('일치 ' + okE + ' / ' + nE + '  (실제 페이지 단위, 화면의 SQL 그대로: 밀려남이 없는 조합)');
bad.forEach(b => console.log('다름: ' + b));
console.log('참고: 고친 묶음이 밀려난 조합에서 고친 페이지를 쓴 것 = ' + mech.join(' / '));
console.log('참고: innodb_old_blocks_time을 기본값(1000)으로 두면 모형과 같은 조합 ' + okD + ' / ' + nD + (diffD.length ? '\n   ' + diffD.join('\n   ') : ''));
if (!pageOk || bad.length || okS !== nS || okE !== nE) process.exitCode = 1;
