// "DNS" 실습의 모든 설정 조합(32가지)을 실제 DNS 소프트웨어로 실행한다. 외부 DNS에는 묻지 않는다.
// Docker 네트워크 labv-dns-net(172.30.144.0/24, --internal)에 컨테이너 넷(labv-netgrp-tools:1 = node:22-alpine + Alpine 3.24 저장소의 bind, unbound, dnsmasq, bind-tools, tcpdump):
//   auth     권한 있는 네임 서버 네 대. BIND 9(named) 네 개를 주소마다 따로 띄운다(listen-on, recursion no).
//            172.30.144.53 루트(.) 영역  |  .54 example. 영역  |  .55 shop.example 영역  |  .56 cdn.example 영역
//            루트 영역은 example.을 .54에, example. 영역은 shop.example을 .55에, cdn.example을 .56에 위임한다(NS와 글루 A, TTL 172800).
//   resolver 재귀 리졸버 Unbound(172.30.144.10). root-hints로 시험용 루트(.53)만 안다. do-ip6: no(이 네트워크에는 IPv6가 없음),
//            qname-minimisation: no(화면처럼 같은 질문을 보내게. 기본값 yes로도 따로 실행해 "# 기본 설정" 줄로 적는다), module-config: iterator(DNSSEC 검증 없음)
//   pc       PC. 운영체제의 DNS 캐시 역할로 dnsmasq를 127.0.0.1에 띄우고(server=172.30.144.10, cache-rr=MX), /etc/resolv.conf가 그것을 가리킨다.
//            묻는 쪽은 dns_side.mjs(화면의 ask.mjs와 같은 Node.js dns.Resolver 호출)
//   user2    "다른 사용자". 리졸버에 dig로 직접 묻는다
// 시간은 화면의 10분의 1로 줄였다: 레코드 TTL 30초(화면 300초), "120초 전"은 12초 전, "400초 전"은 40초 전. 위임 정보(NS)의 TTL은 172800초 그대로다.
// 조합마다 unbound와 dnsmasq를 새로 띄워 캐시를 비우고, 영역 파일을 처음 값으로 되돌린 뒤 리졸버를 프라이밍(루트의 NS를 먼저 받아 둠)하고 시작한다.
// 리졸버 컨테이너의 tcpdump로 마지막 질문을 하는 동안 오간 DNS 메시지를 모두 잡아, PC가 리졸버에 물은 횟수와 리졸버가 네임 서버에 물은 횟수, 순서를 센다.
// 사용: node verify/net/dns_probe.js   → verify/net/dns_probe.out.txt
const fs = require('fs'), path = require('path'), cp = require('child_process');
const IMG = 'labv-netgrp-tools:1', N = 'labv-dns-', NET = N + 'net', P = '172.30.144.';
const IP = { root: P + '53', tld: P + '54', shop: P + '55', cdn: P + '56', resolver: P + '10', pc: P + '20', user2: P + '21' };
const WHO = { [IP.root]: 'root', [IP.tld]: 'tld', [IP.shop]: 'shop', [IP.cdn]: 'cdn' };
const TTL = 30, AGO = 12, OLD = 40, NSTTL = 172800, SCALE = 10;
const env = Object.assign({}, process.env, { MSYS_NO_PATHCONV: '1', MSYS2_ARG_CONV_EXCL: '*' });
const sh = (args, input) => cp.execFileSync('docker', args, { encoding: 'utf8', env, input, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], maxBuffer: 1 << 26 });
const quiet = args => { try { return sh(args); } catch (e) { return (e.stdout || '') + (e.stderr || ''); } };
const ex = (c, cmd) => sh(['exec', N + c, 'sh', '-c', cmd]);
const put = (c, file, text) => sh(['exec', '-i', N + c, 'sh', '-c', 'cat > ' + file], text);
const unix = p => p.replace(/\\/g, '/');
const wait = s => ex('pc', 'sleep ' + s);
const now = c => +ex(c, 'node -e "console.log(Date.now() / 1000)"').trim();
const CASES = {
  a: { name: 'shop.example', type: 'A', old: '203.0.113.10', neu: '203.0.113.99', zone: 'shop' },
  aaaa: { name: 'shop.example', type: 'AAAA', old: '2001:db8::10', neu: '2001:db8::99', zone: 'shop' },
  cname: { name: 'www.shop.example', type: 'A', alias: 'shop.cdn.example', old: '203.0.113.80', neu: '203.0.113.81', zone: 'cdn' },
  mx: { name: 'shop.example', type: 'MX', old: '10 mail.shop.example', neu: '10 mail2.shop.example', zone: 'shop' },
};
const SOA = (z, ns) => z + ' 3600 IN SOA ' + ns + ' hostmaster.' + (z === '.' ? 'root.test.' : z) + ' SERIAL 3600 600 86400 30\n';
function zones(changed) {
  const v = q => changed === q ? CASES[q].neu : CASES[q].old;
  return {
    root: SOA('.', 'ns.root.test.') + '. ' + NSTTL + ' IN NS ns.root.test.\nns.root.test. ' + NSTTL + ' IN A ' + IP.root + '\nexample. ' + NSTTL + ' IN NS ns.example.\nns.example. ' + NSTTL + ' IN A ' + IP.tld + '\n',
    tld: SOA('example.', 'ns.example.') + 'example. ' + NSTTL + ' IN NS ns.example.\nns.example. ' + NSTTL + ' IN A ' + IP.tld + '\nshop.example. ' + NSTTL + ' IN NS ns.shop.example.\nns.shop.example. ' + NSTTL + ' IN A ' + IP.shop +
      '\ncdn.example. ' + NSTTL + ' IN NS ns.cdn.example.\nns.cdn.example. ' + NSTTL + ' IN A ' + IP.cdn + '\n',
    shop: SOA('shop.example.', 'ns.shop.example.') + 'shop.example. ' + NSTTL + ' IN NS ns.shop.example.\nns.shop.example. ' + NSTTL + ' IN A ' + IP.shop + '\nshop.example. ' + TTL + ' IN A ' + v('a') +
      '\nshop.example. ' + TTL + ' IN AAAA ' + v('aaaa') + '\nshop.example. ' + TTL + ' IN MX ' + v('mx') + '.\nwww.shop.example. ' + TTL + ' IN CNAME shop.cdn.example.\n',
    cdn: SOA('cdn.example.', 'ns.cdn.example.') + 'cdn.example. ' + NSTTL + ' IN NS ns.cdn.example.\nns.cdn.example. ' + NSTTL + ' IN A ' + IP.cdn + '\nshop.cdn.example. ' + TTL + ' IN A ' + v('cname') + '\n',
  };
}
const ORIGIN = { root: '.', tld: 'example', shop: 'shop.example', cdn: 'cdn.example' };
let serial = 1;
function writeZones(changed, only) {
  const z = zones(changed); serial++;
  for (const k of only || Object.keys(z)) {
    put('auth', '/zones/' + k + '.zone', z[k].replace('SERIAL', serial));
    const pid = ex('auth', 'cat /tmp/named-' + k + '.pid 2>/dev/null; true').trim();
    if (pid) ex('auth', 'kill -HUP ' + pid);
  }
}
function cleanup() { ['auth', 'resolver', 'pc', 'user2'].forEach(n => quiet(['rm', '-f', N + n])); quiet(['network', 'rm', NET]); }
function setup() {
  sh(['network', 'create', '--internal', '--subnet', P + '0/24', NET]);
  for (const [k, ip] of [['auth', IP.root], ['resolver', IP.resolver], ['pc', IP.pc], ['user2', IP.user2]])
    sh(['run', '-d', '--name', N + k, '--hostname', k, '--cap-add', 'NET_ADMIN', '--sysctl', 'net.ipv6.conf.all.disable_ipv6=1', '--network', NET, '--ip', ip, '-v', unix(__dirname) + ':/probe:ro', IMG, 'sleep', '36000']);
  ex('auth', 'for i in 54 55 56; do ip addr add ' + P + '$i/24 dev eth0; done; mkdir -p /zones');
  writeZones(null);
  for (const k of Object.keys(ORIGIN)) {
    put('auth', '/tmp/named-' + k + '.conf', 'options { directory "/tmp"; pid-file "/tmp/named-' + k + '.pid"; listen-on port 53 { ' + IP[k] + '; }; listen-on-v6 { none; }; recursion no; dnssec-validation no; notify no;' +
      ' allow-query { any; }; session-keyfile "/tmp/session-' + k + '.key"; };\ncontrols { };\nzone "' + ORIGIN[k] + '" { type primary; file "/zones/' + k + '.zone"; };\n');
    sh(['exec', '-d', N + 'auth', 'sh', '-c', 'named -f -c /tmp/named-' + k + '.conf > /tmp/named-' + k + '.log 2>&1']);
  }
  for (let i = 0; i < 50; i++) { if (Object.keys(ORIGIN).every(k => /\d/.test(ex('auth', 'cat /tmp/named-' + k + '.pid 2>/dev/null; true')))) break; wait(0.1); }
  put('resolver', '/tmp/root.hints', '. 3600000 IN NS ns.root.test.\nns.root.test. 3600000 IN A ' + IP.root + '\n');
  ex('pc', 'echo "nameserver 127.0.0.1" > /etc/resolv.conf');
  const v = s => s.trim().split('\n')[0];
  return [v(ex('auth', 'named -v')), v(ex('resolver', 'unbound -V')).replace('Version', 'Unbound'), v(ex('pc', 'dnsmasq --version')).replace(/\s+Copyright.*/, ''), v(ex('pc', 'dig -v 2>&1')),
    'Node.js ' + v(ex('pc', 'node -v')) + ' (c-ares ' + v(ex('pc', 'node -p process.versions.ares')) + ')', 'Alpine ' + v(ex('pc', 'cat /etc/alpine-release')), 'kernel ' + v(ex('pc', 'uname -r'))].join(' | ');
}
function startCaches(minimise) {
  ex('resolver', 'pkill -x unbound; pkill -x tcpdump; true');
  ex('pc', 'pkill -x dnsmasq; true');
  put('resolver', '/tmp/unbound.conf', 'server:\n  interface: ' + IP.resolver + '\n  do-ip6: no\n  access-control: ' + P + '0/24 allow\n  root-hints: /tmp/root.hints\n  module-config: "iterator"\n' +
    (minimise ? '' : '  qname-minimisation: no\n') + '  username: ""\n  chroot: ""\n  directory: "/tmp"\n  pidfile: ""\n  use-syslog: no\n  logfile: ""\n  verbosity: 0\nremote-control:\n  control-enable: no\n');
  ex('resolver', 'unbound-checkconf /tmp/unbound.conf >/dev/null');
  sh(['exec', '-d', N + 'resolver', 'sh', '-c', 'unbound -d -c /tmp/unbound.conf > /tmp/unbound.log 2>&1']);
  sh(['exec', '-d', N + 'pc', 'sh', '-c', 'dnsmasq -k --no-resolv --no-hosts --server=' + IP.resolver + ' --listen-address=127.0.0.1 --bind-interfaces --cache-size=1000 --cache-rr=MX > /tmp/dnsmasq.log 2>&1']);
  for (let i = 0; i < 50; i++) { if (/NOERROR/.test(quiet(['exec', N + 'user2', 'dig', '@' + IP.resolver, '.', 'NS', '+tries=1', '+time=1']))) break; wait(0.1); }   // 프라이밍
  for (let i = 0; i < 50; i++) { if (/started/.test(ex('pc', 'cat /tmp/dnsmasq.log'))) break; wait(0.1); }
  sh(['exec', '-d', N + 'resolver', 'sh', '-c', 'tcpdump -i eth0 -n -tt -l "udp port 53 or tcp port 53" > /tmp/td.txt 2>/tmp/td.err']);
  for (let i = 0; i < 50; i++) { if (/listening on/.test(ex('resolver', 'cat /tmp/td.err 2>/dev/null; true'))) break; wait(0.1); }
}
const ask = (q, at) => JSON.parse(ex('pc', 'node /probe/dns_side.mjs ' + q + (at ? ' ' + at : '')).trim());
function runOne(q, cache, changed, minimise) {
  const K = CASES[q];
  writeZones(null);
  startCaches(minimise);
  // 마지막 질문 전의 상황을 실제로 만든다
  // 앞선 질문을 한 시각에서 정확히 12초(또는 40초) 뒤에 마지막 질문을 한다(docker exec가 느려도 간격이 달라지지 않게, 기다리기는 PC 안의 dns_side.mjs가 한다)
  let t0 = 0;
  if (cache === 'os' || cache === 'expired') t0 = ask(q).asked;
  if (cache === 'resolver') t0 = +ex('user2', 'dig @' + IP.resolver + ' ' + K.name + ' ' + K.type + ' +short >/dev/null; node -e "console.log(Date.now() / 1000)"').trim();
  const at = cache === 'none' ? 0 : t0 + (cache === 'expired' ? OLD : AGO);
  if (changed) {
    writeZones(q, [K.zone]);
    const qn = q === 'cname' ? 'shop.cdn.example' : K.name, ip = IP[K.zone];
    for (let i = 0; i < 50; i++) { if (ex('auth', 'dig @' + ip + ' ' + qn + ' ' + K.type + ' +short').includes(K.neu.replace(/^10 /, ''))) break; wait(0.1); }
  }
  const t1 = (at || now('pc')) - 0.2, res = ask(q, at), got = res.out, t2 = now('pc') + 0.3, gap = at ? +(res.asked - t0).toFixed(2) : null;
  wait(0.5);
  ex('resolver', 'pkill -x tcpdump; true'); wait(0.2);
  const lines = ex('resolver', 'cat /tmp/td.txt').split('\n').map(l => l.match(/^(\d+\.\d+) IP ([\d.]+)\.(\d+) > ([\d.]+)\.(\d+): (.*)$/)).filter(m => m && +m[1] >= t1 && +m[1] <= t2);
  const pcq = lines.filter(m => m[2] === IP.pc && m[4] === IP.resolver && m[5] === '53').map(m => m[6].replace(/^\d+\+?\s*(\[\w+\]\s*)?/, '').replace(/\s*\(\d+\)$/, ''));
  const up = lines.filter(m => m[2] === IP.resolver && m[5] === '53' && WHO[m[4]]).map(m => WHO[m[4]] + ' ' + m[6].replace(/^\d+\+?%?\s*(\[\w+\]\s*)?/, '').replace(/\s*\(\d+\)$/, ''));
  const resp = lines.filter(m => WHO[m[2]] && m[3] === '53' && m[4] === IP.resolver).map(m => m[6]);
  // PC 캐시의 내용(dig로 dnsmasq에 다시 물어 CNAME과 TTL을 본다. 마지막 질문 뒤라 대조 구간에 들어가지 않는다)
  const dig = ex('pc', 'dig @127.0.0.1 ' + K.name + ' ' + K.type + ' +noall +answer').trim().split('\n').map(l => l.split(/\s+/)).filter(a => a.length >= 5);
  const val = q === 'mx' ? got.map(x => x.priority + ' ' + x.exchange).join(',') : got.map(x => x.address).join(',');
  const alias = (dig.find(a => a[3] === 'CNAME') || [])[4];
  return {
    gap, answer: q === 'cname' ? (alias || '?').replace(/\.$/, '') + ' → ' + val : val, ttlAnswer: q === 'mx' ? null : got[0].ttl, ttlZone: TTL,
    pcQueries: pcq.length, pcAsked: pcq, upstream: up.map(u => u.split(' ')[0]), upstreamAsked: up, lastAA: resp.length ? /^\d+\*/.test(resp[resp.length - 1]) : null, oldValue: K.old, newValue: K.neu,
  };
}
(() => {
  cleanup();
  const out = [];
  try {
    out.push('# DNS: ' + setup() + ' | Docker 네트워크 하나와 리눅스 컨테이너 넷(권한 있는 네임 서버 BIND 네 개, 재귀 리졸버 Unbound, PC의 캐시 dnsmasq, 다른 사용자)');
    out.push('# 레코드 TTL ' + TTL + '초, 위임 정보 TTL ' + NSTTL + '초, "120초 전" = ' + AGO + '초 전, "400초 전" = ' + OLD + '초 전 (화면의 ' + SCALE + '분의 1). 형식: 묻는 것|캐시 상태|레코드를 바꿈 => 실행 결과(JSON)');
    for (const q of ['a', 'aaaa', 'cname', 'mx']) for (const cache of ['none', 'resolver', 'os', 'expired']) for (const changed of [false, true]) {
      out.push(q + '|' + cache + '|' + changed + ' => ' + JSON.stringify(runOne(q, cache, changed, false))); console.log(out[out.length - 1]);
    }
    for (const q of ['a', 'cname']) { out.push('# 기본 설정(qname-minimisation: yes) ' + q + '|none|false => ' + JSON.stringify(runOne(q, 'none', false, true))); console.log(out[out.length - 1]); }
  } finally { cleanup(); }
  fs.writeFileSync(path.join(__dirname, 'dns_probe.out.txt'), out.join('\n') + '\n');
})();
