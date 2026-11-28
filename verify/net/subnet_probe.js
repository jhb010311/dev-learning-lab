// "IP 주소와 서브넷" 실습의 모든 설정 조합(72가지)을 실제 리눅스 커널의 주소 설정, 라우팅, ARP, NAT(iptables MASQUERADE)로 실행한다.
// Docker 네트워크 세 개(Docker 쪽 브리지에는 IP 주소 없음. --internal로 만들면 Docker의 방화벽 규칙이 그 네트워크 대역 밖의 주소로 가는 프레임을 브리지에서 버린다). Docker가 준 주소는 지우고 실습의 주소를 ip addr add로 직접 넣는다.
//   labv-subnet-lan (172.30.141.0/24): 내 PC, 같은 네트워크의 다른 기기(PC2), 게이트웨이의 안쪽, 같은 네트워크에 있는 목적지(lanhost)
//   labv-subnet-int (172.30.142.0/24): 게이트웨이와 내부망의 목적지(inthost). 사설 주소로 가는 길(10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16)은 inthost로(metric 100.
//                  내 PC 쪽 네트워크가 /16일 때 그 연결된 경로가 이 길보다 먼저 쓰이게 한다)
//   labv-subnet-wan (172.30.143.0/24): 게이트웨이의 바깥쪽 198.51.100.7/24와 인터넷의 서버(inet, 198.51.100.1/24 + 203.0.113.7/32). 기본 경로는 inet으로
//   게이트웨이: ip_forward=1, iptables -t nat -A POSTROUTING -o <바깥쪽> -j MASQUERADE (바깥쪽으로 나가는 것만 주소를 바꾼다)
//   목적지 주소 192.168.0.200, 192.168.1.5, 10.20.31.7은 lanhost와 inthost 두 곳에 똑같이 둔다(/32). 어느 쪽에 도착했는지가 "직접인가, 게이트웨이를 거쳤나"를 보여 준다.
// 조합마다: 내 PC에 <ip>/<prefix> brd +, 기본 게이트웨이는 그 네트워크의 첫 번째 주소(게이트웨이 안쪽에도 같은 네트워크 주소를 넣음), ARP 캐시와 conntrack을 비운다.
//   ipcalc(Alpine의 ipcalc 1.0.3)로 네트워크, 브로드캐스트, 호스트 수를, 커널의 라우팅 표에서 연결된 네트워크와 브로드캐스트 경로를 읽는다.
//   ip route get <목적지>로 커널의 판단을 보고, 51000번 포트에서 <목적지>:443으로 TCP 연결을 연다. 내 PC의 tcpdump -Q out으로 ARP 요청과 첫 SYN의 받는 MAC을 잡는다.
//   NAT가 일어나는 조합은 같은 네트워크의 다른 기기(PC2)도 51000번 포트에서 같은 곳으로 연결해, 서버가 본 주소와 포트, 게이트웨이의 conntrack 표를 적는다.
// 사용: node verify/net/subnet_probe.js   → verify/net/subnet_probe.out.txt
const fs = require('fs'), path = require('path'), cp = require('child_process');
const IMG = 'labv-netgrp-tools:1', N = 'labv-subnet-';
const env = Object.assign({}, process.env, { MSYS_NO_PATHCONV: '1', MSYS2_ARG_CONV_EXCL: '*' });
const sh = args => cp.execFileSync('docker', args, { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 26 });
const quiet = args => { try { return sh(args); } catch (e) { return (e.stdout || '') + (e.stderr || ''); } };
const ex = (c, cmd) => sh(['exec', N + c, 'sh', '-c', cmd]);
const exq = (c, cmd) => quiet(['exec', N + c, 'sh', '-c', cmd]);
const unix = p => p.replace(/\\/g, '/');
const NETS = { lan: '172.30.141', int: '172.30.142', wan: '172.30.143' };
const BOX = { pc: ['lan'], pc2: ['lan'], gw: ['lan', 'int', 'wan'], lanhost: ['lan'], inthost: ['int'], inet: ['wan'] };
const DESTS = ['192.168.0.200', '192.168.1.5', '10.20.31.7'];
const num = ip => ip.split('.').reduce((n, p) => n * 256 + +p, 0), str = n => [Math.floor(n / 16777216), Math.floor(n / 65536) % 256, Math.floor(n / 256) % 256, n % 256].join('.');
const dev = {}, macOf = {};
function cleanup() { Object.keys(BOX).forEach(k => quiet(['rm', '-f', N + k])); Object.keys(NETS).forEach(n => quiet(['network', 'rm', N + n])); }
function setup() {
  for (const [n, p] of Object.entries(NETS)) sh(['network', 'create', '-o', 'com.docker.network.bridge.inhibit_ipv4=true', '--subnet', p + '.0/24', '--gateway', p + '.254', N + n]);
  for (const [k, nets] of Object.entries(BOX)) {
    const args = ['run', '-d', '--name', N + k, '--hostname', k, '--cap-add', 'NET_ADMIN', '--sysctl', 'net.ipv6.conf.all.disable_ipv6=1', '--sysctl', 'net.ipv4.ip_forward=' + (k === 'gw' ? 1 : 0), '-v', unix(__dirname) + ':/probe:ro'];
    nets.forEach(n => args.push('--network', N + n));
    sh(args.concat([IMG, 'sleep', '36000']));
    dev[k] = {};
    for (const l of ex(k, 'ip -br -4 addr').split('\n')) { const m = l.match(/^(\S+?)(@\S+)?\s+\S+\s+([\d.]+)\//); if (m) for (const [n, p] of Object.entries(NETS)) if (m[3].startsWith(p + '.')) dev[k][n] = { if: m[1], ip: m[3] }; }
    for (const n of nets) macOf[ex(k, 'cat /sys/class/net/' + dev[k][n].if + '/address').trim()] = k;
  }
  const G = dev.gw;
  // LAN에 있는 기기들은 Docker가 준 주소를 지운다(조합마다 실습의 주소를 넣는다)
  for (const k of ['pc', 'pc2', 'lanhost']) ex(k, 'ip addr flush dev ' + dev[k].lan.if);
  ex('gw', 'ip addr flush dev ' + G.lan.if + '; ip addr flush dev ' + G.wan.if + '; ip addr add 198.51.100.7/24 dev ' + G.wan.if + '; ip route replace default via 198.51.100.1 dev ' + G.wan.if +
    '; for r in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16; do ip route replace $r via ' + dev.inthost.int.ip + ' metric 100; done; iptables -t nat -A POSTROUTING -o ' + G.wan.if + ' -j MASQUERADE');
  ex('lanhost', DESTS.map(d => 'ip addr add ' + d + '/32 dev ' + dev.lanhost.lan.if).join('; ') + '; ip route replace default dev ' + dev.lanhost.lan.if);
  ex('inthost', DESTS.map(d => 'ip addr add ' + d + '/32 dev ' + dev.inthost.int.if).join('; ') + '; ip route replace default via ' + G.int.ip);
  ex('inet', 'ip addr flush dev ' + dev.inet.wan.if + '; ip addr add 198.51.100.1/24 dev ' + dev.inet.wan.if + '; ip addr add 203.0.113.7/32 dev ' + dev.inet.wan.if);
  for (const k of ['lanhost', 'inthost', 'inet']) sh(['exec', '-d', N + k, 'sh', '-c', 'node /probe/subnet_side.js listen >> /tmp/l.txt 2>&1']);
  const pk = ex('gw', 'apk info -v 2>/dev/null | grep -E "^(iproute2|iptables|conntrack-tools|ipcalc|tcpdump)-[0-9]" | tr "\\n" " "').trim();
  return 'kernel ' + ex('gw', 'uname -r').trim() + ' | Alpine ' + ex('gw', 'cat /etc/alpine-release').trim() + ' | Node.js ' + ex('gw', 'node -v').trim() + ' | ' + pk + ' | ' + ex('gw', 'iptables -V').trim();
}
function runOne(ip, prefix, dest) {
  const p = +prefix, size = 2 ** (32 - p), net = Math.floor(num(ip) / size) * size, gw = str(net + 1), hosts = size - 2;
  const other = hosts > 2 ? str(net + 2 === num(ip) ? net + 3 : net + 2) : '';
  const L = d => dev[d].lan.if;
  for (const k of ['lanhost', 'inthost', 'inet']) ex(k, ': > /tmp/l.txt; ip neigh flush all');
  ex('gw', 'ip addr flush dev ' + L('gw') + '; ip addr add ' + gw + '/' + p + ' brd + dev ' + L('gw') + '; ip neigh flush all; conntrack -F >/dev/null 2>&1; true');
  ex('pc', 'pkill -x tcpdump; ip addr flush dev ' + L('pc') + '; ip addr add ' + ip + '/' + p + ' brd + dev ' + L('pc') + '; ip route replace default via ' + gw + '; ip neigh flush all; rm -f /tmp/td.*; true');
  ex('pc2', 'ip addr flush dev ' + L('pc2') + (other ? '; ip addr add ' + other + '/' + p + ' brd + dev ' + L('pc2') + '; ip route replace default via ' + gw : '') + '; ip neigh flush all; true');
  // 주소 계산: ipcalc와 커널
  const ic = ex('pc', 'ipcalc ' + ip + '/' + p), g = re => (ic.match(re) || [])[1];
  const kRoute = ex('pc', 'ip -4 route show dev ' + L('pc') + ' proto kernel').trim().split(/\s+/)[0];
  const kBrd = (ex('pc', 'ip -4 addr show dev ' + L('pc')).match(/brd ([\d.]+)/) || [])[1];
  const kBcRoute = (ex('pc', 'ip -4 route show table local type broadcast dev ' + L('pc')).match(/broadcast ([\d.]+)/) || [])[1];
  const route = ex('pc', 'ip route get ' + dest).split('\n')[0].trim().replace(/\s+uid \d+/, '');
  sh(['exec', '-d', N + 'pc', 'sh', '-c', 'tcpdump -i ' + L('pc') + ' -Q out -e -n -l "arp or (tcp dst port 443 and tcp[tcpflags] & tcp-syn != 0)" > /tmp/td.txt 2>/tmp/td.err']);
  let ok = false; for (let i = 0; i < 50 && !(ok = /listening on/.test(exq('pc', 'cat /tmp/td.err'))); i++) ex('pc', 'sleep 0.1');
  if (!ok) throw new Error('tcpdump가 뜨지 않음');
  const said = ex('pc', 'node /probe/subnet_side.js connect ' + dest).trim();
  let said2 = '-';
  const wan = dest === '203.0.113.7';
  if (other && wan) said2 = ex('pc2', 'node /probe/subnet_side.js connect ' + dest).trim();
  ex('pc', 'sleep 0.3; pkill -x tcpdump; sleep 0.2; true');
  const td = ex('pc', 'cat /tmp/td.txt').split('\n');
  const arp = td.map(l => (l.match(/Request who-has ([\d.]+)/) || [])[1]).filter(Boolean);
  const synL = td.find(l => /> [\d.]+\.443: Flags \[S\]/.test(l)) || '', synMac = (synL.match(/^\S+ ([0-9a-f:]{17}) > ([0-9a-f:]{17})/) || [])[2];
  const arrived = [];
  for (const k of ['lanhost', 'inthost', 'inet']) for (const l of ex(k, 'cat /tmp/l.txt').split('\n')) { const m = l.match(/^ACCEPT (\S+) (\S+)$/); if (m) arrived.push(k + ' ' + m[1] + ' from ' + m[2]); }
  const ct = wan ? ex('gw', 'conntrack -L -p tcp --dport 443 2>/dev/null').trim().split('\n').filter(Boolean).map(l => {
    const m = l.match(/src=([\d.]+) dst=([\d.]+) sport=(\d+) dport=(\d+).*?src=([\d.]+) dst=([\d.]+) sport=(\d+) dport=(\d+)/); return m ? m[1] + ':' + m[3] + '->' + m[6] + ':' + m[8] + ' (상대 ' + m[2] + ':' + m[4] + ')' : l;
  }).sort().join(', ') : '-';
  return ['net=' + g(/Network:\s+(\S+)/), 'brd=' + g(/Broadcast:\s+(\S+)/), 'hosts=' + g(/Hosts\/Net:\s+(\d+)/), 'hostmin=' + g(/HostMin:\s+(\S+)/), 'hostmax=' + g(/HostMax:\s+(\S+)/), 'mask=' + g(/Netmask:\s+(\S+)/),
    'kroute=' + kRoute, 'kbrd=' + kBrd, 'kbcroute=' + kBcRoute, 'route=' + route, 'arp=' + arp.join(','), 'syn_to=' + (macOf[synMac] || synMac || '-'), 'client=' + said,
    'arrived=' + arrived.join(', '), 'other=' + (other || '-'), 'client2=' + said2, 'conntrack=' + ct, 'gw=' + gw].join('|');
}
(() => {
  cleanup();
  const out = [];
  try {
    out.push('# IP 주소와 서브넷: ' + setup() + ' | Docker 네트워크 세 개와 리눅스 컨테이너 여섯 개');
    out.push('# ip|prefix|dest => ipcalc의 값|커널의 연결된 네트워크, 브로드캐스트|ip route get|내 PC가 보낸 ARP 요청|첫 SYN의 받는 MAC 주인|도착한 곳과 보낸 쪽 주소:포트|PC2|게이트웨이의 conntrack');
    for (const ip of ['192.168.0.10', '192.168.0.130', '10.20.30.42']) for (const p of ['16', '23', '24', '25', '26', '30']) for (const d of ['192.168.0.200', '192.168.1.5', '10.20.31.7', '203.0.113.7']) {
      out.push(ip + '|' + p + '|' + d + ' => ' + runOne(ip, p, d)); console.log(out[out.length - 1]);
    }
  } finally { cleanup(); }
  fs.writeFileSync(path.join(__dirname, 'subnet_probe.out.txt'), out.join('\n') + '\n');
})();
