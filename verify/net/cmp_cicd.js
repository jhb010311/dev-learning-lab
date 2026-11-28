// "CI/CD 파이프라인" 실습을 실제 실행 결과와 대조한다. 사용: node verify/net/cmp_cicd.js   (실행 결과를 새로 만들려면 먼저 verify/net/cicd_run.js. 맨 위의 사용법 참고)
//  cicd_probe.out.txt: 예시 프로젝트를 git 저장소에 넣고 Gradle 8.14.3으로 빌드·테스트하고, 손으로(컨테이너 한 대) 또는 쿠버네티스로 배포한 기록(15가지 조합).
//  조합마다 결과 표의 세 칸을 실제 기록에서 다시 만들어 모형과 비교한다.
//   문제가 발견된 곳 : 실제로 멈춘 단계. 내 PC의 Gradle이 실패 → "내 PC의 빌드", CI의 Gradle에서 compileJava가 실패 → "CI의 빌드 단계", test가 실패 → "CI의 테스트 단계",
//                      손으로 올린 운영 서버가 틀린 값을 냄 → "운영 (사용자 신고)", 시작하지 못하고 꺼짐 → "운영 (배포 직후 시작 실패)",
//                      CI에서 사람이 배포한 뒤 rollout이 끝나지 않음 → "배포 뒤 사람이 확인할 때", CI/CD의 rollout status가 실패 → "배포 직후 헬스 체크"
//   운영 사용자에게 영향 : 배포 동안 0.05초마다 보낸 요청의 결과. 틀린 값이나 실패가 남으면 "장애", 손으로 재시작하는 동안만 실패하면 "재시작하는 동안 잠깐 끊김",
//                      모두 9000이면 "없음"(배포가 되돌려졌으면 "없음 (기존 버전이 계속 응답)")
//   사람이 한 일     : 이 프로그램이 사람 역할로 한 일(실제 결과에 따라 달라지는 원인 찾기·되돌리기 포함)
//  그 밖에: 실행한 CI/CD 배포 스크립트가 지금 화면의 deploy 작업의 run 줄과 같은지, 되돌린 뒤 운영이 처음 버전으로 돌아왔는지.
const fs = require('fs'), path = require('path');
const { load, combos } = require('../model_rows.js');
const l = load('cicd');
let fail = 0; const bad = m => { fail++; console.log('다름: ' + m); };
const lines = fs.readFileSync(path.join(__dirname, 'cicd_probe.out.txt'), 'utf8').split(/\r?\n/).filter(Boolean);
console.log(lines[0]);
const real = {}; lines.filter(x => x[0] === '{').forEach(x => { const o = JSON.parse(x); real[JSON.stringify(o.c)] = o; });
const all = combos(l);
let ok = 0;
for (const c of all) {
  const o = real[JSON.stringify(c)], sim = l.simulate(Object.assign({}, c)), errs = [];
  if (!o) { bad('실행 기록 없음 ' + JSON.stringify(c)); continue; }
  const st = n => o.stages.find(s => s.name === n) || {}, u = o.users;
  let where = '없음', impact = '없음';
  if (c.pipe === 'manual') {
    if (st('빌드').result === '실패') where = '내 PC의 빌드';
    else if (st('운영').result === '장애') where = st('운영').who === '틀린 응답' ? '운영 (사용자 신고)' : '운영 (배포 직후 시작 실패)';
    if (u) impact = u.wrong > 0 || o.prod.status !== 'running' ? '장애' : u.fail > 0 ? '재시작하는 동안 잠깐 끊김' : '없음';
    if (where !== '없음' && where !== '내 PC의 빌드' && !/^9000$/.test(o.recovered || '')) errs.push('되돌린 뒤 운영 응답 ' + o.recovered);
  } else {
    if (st('빌드').result === '실패') where = 'CI의 빌드 단계';
    else if (st('테스트').result === '실패') where = 'CI의 테스트 단계';
    else if (c.pipe === 'ci' && o.rollout && o.rollout.code) where = '배포 뒤 사람이 확인할 때';
    else if (c.pipe === 'cicd' && o.deploy && o.deploy.code) where = '배포 직후 헬스 체크';
    if (u) { const rolled = (c.pipe === 'ci' && o.rollout && o.rollout.code) || (c.pipe === 'cicd' && o.deploy && o.deploy.code); impact = u.wrong || u.fail ? '장애' : rolled ? '없음 (기존 버전이 계속 응답)' : '없음'; }
    if (o.image && where !== '없음' && o.image !== 'labv-cicd-app:base') errs.push('되돌린 뒤 이미지 ' + o.image);
    if (c.pipe === 'cicd' && o.script) { const code = l.code(c); for (const ln of o.script.split('\n')) if (!code.includes(ln.replace(/labv-cicd-app:\w+/g, 'shop/app:${{ github.sha }}'))) errs.push('화면에 없는 배포 줄: ' + ln); }
  }
  const row = [where, impact, o.hands.join(' → ')];
  if (JSON.stringify(row) !== JSON.stringify(sim.row)) errs.push('결과 표\n   모형 ' + sim.row.join(' | ') + '\n   실제 ' + row.join(' | '));
  if (errs.length) bad(JSON.stringify(c) + '\n  ' + errs.join('\n  ')); else ok++;
  console.log('  ' + l.label(c) + ': ' + o.stages.map(s => s.name + ' ' + s.result).join(' > ') + (u ? ' | 사용자 요청 ' + u.n + '건 (9000 ' + u.ok + ', 다른 값 ' + u.wrong + (u.wrongValues.length ? ' ' + u.wrongValues.join(',') : '') + ', 실패 ' + u.fail + ')' : '') + (o.prod ? ' | 운영 ' + o.prod.status + ' ' + o.prod.log.join(' / ').slice(0, 120) : ''));
}
console.log('일치 ' + ok + ' / ' + all.length + '  (결과 표 세 칸)');
lines.filter(x => /^# Maven/.test(x)).forEach(x => console.log(x.slice(0, 400)));
console.log(fail ? '다른 곳 ' + fail + '개' : '모두 같음');
