// "JWT의 구조와 검증" 실습을 실제 실행 결과와 대조한다. 사용: node verify/net/cmp_jwt.js
//  1. ../spring/jwt_decoder_probe.out.txt (../spring/src/JwtDecoderProbe.java): 실제 NimbusJwtDecoder(Spring Security 7.1.1, nimbus-jose-jwt 10.9.1)로
//     열두 경우를 decode한 결과. 모형의 스물네 조합(보는 코드 두 가지 포함)마다 표의 네 칸(서명·만료·판단·거절 이유)과 화면의 예외 메시지, 토큰 글자를 비교한다.
//       pinned: 화면의 토큰 글자 + 시계를 화면의 검증 시각에 고정한 디코더     system: 화면의 코드 그대로인 디코더(시스템 시계) + exp를 실행 시각 기준으로 만든 토큰
//       http  : 같은 디코더를 단 리소스 서버(oauth2ResourceServer)의 응답 코드와 WWW-Authenticate 헤더 (단계 글 "401과 invalid_token"의 근거)
//  2. jwt_probe.out.txt (jwt_probe.js, Node.js crypto): 같은 토큰 글자가 나오는지(JDK와 Node가 같은 값을 내는지)만 본다.
//  3. 화면의 "속에서 하는 일" 코드를 조합마다 뽑아 JDK로 컴파일하고 그대로 실행해, true/false가 실제 디코더의 판단과 같은지 본다.
//  4. 화면의 표준 코드(JwtDecoder)를 조합마다(한국어판·영어판) 뽑아 실제 라이브러리와 함께 javac로 컴파일한다. 같은 줄을 실행한 것이 1번의 Probe다.
//     문제 4의 근거(catch 순서를 바꾸면 컴파일 오류)도 실제 라이브러리로 확인한다.
// 컴파일한 파일은 OS 임시 폴더에 쓰고 끝나면 지운다.
const fs = require('fs'), path = require('path'), cp = require('child_process'), os = require('os');
const { load, combos } = require('../model_rows.js');
const l = load('jwt');
const JDK = 'E:/dev/jdk-21.0.12.1+1/bin', LIBS = 'E:/dev/java-interview-lab/verify/spring/libs/*;E:/dev/java-interview-lab/verify/spring/libs-oauth2/*';
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'cmp_jwt_'));
const read = f => fs.readFileSync(f, 'utf8').split(/\r?\n/).filter(Boolean);
let fail = 0; const bad = m => { fail++; console.log('다름: ' + m); };

