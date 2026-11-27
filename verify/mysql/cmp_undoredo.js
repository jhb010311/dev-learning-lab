// "Undo와 Redo 로그" 실습의 모형 결과를 실제 MySQL 8.4 실행 결과(undoredo_probe.out.txt)와 네 조합 모두에서 대조한다.
// 사용: node verify/mysql/cmp_undoredo.js          (저장된 실행 결과로 대조)
//       node verify/mysql/cmp_undoredo.js --run    (전용 컨테이너 labv-undoredo-db를 띄워 UndoRedoProbe를 다시 실행한 뒤 대조. 끝나면 컨테이너를 지운다. 3~5분)
// 결과 표의 네 열을 실행 결과에서 따로 만든다.
//   최종 잔액 = 끝난 뒤(장애 조합은 재시작한 뒤) SELECT로 읽은 값.
//   되돌리는 데 쓴 것 = ROLLBACK 조합은 "되돌리기 전에 Undo 기록 1개가 있었고(undo log entries 1), 되돌린 뒤 0개, 롤백 횟수 +1, 값이 1000",
//                      장애 조합은 재시작한 서버의 오류 로그에 "Rolling back trx with id X, 1 rows to undo"가 있는가.
//   다시 적용하는 데 쓴 것 = 장애 조합에서 죽은 직후의 데이터 파일(account.ibd)을 직접 읽은 값과, 오류 로그의 "Applying a batch of N redo log records"(N > 0).
//                          커밋 직후 장애는 데이터 파일이 1000인데 재시작 뒤 500이면 Redo 로그로 복구한 것이다.
//   보장된 성질 = 커밋 응답을 받았고 값이 남았으면 지속성, 커밋하지 않았고 값이 되돌아갔으면 원자성.
// 단계가 보이는 값(다른 세션이 읽는 이전 값, 커밋 시점에 데이터 파일을 쓰지 않음, Redo 로그의 fsync, 나중에 쓰이는 데이터 파일)도 함께 본다.
const fs = require('fs'), path = require('path'), cp = require('child_process');
const { load, combos } = require('../model_rows.js');
const lesson = load('undoredo');
const ROOT = path.join(__dirname, '..', '..'), OUT = path.join(__dirname, 'undoredo_probe.out.txt');
if (process.argv.includes('--run')) {
  const JDK = 'E:/dev/jdk-21.0.12.1+1/bin', JAR = 'E:/dev/java-interview-lab/verify/spring/libs/mysql-connector-j-9.7.0.jar', outDir = path.join(ROOT, 'verify/out/undoredo');
  fs.mkdirSync(outDir, { recursive: true });
  cp.execFileSync(JDK + '/javac', ['-encoding', 'UTF-8', '-cp', JAR, '-d', outDir, path.join(__dirname, 'UndoRedoProbe.java')], { stdio: 'inherit' });
  try { cp.execFileSync(JDK + '/java', ['-Dfile.encoding=UTF-8', '-Dstdout.encoding=UTF-8', '-cp', JAR + ';' + outDir, 'UndoRedoProbe', OUT, path.join(outDir, 'tmp')], { stdio: 'ignore' }); }
  finally { try { cp.execFileSync('docker', ['rm', '-f', '-v', 'labv-undoredo-db'], { stdio: 'ignore' }); } catch (e) { } }
}
const all = fs.readFileSync(OUT, 'utf8').split(/\r?\n/).filter(Boolean);
all.filter(l => l.startsWith('#')).forEach(l => console.log(l.length > 330 ? l.slice(0, 330) + ' …' : l));
const real = {};
for (const ln of all.filter(l => !l.startsWith('#') && l.includes(' => '))) { const i = ln.indexOf(' => '); real[ln.slice(0, i)] = Object.fromEntries(ln.slice(i + 4).split('|').map(x => { const j = x.indexOf('='); return j < 0 ? [x, ''] : [x.slice(0, j), x.slice(j + 1)]; })); }
let ok = 0, n = 0;
for (const c of combos(lesson)) {
  n++;
  const r = real[c.what], sim = lesson.simulate(Object.assign({}, c)), bad = [];
  if (!r) { console.log('다름: ' + c.what + '  실제 실행 결과가 없음'); continue; }
  const committed = r.committed === 'true', crash = r.crashRecovery === 'true';
  // 되돌리는 데 쓴 것
  const sqlRollback = c.what === 'rollback' && r.undoEntries === '1' && r.undoEntriesAfter === '0' && r['trx_rollbacks+1'] !== undefined && r.fin === '1000';
  const recRollback = crash && +r.rolledBackTrx >= 1 && +r.rowsUndone >= 1 && r.rollbackCompleted === 'true';
  const usedU = sqlRollback || recRollback ? 'Undo 로그' : '쓰지 않음';
  // 다시 적용하는 데 쓴 것
  const redo = crash && +r.redoRecordsApplied > 0;
  const usedR = !crash ? (committed ? '쓰지 않음 (장애가 없었음)' : '쓰지 않음') : !redo ? '쓰지 않음' : recRollback && r.redoBeforeUndo === 'true' ? 'Redo 로그 (복구 시작 단계)' : 'Redo 로그';
  const prop = committed && r.fin === '500' ? '지속성' : !committed && r.fin === '1000' ? '원자성' : '?';
  const want = [r.fin, usedU, usedR, prop];
  if (JSON.stringify(sim.row) !== JSON.stringify(want)) bad.push('결과 표  모형 ' + sim.row.join(' | ') + '  실제 ' + want.join(' | '));
  // 단계가 보이는 값
  const need = (cond, msg) => { if (!cond) bad.push(msg); };
  need(r.file0 === '1000' && r.mem0 === '1000', '처음 값  데이터 파일 ' + r.file0 + ', 조회 ' + r.mem0);
  need(r.undoEntries === '1', 'UPDATE 뒤의 Undo 기록 수 ' + r.undoEntries);
  need(r.ownRead === '500' && r.otherRead === '1000', 'UPDATE 뒤 자기 세션 ' + r.ownRead + ', 다른 세션 ' + r.otherRead + ' (모형: 메모리 500, 다른 트랜잭션은 이전 값 1000)');
  need(r.dataFileWritesAtUpdate === '0', 'UPDATE 직후 데이터 파일 쓰기 ' + r.dataFileWritesAtUpdate);
  const snapAt = re => { const e = sim.events.find(x => re.test(x.s)); return e ? e.snap : {}; }, last = sim.events[sim.events.length - 1].snap;
  if (c.what === 'commit') {
    need(snapAt(/^COMMIT/).file === '1000' && r.dataFileWritesAtCommit === '0' && +r.dirtyPagesAtCommit >= 1, '커밋 시점의 데이터 파일  쓰기 ' + r.dataFileWritesAtCommit + '번, 더티 페이지 ' + r.dirtyPagesAtCommit);
    need(+r.redoFsyncsAtCommit >= 1 && r.redoNotYetOnDiskRightAfterCommit === '0', '커밋 때 Redo 로그 fsync ' + r.redoFsyncsAtCommit + '번, 디스크에 안 쓰인 Redo ' + r.redoNotYetOnDiskRightAfterCommit + '바이트');
    need(r.otherReadAfterCommit === '500', '커밋 뒤 다른 세션이 읽은 값 ' + r.otherReadAfterCommit);
    need(last.file === '500' && r.fileLater === '500' && +r.dataFileWritesLater >= 1, '나중의 데이터 파일 ' + r.fileLater);
    need(r.checkpointPassedCommit === 'true', '체크포인트가 커밋 지점을 지나지 않음');
  }
  if (c.what === 'rollback') need(r.otherReadAfter === '1000' && r.dataFileWritesAtRollback === '0', '롤백 뒤 다른 세션 ' + r.otherReadAfter + ', 데이터 파일 쓰기 ' + r.dataFileWritesAtRollback);
  if (crash) {
    need(snapAt(/서버가 꺼졌습니다/).file === '1000' && r.fileAtKill === '1000', '죽은 직후의 데이터 파일 ' + r.fileAtKill + ' (모형 1000)');
    need(/^\d+\/\d+$/.test(r['redoParseFrom/checkpoint']), '복구가 체크포인트부터 Redo 로그를 읽었다는 로그가 없음');
  }
  if (c.what === 'crashAfter') need(last.file === '500' && r.fileLater === '500' && +r.rolledBackTrx === 0, '복구 뒤 데이터 파일 ' + r.fileLater + ', 되돌린 트랜잭션 ' + r.rolledBackTrx);
  if (!!crash !== /^crash/.test(c.what)) bad.push('장애 복구 여부가 다름');
  if (bad.length) console.log('다름: ' + c.what + '\n   ' + bad.join('\n   ')); else ok++;
}
console.log('일치 ' + ok + ' / ' + n);
// 화면의 설명과 가정에 쓴 그 밖의 사실
const L = real.extraLate || {}, kills = ['crashAfter', 'crashBefore'].map(k => (real[k] || {}).attempt);
const facts = [
  ['기본 설정 innodb_flush_log_at_trx_commit=1에서 실행', / innodb_flush_log_at_trx_commit=1 /.test(all[0])],
  ['커밋하지 않은 변경의 Redo 로그도 곧 디스크에 쓰임 (이번 실행 ' + L.uncommittedRedoOnDiskWithinMs + 'ms 안)', L.uncommittedRedoOnDisk === 'true'],
  ['커밋하지 않은 변경이 데이터 파일에 먼저 쓰일 수 있음 (기다린 지 ' + L.waitedSec + '초에 데이터 파일이 500)', L.fileWhileUncommitted === '500' && L.fileAtKill === '500' && L.committed === 'false'],
  ['그 상태에서 서버가 꺼져도 복구가 Undo 로그로 되돌려 1000이 됨 (다시 적용한 Redo 기록 ' + L.redoRecordsApplied + '개)', L.fin === '1000' && +L.rolledBackTrx === 1 && +L.rowsUndone === 1],
];
facts.forEach(f => console.log((f[1] ? '확인: ' : '다름: ') + f[0]));
console.log('참고: 장애 조합에서 화면의 상황(죽은 순간 데이터 파일이 아직 1000)이 된 시도 = 커밋 직후 ' + kills[0] + '번째, 커밋 전 ' + kills[1] + '번째. 데이터 파일이 나중에 쓰인 때 = ' + (real.commit || {}).flushedLater);
if (ok !== n || facts.some(f => !f[1])) process.exitCode = 1;
