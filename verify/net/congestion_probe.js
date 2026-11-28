// "흐름 제어와 혼잡 제어" 실습의 설정 조합을 실제 리눅스 커널의 TCP로 실행한다.
// 모두 Docker 네트워크 labv-congestion-net(172.30.134.0/24) 안의 두 컨테이너(node:22-alpine)에서 돈다.
//  - 보내는 쪽(.10): 혼잡 제어를 reno로 고르고(컨테이너의 네트워크 네임스페이스 sysctl net.ipv4.tcp_congestion_control=reno, 기본은 cubic),
//      받는 쪽으로 가는 경로에 처음 혼잡 윈도 1(ip route ... initcwnd 1, 기본 10)과 처음 문턱값(ssthresh lock N, 기본은 무한대)을 건다.
//      경로의 문턱값은 tcp_metrics 항목이 있을 때만 쓰이므로(net.ipv4.tcp_no_ssthresh_metrics_save=0) 조합마다 짧은 연결을 한 번 먼저 맺어 항목을 만든다.
//      꼬리 유실 탐지(TLP)는 끈다(net.ipv4.tcp_early_retrans=0, 기본 3). 켜 두면 타임아웃 전에 조각 하나를 먼저 보내 보는 왕복이 하나 더 생긴다.
//      나가는 패킷에 tc netem으로 200ms 지연을 넣어 왕복 한 번을 200ms로 만들고, TSO/GSO를 꺼서 패킷 하나가 세그먼트(조각) 하나가 되게 한다.
//  - 받는 쪽(.20): python3 프로그램(congestion_rcv.py)이 받은 것을 곧바로 읽고, TCP_WINDOW_CLAMP로 수신 윈도를 "조각 수 × 1448 + 724"바이트로 고정한다.
//  - 유실: 받는 쪽 iptables가 연결의 n번째 패킷(conntrack의 connbytes)을 버린다. 같은 설정의 유실 없는 실행에서 센 왕복별 조각 수로
//      "at번째 왕복의 첫 조각"(dup) 또는 "at번째 왕복의 모든 조각"(rto)이 몇 번째 패킷인지 정한다.
//  - 잰 것(congestion_snd.js): 보내는 쪽 tcpdump로 나간 데이터 세그먼트를 모두 적어, 100ms 넘게 비는 곳에서 끊어 덩어리 하나를 왕복 하나로 센다.
//      ss -ti를 5ms마다 읽어, 덩어리를 보낸 뒤 다음 덩어리까지(그 왕복의 ACK가 오기 전) 커널의 cwnd, ssthresh를 그 왕복의 값으로 삼는다.
// 사용: node verify/net/congestion_probe.js [되풀이 횟수(기본 1)] [--resume(이미 있는 결과는 다시 실행하지 않음)]     결과는 verify/net/congestion_probe.out.txt
// 한 줄: loss|at|ssth|rwnd => 왕복마다 보낸 조각|왕복마다 cwnd|왕복마다 ssthresh|재전송이 든 왕복|버린 패킷|상대가 알린 수신 윈도(조각, 최대)|rep
const fs = require('fs'), path = require('path'), cp = require('child_process');
const NET = 'labv-congestion-net', S = '172.30.134.', N = 'labv-congestion-', PORT = 5001, DELAY = 200, MSS = 1448, REPS = +process.argv[2] || 1, ROUNDS = 12;
const env = Object.assign({}, process.env, { MSYS_NO_PATHCONV: '1', MSYS2_ARG_CONV_EXCL: '*' });
const sh = args => cp.execFileSync('docker', args, { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 28 });
const quiet = args => { try { return sh(args); } catch (e) { return ''; } };
const ex = (c, cmd) => sh(['exec', N + c, 'sh', '-c', cmd]);
const unix = p => p.replace(/\\/g, '/');
const OUT = path.join(__dirname, 'congestion_probe.out.txt');
function cleanup() { ['snd', 'rcv'].forEach(n => quiet(['rm', '-f', N + n])); quiet(['network', 'rm', NET]); }

