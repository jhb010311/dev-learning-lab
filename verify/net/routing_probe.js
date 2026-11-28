// "스위치와 라우터" 실습의 모든 설정 조합(18가지)을 실제 리눅스 커널의 라우팅, ARP, TTL 처리로 실행한다.
// Docker 네트워크 세 개를 실습의 주소 그대로 만든다: labv-routing-a 192.168.1.0/24, -b 192.168.2.0/24, -c 192.168.3.0/24.
//  - inhibit_ipv4로 Docker 쪽 브리지에는 IP 주소를 주지 않는다. 그래서 각 네트워크에는 아래 컨테이너만 있다. (--internal로 만들면 Docker의 방화벽 규칙이
//    다른 대역으로 가는 프레임을 브리지에서 버려 라우터 컨테이너가 받지 못한다. 확인함)
//    Docker의 브리지(리눅스 bridge)가 스위치 역할을 한다.
//  - 컨테이너 여섯 개(labv-netgrp-tools:1 = node:22-alpine + Alpine 3.24 저장소의 iproute2, iputils-ping, tcpdump, traceroute):
//      PC A 192.168.1.10 (00:00:5e:00:53:0a), PC B 192.168.1.20 (…:0b), 기본 게이트웨이 192.168.1.1
//      라우터 R1 192.168.1.1 (…:11) + 192.168.2.1 (…:12), ip_forward=1, 192.168.3.0/24는 192.168.2.2로
//      서버 C 192.168.2.30 (…:0c), 기본 게이트웨이 192.168.2.1
//      라우터 R2 192.168.2.2 (…:21) + 192.168.3.1 (…:22), ip_forward=1, 기본 경로는 192.168.2.1로
//      서버 D 192.168.3.40 (…:0d), 기본 게이트웨이 192.168.3.1
//  - 조합마다 모든 컨테이너의 ARP 캐시를 비우고(ip neigh flush all), "ARP 캐시 있음"이면 같은 곳으로 ping을 한 번 먼저 보내 캐시를 채운다.
//    그다음 PC A에서 ip route get으로 커널의 판단을 보고, ping -c 1 -t <TTL>로 IP 패킷(ICMP echo request) 하나를 보낸다.
//  - 모든 컨테이너의 모든 인터페이스에서 tcpdump -Q out(그 장치가 내보낸 프레임만)으로 ARP와 ICMP를 잡는다. 프레임 하나는 보낸 장치에서 한 번만 찍힌다.
//    시험 ping을 보내기 직전부터 끝난 뒤 1초까지만 센다(리눅스가 몇 초 뒤 캐시를 확인하려고 보내는 유니캐스트 ARP는 이 구간 밖이다).
// 사용: node verify/net/routing_probe.js   → verify/net/routing_probe.out.txt (조합마다 REPEAT번)
// 한 줄: dst|ttl|arp => 판단|첫 프레임의 받는 MAC 주인|ARP 요청 수|결과|끝났을 때 TTL|프레임들|IP 주소가 끝까지 같은가|ICMP 시간 초과가 PC A에 닿았나|그때 추가된 ARP 요청 수|route=ip route get|ping=ping 요약|arp=ARP 요청들
const fs = require('fs'), path = require('path'), cp = require('child_process');
const IMG = 'labv-netgrp-tools:1', N = 'labv-routing-', REPEAT = 2;
const env = Object.assign({}, process.env, { MSYS_NO_PATHCONV: '1', MSYS2_ARG_CONV_EXCL: '*' });
const sh = args => cp.execFileSync('docker', args, { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 26 });
const quiet = args => { try { return sh(args); } catch (e) { return (e.stdout || '') + (e.stderr || ''); } };
const ex = (c, cmd) => sh(['exec', N + c.toLowerCase(), 'sh', '-c', cmd]);
const exq = (c, cmd) => quiet(['exec', N + c.toLowerCase(), 'sh', '-c', cmd]);
const NETS = { a: '192.168.1', b: '192.168.2', c: '192.168.3' };
const DEV = {
  A: { ifs: [['a', '192.168.1.10', '0a']], routes: ['default via 192.168.1.1'] },
  B: { ifs: [['a', '192.168.1.20', '0b']], routes: ['default via 192.168.1.1'] },
  R1: { router: true, ifs: [['a', '192.168.1.1', '11'], ['b', '192.168.2.1', '12']], routes: ['192.168.3.0/24 via 192.168.2.2'] },
  C: { ifs: [['b', '192.168.2.30', '0c']], routes: ['default via 192.168.2.1'] },
  R2: { router: true, ifs: [['b', '192.168.2.2', '21'], ['c', '192.168.3.1', '22']], routes: ['default via 192.168.2.1'] },
  D: { ifs: [['c', '192.168.3.40', '0d']], routes: ['default via 192.168.3.1'] },
};
const NOW = 'node -e "console.log(Date.now() / 1000)"';   // busybox의 date는 %N(나노초)을 지원하지 않는다
const TARGET = { b: '192.168.1.20', c: '192.168.2.30', d: '192.168.3.40' };
const OWNER = {}; for (const [k, d] of Object.entries(DEV)) for (const i of d.ifs) OWNER['00:00:5e:00:53:' + i[2]] = k;

