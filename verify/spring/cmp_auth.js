// "세션과 JWT" 실습을 실제 실행 결과와 대조한다. 사용: node verify/spring/cmp_auth.js   (실행 결과를 새로 만들려면 먼저 node verify/spring/auth_flow_run.js)
//  auth_flow_probe.out.txt: 일흔두 가지 조합을 실제 nginx 1.27(라운드 로빈) + 스프링 부트 4.1.1 서버 1~3대 + Redis 8로 실행한 기록.
//  1. 조합마다 "요청 기록"의 모든 줄(시각, 받은 서버, 사용자가 보낸 것, 결과)과 결과 표의 네 칸(성공한 요청, 401 응답, 공용 저장소 접근,
//     강제 로그아웃 뒤 통과한 요청)을 실제 기록에서 다시 만들어 모형과 비교한다. 받은 서버는 nginx가 고른 서버(X-Upstream)이고, 서버가 붙인 번호(X-Lab-Server)와도 같아야 한다.
//     공용 저장소 접근은 "그 요청·작업 동안 Redis가 명령을 받았는가"로 센다.
//  2. 글의 근거: 쿠키 이름(JSESSIONID / SESSION), 만료된 토큰의 401 이유, 스프링 부트의 세션 모듈 없이는 세션이 Redis로 가지 않음, Redis를 끄면 500,
//     요청 하나에 나가는 Redis 명령 수(assume에 적은 수).
//  3. 화면의 JWT 코드(한국어판·영어판)를 실제 라이브러리와 함께 javac로 컴파일하고, 그 줄들이 서버(src/AuthJwtApp.java)에 같은 글로 있는지 본다. 세션 코드도 같다.
//  4. 60초 만료 여유가 결과를 바꾸지 않는지(요청 시각과 만료 시각이 5분 이상 떨어져 있는지).
const fs = require('fs'), path = require('path'), cp = require('child_process'), os = require('os');
const { load, combos } = require('../model_rows.js');
const l = load('auth');
const JDK = 'E:/dev/jdk-21.0.12.1+1/bin', L = 'E:/dev/java-interview-lab/verify/spring', LIBS = L + '/libs/*;' + L + '/libs-oauth2/*';
let fail = 0; const bad = m => { fail++; console.log('다름: ' + m); };