function setup() {
  sh(['network', 'create', '--subnet', S + '0/24', NET]);
  sh(['run', '-d', '--name', N + 'rcv', '--network', NET, '--ip', S + '20', '--cap-add', 'NET_ADMIN', '--sysctl', 'net.ipv4.tcp_rmem=4096 1048576 6291456', '-v', unix(__dirname) + ':/probe:ro', 'node:22-alpine', 'sleep', '36000']);
  sh(['run', '-d', '--name', N + 'snd', '--network', NET, '--ip', S + '10', '--cap-add', 'NET_ADMIN', '--sysctl', 'net.ipv4.tcp_congestion_control=reno', '--sysctl', 'net.ipv4.tcp_no_metrics_save=0',
    '--sysctl', 'net.ipv4.tcp_no_ssthresh_metrics_save=0', '--sysctl', 'net.ipv4.tcp_early_retrans=0', '-v', unix(__dirname) + ':/probe:ro', 'node:22-alpine', 'sleep', '36000']);
  ex('rcv', 'apk add --no-cache iproute2 iptables tcpdump ethtool python3 >/tmp/apk.log 2>&1 && ethtool -K eth0 gro off');
  ex('snd', 'apk add --no-cache iproute2 iptables tcpdump ethtool >/tmp/apk.log 2>&1 && ethtool -K eth0 tso off gso off && tc qdisc add dev eth0 root netem delay ' + DELAY + 'ms limit 10000');
  const pk = c => ex(c, 'apk list -I 2>/dev/null | grep -E "^(iproute2|iptables|tcpdump|ethtool|python3)-[0-9]" | cut -d" " -f1 | tr "\\n" " "').trim();
  return 'kernel ' + ex('snd', 'uname -r').trim() + ' | node ' + ex('snd', 'node -v').trim() + ' | 보내는 쪽 ' + pk('snd') + ' | 받는 쪽 ' + pk('rcv') + ' | 보내는 쪽 sysctl ' +
    ex('snd', 'sysctl -n net.ipv4.tcp_congestion_control net.ipv4.tcp_early_retrans net.ipv4.tcp_recovery net.ipv4.tcp_sack net.ipv4.tcp_frto | tr "\\n" " "').trim() + ' (congestion_control early_retrans recovery sack frto)';
}

function runOne(ssth, rwnd, drop, ms) {   // drop: null 또는 [처음, 끝] (데이터 세그먼트 번호, 1부터)
  ex('rcv', 'pkill -x python3; iptables -F INPUT; true');
  sh(['exec', '-d', N + 'rcv', 'sh', '-c', 'python3 /probe/congestion_rcv.py ' + (rwnd * MSS + MSS / 2) + ' ' + PORT + ' >> /tmp/rcv.log 2>&1']);
  ex('snd', 'ip tcp_metrics flush all; ip route replace ' + S + '0/24 dev eth0 initcwnd 1 ssthresh lock ' + ssth + '; sleep 0.6');
  ex('snd', 'node -e "const s=require(\'net\').connect(' + PORT + ',\'' + S + '20\',()=>s.end(\'x\'));s.on(\'error\',()=>{})"; sleep 0.8');
  const tm = ex('snd', 'ip tcp_metrics show ' + S + '20');
  if (!new RegExp('ssthresh ' + ssth + '\\b').test(tm)) throw new Error('tcp_metrics에 ssthresh가 없음: ' + tm);
  // 연결의 1번째 패킷은 SYN, 2번째는 ACK이고 데이터 세그먼트는 3번째부터다
  if (drop) ex('rcv', 'iptables -A INPUT -p tcp --dport ' + PORT + ' -m connbytes --connbytes ' + (drop[0] + 2) + ':' + (drop[1] + 2) + ' --connbytes-dir original --connbytes-mode packets -j DROP');
  const raw = ex('snd', 'node /probe/congestion_snd.js ' + S + '20 ' + PORT + ' ' + (ms || (drop ? 5000 : 3600)));
  const dropped = drop ? +(ex('rcv', 'iptables -L INPUT -v -n -x | awk \'/DROP/{print $1}\'').trim() || 0) : 0;
  const d = JSON.parse(raw.split('\n').filter(l => l.startsWith('{'))[0]);
  if (d.err) throw new Error('연결 오류 ' + d.err);
  // 캡처 시각은 netem 지연(200ms)을 지난 뒤이므로 지연만큼 당겨 소켓이 보낸 시각으로 바꾼다
  const bursts = []; let cur = null; const seen = new Set();
  for (const [t0, len, seq] of d.pk) {
    const t = t0 - DELAY;
    if (!cur || t - cur.end > DELAY / 2) { cur = { start: t, end: t, n: 0, bytes: 0, re: 0 }; bursts.push(cur); }
    cur.end = t; cur.n++; cur.bytes += len; if (seen.has(seq)) cur.re++; seen.add(seq);
  }
  if (bursts.length < ROUNDS + 1) throw new Error('왕복이 ' + bursts.length + '번뿐');
  const at = (k, f) => { const ss = d.samples.filter(s => s[0] > bursts[k].end + 10 && s[0] < bursts[k + 1].start - 10); return ss.length ? ss[ss.length - 1][f] : '?'; };
  const R = bursts.slice(0, ROUNDS).map((b, k) => ({ n: b.n, full: b.bytes === b.n * MSS, re: b.re, cwnd: at(k, 1), ssth: at(k, 2) }));
  const wnd = Math.max(...d.samples.map(s => s[3] || 0));
  return [R.map(r => r.n).join(' '), R.map(r => r.cwnd).join(' '), R.map(r => r.ssth).join(' '), R.map((r, k) => r.re ? (k + 1) + ':' + r.re : '').filter(Boolean).join(',') || '-', 'dropped=' + dropped, 'rwnd=' + Math.floor(wnd / MSS) + (R.every(r => r.full) ? '' : ' (가득 차지 않은 세그먼트 있음)')];
}