function cleanup() { Object.keys(DEV).forEach(k => quiet(['rm', '-f', N + k.toLowerCase()])); Object.keys(NETS).forEach(n => quiet(['network', 'rm', N + n])); }
function setup() {
  for (const [n, p] of Object.entries(NETS)) sh(['network', 'create', '-o', 'com.docker.network.bridge.inhibit_ipv4=true', '--subnet', p + '.0/24', '--gateway', p + '.254', N + n]);
  for (const [k, d] of Object.entries(DEV)) {
    const args = ['run', '-d', '--name', N + k.toLowerCase(), '--hostname', k, '--cap-add', 'NET_ADMIN', '--sysctl', 'net.ipv6.conf.all.disable_ipv6=1', '--sysctl', 'net.ipv4.ip_forward=' + (d.router ? 1 : 0)];
    for (const [n, ip, m] of d.ifs) args.push('--network', 'name=' + N + n + ',ip=' + ip + ',mac-address=00:00:5e:00:53:' + m);
    sh(args.concat([IMG, 'sleep', '36000']));
    // 인터페이스 이름을 IP 주소로 찾아 둔다
    d.dev = {}; for (const l of ex(k, 'ip -br -4 addr').split('\n')) { const m = l.match(/^(\S+?)(@\S+)?\s+\S+\s+([\d.]+)\//); if (m) d.dev[m[3]] = m[1]; }
    for (const r of d.routes) ex(k, 'ip route replace ' + r);
  }
  const ver = ex('A', 'uname -r').trim(), pk = ex('A', 'apk info -v 2>/dev/null | grep -E "^(iproute2|iputils-ping|tcpdump|traceroute)-[0-9]" | tr "\\n" " "').trim();
  return 'kernel ' + ver + ' | Alpine ' + ex('A', 'cat /etc/alpine-release').trim() + ' | ' + pk;
}

// tcpdump -e -v 출력(두 줄로 나뉜 것을 합침)을 프레임 목록으로
function parse(dev, txt) {
  const out = [], lines = txt.split('\n');
  let cur = null;
  for (const l of lines) {
    if (/^\d+\.\d+ /.test(l)) { if (cur) out.push(cur); cur = l; } else if (cur && l.trim()) cur += ' ' + l.trim();
  }
  if (cur) out.push(cur);
  return out.map(s => {
    const m = s.match(/^(\d+\.\d+) ([0-9a-f:]{17}) > ([0-9a-f:]{17}), ethertype (\S+)/); if (!m) return null;
    const f = { t: +m[1], dev, sm: m[2], dm: m[3], arp: m[4] === 'ARP' };
    if (f.arp) { const q = s.match(/Request who-has ([\d.]+)(?: \([^)]*\))? tell ([\d.]+)/); f.req = !!q; if (q) { f.ask = q[1]; f.tell = q[2]; } }
    else {
      const ip = s.match(/ttl (\d+),.*?\) ([\d.]+) > ([\d.]+): ICMP (.*?)(,|$)/);
      if (ip) { f.ttl = +ip[1]; f.src = ip[2]; f.dst = ip[3]; f.icmp = ip[4]; }
    }
    return f;
  }).filter(Boolean);
}

