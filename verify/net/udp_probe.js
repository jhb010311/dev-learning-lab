// "TCP와 UDP" 실습의 모든 설정 조합(여덟 가지)을 실제 리눅스 커널의 TCP와 UDP로 실행한다 (Node.js net, dgram 모듈).
// 모두 Docker 네트워크 labv-udp-net(172.30.132.0/24) 안의 두 컨테이너(node:22-alpine)에서 돈다. 보내는 쪽 .10, 받는 쪽 .20, 포트 9000.
//  - 양쪽 프로그램은 udp_side.js(화면의 code(c)와 같은 구조): 'AB', 'CD', 'EF'를 0.05초 간격으로 보내고, 받는 프로그램은 세 번이 다 도착한 뒤에 읽는다.
//  - 유실(loss): 받는 쪽 컨테이너의 iptables가 'CD'를 실은 첫 패킷 하나를 버린다(INPUT, string 매치 + statistic nth).
//      TCP가 다시 보낸 'CD'는 버리지 않는다.
//  - 순서 바뀜(reorder): 보내는 쪽 컨테이너에서 'CD'를 실은 패킷에 iptables(mangle)로 표시를 하고, tc prio + netem으로 그 패킷만 150ms 늦게 내보낸다.
//      TCP가 다시 보낸 'CD'도 같은 표시를 받아 똑같이 늦는다.
//  - 받는 프로그램이 없음(recv off): 받는 쪽 컨테이너에서 9000번 포트를 듣는 프로그램을 띄우지 않는다.
//  - 보내는 쪽의 재전송 수는 커널 카운터(nstat TcpRetransSegs)의 차이로 센다.
// 사용: node verify/net/udp_probe.js  → verify/net/udp_probe.out.txt 를 다시 쓴다
// 한 줄: proto|recv|net => 연결 결과|오류 없이 끝난 보내기 횟수|보내는 쪽이 받은 오류|받는 프로그램이 읽은 덩어리(JSON 배열)|retrans=보내는 쪽 재전송|dropped=버린 패킷|delayed=늦춘 패킷
const fs = require('fs'), path = require('path'), cp = require('child_process');
const NET = 'labv-udp-net', S = '172.30.132.', N = 'labv-udp-', REPEAT = 5;
const env = Object.assign({}, process.env, { MSYS_NO_PATHCONV: '1', MSYS2_ARG_CONV_EXCL: '*' });
const sh = args => cp.execFileSync('docker', args, { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 26 });
const quiet = args => { try { return sh(args); } catch (e) { return ''; } };
const ex = (c, cmd) => sh(['exec', N + c, 'sh', '-c', cmd]);
const unix = p => p.replace(/\\/g, '/');
function cleanup() { ['snd', 'rcv'].forEach(n => quiet(['rm', '-f', N + n])); quiet(['network', 'rm', NET]); }
const pause = s => ex('snd', 'sleep ' + s);
// 'CD'를 실은 패킷: IP 20바이트 + TCP 32바이트(타임스탬프 옵션 포함) + 2바이트 = 54, IP 20 + UDP 8 + 2 = 30
const MATCH = { tcp: '-p tcp --dport 9000 -m length --length 54', udp: '-p udp --dport 9000 -m length --length 30' };

function setup() {
  sh(['network', 'create', '--subnet', S + '0/24', NET]);
  for (const [n, ip] of [['rcv', '20'], ['snd', '10']]) sh(['run', '-d', '--name', N + n, '--network', NET, '--ip', S + ip, '--cap-add', 'NET_ADMIN', '-v', unix(__dirname) + ':/probe:ro', 'node:22-alpine', 'sleep', '36000']);
  for (const n of ['rcv', 'snd']) ex(n, 'apk add --no-cache iproute2 iptables >/tmp/apk.log 2>&1');
  ex('snd', 'tc qdisc add dev eth0 root handle 1: prio && tc qdisc add dev eth0 parent 1:3 handle 30: netem delay 150ms && tc filter add dev eth0 parent 1:0 protocol ip handle 1 fw flowid 1:3');
  const pk = ex('snd', 'apk list -I 2>/dev/null | grep -E "^(iproute2|iptables)-[0-9]" | cut -d" " -f1 | tr "\\n" " "').trim();
  return 'kernel ' + ex('snd', 'uname -r').trim() + ' | node ' + ex('snd', 'node -v').trim() + ' | ' + pk + ' | 혼잡 제어 ' + ex('snd', 'sysctl -n net.ipv4.tcp_congestion_control').trim();
}