// 1. 실제 디코더의 결과
const jl = read(path.join(__dirname, '..', 'spring', 'jwt_decoder_probe.out.txt'));
console.log(jl[0]);
const meta = {}; jl.filter(x => /^# \S+ /.test(x)).forEach(x => { const m = /^# (\S+) (.*)$/.exec(x); meta[m[1]] = m[2]; });
const real = {}; jl.filter(x => x.includes(' => ') && !x.startsWith('#')).forEach(x => { const [k, v] = x.split(' => '); real[k] = v.split('|'); });
const V = l.V, cs = combos(l);
// 실제 결과 한 줄에서 모형의 표 네 칸을 만든다 (예외 이름과 메시지로 어디서 걸렸는지 안다)
function wantRow(r, c) {
  const accept = r[0] === 'accept', std = c.view === 'std';
  const where = accept ? 'ok' : /Unsupported algorithm of none/.test(r[2]) ? 'alg' : /Invalid signature/.test(r[2]) ? 'sig' : /Jwt expired at/.test(r[2]) ? 'exp' : '?';
  const late = V.now[c.time] >= V.exp;   // 검증 시각이 exp 뒤인가 (설정에서 정해지는 값)
  return [where === 'alg' ? '하지 않음 (알고리즘에서 거절)' : where === 'sig' ? '불일치' : '일치',
    where === 'alg' || where === 'sig' ? '하지 않음 (앞에서 거절)' : where === 'exp' ? '만료됨 (60초 여유도 지남)' : late ? '만료 30초 뒤 · 60초 여유 안' : '만료 전',
    accept ? '통과 · role ' + r[2].replace('role=', '') : '거절',
    accept ? '없음' : std ? r[1] + ' (' + { alg: 'Unsupported algorithm of none', sig: 'Invalid signature', exp: 'Jwt expired' }[where] + ')' : { alg: 'alg가 HS256이 아님', sig: '서명이 다름', exp: '만료 시각이 지남' }[where]];
}
let ok = 0;
for (const c of cs) {
  const sim = l.simulate(Object.assign({}, c)), row = sim.row, text = sim.events.map(e => e.s).join('\n'), errs = [];
  for (const kind of ['pinned', 'system']) {
    const r = real[kind + ' ' + c.tok + '|' + c.time];
    if (!r) { errs.push(kind + ' 실행 결과 없음'); continue; }
    const want = wantRow(r, c);
    if (JSON.stringify(want) !== JSON.stringify(row)) errs.push(kind + ' 표가 다름\n   모형 ' + row.join(' | ') + '\n   실제 ' + want.join(' | '));
    if (r[0] === 'accept' && r[1] !== 'sub=7') errs.push(kind + ' sub');
    if (kind === 'pinned' && r[0] !== 'accept' && c.view === 'std' && text.indexOf(r[2]) < 0) errs.push('단계 글에 실제 메시지가 없음: ' + r[2]);
  }
  for (const kind of ['http.pinned', 'http.system']) {
    const r = real[kind + ' ' + c.tok + '|' + c.time], d = real[kind.slice(5) + ' ' + c.tok + '|' + c.time];
    if (!r || !d) { errs.push(kind + ' 실행 결과 없음'); continue; }
    const accept = row[2].indexOf('통과') === 0, www = r.slice(1).join('|');
    if (accept ? r[0] !== '200' || r.slice(1, 3).join('|') !== 'body=' + d.slice(1).join('|') : r[0] !== '401' || www.indexOf('www=Bearer error="invalid_token", error_description="' + d[2] + '"') < 0) errs.push(kind + ' 응답이 다름: ' + r.join('|'));
  }
  if (sim.tk.text !== meta['token.' + c.tok]) errs.push('토큰 글자');
  if (sim.tk.expect !== (c.tok === 'ok' ? meta['token.ok'].split('.')[2] : meta['sig.serverForAdmin'])) errs.push('서버가 다시 계산한 서명 값');
  if (errs.length) bad(JSON.stringify(c) + ' ' + errs.join(', ')); else ok++;
}
console.log('일치 ' + ok + ' / ' + cs.length + '  (모형의 표 네 칸 = 실제 NimbusJwtDecoder의 결과: 시계 고정·시스템 시계 두 가지, 리소스 서버의 응답 코드와 WWW-Authenticate 포함)');
const msgOk = [V.msgSig, V.msgNone, V.msgExp].every(m => jl.some(x => x.startsWith('pinned ') && x.endsWith('|' + m)));
console.log('화면의 예외 메시지 3개가 실제 예외의 메시지와 같음: ' + msgOk); if (!msgOk) bad('예외 메시지');
const bOk = jl.includes('# boundary exp+60s: accept') && jl.includes('# boundary exp+61s: reject');
console.log('만료 여유 경계(exp+60초 통과, +61초 거절): ' + bOk); if (!bOk) bad('경계');
const sOk = jl.some(x => /^# skew10 exp\+30s: reject\|JwtValidationException/.test(x)) && jl.includes('# skew10 exp+10s: accept') && jl.includes('# skew10 exp+11s: reject');
console.log('여유를 10초로 줄인 검증기(createDefaultWithValidators + setJwtValidator): exp+30초 거절, +10초 통과, +11초 거절: ' + sOk); if (!sOk) bad('여유 10초');
const hOk = jl.some(x => /^# JwtValidationException extends BadJwtException \| BadJwtException extends JwtException \| JwtException is RuntimeException: true$/.test(x));
console.log('JwtValidationException이 BadJwtException을 물려받음(둘 다 RuntimeException 계열): ' + hOk); if (!hOk) bad('상속 관계');
const oOk = ['malformed', 'alg=HS384', 'typ=at\\+jwt', '16바이트 키'].every(k => jl.some(x => new RegExp('^# other ' + k + '.*: reject\\|').test(x)));
console.log('형식 오류, 다른 알고리즘, typ, 짧은 키도 디코더가 거절함: ' + oOk); if (!oOk) bad('그 밖의 경우');
const cOk = /BearerTokenAuthenticationFilter/.test(meta.chain || '');
console.log('리소스 서버의 필터 체인에 BearerTokenAuthenticationFilter가 있음: ' + cOk); if (!cOk) bad('필터');
// 모형의 시각 값
const tOk = ['before', 'grace', 'after'].every(t => (meta['time.' + t] || '').split(' ')[0] === String(V.now[t]) && (meta['time.' + t] || '').endsWith(V.nowText[t].replace(' UTC', 'Z').replace(' ', 'T')));
console.log('시각 값과 표기: ' + tOk); if (!tOk) bad('시각 값');

// 2. Node.js로 만든 토큰 글자
const nl = read(path.join(__dirname, 'jwt_probe.out.txt')), nmeta = {};
nl.filter(x => /^# token\./.test(x)).forEach(x => { const m = /^# token\.(\S+) (.*)$/.exec(x); nmeta[m[1]] = m[2]; });
const nOk = ['ok', 'payload', 'otherkey', 'none'].every(k => nmeta[k] === meta['token.' + k]);
console.log(nl[0] + ' | JDK와 같은 토큰 글자: ' + nOk); if (!nOk) bad('Node 토큰');

// 3. "속에서 하는 일" 코드 실행: 결과를 실제 디코더의 판단(pinned)과 비교한다
const insideTexts = new Map();
for (const c of cs.filter(c => c.view === 'inside')) {
  const t = l.code(c), body = t.slice(t.indexOf('boolean check(')).replace(/\s*\/\/ ← 이번 토큰[^\n]*/g, '');
  insideTexts.set(body, (insideTexts.get(body) || []).concat([c]));
}
let ri = 0, runOk = 0, runN = 0;
for (const [body, list] of insideTexts) {
  const dir = path.join(work, 'inside' + (++ri)); fs.mkdirSync(dir, { recursive: true });
  const src = ['import static java.nio.charset.StandardCharsets.UTF_8;', 'import static java.nio.charset.StandardCharsets.US_ASCII;', 'import java.security.MessageDigest;', 'import java.time.Instant;', 'import java.util.Base64;', 'import javax.crypto.Mac;', 'import javax.crypto.spec.SecretKeySpec;', '',
    'public class Inside {', '    byte[] serverKey = "shop-example-hs256-secret-key-01".getBytes(US_ASCII);   // 시험용 값', '',
    body.split('\n').map(x => '    ' + x).join('\n'), '',
    '    public static void main(String[] a) throws Exception { System.out.println(new Inside().check(a[0], Long.parseLong(a[1]))); }', '}'].join('\n');
  fs.writeFileSync(path.join(dir, 'Inside.java'), src);
  try { cp.execFileSync(JDK + '/javac', ['-encoding', 'UTF-8', '-d', dir, path.join(dir, 'Inside.java')], { stdio: 'pipe' }); }
  catch (e) { bad('속에서 하는 일 코드 컴파일 실패\n' + String(e.stderr).slice(0, 800)); continue; }
  for (const c of list) {
    runN++;
    const out = cp.execFileSync(JDK + '/java', ['-cp', dir, 'Inside', l.token(c).text, String(V.now[c.time])], { encoding: 'utf8' }).trim();
    const want = (real['pinned ' + c.tok + '|' + c.time] || [])[0] === 'accept' ? 'true' : 'false';
    if (out === want) runOk++; else bad('속에서 하는 일 실행 ' + JSON.stringify(c) + ' 실행 ' + out + ' / 실제 디코더 ' + want);
  }
}
console.log('"속에서 하는 일" 코드: 서로 다른 글 ' + insideTexts.size + '개 컴파일, 실행 결과와 실제 디코더의 판단 일치 ' + runOk + ' / ' + runN);

// 4. 표준 코드 컴파일 (실제 라이브러리와 함께, 한국어판·영어판)
const enL = (() => { const list = []; new Function('Lab', fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'en', 'lessons', '154_jwt.js'), 'utf8'))({ register: x => list.push(x), fmt: String }); return list[0]; })();
const HEAD = ['package app;', '', 'import javax.crypto.SecretKey;', 'import javax.crypto.spec.SecretKeySpec;', 'import org.springframework.security.oauth2.jwt.BadJwtException;', 'import org.springframework.security.oauth2.jwt.Jwt;',
  'import org.springframework.security.oauth2.jwt.JwtDecoder;', 'import org.springframework.security.oauth2.jwt.JwtValidationException;', 'import org.springframework.security.oauth2.jwt.NimbusJwtDecoder;', ''].join('\n');
const javac = (dir, file) => cp.execFileSync(JDK + '/javac', ['-encoding', 'UTF-8', '-proc:none', '-cp', LIBS, '-d', path.join(dir, 'classes'), file], { stdio: 'pipe' });
const stdTexts = new Set(); cs.filter(c => c.view === 'std').forEach(c => { stdTexts.add(l.code(c)); stdTexts.add(enL.code(c)); });
let si = 0, sOk2 = 0;
for (const t of stdTexts) {
  const dir = path.join(work, 'std' + (++si)); fs.mkdirSync(path.join(dir, 'app'), { recursive: true });
  const f = path.join(dir, 'app', 'Demo.java');
  fs.writeFileSync(f, HEAD + '\nclass Demo {\n    byte[] serverKey;\n    void run(String token) {\n' + t.split('\n').map(x => '        ' + x).join('\n') + '\n    }\n}\n');
  try { javac(dir, f); sOk2++; } catch (e) { bad('표준 코드 컴파일 실패\n' + String(e.stderr).slice(0, 800)); }
}
console.log('표준 코드(JwtDecoder, 한국어판·영어판): 서로 다른 글 ' + stdTexts.size + '개 가운데 실제 라이브러리와 함께 컴파일 ' + sOk2);
const probeSrc = fs.readFileSync(path.join(__dirname, '..', 'spring', 'src', 'JwtDecoderProbe.java'), 'utf8'), one = l.code({ tok: 'ok', time: 'before', view: 'std' });
const lineOk = ['SecretKey key = new SecretKeySpec(serverKey, "HmacSHA256");', 'NimbusJwtDecoder.withSecretKey(key).build()', 'decoder.decode(token)', 'jwt.getSubject()', 'jwt.getClaimAsString("role")', 'oauth2ResourceServer(o -> o.jwt(Customizer.withDefaults()))'].every(x => probeSrc.includes(x) && one.includes(x));
console.log('화면 표준 코드의 줄(디코더 만들기, decode, 클레임 읽기, oauth2ResourceServer)이 Probe에 같은 글로 있음: ' + lineOk); if (!lineOk) bad('Probe의 줄');
// 문제 4: catch 순서를 바꾸면 컴파일 오류
{
  const dir = path.join(work, 'quiz4'); fs.mkdirSync(path.join(dir, 'app'), { recursive: true });
  const f = path.join(dir, 'app', 'Demo.java');
  fs.writeFileSync(f, HEAD + '\nclass Demo {\n    void run(JwtDecoder decoder, String token) {\n        try { decoder.decode(token); }\n        catch (BadJwtException e) { }\n        catch (JwtValidationException e) { }\n    }\n}\n');
  let msg = ''; try { javac(dir, f); } catch (e) { msg = String(e.stderr); }
  const q4 = /has already been caught/.test(msg);
  console.log('문제 4: BadJwtException을 먼저 잡으면 JwtValidationException catch가 컴파일 오류(has already been caught): ' + q4); if (!q4) bad('문제 4 근거');
}
fs.rmSync(work, { recursive: true, force: true });
console.log(fail ? '\n대조 실패 ' + fail + '건' : '\n모두 일치');
process.exit(fail ? 1 : 0);
