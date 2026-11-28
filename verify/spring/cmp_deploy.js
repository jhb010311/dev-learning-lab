// "배포 전략" 실습을 실제 실행 결과와 대조한다. 사용: node verify/spring/cmp_deploy.js   (실행 결과를 새로 만들려면 먼저 node verify/spring/deploy_run.js)
//  deploy_probe.out.txt: nginx 1.27 + 스프링 부트 4.1.1 서버 4~8대를 Docker로 띄워 네 가지 방식으로 v1 → v2 배포를 실제로 한 기록(16가지 조합).
//  조합마다 결과 표의 다섯 칸을 실제 기록에서 다시 만들어 모형과 비교한다.
//   서비스 중단      : 배포 내내 25ms마다 보낸 사용자 요청 가운데 응답을 받지 못한 것(nginx의 502·504, 연결 오류)이 있으면 "있음"
//   가장 많이 떠 있던 서버 : 단계마다 docker ps로 센 서버 컨테이너 수의 최댓값
//   버그에 노출된 요청 : 단계마다 GET /api 100번 가운데 500(v2의 버그)의 비율의 최댓값. 롤링은 "최대 n%", 블루-그린은 "n% (전환 직후부터 되돌릴 때까지)"
//   되돌리는 방법    : 버그가 있을 때 실제로 한 되돌리기가 실습의 말과 맞는지(전부 내리고 올리기는 되돌리는 동안 또 중단, 블루-그린은 서버를 새로 띄우지 않고 2초 안에 끝남,
//                      롤링은 2대를 한 대씩 교체하며 중단 없음, 카나리는 1대만 교체). 끝난 뒤 100번이 모두 v1의 200이어야 한다.
//   끊긴 요청        : 서버를 내릴 때 그 서버가 처리 중이던 요청(서버마다 2건) 가운데 응답을 받지 못한 수
//  그 밖에: 버그가 없으면 끝난 뒤 100번이 모두 v2의 200인지, 실행한 종료 설정이 지금 화면의 application.yml과 같은지.
const fs = require('fs'), path = require('path');
const { load, combos } = require('../model_rows.js');
const l = load('deploy');
let fail = 0; const bad = m => { fail++; console.log('다름: ' + m); };
const lines = fs.readFileSync(path.join(__dirname, 'deploy_probe.out.txt'), 'utf8').split(/\r?\n/).filter(Boolean);
console.log(lines[0]);
const real = {}; lines.filter(x => x[0] === '{').forEach(x => { const o = JSON.parse(x); real[JSON.stringify(o.c)] = o; });
const all = combos(l);
const windows = ts => { let n = 0, prev = -1e9; ts.forEach(t => { if (t - prev > 1000) n++; prev = t; }); return n; };   // 1초 넘게 떨어진 실패 묶음의 수
let ok = 0;
for (const c of all) {
  const o = real[JSON.stringify(c)], sim = l.simulate(Object.assign({}, c)), errs = [];
  if (!o) { bad('실행 기록 없음 ' + JSON.stringify(c)); continue; }
  const code = l.code(c), sd = (/\nserver\.shutdown: (\w+)/.exec(code) || [])[1];
  if (o.screen.shutdown !== sd) errs.push('실행한 server.shutdown ' + o.screen.shutdown + ' / 화면 ' + sd);
  const ms = o.steps.filter(s => s.measure), pct = s => Math.round((s.measure.status['500'] || 0) * 100 / 100);
  const maxBug = Math.max(...ms.map(pct)), endM = ms[ms.length - 1].measure;
  const down = o.bg.fails.length ? '있음' : '없음';
  const exposed = !c.bug ? '해당 없음' : c.st === 'rolling' ? '최대 ' + maxBug + '%' : c.st === 'bluegreen' ? maxBug + '% (전환 직후부터 되돌릴 때까지)' : maxBug + '%';
  let back = '해당 없음';
  if (c.bug) {
    const starts = o.steps.filter(s => /^기동/.test(s.what)).length;
    if (c.st === 'recreate' && windows(o.bg.fails) === 2) back = '다시 전부 내리고 v1 올리기 (또 중단)';
    if (c.st === 'rolling' && !o.bg.fails.length && o.steps.filter(s => /→ v1 준비 완료/.test(s.what)).length === 2) back = '바꾼 서버를 한 대씩 v1으로 다시 교체';
    if (c.st === 'bluegreen' && o.rollbackMs < 2000 && starts === 2) back = '로드밸런서를 블루로 다시 전환 (즉시)';
    if (c.st === 'canary' && o.steps.filter(s => /→ v1 준비 완료/.test(s.what)).length === 1) back = '카나리 1대만 v1으로 교체';
    if (endM.status['200'] !== 100 || endM.ver.v1 !== 100) errs.push('되돌린 뒤 ' + JSON.stringify(endM));
  } else if (endM.status['200'] !== 100 || endM.ver.v2 !== 100) errs.push('끝난 뒤 ' + JSON.stringify(endM));
  const cut = o.slow.filter(x => x.status !== 200).length;
  if (o.slow.some(x => x.pending)) errs.push('끝나지 않은 요청');
  const row = [down, o.maxRunning + '대', exposed, back, cut + '건'];
  if (JSON.stringify(row) !== JSON.stringify(sim.row)) errs.push('결과 표 모형 ' + sim.row.join(' | ') + ' / 실제 ' + row.join(' | '));
  if (errs.length) bad(JSON.stringify(c) + '\n  ' + errs.join('\n  ')); else ok++;
  console.log('  ' + l.label(c) + ': ' + row.join(' | ') + ' | 사용자 요청 ' + o.bg.n + '건 ' + JSON.stringify(o.bg.byStatus) + ', 처리 중이던 요청 ' + o.slow.length + '건' + (o.rollbackMs ? ', 되돌리기 ' + (o.rollbackMs / 1000).toFixed(1) + '초' : ''));
}
console.log('일치 ' + ok + ' / ' + all.length + '  (결과 표 다섯 칸)');
console.log(fail ? '다른 곳 ' + fail + '개' : '모두 같음');
