// 기초개념 "로드 밸런서" 실습의 모형 결과를 실행 결과(lb_basic_probe_nginx.out.txt)와 대조한다.
// 실행: 앞단은 실제 nginx(nginx:1.27-alpine 이미지, 화면의 nginx 설정 글을 그대로 넣음), 뒤쪽 서버는 화면의 HelloController를 그대로 컴파일한 실제 스프링 부트,
//       클라이언트는 화면의 curl http://localhost:8080/ (lb_basic_probe_nginx.js. Docker 컨테이너 하나의 네트워크를 모두 함께 써서 화면의 주소와 포트를 그대로 썼다).
// 대조: 결과 표 세 열(A가 답한 수, B가 답한 수, 실패한 요청), 요청 6번 각각의 결과(어느 서버가 몇 번째로 답했는지, 거부당한 서버, 오류 종류),
//       결과 표의 "클라이언트가 받은 것"이 실제 받은 글과 같은지, "보낸 곳"의 연결 거부·건너뜀이 nginx의 기록(access_log의 $upstream_addr·$upstream_status, error_log)과 같은지,
//       서버의 count, nginx가 요청마다 처음 고른 서버, 띄운 구성(java -jar 인자, 화면의 nginx 설정 글이 실행한 nginx.conf에 그대로 들어 있는지, 클라이언트 명령, 끄는 때),
//       fail_timeout(10초) 안에는 꺼진 서버에 다시 연결을 시도하지 않고 10초 뒤에는 다시 시도하는지(화면의 요청 6번 밖에서 덤으로 확인)
// (옛 실행: lb_basic_probe_boot.js는 nginx 자리에 Node 모형을 둔 것, lb_basic_probe.js는 Node 서버로 돌린 것이라 이 대조에 쓰지 않는다)
const fs = require('fs'), path = require('path');
const { load, combos } = require('../model_rows.js');
const lesson = load('lb_basic');
const lines = fs.readFileSync(path.join(__dirname, 'lb_basic_probe_nginx.out.txt'), 'utf8').split(/\r?\n/);
console.log(lines[0]);
const real = {}, confs = {};
lines.forEach(l => {
  const cm = /^# nginx\.conf\((\S+) 조합에서 실행한 그대로\) (.*)$/.exec(l);
  if (cm) confs[cm[1]] = JSON.parse(cm[2]);
  if (l.startsWith('#') || !l.includes(' => ')) return;
  const [k, v] = l.split(' => '), f = {}, keys = ['a', 'b', 'fail', 'reqs', 'memA', 'memB', 'refused', 'disabled', 'turns', 'bodies', 'ups', 'errlog', 'extra', 'setup'];
  // setup 값에도 |가 있으므로 "|키=" 자리로 나눈다
  keys.forEach((key, i) => {
    const s = i ? v.indexOf('|' + key + '=') + 1 : 0, e = i + 1 < keys.length ? v.indexOf('|' + keys[i + 1] + '=') : v.length;
    f[key] = v.slice(s + key.length + 1, e);
  });
  real[k] = f;
});
let ok = 0, n = 0;
// 실행 머리줄: 실제 nginx 1.27과 스프링 부트 4.1.1로 돌렸는가
n++;
if (/^# 앞단: 실제 nginx\/1\.27\.\d+ .*서버: 스프링 부트\(boot 4\.1\.1, /.test(lines[0])) ok++; else console.log('다름: 실행 머리줄이 실제 nginx 1.27·스프링 부트 4.1.1이 아님');
for (const c of combos(lesson)) {
  n++;
  const k = [c.servers, c.down].join('|'), f = real[k], probs = [];
  if (!f) { console.log('실행 결과 없음: ' + k); continue; }
  const lb = c.servers === 'lb', sim = lesson.simulate(Object.assign({}, c)), code = lesson.code(Object.assign({}, c));
  // 결과 표
  const want = [f.a + '번', lb ? f.b + '번' : '서버 B 없음', f.fail + '번' + (+f.fail ? ' (연결 거부 오류)' : '')];
  if (JSON.stringify(sim.row) !== JSON.stringify(want)) probs.push('표 모형 ' + sim.row.join(' | ') + '\n   실제 ' + want.join(' | '));
  // 요청마다의 결과
  if (sim.trace.join(';') !== f.reqs) probs.push('요청별 결과 모형 ' + sim.trace.join(';') + '\n   실제 ' + f.reqs);
  f.reqs.split(';').filter(x => x.startsWith('오류')).forEach(x => { if (x !== '오류ECONNREFUSED') probs.push('오류 종류가 연결 거부가 아님: ' + x); });
  // 화면 표의 "클라이언트가 받은 것" = 실제 받은 글, "보낸 곳"의 연결 거부·건너뜀 = nginx의 기록
  const endSnap = sim.events[sim.events.length - 1].snap, rows = endSnap.rows, bodies = f.bodies.split(' / '), reqs = f.reqs.split(';');
  const at = (list, i) => ((list.split(' / ').find(x => x.startsWith((i + 1) + '번째 요청: ')) || '').replace(/^.*: /, '')).split(',').filter(Boolean);
  const ups = lb ? f.ups.split(' ; ') : [];
  rows.forEach((r, i) => {
    const got = bodies[i] || '', w = r[2] === '연결 거부 오류' ? '(ECONNREFUSED)' : '200 ' + r[2];
    if (got !== w) probs.push((i + 1) + '번째 받은 글 모형 ' + w + ' 실제 ' + got);
    const ref = at(f.refused, i), skp = at(f.disabled, i), who = (/^([AB])#/.exec(reqs[i] || '') || [])[1];
    const wantWhere = lb ? 'nginx → ' + (ref.length ? '서버 ' + ref.join(', ') + ' 연결 거부 → ' : '') + '서버 ' + who : '서버 A (직접)';
    if (r[1].replace(/서버 [AB] 건너뜀 → /, '') !== wantWhere) probs.push((i + 1) + '번째 보낸 곳 모형 ' + r[1] + ' 실제 ' + wantWhere);
    // nginx의 access_log: 연결을 시도한 서버의 차례와 결과가 "보낸 곳"과 같은가 (8081 = 서버 A, 8082 = 서버 B)
    if (lb) {
      const nm = { '127.0.0.1:8081': 'A', '127.0.0.1:8082': 'B' }, u = (ups[i] || '').split('>'), addr = (u[0] || '').split(',').map(x => nm[x]), st = (u[1] || '').split(',');
      const wantAddr = ref.concat([who]), wantSt = ref.map(() => '502').concat(['200']);
      if (addr.join() !== wantAddr.join() || st.join() !== wantSt.join()) probs.push((i + 1) + '번째 요청의 nginx 기록 ' + ups[i] + ' 기대 ' + wantAddr.join(',') + '>' + wantSt.join(','));
    }
    // 쓰지 않는 기간이라 연결을 시도하지 않은 서버(disabled): 그 서버의 차례였으면 표에 "건너뜀", 아니었어도 단계 문장에 "쓰지 않는 서버"로 밝혀야 한다
    const ev = sim.events.find(e => e.s.indexOf('요청을 보냅니다(' + (i + 1) + '번째). ') >= 0);
    skp.forEach(x => { if (!ev || ev.s.indexOf('서버 ' + x) < 0 || ev.s.indexOf('쓰지 않는 서버') < 0) probs.push((i + 1) + '번째 요청: 후보에서 뺀 서버 ' + x + '를 단계 문장이 말하지 않음'); });
    if (!skp.length && /건너뜀|쓰지 않는 서버라/.test(r[1] + (ev ? ev.s : ''))) probs.push((i + 1) + '번째 요청: 실제로는 후보에서 뺀 서버가 없는데 모형이 건너뛴다고 함');
  });
  if (rows.length !== bodies.length) probs.push('요청 수 모형 ' + rows.length + ' 실제 ' + bodies.length);
  // 서버의 count = 답한 수 = 모형의 count
  if (+f.memA !== endSnap.cntA || f.memA !== f.a) probs.push('서버 A count 실제 ' + f.memA + ' 모형 ' + endSnap.cntA);
  if (lb && (+f.memB !== endSnap.cntB || f.memB !== f.b)) probs.push('서버 B count 실제 ' + f.memB + ' 모형 ' + endSnap.cntB);
  if (lb && f.turns !== 'ABABAB') probs.push('nginx가 요청마다 처음 고른 서버 기대 ABABAB 실제 ' + f.turns);
  // nginx의 error_log: 연결 거부와 "temporarily disabled"가 서버 A를 끈 조합에서만 한 번씩
  const wantErr = lb ? 'connect() failed (111: Connection refused) ' + (c.down ? 1 : 0) + '줄, upstream server temporarily disabled ' + (c.down ? 1 : 0) + '줄 (화면의 요청 6번 동안)' : '(nginx 없음)';
  if (f.errlog !== wantErr) probs.push('error_log ' + f.errlog + '\n   기대 ' + wantErr);
  // 덤: 10초 안에는 서버 B로만, 10초 뒤에는 서버 A에 다시 연결을 시도(단계 문장의 "fail_timeout(기본 10초) 동안 쓰지 않는 서버")
  if (lb && c.down) {
    const m = /^10초 안에 4번 더: B\([\d.]+초 뒤\) B\([\d.]+초 뒤\) B\([\d.]+초 뒤\) B\(([\d.]+)초 뒤\) 답 B#5,B#6,B#7,B#8 \/ 10초 지난 뒤: \d번째 요청에서 A에 다시 연결 시도 A>B 502>200\(([\d.]+)초 뒤\)$/.exec(f.extra);
    if (!m || +m[1] > 10 || +m[2] <= 10) probs.push('fail_timeout 확인이 기대와 다름: ' + f.extra);
  } else if (f.extra !== '(해당 없음)') probs.push('덤 확인이 있을 조합이 아님: ' + f.extra);
  // 띄운 구성 = 화면 코드에서 읽은 것
  const wantSetup = (lb ? 'jar A:--server.port=8081 --app.name=A,B:--server.port=8082 --app.name=B|nginx nginx/1.27.N 작업 프로세스 1개 upstream 127.0.0.1:8081,127.0.0.1:8082 listen 8080' : 'jar A:--server.port=8080 --app.name=A|nginx 없음')
    + '|클라이언트 curl http://localhost:8080/ 6번|끄기 ' + (c.down ? '3번 뒤 SIGINT, 종료 코드 130, ' + (lb ? 8081 : 8080) + ' 포트 닫힘' : '안 함');
  if (f.setup.replace(/nginx\/1\.27\.\d+/, 'nginx/1.27.N') !== wantSetup) probs.push('띄운 구성 ' + f.setup + '\n   기대 ' + wantSetup);
  // 화면의 nginx 설정 글(주석까지)이 실행한 nginx.conf에 그대로 들어 있는가, java -jar 줄과 클라이언트 줄이 화면에 있는가
  if (lb) {
    const L = code.split('\n'), s = L.findIndex(l => l.startsWith('# nginx 설정')), ss = L.findIndex((l, i) => i > s && l === 'server {'), e = L.findIndex((l, i) => i > ss && l === '}');
    const text = L.slice(s, e + 1).join('\n'), conf = confs[k];
    if (!conf || conf.indexOf('\n' + text + '\n') < 0) probs.push('실행한 nginx.conf에 화면의 nginx 설정 글이 그대로 들어 있지 않음');
    else {
      // 화면의 글을 뺀 나머지(덧붙인 테두리)에 동작을 바꾸는 지시어가 없는가
      const rest = conf.replace('\n' + text + '\n', '\n').split('\n').map(l => l.replace(/#.*$/, '').trim()).filter(Boolean).join(' ');
      if (rest !== "error_log /tmp/error.log warn; events {} http { log_format probe '$msec|$remote_addr|$request|$upstream_addr|$upstream_status|$status'; access_log /tmp/access.log probe; }") probs.push('nginx.conf에 덧붙인 줄이 기대와 다름: ' + rest);
    }
    if (!code.includes('java -jar app.jar --server.port=8081 --app.name=A\njava -jar app.jar --server.port=8082 --app.name=B')) probs.push('화면의 java -jar 줄이 실행한 인자와 다름');
  } else if (!code.includes('java -jar app.jar --server.port=8080 --app.name=A')) probs.push('화면의 java -jar 줄이 실행한 인자와 다름');
  if (!code.includes('# 클라이언트: curl http://localhost:8080/ 요청을 6번 보낸다')) probs.push('화면의 클라이언트 줄이 실행한 명령과 다름');
  // 화면 코드의 기본값 설명 줄(nginx를 두고 끄는 조합에서만 보인다): 실행에서 한 번의 실패로 쓰지 않는 서버가 됐고(max_fails=1), 10초 동안이었고(fail_timeout=10s), 연결 오류에 다음 서버로 넘겼다(proxy_next_upstream error)
  if (c.down && lb && !(code.includes('max_fails=1 fail_timeout=10s가 기본값') && code.includes('proxy_next_upstream error timeout;이 기본값'))) probs.push('화면 코드의 기본값 줄이 없음');
  if (!probs.length) ok++; else console.log('다름: ' + k + '\n   ' + probs.join('\n   '));
}
console.log('일치 ' + ok + ' / ' + n);
