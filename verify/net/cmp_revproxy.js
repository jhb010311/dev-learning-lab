// "프록시와 리버스 프록시" 실습의 모형 결과를 실제 실행 결과(revproxy_probe_nginx.out.txt)와 대조한다.
// 실행(revproxy_probe_nginx.js): 실제 nginx(nginx:1.27-alpine 이미지)와 실제 스프링 부트 4.1.1을 Docker에서 화면의 주소 그대로 돌렸다
// (클라이언트 203.0.113.7, nginx 10.0.0.5, 가짜 값 198.51.100.99. internal-proxies는 스프링 부트의 기본값). 주소를 바꿔 적지 않고 실행에서 나온 글자 그대로 다섯 열을 모두 비교한다.
// 옛 실행 결과(revproxy_probe_boot.out.txt는 nginx 자리에 Node 프록시를 둔 것, revproxy_probe.out.txt는 Node로 짠 서버)는 이전 판의 기록으로 남겨 두고 여기서는 쓰지 않는다.
const fs = require('fs'), path = require('path');
const { load, combos } = require('../model_rows.js');
const lesson = load('revproxy');
const txt = fs.readFileSync(path.join(__dirname, 'revproxy_probe_nginx.out.txt'), 'utf8'), lines = txt.split(/\r?\n/);
console.log(lines[0]);
const real = {};
lines.filter(l => !l.startsWith('#') && l.includes(' => ')).forEach(l => { const i = l.indexOf(' => '); real[l.slice(0, i)] = JSON.parse(l.slice(i + 4)); });
let ok = 0, bad = 0; const seen = new Set();
const CL = lesson.CL, PX = lesson.PX, FG = lesson.FG, APP = '10.0.0.8:8080';
// 실행 환경 확인
const info = {}; lines.filter(l => l.startsWith('# info ')).forEach(l => { const m = l.match(/^# info (\w+): (.*)$/); info[m[1]] = JSON.parse(m[2]); });
const confs = {}; lines.filter(l => l.startsWith('# nginx.conf ')).forEach(l => { const m = l.match(/^# nginx\.conf (\w+): (.*)$/); confs[m[1]] = JSON.parse(m[2]); });
{
  const probs = [];
  if (!/^# 실제 nginx\/1\.27\.\d+ .*작업 프로세스 1개\) · spring boot 4\.1\.1 /.test(lines[0])) probs.push('실제 nginx 1.27·스프링 부트 4.1.1로 돌린 결과가 아님');
  const addr = lines[1] || '';
  // nginx 컨테이너는 네트워크 장치가 둘이다(내부망, 바깥 네트워크). 어느 쪽이 eth0이 되는지는 실행마다 다를 수 있어 장치 이름은 보지 않는다.
  const ngxAddr = (/ · nginx (.*?) · /.exec(addr) || [])[1] || '';
  if (!addr.includes('클라이언트 lo 127.0.0.1/8, eth0 ' + CL + '/24 ·') || !/(^|, )eth\d 10\.0\.0\.5\/24(,|$)/.test(ngxAddr) || !/(^|, )eth\d 203\.0\.113\.5\/24(,|$)/.test(ngxAddr) || PX !== '10.0.0.5') probs.push('컨테이너의 주소가 화면과 다름: ' + addr);
  // 기본 internal-proxies(실행에서 바꾸지 않음)가 화면의 nginx(10.0.0.5)는 믿고 클라이언트·가짜 주소는 믿지 않는가
  const nv = info.native;
  if (!nv || nv.default_10_0_0_5 !== true || nv.default_203_0_113_7 !== false || nv.default_198_51_100_99 !== false) probs.push('기본 internal-proxies가 기대와 다름');
  if (Object.values(info).some(x => x.internalProxiesProperty !== null)) probs.push('internal-proxies를 따로 정한 서버가 있음');
  if (!nv || nv.remoteIpValve !== nv.defaultInternalProxies + ' | remoteIpHeader=X-Forwarded-For | protocolHeader=X-Forwarded-Proto') probs.push('native의 RemoteIpValve가 기본 internal-proxies로 등록되지 않음: ' + (nv && nv.remoteIpValve));
  // native만 RemoteIpValve, framework만 ForwardedHeaderFilter. 띄운 application.properties가 화면의 줄과 같은가
  if (!/RemoteIpValve/.test(nv.engineValves) || /RemoteIpValve/.test(info.none.engineValves + info.framework.engineValves + info.unset.engineValves + info.manual.engineValves)) probs.push('RemoteIpValve가 native에서만 등록되지 않음');
  if (info.framework.forwardedHeaderFilter !== true || info.none.forwardedHeaderFilter || nv.forwardedHeaderFilter || info.unset.forwardedHeaderFilter || info.manual.forwardedHeaderFilter) probs.push('ForwardedHeaderFilter가 framework에서만 등록되지 않음');
  for (const k of ['none', 'native', 'framework', 'manual']) {
    const want = 'server.forward-headers-strategy=' + (k === 'manual' ? 'none' : k);
    if (info[k].applicationProperties !== want || info[k].strategy !== (k === 'manual' ? 'none' : k)) probs.push(k + ' 서버의 application.properties가 화면과 다름: ' + info[k].applicationProperties);
    if (!lesson.code({ path: 'reverse', ngx: 'append', spoof: true, fhs: k }).includes('\n' + want + '\n')) probs.push('화면의 application.properties에 ' + want + ' 줄이 없음');
  }
  if (info.unset.applicationProperties !== '' || info.unset.strategy !== null) probs.push('설정을 적지 않은 서버에 설정이 있음');
  if (probs.length) { console.log('실행 환경 확인 실패:\n   ' + probs.join('\n   ')); bad++; }
}
for (const c of combos(lesson)) {
  const k = [c.path, c.ngx, c.spoof, c.fhs].join('|'); if (seen.has(k)) continue; seen.add(k);
  const row = lesson.simulate(Object.assign({}, c)).row, r = real[k], probs = [], rev = c.path === 'reverse';
  if (!r) { console.log('실행 결과 없음: ' + k); bad++; continue; }
  if (c.fhs === 'none' && r.unsetWho !== r.who) probs.push('none과 설정 안 함이 다름: ' + r.unsetWho);
  const [addr, scheme] = r.who.split(' '), raw = r.raw;
  const want = rev ? 'https' : 'http';
  const exp = [
    raw.remote + (raw.remote === CL ? ' (클라이언트)' : raw.remote === PX ? ' (nginx)' : ' (???)'),
    raw.xff === null ? '없음' : raw.xff,
    raw.xfp === null ? '없음' : raw.xfp,
    addr + ' (' + (addr === CL ? '맞음' : addr === PX ? 'nginx의 주소' : addr === FG ? '위조된 주소에 속음' : '???') + ')',
    scheme + (scheme === want ? '' : ' (사용자는 https로 접속)'),
  ];
  if (JSON.stringify(row) !== JSON.stringify(exp)) probs.push('모형 ' + row.join(' / ') + '\n   실제 ' + exp.join(' / '));
  // 단계 문장이 기대는 사실
  const cl = r.client;
  if (cl.from !== CL) probs.push('클라이언트의 주소가 화면과 다름: ' + cl.from);
  if (JSON.stringify(cl.sent.filter(h => h.startsWith('X-Forwarded-For'))) !== JSON.stringify(c.spoof ? ['X-Forwarded-For: ' + FG] : [])) probs.push('클라이언트가 보낸 X-Forwarded-For가 설정과 다름: ' + cl.sent);
  if (rev) {
    // 클라이언트는 shop.example(= nginx 10.0.0.5)의 443에 HTTPS로 연결했고 인증서 검증까지 했다. nginx가 본 연결 상대는 클라이언트, 프로토콜은 https, 넘긴 곳은 app(10.0.0.8:8080)
    if (cl.called !== 'https://shop.example/whoami' || cl.connectedTo !== PX + ':443' || cl.certVerified !== true) probs.push('클라이언트의 연결이 기대와 다름: ' + JSON.stringify(cl));
    for (const g of [r.nginx, r.nginxRaw]) {
      if (!g || g.remote_addr !== CL || g.scheme !== 'https' || g.host !== 'shop.example' || g.upstream_addr !== APP || g.upstream_status !== '200' || g.http_x_forwarded_for !== (c.spoof ? FG : '-')) probs.push('nginx의 기록이 기대와 다름: ' + JSON.stringify(g));
    }
    // 톰캣에 도착한 Host: proxy_set_header Host $host 줄이 있으면 shop.example, 없으면 nginx의 기본값 $proxy_host(app:8080). 받은 연결은 HTTP
    if (raw.host !== (c.ngx === 'none' ? 'app:8080' : 'shop.example')) probs.push('도착한 Host: ' + raw.host);
    if (raw.scheme !== 'http' || raw.connection !== 'close') probs.push('톰캣이 받은 연결이 기대와 다름: ' + JSON.stringify(raw));
    // 화면의 nginx 설정 글이 실행한 nginx.conf에 그대로 들어 있는가(인증서 두 줄만 넣음)
    const code = lesson.code(Object.assign({}, c)), L = code.split('\n'), ss = L.indexOf('server {'), se = L.findIndex((l, i) => i > ss && l === '}'), text = L.slice(ss, se + 1).join('\n');
    const conf = confs[c.ngx] || '', stripped = conf.replace(/\n    ssl_certificate \/tls\/cert\.pem;[^\n]*\n    ssl_certificate_key \/tls\/key\.pem;[^\n]*/, '');
    if (stripped === conf || stripped.indexOf('\n' + text + '\n') < 0) probs.push('실행한 nginx.conf에 화면의 nginx 설정 글이 그대로 들어 있지 않음');
    else {
      const rest = stripped.replace('\n' + text + '\n', '\n').split('\n').map(l => l.replace(/#.*$/, '').trim()).filter(Boolean).join(' ');
      if (rest !== "error_log /tmp/error.log warn; events {} http { log_format probe '$msec|$remote_addr|$scheme|$ssl_protocol|$request|$http_host|$host|$http_x_forwarded_for|$proxy_add_x_forwarded_for|$upstream_addr|$upstream_status|$status'; access_log /tmp/access.log probe; }") probs.push('nginx.conf에 덧붙인 줄이 기대와 다름: ' + rest);
    }
  } else {
    if (r.nginx !== null || r.nginxRaw !== null || !/^http:\/\/[\d.]+:8080\/whoami$/.test(cl.called) || !/:8080$/.test(cl.connectedTo)) probs.push('바로 연결한 조합의 연결이 기대와 다름: ' + JSON.stringify(cl));
    if (lesson.code(Object.assign({}, c)).includes('server {')) probs.push('바로 연결하는 조합의 화면에 nginx 설정이 있음');
  }
  if (!probs.length) ok++; else { bad++; console.log('다름: ' + k + '\n   ' + probs.join('\n   ')); }
}
console.log('일치 ' + ok + ' / ' + seen.size + (bad ? '  (불일치 ' + bad + ')' : ''));
process.exit(bad ? 1 : 0);