const lines = fs.readFileSync(path.join(__dirname, 'auth_flow_probe.out.txt'), 'utf8').split(/\r?\n/).filter(Boolean);
lines.filter(x => x[0] === '#' && !/^# extra/.test(x)).forEach(x => console.log(x));
const real = {}; lines.filter(x => x[0] === '{').forEach(x => { const o = JSON.parse(x); real[JSON.stringify(o.c)] = o.ops; });
const all = combos(l);

// 1. 요청 기록과 결과 표
let ok = 0, nReq = 0;
for (const c of all) {
  const ops = real[JSON.stringify(c)], sim = l.simulate(Object.assign({}, c)), errs = [];
  if (!ops) { bad('실행 기록 없음 ' + JSON.stringify(c)); continue; }
  const session = c.mode === 'local' || c.mode === 'redis', want = [];
  let okN = 0, failN = 0, look = 0, leaked = 0, kicked = false;
  for (const o of ops) {
    if (o.redis) look++;                                   // 이 요청·작업 동안 Redis가 명령을 받았다
    if (o.kind === 'kick') { kicked = true; continue; }
    if (o.kind === 'none') continue;
    nReq++;
    if (o.srv !== o.up) errs.push(o.t + '분: nginx가 고른 서버 ' + o.up + ' / 응답한 서버 ' + o.srv);
    let what, res;
    if (o.kind === 'login') { what = '아이디·비밀번호'; res = o.status === 200 ? (session ? '로그인 성공, 세션 생성' : '로그인 성공, 토큰 발급') : '로그인 실패 ' + o.status; if (session !== !!o.setCookie) errs.push('로그인 응답의 쿠키'); }
    else if (o.kind === 'req' && session) { what = '쿠키 abc123'; res = o.status === 200 ? '200 성공' : o.status === 401 ? '401 로그인 필요' : String(o.status); }
    else if (o.kind === 'req') {
      what = o.status === 401 ? '액세스 토큰(만료)' : '액세스 토큰'; res = o.status === 200 ? '200 성공' : o.status === 401 ? (c.mode === 'jwt' ? '401 다시 로그인' : '401 토큰 만료') : String(o.status);
      if (o.status === 401 && !/error="invalid_token".*Jwt expired at/.test(o.www || '')) errs.push(o.t + '분: 401의 이유가 만료가 아님 ' + o.www);
    }
    else if (o.kind === 'refresh') { what = '리프레시 토큰'; res = o.status === 200 ? '새 액세스 토큰 발급' : o.status === 401 ? '401 다시 로그인' : String(o.status); }
    else if (o.kind === 'retry') { what = '새 액세스 토큰'; res = o.status === 200 ? '200 성공' : String(o.status); }
    if ((o.kind === 'req' || o.kind === 'retry') && o.status === 200) { okN++; if (kicked) leaked++; }
    if (o.kind !== 'login' && o.status === 401) failN++;
    want.push([o.t + '분', '서버 ' + o.up, what, res]);
  }
  const rows = sim.events[sim.events.length - 1].snap.rows.map(r => r.cells.map(x => (x && x.v !== undefined ? x.v : x))).filter(r => r[1] !== '요청 없음');
  if (JSON.stringify(rows) !== JSON.stringify(want)) errs.push('요청 기록\n   모형 ' + rows.map(r => r.join(' ')).join(' / ') + '\n   실제 ' + want.map(r => r.join(' ')).join(' / '));
  const row = [okN + '번', failN + '번', look + '번', c.kick ? leaked + '번' : '해당 없음'];
  if (JSON.stringify(row) !== JSON.stringify(sim.row)) errs.push('결과 표 모형 ' + sim.row.join(' | ') + ' / 실제 ' + row.join(' | '));
  // 저장소에 닿는 것은 Redis 세션(모든 요청과 삭제)과 리프레시 토큰(발급, 재발급, 삭제)뿐이어야 한다
  for (const o of ops) {
    const should = c.mode === 'redis' ? o.kind !== 'none' : c.mode === 'refresh' ? (o.kind === 'login' || o.kind === 'refresh' || o.kind === 'kick') : false;
    if (!!o.redis !== should) errs.push(o.t + '분 ' + o.kind + ': Redis 명령 ' + (o.redis || '없음'));
  }
  if (errs.length) bad(JSON.stringify(c) + '\n  ' + errs.join('\n  ')); else ok++;
}
console.log('일치 ' + ok + ' / ' + all.length + '  (요청 기록의 모든 줄과 결과 표 네 칸. nginx를 거친 요청 ' + nReq + '개)');

// 2. 글의 근거
const one = c => real[JSON.stringify(c)] || [], ex = k => lines.find(x => x.indexOf('# extra ' + k) === 0) || '';
const cLocal = /^JSESSIONID=…; Path=\/; HttpOnly$/.test(one({ mode: 'local', servers: 2, exp: '25', kick: false })[0].setCookie), cRedis = /^SESSION=…; Path=\/; HttpOnly; SameSite=Lax$/.test(one({ mode: 'redis', servers: 2, exp: '25', kick: false })[0].setCookie);
console.log('쿠키 이름: 서버 메모리 세션은 JSESSIONID, 스프링 세션(Redis)은 SESSION: ' + (cLocal && cRedis)); if (!(cLocal && cRedis)) bad('쿠키 이름');
const codeRedis = l.code({ mode: 'redis', servers: 2, exp: '25', kick: false }), codeLocal = l.code({ mode: 'local', servers: 2, exp: '25', kick: false });
if (!/Set-Cookie: SESSION=YWJjMTIz; Path=\/; HttpOnly; SameSite=Lax/.test(codeRedis) || !/Set-Cookie: JSESSIONID=abc123; HttpOnly/.test(codeLocal) || Buffer.from('abc123').toString('base64') !== 'YWJjMTIz') bad('화면 코드의 쿠키 주석');
const b64 = /쿠키 값은 세션 ID의 base64: true \| 키 spring:session:sessions:<세션 ID>/.test(ex('redis 세션: 쿠키'));
console.log('스프링 세션의 쿠키 값은 세션 ID의 base64이고, Redis에는 spring:session:sessions:<세션 ID> 키로 저장됨: ' + b64); if (!b64) bad('쿠키 값');
const ns = /login 200 \| Set-Cookie JSESSIONID=…; Path=\/; HttpOnly \| redis 명령 없음 \| DBSIZE :0/.test(ex('nostarter'));
console.log('스프링 부트의 세션 모듈 없이 spring-session-data-redis만 더하면 세션은 서버 메모리에 남음(JSESSIONID, Redis 명령 없음): ' + ns); if (!ns) bad('nostarter');
if (!/spring-boot-starter-session-data-redis/.test(codeRedis)) bad('화면 코드의 의존성 이름');
const down = /저장소를 끈 뒤 세션 쿠키로 GET \/me → 500/.test(ex('redis 세션: 저장소'));
console.log('Redis를 끄면 세션 쿠키를 가진 요청이 500으로 끝남: ' + down); if (!down) bad('저장소 꺼짐');
if (!/요청이 오류\(500 응답\)로 끝납니다/.test(l.simulate({ mode: 'redis', servers: 2, exp: '25', kick: false }).summary.join(' '))) bad('요약의 저장소 문장');
const cmds = new Set(Object.values(real).flatMap(ops => ops).filter(o => o.kind === 'req' && o.status === 200 && o.redis).map(o => o.redis));
const cmdOk = cmds.size > 0 && [...cmds].every(x => /^exists:[12],hgetall:2,hmset:1,pexpireat:1$/.test(x)) && /명령을 5개나 6개\(HGETALL, EXISTS, HMSET, PEXPIREAT\)/.test(l.assume);
console.log('로그인한 사용자의 요청 하나에 스프링 세션이 보낸 Redis 명령: ' + [...cmds].join(' 또는 ') + ' (assume의 수와 같음: ' + cmdOk + ')'); if (!cmdOk) bad('Redis 명령 수');
const ver = lines.slice(0, 4).join(' '), verOk = /nginx\/1\.27\.5/.test(ver) && /redis 8\.10\.2/.test(ver) && /spring session 4\.1\.1/.test(ver) && /spring boot 4\.1\.1 \| spring security 7\.1\.1 \| nimbus-jose-jwt 10\.9\.1/.test(ver);
console.log('assume에 적은 버전(nginx 1.27.5, Redis 8.10.2, 스프링 세션 4.1.1, 스프링 부트 4.1.1, 시큐리티 7.1.1, nimbus-jose-jwt 10.9.1)이 실행 기록과 같음: ' + verOk); if (!verOk) bad('버전');

// 3. 화면의 코드
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'cmp_auth_'));
const HEAD = ['package app;', '', 'import java.time.Duration;', 'import java.time.Instant;', 'import javax.crypto.SecretKey;', 'import javax.crypto.spec.SecretKeySpec;',
  'import org.springframework.security.oauth2.jose.jws.MacAlgorithm;', 'import org.springframework.security.oauth2.jwt.JwsHeader;', 'import org.springframework.security.oauth2.jwt.Jwt;',
  'import org.springframework.security.oauth2.jwt.JwtClaimsSet;', 'import org.springframework.security.oauth2.jwt.JwtDecoder;', 'import org.springframework.security.oauth2.jwt.JwtEncoder;',
  'import org.springframework.security.oauth2.jwt.JwtEncoderParameters;', 'import org.springframework.security.oauth2.jwt.NimbusJwtDecoder;', 'import org.springframework.security.oauth2.jwt.NimbusJwtEncoder;', ''].join('\n');
