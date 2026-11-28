// "쿠버네티스 자가 치유" 실습을 실제 실행 결과와 대조한다. 사용: node verify/net/cmp_k8s.js   (실행 결과를 새로 만들려면 먼저 node verify/net/k8s_run.js)
//  k8s_probe.out.txt: kind로 띄운 쿠버네티스 1.37.0(워커 노드 3대)에 화면의 Deployment를 넣고 다섯 가지 사건을 일으킨 기록.
//  조합마다 비교하는 것
//   1. 결과 표 세 칸: 쿠버네티스가 한 일(새로 생긴 Pod 수와 노드, 컨테이너 재시작, Service 대상에서 빠졌다가 돌아옴), 사람이 한 일(사건 뒤에 이 프로그램이 한 일), 복구 후 Pod 수(준비된 Pod)
//   2. 단계: 모형의 마지막 단계의 Pod 목록(사라진 Pod를 뺀 것)의 노드 배치와 Service 대상 수가 실제와 같은지, 모형의 단계 순서대로 실제 상태가 지나갔는지
//      (예: 새 Pod는 준비가 끝난 뒤에야 Service 대상에 들어감, 노드 장애에서 Service 대상에서 빠지는 것이 새 Pod보다 먼저)
//   3. 그 밖에: 검사 주소를 스프링 부트가 켰는지, 프로세스만 죽으면 같은 Pod 안에서 재시작하는지, 기본 toleration(300초)
const fs = require('fs'), path = require('path');
const { load, combos } = require('../model_rows.js');
const l = load('k8s');
let fail = 0; const bad = m => { fail++; console.log('다름: ' + m); };
const lines = fs.readFileSync(path.join(__dirname, 'k8s_probe.out.txt'), 'utf8').split(/\r?\n/).filter(Boolean);
console.log(lines[0]);
const real = {}; lines.filter(x => x[0] === '{').forEach(x => { const o = JSON.parse(x); real[o.c.what] = o; });
const live = p => !p.deleting && p.node !== '노드 2(꺼짐)';
let ok = 0;
const all = combos(l);
for (const c of all) {
  const o = real[c.what], sim = l.simulate(Object.assign({}, c)), errs = [];
  if (!o) { bad('실행 기록 없음 ' + c.what); continue; }
  if (o.timeout) errs.push('끝나기 전에 시간 초과');
  const T = o.timeline, first = T[0], last = T[T.length - 1], orig = ['a', 'b', 'c'];
  const born = [...new Set(T.flatMap(t => t.pods.map(p => p.l)))].filter(x => !orig.includes(x));
  const fin = last.pods.filter(p => p.ready && !p.deleting && !(c.what === 'node' && p.node === '노드 2'));
  const restarts = last.pods.filter(p => p.restarts > 0).map(p => p.l);
  const leftB = T.some(t => !t.svc.includes('b')) && last.svc.includes('b');
  let did = '?';
  if (born.length === 1 && !restarts.length) did = '새 Pod 1개 생성';
  if (born.length === 2 && !restarts.length) did = c.what === 'node' && born.every(x => last.pods.find(p => p.l === x).node !== '노드 2') ? '새 Pod 2개를 다른 노드에 생성' : '새 Pod 2개 생성';
  if (!born.length && restarts.join() === 'b') did = '컨테이너 재시작';
  if (!born.length && !restarts.length && leftB) did = '요청 대상에서 뺐다가 다시 포함';
  const human = c.what === 'scale' ? 'replicas 숫자 수정' : '없음';   // 사건 뒤에 이 프로그램이 한 일: scale은 YAML의 replicas만 고쳐 apply, 나머지는 아무것도 하지 않음
  const row = [did, human, fin.length + '개'];
  if (JSON.stringify(row) !== JSON.stringify(sim.row)) errs.push('결과 표 모형 ' + sim.row.join(' | ') + ' / 실제 ' + row.join(' | '));
  // 처음 배치: a는 노드 1, b·c는 노드 2
  if (first.pods.map(p => p.l + p.node).sort().join() !== 'a노드 1,b노드 2,c노드 2') errs.push('처음 배치 ' + JSON.stringify(first.pods));
  // 마지막 배치: 모형의 마지막 단계에서 살아 있는 Pod의 노드 목록과 실제 준비된 Pod의 노드 목록
  const ms = sim.events[sim.events.length - 1].snap.pods.filter(p => p.st === '실행 중'), mNodes = ms.map(p => p.node).sort().join(), rNodes = fin.map(p => p.node).sort().join();
  if (mNodes !== rNodes) errs.push('마지막 배치 모형 ' + mNodes + ' / 실제 ' + rNodes);
  if (ms.filter(p => p.svc).length !== last.svc.length) errs.push('Service 대상 수 모형 ' + ms.filter(p => p.svc).length + ' / 실제 ' + last.svc.length);
  // 단계의 순서
  const idx = f => T.findIndex(f);
  if (c.what === 'kill') {
    const out = idx(t => !t.svc.includes('b')), mk = idx(t => t.pods.some(p => born.includes(p.l))), rd = idx(t => t.svc.some(x => born.includes(x)));
    if (!(out >= 0 && mk >= 0 && rd > mk && T.slice(mk, rd).every(t => !t.svc.some(x => born.includes(x))))) errs.push('kill 순서: b가 빠짐 ' + out + ', 새 Pod 생성 ' + mk + ', 새 Pod가 대상에 들어감 ' + rd);
  }
  if (c.what === 'node') {
    const svcOut = idx(t => !t.svc.includes('b') && !t.svc.includes('c')), mk = idx(t => t.pods.some(p => born.includes(p.l)));
    if (!(svcOut > 0 && mk > svcOut)) errs.push('node 순서: 대상에서 빠짐 ' + svcOut + ', 새 Pod ' + mk);
    if (!last.pods.filter(p => p.l === 'b' || p.l === 'c').every(p => p.deleting)) errs.push('꺼진 노드의 Pod가 종료 중(Terminating)으로 남지 않음');
    if (!(o.asks.after || []).some(x => x === 'FAIL')) errs.push('노드가 꺼진 직후 요청 실패가 없음');
    if ((o.asks.during || []).some(x => x === 'FAIL')) errs.push('대상에서 뺀 뒤에도 요청 실패');
  }
  if (c.what === 'hang') {
    if (!(o.asks.after || []).some(x => x === 'FAIL')) errs.push('멈춘 직후 요청 실패가 없음');
    if ((o.asks.during || []).some(x => x === 'FAIL')) errs.push('대상에서 뺀 뒤에도 요청 실패');
    if (!/:137$/.test((last.pods.find(p => p.l === 'b') || {}).last || '')) errs.push('직전 종료가 SIGKILL(137)이 아님 ' + JSON.stringify(last.pods));
  }
  if (c.what === 'notready') { if ((o.asks.during || []).some(x => x === 'FAIL' || /-$/.test(x))) errs.push('readiness 실패 중 요청 실패'); if (restarts.length) errs.push('재시작함'); }
  if ((o.asks.end || []).some(x => x === 'FAIL')) errs.push('끝난 뒤 요청 실패');
  if (errs.length) bad(c.what + '\n  ' + errs.join('\n  ')); else ok++;
  const tt = k => { const i = T.findIndex(k); return i < 0 ? '-' : T[i].t + '초'; };
  console.log('  ' + c.what + ': ' + row.join(' | ') + ' | 걸린 시간 ' + last.t + '초' + (c.what === 'node' ? ' (대상에서 빠짐 ' + tt(t => !t.svc.includes('b')) + ', 새 Pod ' + tt(t => t.pods.some(p => born.includes(p.l))) + ')' : c.what === 'hang' ? ' (대상에서 빠짐 ' + tt(t => !t.svc.includes('b')) + ', 재시작 ' + tt(t => t.pods.some(p => p.l === 'b' && p.restarts)) + ')' : ''));
}
console.log('일치 ' + ok + ' / ' + all.length + '  (결과 표 세 칸, 처음과 마지막 배치, Service 대상 수, 단계의 순서)');
lines.filter(x => /^# extra/.test(x)).forEach(x => console.log(x));
const ex = lines.filter(x => /^# extra/.test(x)).join('\n');
[[/liveness \{"status":"UP"\} \| readiness \{"status":"UP"\} \| KUBERNETES_SERVICE_HOST 있음/, '스프링 부트가 쿠버네티스 위에서 검사 주소를 켬'],
 [/kill 1\): Pod 이름 그대로 \| 재시작 수 1/, '프로세스만 죽으면 같은 Pod 안에서 재시작'],
 [/unreachable:NoExecute:300/, '노드 응답 없음 toleration 300초']].forEach(([re, w]) => { if (!re.test(ex)) bad('참고: ' + w); });
console.log(fail ? '다른 곳 ' + fail + '개' : '모두 같음');
