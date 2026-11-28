// "스위치와 라우터" 실습의 모형 결과를 실제 리눅스 커널로 실행한 결과(routing_probe.out.txt)와 대조한다.
// 실행: Docker 네트워크 세 개(192.168.1.0/24, 192.168.2.0/24, 192.168.3.0/24)와 컨테이너 여섯 개. 라우터 R1, R2는 ip_forward=1인 리눅스 컨테이너이고,
// 프레임은 모든 장치의 tcpdump -Q out으로 잡았다(routing_probe.js 머리말 참고). 조합마다 여러 번 실행한 줄이 모두 모형과 같아야 일치로 센다.
// 사용: node verify/net/cmp_routing.js
const fs = require('fs'), path = require('path');
const { load, combos } = require('../model_rows.js');
const lesson = load('routing');
const text = fs.readFileSync(path.join(__dirname, 'routing_probe.out.txt'), 'utf8');
const lines = text.split(/\r?\n/).filter(l => l.includes(' => ') && !l.startsWith('#'));
const NAME = { A: 'PC A', B: 'PC B', C: '서버 C', D: '서버 D', R1: '라우터 R1', R2: '라우터 R2' };
const runs = {};
for (const ln of lines) {
  const [k, v] = ln.split(' => '), [decision, owner, arpReq, result, endTtl, frames, ipSame, icmp, icmpArp] = v.split('|');
  const fs0 = frames.split('; '), firstDm = fs0[0].split(' ')[1].split('>')[1];
  const dropped = /^dropped at (\w+)$/.exec(result);
  // 실행에서 잡은 것만으로 결과 표의 다섯 칸을 만든다
  const row = [decision === 'direct' ? '같은 네트워크: 직접 보냄' : '다른 네트워크: 게이트웨이로 보냄', NAME[owner] + ' (…:' + firstDm + ')', arpReq + '번',
    result === 'delivered' ? '도착 (TTL ' + endTtl + ')' : dropped ? NAME[dropped[1]] + '에서 버려짐 (TTL 0)' : '예상 밖: ' + result, (fs0.length - 1) + '번'];
  // 모형이 글로 설명하는 사실: IP 주소는 끝까지 같다, 버려지면 ICMP 시간 초과가 PC A에 닿는다(그때 ARP를 더 하지 않음)
  const facts = ipSame === 'true' && (result === 'delivered' || (icmp === 'true' && icmpArp === '0'));
  (runs[k] = runs[k] || []).push({ row, frames, facts });
}
let ok = 0, total = 0;
for (const c of combos(lesson)) {
  const k = c.dst + '|' + c.ttl + '|' + (c.arp ? 'cached' : 'empty'); total++;
  const sim = lesson.simulate(Object.assign({}, c)), got = runs[k];
  if (!got) { console.log('실행 결과 없음: ' + k); continue; }
  const bad = got.filter(w => !(JSON.stringify(sim.row) === JSON.stringify(w.row) && sim.frames === w.frames && w.facts));
  if (!bad.length) ok++;
  else bad.forEach(w => console.log('다름: ' + k + '\n  모형 ' + sim.row.join(' / ') + ' / ' + sim.frames + '\n  실행 ' + w.row.join(' / ') + ' / ' + w.frames + ' / 사실 확인 ' + w.facts));
}
const env = (text.match(/^# 스위치와 라우터: (.*)$/m) || [])[1], tr = (text.match(/^# traceroute.*$/m) || [''])[0];
console.log('# ' + env);
if (tr) console.log(tr);
console.log('일치 ' + ok + ' / ' + total + ' (실제 리눅스 커널 실행 ' + lines.length + '줄. 결과 표의 다섯 칸과 구간마다의 보내는 MAC, 받는 MAC, TTL을 비교)');