function runOne(proto, recv, mode) {
  ex('rcv', 'pkill -x node; iptables -F INPUT; rm -f /tmp/r.txt; true');
  ex('snd', 'iptables -t mangle -F OUTPUT');
  if (mode === 'loss') ex('rcv', 'iptables -A INPUT ' + MATCH[proto] + ' -m string --string CD --algo bm -m statistic --mode nth --every 1000000 --packet 0 -j DROP');
  if (mode === 'reorder') ex('snd', 'iptables -t mangle -A OUTPUT ' + MATCH[proto] + ' -m string --string CD --algo bm -j MARK --set-mark 1');
  if (recv) {
    sh(['exec', '-d', N + 'rcv', 'sh', '-c', 'node /probe/udp_side.js recv ' + proto + ' 9000 > /tmp/r.txt 2>&1']);
    let ready = false;
    for (let i = 0; i < 50 && !(ready = /LISTEN/.test(quiet(['exec', N + 'rcv', 'cat', '/tmp/r.txt']))); i++) pause(0.1);
    if (!ready) throw new Error('받는 프로그램이 뜨지 않음: ' + quiet(['exec', N + 'rcv', 'cat', '/tmp/r.txt']));
  }
  const re0 = +ex('snd', "nstat -az TcpRetransSegs | awk '/TcpRetransSegs/{print $2}'").trim();
  const tx = JSON.parse(ex('snd', 'node /probe/udp_side.js send ' + proto + ' ' + S + '20 9000').trim().split('\n').pop());
  const re1 = +ex('snd', "nstat -az TcpRetransSegs | awk '/TcpRetransSegs/{print $2}'").trim();
  let got = [];
  if (recv) {
    let txt = '';
    for (let i = 0; i < 60; i++) { txt = quiet(['exec', N + 'rcv', 'cat', '/tmp/r.txt']); if (/\{"got"/.test(txt)) break; pause(0.1); }
    got = JSON.parse(txt.split('\n').filter(l => l.startsWith('{"got"'))[0]).got;
  }
  const dropped = mode === 'loss' ? +ex('rcv', "iptables -L INPUT -v -n -x | awk '/DROP/{print $1}'").trim() : 0;
  const delayed = mode === 'reorder' ? +ex('snd', "iptables -t mangle -L OUTPUT -v -n -x | awk '/MARK/{print $1}'").trim() : 0;
  return [tx.conn, tx.sent, tx.err, JSON.stringify(got), 'retrans=' + (re1 - re0), 'dropped=' + dropped, 'delayed=' + delayed];
}

(async () => {
  cleanup();
  const out = [];
  try {
    out.push('# TCP와 UDP: ' + setup() + ' | 리눅스 컨테이너 두 개(같은 Docker 네트워크)에서 실행. 조합마다 ' + REPEAT + '번 실행해 매번 같은 결과인지 확인');
    out.push('# proto|recv|net => 연결 결과|오류 없이 끝난 보내기|보내는 쪽이 받은 오류|받는 프로그램이 읽은 덩어리|보내는 쪽 재전송|버린 패킷|늦춘 패킷');
    for (const proto of ['tcp', 'udp']) for (const recv of ['on', 'off']) for (const mode of recv === 'on' ? ['ok', 'loss', 'reorder'] : ['ok']) {
      const key = proto + '|' + recv + '|' + mode, seen = new Map();
      for (let i = 0; i < REPEAT; i++) { const r = runOne(proto, recv === 'on', mode).join('|'); seen.set(r, (seen.get(r) || 0) + 1); }
      out.push(key + ' => ' + (seen.size === 1 ? [...seen.keys()][0] : '(실행마다 다름) ' + [...seen].map(([k, n]) => k + ' x' + n).join(' // ')));
      console.log(out[out.length - 1]);
    }
  } finally { cleanup(); }
  fs.writeFileSync(path.join(__dirname, 'udp_probe.out.txt'), out.join('\n') + '\n');
})().catch(e => { console.error(e); cleanup(); process.exit(1); });
