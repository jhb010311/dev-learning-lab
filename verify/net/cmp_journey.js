// "주소 입력부터 응답까지" 실습의 모형을 실제 실행 결과(journey_probe.out.txt)와 모든 조합에서 대조한다.
// 조합마다 확인하는 것:
//  - 모형이 "거쳤다"고 한 단계의 목록이 실행에서 실제로 일어난 일과 같은지: DNS 질의가 나갔는지, TCP 연결과 TLS 핸드셰이크를 새로 했는지,
//    nginx에 요청이 왔는지, nginx가 뒤로 넘겼는지(아니면 직접 응답), 스프링 서버 안에서 필터 → 컨트롤러 → 서비스 → 리포지토리 → DB 순서로 지났는지,
//    CDN 역할 서버가 사본으로 답하고(HIT) 원래 서버에는 요청이 안 갔는지
//  - 단계별 왕복 수(DNS, TCP, TLS, 요청과 응답)와 그 합(결과 표의 첫 열), 거친 단계 수와 건너뛴 단계 수, 응답을 만든 곳
const fs = require('fs'), path = require('path');
const { load, combos } = require('../model_rows.js');
const lesson = load('journey'), real = {}, text = fs.readFileSync(path.join(__dirname, 'journey_probe.out.txt'), 'utf8');
text.split(/\r?\n/).filter(l => l.includes(' => ')).forEach(l => { const [k, v] = l.split(' => '), r = {}; v.split('|').forEach(p => { const i = p.indexOf('='); if (i > 0) r[p.slice(0, i)] = p.slice(i + 1); }); real[k] = r; });
const APP = ['애플리케이션 서버 (톰캣)', '스프링 (컨트롤러 → 서비스)', 'DB 조회', '응답 생성'];
let ok = 0, n = 0;
for (const c of combos(lesson)) {
  n++; const cdn = c.what === 'static' && c.cdn, k = [c.what, c.dns, c.conn, cdn].join('|'), r = real[k], bad = [];
  if (!r) { console.log('실행 결과 없음: ' + k); continue; }
  const sim = lesson.simulate(Object.assign({}, c)), rows = sim.events[sim.events.length - 1].snap.rows;
  const went = rows.filter(x => x.cls !== 'gone').map(x => x.cells[0]), skipped = rows.filter(x => x.cls === 'gone').map(x => x.cells[0]);
  const rt = r.rt.split(',').map(Number), on = x => r[x] === '1';
  const appOk = /^filter>controller>service>repository>db>db-done>filter-done\(thread=http-nio-8080-exec-N,remote=172\.30\.61\.10,xff=172\.30\.61\.10\d,scheme=http,port=8080,pool-active-before=0,pool-active-during=1,rows=2,pool-active-after=0\)$/.test(r.app);
  // 실행에서 실제로 일어난 일로 단계 목록을 만든다
  const want = ['주소 해석'].concat(on('dnsq') ? ['DNS 조회'] : [], on('tcp') ? ['TCP 연결'] : [], on('tls') ? ['TLS 핸드셰이크'] : [], ['HTTP 요청 전송'],
    r.edge === 'HIT' && !on('nginx') ? ['CDN 서버'] : ['리버스 프록시 (nginx)'].concat(on('upstream') ? (appOk ? APP : ['스프링 서버의 기록이 기대와 다름']) : ['정적 파일 응답']), ['응답 수신과 화면 표시']);
  if (!on('nginx') && r.edge !== 'HIT') bad.push('요청이 어디에도 도착하지 않음');
  if (JSON.stringify(went) !== JSON.stringify(want)) bad.push('거친 단계\n    모형 ' + went.join(', ') + '\n    실제 ' + want.join(', '));
  const cell = name => { const x = rows.filter(y => y.cells[0] === name)[0]; return !x || x.cls === 'gone' ? 0 : x.cells[1] === '왕복 1번' ? 1 : x.cells[1] === '왕복의 절반' ? 0.5 : 0; };
  const model = [cell('DNS 조회'), cell('TCP 연결'), cell('TLS 핸드셰이크'), cell('HTTP 요청 전송') + cell('응답 수신과 화면 표시')];
  if (JSON.stringify(model) !== JSON.stringify(rt)) bad.push('왕복 수(DNS, TCP, TLS, 요청과 응답): 모형 ' + model + ' 실제 ' + rt);
  const total = rt.reduce((a, b) => a + b, 0), maker = r.edge === 'HIT' && !on('nginx') ? 'CDN 서버' : on('upstream') ? '애플리케이션 서버 (스프링)' : '웹 서버 (nginx)';
  const row = [total + '번', want.length + '개', (3 - on('dnsq') - on('tcp') - on('tls')) + '개', maker];
  if (JSON.stringify(sim.row) !== JSON.stringify(row)) bad.push('결과 표: 모형 ' + sim.row.join(' / ') + ' 실제 ' + row.join(' / '));
  if (skipped.length !== 3 - on('dnsq') - on('tcp') - on('tls')) bad.push('건너뛴 단계 ' + skipped.join(', '));
  if (r.code !== '200') bad.push('상태 ' + r.code);
  if (on('tls') && r.tlsver !== 'TLSv1.3') bad.push('TLS 버전 ' + r.tlsver);
  if (bad.length) console.log('다름: ' + k + '\n  ' + bad.join('\n  ')); else ok++;
}
const warn = text.split(/\r?\n/).filter(l => l.startsWith('# 경고'));
warn.forEach(l => console.log(l));
console.log('일치 ' + ok + ' / ' + n + (warn.length ? '  (실행 기록에 경고가 있음)' : ''));