(async () => {
  cleanup();
  // 이어서 하기: 이미 있는 결과 줄(실행 실패가 아닌 것)은 다시 실행하지 않는다. 실패한 조합은 실행 시간을 늘려 다시 한다.
  const done = new Map();
  if (process.argv.includes('--resume') && fs.existsSync(OUT)) for (const l of fs.readFileSync(OUT, 'utf8').split(/\r?\n/)) {
    const m = l.match(/^(\S+) => (.*)\|rep=(\d+)$/); if (m && !m[2].startsWith('(실행 실패)')) done.set(m[1] + '#' + m[3], m[2]);
  }
  const out = [];
  try {
    out.push('# ' + setup());
    out.push('# 왕복 ' + DELAY + 'ms(tc netem), MSS ' + MSS + '바이트, 수신 윈도 = 조각 수 × ' + MSS + ' + ' + MSS / 2 + '바이트(TCP_WINDOW_CLAMP), 되풀이 ' + REPS + '번');
    out.push('# loss|at|ssth|rwnd => 왕복마다 보낸 조각|왕복마다 cwnd|왕복마다 ssthresh|재전송이 든 왕복(왕복:개수)|버린 패킷|상대가 알린 수신 윈도(조각)|rep');
    const one = (key, rep, ssth, rwnd, drop) => {
      if (done.has(key + '#' + rep)) return done.get(key + '#' + rep);
      try { return runOne(ssth, rwnd, drop).join('|'); } catch (e) {
        try { return runOne(ssth, rwnd, drop, 9000).join('|'); } catch (e2) { return '(실행 실패) ' + e2.message.split('\n')[0]; }
      }
    };
    for (let rep = 1; rep <= REPS; rep++) for (const ssth of [8, 16, 64]) for (const rwnd of [64, 12, 6]) {
      const bk = ['none', 6, ssth, rwnd].join('|'), base = one(bk, rep, ssth, rwnd, null), flights = base.split('|')[0].split(' ').map(Number);
      out.push(bk + ' => ' + base + '|rep=' + rep); console.log(out[out.length - 1]);
      if (base.startsWith('(실행 실패)')) continue;
      for (const loss of ['dup', 'rto']) for (let a = 3; a <= 10; a++) {
        const pre = flights.slice(0, a - 1).reduce((x, y) => x + y, 0), drop = loss === 'dup' ? [pre + 1, pre + 1] : [pre + 1, pre + flights[a - 1]];
        const k = [loss, a, ssth, rwnd].join('|');
        out.push(k + ' => ' + one(k, rep, ssth, rwnd, drop) + '|rep=' + rep); console.log(out[out.length - 1]);
        fs.writeFileSync(OUT + '.part', out.join('\n') + '\n');
      }
    }
  } finally { cleanup(); }
  fs.writeFileSync(OUT, out.join('\n') + '\n');
  try { fs.unlinkSync(OUT + '.part'); } catch (e) { }
})().catch(e => { console.error(e); cleanup(); process.exit(1); });