function runOne(dst, ttl, cached) {
  const to = TARGET[dst];
  for (const k of Object.keys(DEV)) ex(k, 'pkill -x tcpdump; pkill -x ping; ip neigh flush all; rm -f /tmp/td_*.txt; true');
  for (const [k, d] of Object.entries(DEV)) for (const dv of Object.values(d.dev))
    sh(['exec', '-d', N + k.toLowerCase(), 'sh', '-c', 'tcpdump -i ' + dv + ' -Q out -e -n -tt -v -l "arp or icmp" > /tmp/td_' + dv + '.txt 2>/tmp/td_' + dv + '.err']);
  for (const [k, d] of Object.entries(DEV)) for (const dv of Object.values(d.dev)) {
    let ok = false; for (let i = 0; i < 50 && !(ok = /listening on/.test(exq(k, 'cat /tmp/td_' + dv + '.err'))); i++) ex(k, 'sleep 0.1');
    if (!ok) throw new Error('tcpdump가 뜨지 않음 ' + k + ' ' + dv);
  }
  if (cached) exq('A', 'ping -n -c 1 -W 2 ' + to + ' >/dev/null');
  const route = ex('A', 'ip route get ' + to).split('\n')[0].trim();
  // 시험 ping: 직전과 직후의 시각을 PC A에서 잰다(모든 컨테이너가 같은 커널 시계를 쓴다)
  const res = ex('A', NOW + '; ping -n -c 1 -W 2 -t ' + ttl + ' ' + to + ' 2>&1; ' + NOW).trim().split('\n');
  const t1 = +res[0], t2 = +res[res.length - 1], said = res.slice(1, -1).filter(l => /bytes from|Time to live|packets transmitted/.test(l)).map(l => l.trim()).join(' / ');
  ex('A', 'sleep 1');
  for (const k of Object.keys(DEV)) ex(k, 'pkill -x tcpdump; true');
  ex('A', 'sleep 0.3');
  let fr = [];
  for (const [k, d] of Object.entries(DEV)) for (const dv of Object.values(d.dev)) fr = fr.concat(parse(k, ex(k, 'cat /tmp/td_' + dv + '.txt')));
  fr = fr.filter(f => f.t >= t1 && f.t <= t2 + 1.0).sort((a, b) => a.t - b.t);
  const arps = fr.filter(f => f.arp && f.req), req = fr.filter(f => !f.arp && f.icmp === 'echo request' && f.src === '192.168.1.10' && f.dst === to);
  const reply = fr.find(f => !f.arp && f.icmp === 'echo reply' && f.dev === dst.toUpperCase());
  const tex = fr.filter(f => !f.arp && /time exceeded/.test(f.icmp || ''));
  const frames = req.map(f => f.dev + '>' + OWNER[f.dm] + ' ' + f.sm.slice(-2).toUpperCase() + '>' + f.dm.slice(-2).toUpperCase() + ' ttl' + f.ttl);
  const dropper = tex.length ? tex[0].dev : '';
  const result = reply ? 'delivered' : dropper ? 'dropped at ' + dropper : 'lost';
  const endTtl = reply ? req[req.length - 1].ttl : 0;
  const icmpAtA = tex.length > 0 && OWNER[tex[tex.length - 1].dm] === 'A' && tex[tex.length - 1].dst === '192.168.1.10';
  const icmpArp = tex.length ? arps.filter(a => a.t > tex[0].t).length : 0;
  const ipSame = req.length > 0 && req.every(f => f.src === '192.168.1.10' && f.dst === to);
  return [/ via /.test(route) ? 'gateway' : 'direct', req.length ? OWNER[req[0].dm] : '-', arps.length, result, endTtl, frames.join('; '), ipSame,
    reply ? '-' : icmpAtA, reply ? '-' : icmpArp, 'route=' + route, 'ping=' + said, 'arp=' + arps.map(a => a.dev + ' who-has ' + a.ask + (a.dm === 'ff:ff:ff:ff:ff:ff' ? '' : ' (유니캐스트)')).join(', ')].join('|');
}

(() => {
  cleanup();
  const out = [];
  try {
    out.push('# 스위치와 라우터: ' + setup() + ' | Docker 네트워크 세 개와 리눅스 컨테이너 여섯 개(라우터 두 대는 ip_forward=1인 컨테이너). 조합마다 ' + REPEAT + '번');
    out.push('# dst|ttl|arp => 판단|첫 프레임의 받는 MAC 주인|ARP 요청|결과|끝났을 때 TTL|프레임(구간 보내는MAC>받는MAC TTL)|IP 그대로|ICMP가 PC A에 닿음|그때 추가 ARP|ip route get|ping 출력|ARP 요청');
    for (const dst of ['b', 'c', 'd']) for (const ttl of [64, 2, 1]) for (const arp of [false, true]) for (let r = 1; r <= REPEAT; r++) {
      out.push(dst + '|' + ttl + '|' + (arp ? 'cached' : 'empty') + ' => ' + runOne(dst, ttl, arp) + '|rep=' + r);
      console.log(out[out.length - 1]);
    }
    // 실습의 쓰임에 나오는 traceroute: TTL을 1부터 늘려 보내며 시간 초과를 돌려준 라우터를 적는다
    for (const k of Object.keys(DEV)) ex(k, 'ip neigh flush all');
    out.push('# traceroute -n -q 1 -w 1 192.168.3.40 (PC A에서): ' + ex('A', 'traceroute -n -q 1 -w 1 192.168.3.40 2>&1').trim().split('\n').map(l => l.trim().replace(/\s+[\d.]+ ms/, '')).join(' / '));
    console.log(out[out.length - 1]);
  } finally { cleanup(); }
  fs.writeFileSync(path.join(__dirname, 'routing_probe.out.txt'), out.join('\n') + '\n');
})();
