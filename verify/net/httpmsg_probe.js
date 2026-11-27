// "HTTP 메시지와 상태 코드" 실습의 아홉 상황을 실제 스프링 부트 서버(verify/spring/src/HttpMsgProbe.java)에 보내 본다.
// 요청은 실습 모형의 요청 글(CASES의 req와 body)을 소켓으로 그대로 보낸다. 더하는 것은 세 가지뿐이다:
//   "Bearer eyJ…"의 줄임표 자리에 실제 JWT(HS256, sub=7, 시험용 키로 서명), 본문이 있으면 Content-Length, 응답 뒤 연결을 닫게 하는 Connection: close.
// 돌아온 글(시작 줄, 헤더, 빈 줄, 본문)은 한 글자도 고치지 않고 기록한다.
// 서버 구성(HttpMsgProbe의 실행 인자)과 보내는 상황:
//   simple,jwt,false : 조회·등록·잘못된 입력·로그인 안 함·없는 주문·옛 경로·삭제, 그리고 참고로 Authorization 없이 보낸 옛 경로
//   simple,jwt,true  : 서버 예외 (orderService.find 안에서 NullPointerException)
//   owner,jwt,false  : 남의 주문 조회, 참고로 자기 주문 조회
//   simple,none,false: 인증 방식을 하나도 설정하지 않았을 때 로그인 안 한 요청 (화면 코드의 주석 "401이 아니라 403")
// 사용: node verify/net/httpmsg_probe.js     결과는 verify/net/httpmsg_probe.out.txt (한 줄에 JSON 하나: sc, variant, request, response)
const net = require('net'), fs = require('fs'), path = require('path'), cp = require('child_process'), crypto = require('crypto');
const { load } = require('../model_rows.js');
const lesson = load('httpmsg'), ROOT = path.join(__dirname, '..', '..'), J = 'E:/dev/jdk-21.0.12.1+1/bin/', LIB = 'E:/dev/java-interview-lab/verify/spring/';
const X = LIB + 'libs-extra/', CP = [LIB + 'libs/*', LIB + 'libs-oauth2/*', X + 'hibernate-validator-9.1.3.Final.jar', X + 'jakarta.validation-api-3.1.1.jar', X + 'classmate-1.7.3.jar', X + 'spring-boot-validation-4.1.1.jar'].join(';');
const OUT = path.join(ROOT, 'verify', 'out', 'httpmsg');
const b64 = x => Buffer.from(x).toString('base64url');
const SECRET = 'lab-httpmsg-test-secret-0123456789abcdef';
const head = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' })) + '.' + b64(JSON.stringify({ sub: '7', exp: Math.floor(Date.now() / 1000) + 3600 }));
const TOKEN = head + '.' + crypto.createHmac('sha256', SECRET).update(head).digest('base64url');

function requestText(sc, dropAuth) {
  const K = lesson.CASES[sc], body = Buffer.from(K.body || '', 'utf8');
  let lines = K.req.map(l => l.replace('Bearer eyJ…', 'Bearer ' + TOKEN));
  if (dropAuth) lines = lines.filter(l => !/^Authorization:/.test(l));
  if (body.length) lines.push('Content-Length: ' + body.length);
  lines.push('Connection: close');
  return Buffer.concat([Buffer.from(lines.join('\r\n') + '\r\n\r\n', 'utf8'), body]);
}
function send(port, buf) {
  return new Promise((resolve, reject) => {
    const s = net.connect(port, '127.0.0.1', () => s.write(buf)), ch = [];
    s.on('data', d => ch.push(d)); s.on('end', () => resolve(Buffer.concat(ch).toString('utf8'))); s.on('error', reject);
    s.setTimeout(15000, () => { s.destroy(); reject(new Error('시간 초과')); });
  });
}
const PLAN = {
  'simple,jwt,false': [['get'], ['create'], ['bad'], ['noauth'], ['missing'], ['moved'], ['delete'], ['moved', true, 'moved-noauth']],
  'simple,jwt,true': [['error']],
  'owner,jwt,false': [['forbid'], ['get', false, 'get-owner']],
  'simple,none,false': [['noauth', false, 'noauth-nomech']],
};
(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  cp.execFileSync(J + 'javac', ['-encoding', 'UTF-8', '-parameters', '-cp', CP, '-d', OUT, path.join(ROOT, 'verify', 'spring', 'src', 'HttpMsgProbe.java')], { stdio: 'inherit' });
  const java = cp.spawn(J + 'java', ['-Dfile.encoding=UTF-8', '-Dstdout.encoding=UTF-8', '-cp', CP + ';' + OUT, 'HttpMsgProbe', ...Object.keys(PLAN)], { stdio: ['pipe', 'pipe', 'inherit'] });
  const out = []; let buf = '', chain = Promise.resolve();
  const done = new Promise(r => java.on('exit', r));
  java.stdout.on('data', d => {
    buf += d.toString('utf8'); let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (line.startsWith('VERSION ')) out.push('# ' + line.slice(8) + ' | node ' + process.version + ' (소켓으로 요청 글을 그대로 보냄)');
      if (line.startsWith('READY ')) {
        const [, variant, port] = line.split(' ');
        chain = chain.then(async () => {
          for (const [sc, dropAuth, name] of PLAN[variant]) {
            const req = requestText(sc, dropAuth), res = await send(+port, req);
            out.push(JSON.stringify({ sc: name || sc, variant, request: req.toString('utf8').replace(TOKEN, 'eyJ…'), response: res }));
          }
          java.stdin.write('next\n');
        }).catch(e => { console.error(e); java.kill(); });
      }
    }
  });
  await done; await chain;
  fs.writeFileSync(path.join(__dirname, 'httpmsg_probe.out.txt'), out.join('\n') + '\n');
  out.forEach(l => { if (l[0] === '#') return console.log(l); const o = JSON.parse(l); console.log('== ' + o.sc + ' [' + o.variant + ']\n' + o.response.replace(/\r/g, '')); });
})();
