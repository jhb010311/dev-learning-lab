// "TCP 연결과 재전송" 실습의 모든 설정 조합(TCP 3가지 + UDP 2가지)을 실제 리눅스 커널의 TCP와 UDP로 실행한다.
// 모두 Docker 네트워크 labv-tcp-net(172.30.130.0/24) 안의 두 컨테이너(eclipse-temurin:21-jre, JDK 21)에서 돈다. 클라이언트 .10, 서버 .20, 포트 9000.
//  - 양쪽 프로그램은 TcpProbe.java(화면의 code(c)와 같은 구조): "안녕", "하세", "요"를 0.05초 간격으로 보낸다(UTF-8로 6, 6, 3바이트).
//  - SYN 유실: 서버 컨테이너의 iptables가 들어오는 첫 SYN 하나를 버린다. 다시 온 SYN은 버리지 않는다.
//  - 두 번째 조각 유실: 서버 컨테이너의 iptables가 "하세"(UTF-8 ed 95 98 ec 84 b8)를 실은 첫 패킷 하나를 버린다.
//  - 클라이언트 컨테이너의 tcpdump로 오간 패킷을 모두 적는다. 클라이언트가 내보낸 패킷은 서버에서 버려지기 전에 찍히므로, 같은 패킷이 두 번 찍히면 재전송이다.
//    순서 번호는 양쪽의 처음 번호(ISN)를 0으로 놓은 상대값으로 바꾼다(화면은 클라이언트 100, 서버 300에서 시작한다고 놓은 예).
// 사용: node verify/net/tcp_probe.js     결과는 verify/net/tcp_probe.out.txt (조합마다 REPEAT번 실행해 같은지 본다)
// 한 줄: proto|loss => got=받은 쪽이 받은 글|retrans=클라이언트가 다시 보낸 패킷 수|nstat=커널 재전송 카운터 차이|dropped=버린 패킷|syn_gap=두 SYN 사이 ms|trace=오간 패킷
const fs = require('fs'), path = require('path'), cp = require('child_process');
const NET = 'labv-tcp-net', S = '172.30.130.', N = 'labv-tcp-', CLI = S + '10', SRV = S + '20', REPEAT = 3;
const ROOT = path.join(__dirname, '..', '..'), OUTDIR = path.join(ROOT, 'verify', 'out', 'tcp'), J = 'E:/dev/jdk-21.0.12.1+1/bin/';
const env = Object.assign({}, process.env, { MSYS_NO_PATHCONV: '1', MSYS2_ARG_CONV_EXCL: '*' });
const sh = args => cp.execFileSync('docker', args, { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 26 });
const quiet = args => { try { return sh(args); } catch (e) { return ''; } };
const ex = (c, cmd) => sh(['exec', N + c, 'sh', '-c', cmd]);
const unix = p => p.replace(/\\/g, '/');
function cleanup() { ['cli', 'srv'].forEach(n => quiet(['rm', '-f', N + n])); quiet(['network', 'rm', NET]); }
const DROP = { syn: '-p tcp --dport 9000 --tcp-flags SYN,ACK SYN', data: '-m string --hex-string "|ed9598ec84b8|" --algo bm' };

function setup() {
  fs.mkdirSync(OUTDIR, { recursive: true });
  cp.execFileSync(J + 'javac', ['-encoding', 'UTF-8', '-d', OUTDIR, path.join(__dirname, 'TcpProbe.java')]);
  sh(['network', 'create', '--subnet', S + '0/24', NET]);
  for (const [n, ip] of [['srv', SRV], ['cli', CLI]]) sh(['run', '-d', '--name', N + n, '--network', NET, '--ip', ip, '--cap-add', 'NET_ADMIN', '-v', unix(OUTDIR) + ':/probe:ro', 'eclipse-temurin:21-jre', 'sleep', '36000']);
  for (const n of ['srv', 'cli']) ex(n, '(apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq iproute2 iptables tcpdump) >/tmp/apt.log 2>&1 || { tail -5 /tmp/apt.log; exit 9; }');
  const pk = ex('cli', "dpkg-query -W -f '${Package} ${Version}, ' iproute2 iptables tcpdump").trim();
  return 'kernel ' + ex('cli', 'uname -r').trim() + ' | ' + ex('cli', 'java -version 2>&1 | head -1').trim() + ' | ' + pk + ' (Ubuntu ' + ex('cli', '. /etc/os-release; echo $VERSION_ID').trim() + ' 저장소) | 혼잡 제어 ' + ex('cli', 'sysctl -n net.ipv4.tcp_congestion_control').trim();
}

