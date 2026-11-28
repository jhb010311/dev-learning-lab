// "TCP 연결과 재전송" 실습의 모형 결과를 실제 실행 결과(tcp_probe.out.txt, 리눅스 컨테이너의 커널 TCP·UDP와 JDK 21)와 다섯 가지 조합 모두에서 대조한다.
// 1) 결과 표의 세 칸(받은 쪽에 도착한 데이터, 재전송, 연결을 맺는 왕복)을 실행에서 얻은 값으로 만들어 비교한다(되풀이한 실행이 모두 같아야 한다).
// 2) 단계 표의 패킷(방향, SYN·ACK, seq·ack 번호, 바이트 수)이 실제로 오간 패킷 속에 같은 차례로 들어 있는지 본다.
//    화면의 번호는 클라이언트 처음 번호를 100, 서버를 300으로 놓은 예이므로 실제 상대값(처음 번호 = 0)에 100, 300을 더해 맞춘다.
//    사라진 패킷도 클라이언트 쪽 캡처에는 찍히므로(서버에서 버림) 그 자리에 있어야 한다.
// 3) SYN이 사라진 조합에서 두 SYN 사이가 "약 1초"인지 본다.
const fs = require('fs'), path = require('path');
const { load, combos } = require('../model_rows.js');
const lesson = load('tcp');
const lines = fs.readFileSync(path.join(__dirname, 'tcp_probe.out.txt'), 'utf8').split(/\r?\n/).filter(l => l.includes(' => ') && !l.startsWith('#'));
const runs = {};
for (const ln of lines) {
  const [k, v] = ln.split(' => '), f = {};
  v.split('|').forEach(x => { const i = x.indexOf('='); f[x.slice(0, i)] = x.slice(i + 1); });
  const trace = f.trace.split(', ');
  const row = ['"' + f.got + '"', f.retrans + '번', trace.includes('C>S SYN') && trace.some(t => t.startsWith('S>C SYN+ACK')) ? '1번 (SYN → SYN+ACK → ACK)' : '없음'];
  (runs[k] = runs[k] || []).push({ row, trace, f });
}
const num = (s, re) => { const m = s.match(re); return m ? +m[1] : null; };
// 모형의 단계 한 줄을 실제 패킷의 모양으로 바꾼다
function expect(dir, what) {
  const fromC = /^(클라이언트|보내는 쪽)/.test(dir), lost = dir.includes('(유실)');
  if (dir === '양쪽') return [{ t: 'C>S F.' }, { t: 'S>C F.' }];
  if (!dir.includes('→')) return [];
  const seq = num(what, /seq=(\d+)/), ack = num(what, /ack=(\d+)/), len = num(what, /(\d+)바이트/);
  if (/^조각/.test(what) && !/seq=/.test(what)) return [{ t: 'C>S UDP', lost }];
  if (/^SYN \+ ACK/.test(what)) return [{ t: 'S>C SYN+ACK ack=' + (ack - 100) }];
  if (/^SYN/.test(what)) return [{ t: 'C>S SYN', lost }];
  if (/^조각/.test(what)) return [{ t: 'C>S P. seq=' + (seq - 100) + (len ? ' len=' + len : ''), lost }];
  if (/^ACK/.test(what)) return [{ t: (fromC ? 'C>S . ack=' + (ack - 300) : 'S>C . ack=' + (ack - 100)) }];
  return [{ t: '알 수 없는 단계: ' + what }];
}
const match = (tok, want) => tok === want || tok.startsWith(want + ' ');
let ok = 0, total = 0, stepOk = 0; const seen = new Set();
for (const c of combos(lesson)) {
  const k = c.proto + '|' + c.loss; if (seen.has(k)) continue; seen.add(k); total++;
  const sim = lesson.simulate(Object.assign({}, c)), rs = runs[k] || [];
  if (!rs.length) { console.log('실행 결과 없음: ' + k); continue; }
  const same = rs.every(r => JSON.stringify(r.row) === JSON.stringify(rs[0].row));
  if (same && JSON.stringify(sim.row) === JSON.stringify(rs[0].row)) ok++;
  else console.log('다름: ' + k + '\n  모형 ' + sim.row.join(' / ') + '\n  실제 ' + rs.map(r => r.row.join(' / ')).join(' // '));
  // 단계: 마지막 단계의 패킷 표가 오간 패킷 전체다
  const rows = sim.events[sim.events.length - 1].snap.rows.map(r => [r.cells[0], typeof r.cells[1] === 'object' ? r.cells[1].v : r.cells[1]]);
  const want = rows.flatMap(([d, w]) => expect(d, w));
  let bad = [];
  for (const r of rs) {
    let i = 0;
    for (const w of want) { while (i < r.trace.length && !match(r.trace[i], w.t)) i++; if (i >= r.trace.length) { bad.push('rep ' + r.f.rep + ': "' + w.t + '"를 차례대로 찾지 못함'); break; } i++; }
    if (c.loss === 'syn' && c.proto === 'tcp' && !(+r.f.syn_gap >= 900 && +r.f.syn_gap <= 1200)) bad.push('rep ' + r.f.rep + ': SYN 간격 ' + r.f.syn_gap + 'ms');
    if (r.f.nstat !== r.f.retrans) bad.push('rep ' + r.f.rep + ': 캡처의 재전송 ' + r.f.retrans + ', 커널 카운터 ' + r.f.nstat);
    if (+r.f.dropped !== (c.loss === 'none' ? 0 : 1)) bad.push('rep ' + r.f.rep + ': 버린 패킷 ' + r.f.dropped);
  }
  if (!bad.length) stepOk++; else console.log('단계 다름: ' + k + '\n  ' + bad.join('\n  '));
}
console.log('일치 ' + ok + ' / ' + total + ' (결과 표의 세 칸, 조합마다 ' + (runs['tcp|none'] || []).length + '번 실행)');
console.log('단계의 패킷 일치 ' + stepOk + ' / ' + total + ' (방향, SYN·ACK, seq·ack 번호, 바이트 수, 버린 패킷 수, SYN 간격, 커널 재전송 카운터)');