const enL = (() => { const list = []; new Function('Lab', fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'en', 'lessons', '06_auth.js'), 'utf8'))({ register: x => list.push(x), fmt: String }); return list[0]; })();
const texts = new Set(); all.filter(c => c.mode === 'jwt' || c.mode === 'refresh').forEach(c => [l, enL].forEach(x => texts.add(x.code(c))));
let ci = 0, cOk = 0;
for (const t of texts) {
  const dir = path.join(work, 'jwt' + (++ci)); fs.mkdirSync(path.join(dir, 'app'), { recursive: true });
  const f = path.join(dir, 'app', 'Demo.java');
  // 생략한 선언(serverKey·memberId·token)은 필드와 매개변수로, 예시로 만든 createRefreshToken은 빈 메서드로 둔다
  fs.writeFileSync(f, HEAD + '\nclass Demo {\n    byte[] serverKey;\n    String createRefreshToken() { return ""; }\n    void run(String memberId, String token) {\n' + t.split('\n').map(x => '        ' + x).join('\n') + '\n    }\n}\n');
  try { cp.execFileSync(JDK + '/javac', ['-encoding', 'UTF-8', '-proc:none', '-cp', LIBS, '-d', path.join(dir, 'classes'), f], { stdio: 'pipe' }); cOk++; }
  catch (e) { bad('JWT 코드 컴파일 실패\n' + String(e.stderr).slice(0, 1200)); }
}
fs.rmSync(work, { recursive: true, force: true });
console.log('화면의 JWT 코드(한국어판·영어판): 서로 다른 글 ' + texts.size + '개 가운데 실제 라이브러리와 함께 컴파일 ' + cOk);
const norm = s => s.replace(/\s*\/\/.*$/gm, '').replace(/\s+/g, ' ');
const jwtSrc = norm(fs.readFileSync(path.join(__dirname, 'src', 'AuthJwtApp.java'), 'utf8')), sesSrc = norm(fs.readFileSync(path.join(__dirname, 'src', 'AuthSessionApp.java'), 'utf8'));
const jwtLines = ['new SecretKeySpec(serverKey, "HmacSHA256");', 'NimbusJwtEncoder.withSecretKey(key).build();', 'NimbusJwtDecoder.withSecretKey(key).build();',
  'JwtClaimsSet claims = JwtClaimsSet.builder() .subject(memberId) .issuedAt(now) .expiresAt(now.plus(Duration.ofMinutes(exp))) .build();', 'JwsHeader header = JwsHeader.with(MacAlgorithm.HS256).build();',
  'String access = encoder.encode(JwtEncoderParameters.from(header, claims)).getTokenValue();', 'String userId = jwt.getSubject();'], RS = 'oauth2ResourceServer(o -> o.jwt(Customizer.withDefaults()))';   // RS는 화면에서 주석 안에 있다
