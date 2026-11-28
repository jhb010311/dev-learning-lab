// "TCP와 UDP" 실습의 모형 결과를 실제 실행 결과(udp_probe.out.txt, 리눅스 컨테이너의 커널 TCP·UDP)와 여덟 가지 조합 모두에서 대조한다.
// 결과 표의 네 칸에 더해, 유실·순서 바뀜을 정말 만들었는지(버린 패킷, 늦춘 패킷이 1개)와 TCP만 다시 보냈는지(재전송 수)도 본다.
const fs = require('fs'), path = require('path');
const { load, combos } = require('../model_rows.js');
const lesson = load('udp'), SENT = ['AB', 'CD', 'EF'];
const lines = fs.readFileSync(path.join(__dirname, 'udp_probe.out.txt'), 'utf8').split(/\r?\n/).filter(l => l.includes(' => ') && !l.startsWith('#'));
const real = {}, extra = {};
const q = a => a.map(x => '"' + x + '"').join(', ');
for (const ln of lines) {
  const [k, v] = ln.split(' => '), [proto, , mode] = k.split('|');
  if (v.startsWith('(실행마다 다름)')) { real[k] = ['실행마다 다름: ' + v]; continue; }
  const [conn, sent, err, json, re, dr, dl] = v.split('|'), got = JSON.parse(json), num = s => +s.split('=')[1];
  // 실제 실행에서 얻은 사실만으로 결과 표의 네 칸을 만든다
  const c0 = conn === 'connected' ? '맺음 (성공)' : conn === 'failed' ? '실패 (' + err + ')' : '없음';
  const c1 = proto === 'tcp' ? (conn === 'connected' && sent === '3' && err === 'none' ? 'write 3번 성공' : sent === '0' ? '보내지 못함' : '예상 밖: ' + v) : (sent === '3' && err === 'none' ? 'send 3번 모두 오류 없음' : '예상 밖: ' + v);
  const c2 = got.length ? q(got) + ' ' + ['', '한', '두', '세'][got.length] + ' 덩어리' : '없음';
  let c3;
  if (!got.length) c3 = sent === '0' ? '아무것도 보내지 않음' : '모두 사라짐';
  else if (JSON.stringify(got) === JSON.stringify(SENT)) c3 = '보낸 그대로';
  else if (got.join('') === SENT.join('') && got.length < SENT.length) c3 = '내용과 순서는 같고 경계는 사라짐';
  else if (got.length === SENT.length - 1 && got.join() === SENT.filter(x => got.includes(x)).join()) c3 = '하나가 빠짐';
  else if (got.slice().sort().join() === SENT.slice().sort().join()) c3 = '순서가 바뀜';
  else c3 = '예상 밖: ' + json;
  real[k] = [c0, c1, c2, c3];
  // 유실·순서 바뀜을 실제로 일으켰는지, 다시 보낸 것이 TCP뿐인지
  const injected = mode === 'loss' ? num(dr) === 1 : mode === 'reorder' ? num(dl) === 1 : num(dr) === 0 && num(dl) === 0;
  const resent = proto === 'tcp' && mode !== 'ok' ? num(re) >= 1 : num(re) === 0;
  extra[k] = (injected ? '' : ' 유실/늦춤을 만들지 못함(' + dr + ', ' + dl + ')') + (resent ? '' : ' 재전송 수가 예상과 다름(' + re + ')');
}
let ok = 0, total = 0; const seen = new Set();
for (const c of combos(lesson)) {
  const k = c.proto + '|' + (c.recv ? 'on' : 'off') + '|' + c.net; if (seen.has(k)) continue; seen.add(k);
  const row = lesson.simulate(Object.assign({}, c)).row; total++;
  if (!real[k]) { console.log('실행 결과 없음: ' + k); continue; }
  if (JSON.stringify(row) === JSON.stringify(real[k]) && !extra[k]) ok++; else console.log('다름: ' + k + '\n  모형 ' + row.join(' / ') + '\n  실제 ' + real[k].join(' / ') + (extra[k] || ''));
}
console.log('일치 ' + ok + ' / ' + total + ' (결과 표의 네 칸, 유실·순서 바뀜을 만든 패킷 수, 보내는 쪽 재전송 수)');