// tcpdump 한 줄을 읽어 방향, 플래그, 순서 번호, ACK 번호, SACK, 길이로 나눈다
function parse(txt, proto) {
  const pk = [];
  for (const l of txt.split('\n')) {
    const m = l.match(/^(\d+\.\d+) IP (\S+)\.(\d+) > (\S+)\.(\d+): (.*)$/); if (!m) continue;
    const dir = m[2] === CLI ? 'C>S' : 'S>C', rest = m[6];
    if (proto === 'udp') { pk.push({ t: +m[1] * 1000, dir, udp: true, len: +(rest.match(/length (\d+)/) || [])[1] }); continue; }
    const g = re => { const x = rest.match(re); return x ? x : null; };
    pk.push({ t: +m[1] * 1000, dir, flags: g(/Flags \[([^\]]*)\]/)[1], seq: g(/seq (\d+)(?::(\d+))?/), ack: g(/ack (\d+)/), sack: g(/sack 1 \{(\d+):(\d+)\}/), len: +g(/length (\d+)/)[1] });
  }
  if (proto === 'udp') return { trace: pk.map(p => p.dir + ' UDP len=' + p.len), retrans: 0, synGap: '-' };
  const syn = pk.find(p => p.dir === 'C>S' && p.flags === 'S'), sa = pk.find(p => p.dir === 'S>C' && p.flags === 'S.');
  const isn = { 'C>S': +syn.seq[1], 'S>C': sa ? +sa.seq[1] : 0 }, other = { 'C>S': 'S>C', 'S>C': 'C>S' };
  const rel = (n, d) => ((+n - isn[d]) >>> 0);
  const seen = new Set(); let retrans = 0;
  const trace = pk.map(p => {
    let s = p.dir + ' ' + p.flags;
    if (p.flags.includes('S') && p.dir === 'C>S') s = 'C>S SYN';
    else if (p.flags.includes('S')) s = 'S>C SYN+ACK ack=' + rel(p.ack[1], 'C>S');
    else {
      if (p.len > 0) s += ' seq=' + rel(p.seq[1], p.dir) + ' len=' + p.len;
      if (p.flags.includes('F')) s += ' FIN';
      if (p.ack) s += ' ack=' + rel(p.ack[1], other[p.dir]);
      if (p.sack) s += ' sack=' + rel(p.sack[1], other[p.dir]) + '-' + rel(p.sack[2], other[p.dir]);
    }
    const key = p.dir === 'C>S' && (p.flags === 'S' || p.len > 0) ? p.flags + (p.len > 0 ? ' ' + rel(p.seq[1], p.dir) + ' ' + p.len : '') : null;
    if (key) { if (seen.has(key)) retrans++; seen.add(key); }
    return s;
  });
  const syns = pk.filter(p => p.dir === 'C>S' && p.flags === 'S');
  return { trace, retrans, synGap: syns.length > 1 ? Math.round(syns[1].t - syns[0].t) : '-' };
}

