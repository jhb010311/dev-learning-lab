// "계층 구조와 캡슐화" 실습의 모든 설정 조합(10가지)을 실제 리눅스 커널의 TCP/IP로 보내고, 전선에 나간 프레임을 tcpdump로 잡아 계층마다 머리말을 잰다.
//  - Docker 네트워크 labv-layers-net(192.168.0.0/24, --internal, Docker 쪽 브리지에는 IP 주소 없음)에 컨테이너 두 개를 실습의 주소 그대로 둔다.
//      보내는 쪽 192.168.0.10 (00:00:5e:00:53:0a), 받는 쪽 192.168.0.20 (00:00:5e:00:53:14). 이미지는 labv-netgrp-tools:1(node:22-alpine + Alpine 저장소의 tcpdump, ethtool, iproute2)
//  - 양쪽 프로그램은 layers_side.js: 보내는 쪽이 51000번 포트에서 받는 쪽 80번 포트로 정확히 <크기>바이트인 HTTP 요청을 write 한 번으로 보낸다.
//  - 조합마다 두 컨테이너의 eth0 MTU를 ip link set mtu로 바꾼다. 보내는 쪽은 ethtool로 TSO와 GSO를 꺼서(커널이 조각을 랜카드에 미루지 않게) 커널의 TCP가 나눈 그대로 잡히게 한다.
//  - 실습의 모형은 TCP 옵션이 없는 경우이므로 본 실행은 보내는 쪽의 net.ipv4.tcp_timestamps=0으로 한다. 리눅스 기본값(1, 시간 기록 옵션 12바이트)으로도 한 번씩 실행해 "# 기본 설정" 줄로 적는다.
//  - 보내는 쪽 eth0에서 tcpdump -Q out -w로 내보낸 프레임을 pcap으로 받아, 이더넷 머리말(목적지 MAC, 출발지 MAC, 종류), IPv4 머리말(IHL, 전체 길이), TCP 머리말(데이터 오프셋, 포트)을 바이트에서 직접 읽는다.
//    잡힌 프레임에는 FCS(4바이트)가 없다. 가상 이더넷(veth)에는 FCS가 없고, 실제 랜카드는 FCS를 하드웨어에서 붙이고 떼므로 패킷 분석 도구에 보이지 않는다.
// 사용: node verify/net/layers_probe.js   → verify/net/layers_probe.out.txt
// 한 줄: size|mtu => mss_opt=SYN의 MSS 옵션|segs=조각마다 데이터 크기|eth=이더넷 머리말 크기|ip=IP 머리말 크기|tcp=TCP 머리말 크기|frames=잡힌 프레임 크기|maxpkt=가장 큰 IP 패킷|mac=..|ip_addr=..|port=..|got=받는 쪽이 받은 바이트|same=받은 것과 보낸 것의 sha256이 같은가|rebuilt=잡힌 조각을 순서 번호로 이은 것이 원래 메시지와 같은가
const fs = require('fs'), path = require('path'), cp = require('child_process');
const { httpMessage, sha } = require('./layers_side.js');
const IMG = 'labv-netgrp-tools:1', N = 'labv-layers-', NET = N + 'net', REPEAT = 2;
const env = Object.assign({}, process.env, { MSYS_NO_PATHCONV: '1', MSYS2_ARG_CONV_EXCL: '*' });
const sh = (args, enc) => cp.execFileSync('docker', args, { encoding: enc || 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 26 });
const quiet = args => { try { return sh(args); } catch (e) { return ''; } };
const ex = (c, cmd) => sh(['exec', N + c, 'sh', '-c', cmd]);
const unix = p => p.replace(/\\/g, '/');
function cleanup() { ['cli', 'srv'].forEach(n => quiet(['rm', '-f', N + n])); quiet(['network', 'rm', NET]); }
function start(name, ip, mac, ts) {
  quiet(['rm', '-f', N + name]);
  sh(['run', '-d', '--name', N + name, '--cap-add', 'NET_ADMIN', '--sysctl', 'net.ipv6.conf.all.disable_ipv6=1', '--sysctl', 'net.ipv4.tcp_timestamps=' + ts,
    '--network', 'name=' + NET + ',ip=' + ip + ',mac-address=' + mac, '-v', unix(__dirname) + ':/probe:ro', IMG, 'sleep', '36000']);
}
function setup() {
  sh(['network', 'create', '--internal', '-o', 'com.docker.network.bridge.inhibit_ipv4=true', '--subnet', '192.168.0.0/24', '--gateway', '192.168.0.254', NET]);
  start('srv', '192.168.0.20', '00:00:5e:00:53:14', 1);
  sh(['exec', '-d', N + 'srv', 'sh', '-c', 'node /probe/layers_side.js server > /tmp/s.txt 2>&1']);
  const pk = ex('srv', 'apk info -v 2>/dev/null | grep -E "^(tcpdump|ethtool|iproute2)-[0-9]" | tr "\\n" " "').trim();
  return 'kernel ' + ex('srv', 'uname -r').trim() + ' | Alpine ' + ex('srv', 'cat /etc/alpine-release').trim() + ' | Node.js ' + ex('srv', 'node -v').trim() + ' | ' + pk;
}
// pcap(리틀 엔디언, 이더넷)을 프레임 목록으로
function frames(buf) {
  const out = []; let o = 24;
  while (o + 16 <= buf.length) { const len = buf.readUInt32LE(o + 8); out.push(buf.subarray(o + 16, o + 16 + len)); o += 16 + len; }
  return out.map(f => {
    const mac = x => [...f.subarray(x, x + 6)].map(b => b.toString(16).padStart(2, '0')).join(':');
    const type = f.readUInt16BE(12), ip = f.subarray(14), ihl = (ip[0] & 15) * 4, tot = ip.readUInt16BE(2), tcp = ip.subarray(ihl), doff = (tcp[12] >> 4) * 4, flags = tcp[13];
    const r = { len: f.length, eth: 14, dmac: mac(0), smac: mac(6), type, ihl, tot, src: [...ip.subarray(12, 16)].join('.'), dst: [...ip.subarray(16, 20)].join('.'), sp: tcp.readUInt16BE(0), dp: tcp.readUInt16BE(2), seq: tcp.readUInt32BE(4), doff, syn: !!(flags & 2), data: tcp.subarray(doff, tot - ihl) };
    if (r.syn) for (let i = 20; i < doff;) { const k = tcp[i]; if (k === 0) break; if (k === 1) { i++; continue; } if (k === 2) r.mssOpt = tcp.readUInt16BE(i + 2); i += tcp[i + 1]; }
    return r;
  });
}
function runOne(size, mtu) {
  for (const n of ['cli', 'srv']) ex(n, 'ip link set eth0 mtu ' + mtu);
  ex('cli', 'ethtool -K eth0 tso off gso off >/dev/null 2>&1; pkill -x tcpdump; rm -f /tmp/c.pcap /tmp/td.err; true');
  ex('srv', ': > /tmp/s.txt; true');
  sh(['exec', '-d', N + 'cli', 'sh', '-c', 'tcpdump -i eth0 -Q out -n -U -w /tmp/c.pcap "tcp port 80" 2>/tmp/td.err']);
  let ok = false; for (let i = 0; i < 50 && !(ok = /listening on/.test(quiet(['exec', N + 'cli', 'cat', '/tmp/td.err']))); i++) ex('cli', 'sleep 0.1');
  if (!ok) throw new Error('tcpdump가 뜨지 않음');
  ex('cli', 'sleep 0.5');
  const said = ex('cli', 'node /probe/layers_side.js client ' + size).trim();
  ex('cli', 'sleep 0.3; pkill -x tcpdump; sleep 0.3; true');
  const got = (ex('srv', 'cat /tmp/s.txt').match(/GOT (\d+) (\w+)/) || []);
  const fr = frames(sh(['exec', N + 'cli', 'cat', '/tmp/c.pcap'], 'buffer'));
  const syn = fr.find(f => f.syn);
  if (!syn) { console.error('SYN을 잡지 못해 다시 실행: ' + size + '|' + mtu + ' 잡힌 프레임 ' + fr.length + ', 클라이언트 ' + said); return null; }
  const data = fr.filter(f => f.data.length > 0);
  const msg = httpMessage(size), isn = syn.seq;
  const rebuilt = Buffer.concat(data.slice().sort((a, b) => ((a.seq - isn) >>> 0) - ((b.seq - isn) >>> 0)).map(f => f.data));
  const uniq = a => [...new Set(a)].join(',');
  return ['mss_opt=' + syn.mssOpt, 'segs=' + data.map(f => f.data.length).join(','), 'eth=' + uniq(data.map(f => f.eth)), 'ip=' + uniq(data.map(f => f.ihl)), 'tcp=' + uniq(data.map(f => f.doff)),
    'frames=' + data.map(f => f.len).join(','), 'maxpkt=' + Math.max(...data.map(f => f.tot)), 'ethertype=' + uniq(data.map(f => '0x' + f.type.toString(16).padStart(4, '0'))),
    'mac=' + uniq(data.map(f => f.smac + '>' + f.dmac)), 'ip_addr=' + uniq(data.map(f => f.src + '>' + f.dst)), 'port=' + uniq(data.map(f => f.sp + '>' + f.dp)),
    'got=' + (got[1] || '-'), 'same=' + (got[2] === sha(msg) && said.includes(sha(msg))), 'rebuilt=' + rebuilt.equals(msg)].join('|');
}
// 잡기를 놓친 실행(SYN이 pcap에 없음)은 세 번까지 다시 한다. 다시 한 횟수는 표준 오류로 찍는다
function retry(size, mtu) { for (let i = 0; i < 3; i++) { const r = runOne(size, mtu); if (r) return r; } throw new Error('세 번 모두 잡지 못함'); }
const COMBOS = []; for (const size of [300, 1460, 1500, 4000, 10000]) for (const mtu of [1500, 1400]) COMBOS.push([size, mtu]);
(() => {
  cleanup();
  const out = [];
  try {
    out.push('# 계층 구조와 캡슐화: ' + setup() + ' | Docker 네트워크 하나와 리눅스 컨테이너 두 개, 보내는 쪽 tcpdump -Q out. 조합마다 ' + REPEAT + '번');
    out.push('# 본 실행: 보내는 쪽 net.ipv4.tcp_timestamps=0 (TCP 옵션 없음), TSO/GSO 끔. 잡힌 프레임 크기에는 FCS 4바이트가 들어 있지 않다');
    start('cli', '192.168.0.10', '00:00:5e:00:53:0a', 0);
    for (const [size, mtu] of COMBOS) for (let r = 1; r <= REPEAT; r++) { out.push(size + '|' + mtu + ' => ' + retry(size, mtu) + '|rep=' + r); console.log(out[out.length - 1]); }
    start('cli', '192.168.0.10', '00:00:5e:00:53:0a', 1);
    for (const [size, mtu] of COMBOS) { out.push('# 기본 설정(tcp_timestamps=1) ' + size + '|' + mtu + ' => ' + retry(size, mtu)); console.log(out[out.length - 1]); }
  } finally { cleanup(); }
  fs.writeFileSync(path.join(__dirname, 'layers_probe.out.txt'), out.join('\n') + '\n');
})();
