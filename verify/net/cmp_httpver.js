// "HTTP/1.1, 2, 3" 실습의 모형을 실제 실행 결과(httpver_probe.out.txt: nginx 1.27 + 크로미움)와 대조한다. 검증 수준은 part다.
// 유실 없는 조합 9개: 받은 프로토콜, 요청이 지나간 연결 수(결과 표의 "연결 수"), 결과 표의 "줄 선 횟수"를 되풀이한 실행 모두와 비교한다.
//   줄 선 횟수는 HTTP/1.1에서는 파일들이 끝난 시각이 몇 묶음으로 뭉쳤는지(왕복 시간의 절반보다 벌어지면 다른 묶음)에서 1을 뺀 값으로,
//   HTTP/2와 3에서는 가장 늦은 요청이 보내지기 전에 기다린 왕복 수(queued)로 센다. HTTP/2와 3은 응답이 혼잡 윈도 때문에 여러 번에 나뉘어 와도 요청은 줄 서지 않기 때문이다.
//   HTTP/1.1의 queued는 묶음이 많을수록 처리 시간이 쌓여 1 크게 나올 수 있어(60개에서 9와 10) 참고로만 둔다. 연결을 맺는 데 든 왕복 수(setup)는 모형의 열이 아니므로 참고로만 찍는다.
// 유실 조합 9개: 대조하지 않는다. 실행에서 본 값(늦게 끝난 파일 수, 실패)을 참고로만 찍는다. "전체 소요"는 가정한 시간이라 대조 대상이 아니다.
const fs = require('fs'), path = require('path');
const { load, combos } = require('../model_rows.js');
const lesson = load('httpver'), real = {}, errs = [];
fs.readFileSync(path.join(__dirname, 'httpver_probe.out.txt'), 'utf8').split(/\r?\n/).forEach(l => {
  if (l.startsWith('# 오류: ERR ')) errs.push(l.slice(12).split(' ')[0]);
  if (!l.includes(' => ')) return;
  const [k, v] = l.split(' => '), r = {}; v.split('|').forEach(p => { const i = p.indexOf('='); if (i > 0) r[p.slice(0, i)] = p.slice(i + 1); }); (real[k] = real[k] || []).push(r);
});
const PROTO = { '1.1': 'http/1.1', '2': 'h2', '3': 'h3' }, RTT = 500;
const waited = (c, r) => { if (c.ver !== '1.1') return +r.queued; const t = r.times.split(',').map(Number); return t.filter((x, i) => i > 0 && x - t[i - 1] > RTT / 2).length; };
let ok = 0, n = 0;
for (const c of combos(lesson)) {
  const k = [c.ver, c.n, c.loss].join('|'), rs = real[k] || [], row = lesson.simulate(Object.assign({}, c)).row;
  if (c.loss) { console.log('참고(대조하지 않음) ' + k + ': 모형 "유실로 멈춘 파일" ' + row[3] + ' · 실행에서 유실 없는 실행보다 늦게 끝난 파일 수 ' + (rs.length ? rs.map(r => r.late).join(', ') : '-') + (errs.filter(e => e.startsWith(k + '|')).length ? ' · 실패한 실행 ' + errs.filter(e => e.startsWith(k + '|')).length + '번' : '')); continue; }
  n++;
  if (!rs.length) { console.log('실행 결과 없음: ' + k); continue; }
  const bad = rs.filter(r => r.proto !== PROTO[c.ver] || r.conns + '개' !== row[1] || waited(c, r) + '번' !== row[2]);
  if (bad.length) console.log('다름: ' + k + ' 모형 ' + row[1] + ' / ' + row[2] + ' · 실제 ' + rs.map(r => r.proto + ' 연결 ' + r.conns + '개, 줄 선 횟수 ' + waited(c, r) + '번').join(' | ')); else ok++;
}
['1.1', '2', '3'].forEach(v => { const s = new Set(); Object.keys(real).filter(k => k.startsWith(v + '|')).forEach(k => real[k].forEach(r => s.add(r.setup))); console.log('참고: HTTP/' + v + ' 연결을 맺는 데 든 왕복 수 ' + [...s].join(', ')); });
console.log('일치 ' + ok + ' / ' + n + '  (유실 없는 조합만. 유실 조합 9개는 대조하지 않음)');