function runOne(proto, loss) {
  ex('srv', 'pkill -x java; iptables -F INPUT; rm -f /tmp/s.txt; true');
  ex('cli', 'pkill -x tcpdump; rm -f /tmp/td.txt; true');
  if (loss !== 'none') ex('srv', 'iptables -A INPUT ' + (proto === 'udp' ? '-p udp --dport 9000 ' : '-p tcp --dport 9000 ') + (loss === 'syn' ? '--tcp-flags SYN,ACK SYN' : DROP.data) + ' -m statistic --mode nth --every 1000000 --packet 0 -j DROP');
  sh(['exec', '-d', N + 'srv', 'sh', '-c', 'java -cp /probe TcpProbe server ' + proto + ' 9000 > /tmp/s.txt 2>&1']);
  let ready = false;
  for (let i = 0; i < 80 && !(ready = /LISTEN/.test(quiet(['exec', N + 'srv', 'cat', '/tmp/s.txt']))); i++) ex('cli', 'sleep 0.1');
  if (!ready) throw new Error('서버가 뜨지 않음');
  sh(['exec', '-d', N + 'cli', 'sh', '-c', 'tcpdump -i eth0 -n -tt -l -S "host ' + SRV + ' and port 9000" > /tmp/td.txt 2>/dev/null']);
  ex('cli', 'sleep 0.5');
  const re0 = +ex('cli', "nstat -az TcpRetransSegs | awk '/TcpRetransSegs/{print $2}'").trim();
  const said = ex('cli', 'java -cp /probe TcpProbe client ' + proto + ' ' + SRV + ' 9000').trim();
  let got = '';
  for (let i = 0; i < 60; i++) { const t = quiet(['exec', N + 'srv', 'cat', '/tmp/s.txt']); if (/GOT /.test(t)) { got = t.split('\n').find(l => l.startsWith('GOT ')).slice(4); break; } ex('cli', 'sleep 0.2'); }
  const re1 = +ex('cli', "nstat -az TcpRetransSegs | awk '/TcpRetransSegs/{print $2}'").trim();
  ex('cli', 'sleep 0.3; pkill -x tcpdump; sleep 0.2; true');
  const dropped = loss !== 'none' ? +ex('srv', "iptables -L INPUT -v -n -x | awk '/DROP/{print $1}'").trim() : 0;
  const r = parse(ex('cli', 'cat /tmp/td.txt'), proto);
  const udpStat = proto === 'udp' ? '|srv=' + ex('srv', "nstat -az UdpInDatagrams UdpNoPorts UdpInErrors UdpRcvbufErrors | awk 'NR>1{printf \"%s=%s \", $1, $2}'; ss -uanp | grep 9000 | tr -s ' '").trim() : '';
  return ['got=' + got, 'retrans=' + r.retrans, 'nstat=' + (re1 - re0), 'dropped=' + dropped, 'syn_gap=' + r.synGap, 'client=' + said.replace(/\n/g, ' '), 'trace=' + r.trace.join(', ') + udpStat];
}

(async () => {
  cleanup();
  const out = [];
  try {
    out.push('# TCP 연결과 재전송: ' + setup() + ' | 리눅스 컨테이너 두 개(같은 Docker 네트워크)에서 실행. 조합마다 ' + REPEAT + '번 실행');
    out.push('# proto|loss => 받은 글|클라이언트 재전송(캡처)|커널 재전송 카운터|버린 패킷|SYN 간격(ms)|클라이언트 출력|오간 패킷(순서 번호는 상대값)');
    for (const [proto, loss] of [['tcp', 'none'], ['tcp', 'syn'], ['tcp', 'data'], ['udp', 'none'], ['udp', 'data']].filter(x => !process.argv[2] || x[0] === process.argv[2])) {
      for (let rep = 1; rep <= REPEAT; rep++) { out.push(proto + '|' + loss + ' => ' + runOne(proto, loss).join('|') + '|rep=' + rep); console.log(out[out.length - 1]); }
    }
  } finally { cleanup(); }
  fs.writeFileSync(path.join(__dirname, 'tcp_probe.out.txt'), out.join('\n') + '\n');
})().catch(e => { console.error(e); cleanup(); process.exit(1); });
