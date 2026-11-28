// "IP 주소와 서브넷" 실습의 모형 결과를 실제 리눅스 커널과 ipcalc, iptables NAT로 실행한 결과(subnet_probe.out.txt)와 대조한다.
// 실행 환경은 subnet_probe.js 머리말 참고. 결과 표의 다섯 칸을 실행에서 본 것만으로 만든다:
//   네트워크 주소: ipcalc의 Network와 커널이 만든 연결된 네트워크 경로(둘이 같아야 함)
//   브로드캐스트 주소: ipcalc의 Broadcast, ip addr의 brd, 커널 local 표의 broadcast 경로(셋이 같아야 함)
//   쓸 수 있는 호스트 수: ipcalc의 Hosts/Net (HostMin~HostMax의 개수와 같아야 함)
//   같은 네트워크인가, 보내는 방법: ip route get, 내 PC가 ARP로 물은 주소, 첫 SYN의 받는 MAC 주인, 연결이 도착한 곳과 그곳이 본 보낸 쪽 주소
// 사용: node verify/net/cmp_subnet.js
const fs = require('fs'), path = require('path');
const { load, combos } = require('../model_rows.js');
const lesson = load('subnet');
const text = fs.readFileSync(path.join(__dirname, 'subnet_probe.out.txt'), 'utf8');
const real = {};
text.split(/\r?\n/).filter(l => l.includes(' => ') && !l.startsWith('#')).forEach(l => {
  const [k, v] = l.split(' => '); real[k] = Object.fromEntries(v.split('|').map(x => { const i = x.indexOf('='); return [x.slice(0, i), x.slice(i + 1)]; }));
});
const num = ip => ip.split('.').reduce((n, p) => n * 256 + +p, 0);
let ok = 0, n = 0, nat2 = 0, natN = 0;
for (const c of combos(lesson)) {
  n++;
  const key = [c.ip, c.prefix, c.dest].join('|'), r = real[key];
  if (!r) { console.log('실행 결과에 없는 조합: ' + key); continue; }
  const sim = lesson.simulate(Object.assign({}, c)), k = sim.k, S = lesson.str;
  const arrived = r.arrived.split(', ').filter(Boolean);
  const mine = arrived.find(a => !r.other || r.other === '-' || !a.includes(' from ' + r.other + ':')) || '';
  const direct = !/ via /.test(r.route) && r.arp === c.dest && r.syn_to === 'lanhost' && mine === 'lanhost ' + c.dest + ' from ' + c.ip + ':51000';
  const viaGw = / via /.test(r.route) && r.route.includes('via ' + r.gw + ' ') && r.arp === r.gw && r.syn_to === 'gw';
  const noNat = viaGw && mine === 'inthost ' + c.dest + ' from ' + c.ip + ':51000';
  const nat = viaGw && mine === 'inet ' + c.dest + ' from 198.51.100.7:51000';
  const method = direct ? '직접 전달' : noNat ? '게이트웨이로 전달 (주소 변환 없음)' : nat ? '게이트웨이로 전달 + NAT' : '알 수 없음: ' + r.route + ' / ' + r.arp + ' / ' + r.syn_to + ' / ' + r.arrived;
  const want = [r.net, r.brd, r.hosts + '개', direct ? '같은 네트워크' : viaGw ? '다른 네트워크' : '알 수 없음', method];
  // 같은 값을 서로 다른 곳에서 읽은 것끼리도 맞아야 한다
  const agree = r.net === r.kroute && r.brd === r.kbrd && r.brd === r.kbcroute && num(r.hostmax) - num(r.hostmin) + 1 === +r.hosts;
  // 단계에 나오는 값: 마스크, 호스트 범위, 게이트웨이(네트워크의 첫 번째 주소), NAT의 공인 주소와 포트
  let extra = r.mask.split(' ')[0] === S(k.mask) && r.hostmin === S(k.first) && r.hostmax === S(k.last) && r.gw === S(k.gw);
  if (sim.nat) {
    natN++;
    extra = extra && mine === 'inet ' + c.dest + ' from ' + sim.pub + ':' + sim.pubPort;
    if (sim.other) {
      // 같은 네트워크의 다른 기기가 같은 51000번 포트로 같은 곳에 연결하면, 게이트웨이는 그 기기에 다른 포트를 붙인다
      const o = arrived.find(a => a !== mine) || '', port = +(o.match(/from 198\.51\.100\.7:(\d+)$/) || [])[1];
      const two = r.other === sim.other && port > 0 && port !== 51000 && r.conntrack.includes(sim.other + ':51000->198.51.100.7:' + port) && r.conntrack.includes(c.ip + ':51000->198.51.100.7:51000');
      if (two) nat2++;
      extra = extra && two;
    }
  }
  if (JSON.stringify(sim.row) === JSON.stringify(want) && agree && extra) ok++;
  else console.log('다름: ' + key + '\n  모형 ' + sim.row.join(' / ') + ' · 마스크 ' + S(k.mask) + ' · 범위 ' + S(k.first) + '~' + S(k.last) + '\n  실행 ' + want.join(' / ') + ' · ' + JSON.stringify(r));
}
console.log('# ' + (text.match(/^# IP 주소와 서브넷: (.*)$/m) || [])[1]);
console.log('NAT 조합 ' + natN + '개 가운데, 같은 네트워크의 다른 기기가 같은 포트로 연결해 게이트웨이가 다른 포트를 붙인 것을 확인한 조합: ' + nat2);
console.log('일치 ' + ok + ' / ' + n);