const sesLines = ['HttpSession session = request.getSession();', 'session.setAttribute("memberId", member.getId());', 'HttpSession session = request.getSession(false); if (session == null) { throw new ResponseStatusException(HttpStatus.UNAUTHORIZED); }'];
const jwtCode = norm(l.code({ mode: 'refresh', servers: 2, exp: '15', kick: true })).replace('Duration.ofMinutes(15)', 'Duration.ofMinutes(exp)'), sesCode = norm(codeLocal);
const lineOk = jwtSrc.includes(RS) && l.code({ mode: 'jwt', servers: 2, exp: '25', kick: false }).includes(RS) && jwtLines.every(x => jwtSrc.includes(x) && jwtCode.includes(x)) && sesLines.every(x => sesSrc.includes(x) && sesCode.includes(x));
console.log('화면 코드의 줄(세션 3곳, JWT 8곳)이 서버 소스에 같은 글로 있음: ' + lineOk); if (!lineOk) bad('서버 소스의 줄: ' + jwtLines.filter(x => !(jwtSrc.includes(x) && jwtCode.includes(x))).concat(sesLines.filter(x => !(sesSrc.includes(x) && sesCode.includes(x)))).join(' // '));

// 4. 60초 여유가 결과를 바꾸지 않는가: 실제 기록에서 액세스 토큰을 쓴 요청의 시각과 그때의 만료 시각의 차이를 잰다
let minGap = Infinity;
for (const c of all.filter(c => c.mode === 'jwt' || c.mode === 'refresh')) {
  let accessExp = +c.exp;
  for (const o of one(c)) {
    if (o.kind === 'req' || o.kind === 'retry') minGap = Math.min(minGap, Math.abs(o.t - accessExp));
    if (o.kind === 'refresh' && o.status === 200) accessExp = o.t + (+c.exp);
  }
}
console.log('요청 시각과 만료 시각의 가장 작은 차이: ' + minGap + '분 (60초 여유가 결과를 바꾸지 않으려면 1분 초과, assume은 5분 이상)'); if (!(minGap >= 5)) bad('만료 시각 차이 ' + minGap);
console.log(fail ? '\n대조 실패 ' + fail + '건' : '\n모두 일치');
process.exit(fail ? 1 : 0);
