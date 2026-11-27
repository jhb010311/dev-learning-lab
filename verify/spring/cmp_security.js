// "시큐리티 필터 체인" 실습을 실제 실행 결과와 대조한다. 사용: node verify/spring/cmp_security.js
// (실행 결과를 새로 만들려면 먼저 node verify/spring/security_std_run.js)
//  security_std_probe.out.txt: 화면의 설정 코드를 그대로 설정 클래스로 만든 스프링 부트 4.1.1 + 스프링 시큐리티 7.1.1 리소스 서버
//  (oauth2ResourceServer가 넣는 BearerTokenAuthenticationFilter, BearerTokenAuthenticationEntryPoint, BearerTokenAccessDeniedHandler가 실제로 돈다)에
//  열두 조합을 HTTP 요청으로 보낸 결과다. 대역은 없다.
//  1. 열두 조합의 표 네 칸(응답, 인증됐나, 끝난 지점, 컨트롤러 실행)과, 단계가 지나는 곳의 순서(어느 필터에서 막히고 누가 응답을 만드는지),
//     SecurityContext에 놓인 인증 정보를 비교한다.
//  2. 요약 글과 단계 글의 근거: WWW-Authenticate 헤더, 응답 뒤 SecurityContext가 비워짐, 403이 오류 페이지로 다시 넘어가지 않음,
//     @ControllerAdvice에 닿지 않음, 직접 만든 필터가 틀린 토큰을 넘기면 200, 진입점·처리기를 바꿔 넘기면 그 응답이 나감.
//  3. 실행한 설정 코드가 지금 화면의 코드와 같은지(sha256), 영어판의 코드가 주석만 다른지.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { load, combos } = require('../model_rows.js');
const l = load('security');
let fail = 0; const bad = m => { fail++; console.log('다름: ' + m); };

const lines = fs.readFileSync(path.join(__dirname, 'security_std_probe.out.txt'), 'utf8').split(/\r?\n/).filter(Boolean);
console.log(lines[0]);
const meta = {}; lines.filter(x => /^# \S+ /.test(x)).forEach(x => { const m = /^# (\S+) (.*)$/.exec(x); meta[m[1]] = m[2]; });
const real = {}; lines.filter(x => x.includes(' => ') && x[0] !== '#').forEach(x => { const [k, v] = x.split(' => '); const p = v.split('|'); const o = { status: +p[0] }; p.slice(1).forEach(kv => { const i = kv.indexOf('='); o[kv.slice(0, i)] = kv.slice(i + 1); }); real[k] = o; });
const cs = combos(l);

// 1. 표와 단계
let ok = 0;
for (const c of cs) {
  const r = real['std|' + c.who + '|' + c.path], sim = l.simulate(Object.assign({}, c)), row = sim.row, errs = [];
  if (!r) { bad('실제 결과 없음 ' + JSON.stringify(c)); continue; }
  const by = r.statusBy, viaEtf = / < ExceptionTranslationFilter < /.test(by), inBearer = /^401 BearerTokenAuthenticationEntryPoint < BearerTokenAuthenticationFilter < /.test(by) && !viaEtf;
  const authAt = r.authz !== '-' ? r.authz.split('@')[1] : r.auth, jwtAuth = /^JwtAuthenticationToken:/.test(authAt), anon = /^AnonymousAuthenticationToken:/.test(authAt);
  const ended = r.status === 200 ? '컨트롤러' : /^401 BearerTokenAuthenticationEntryPoint < /.test(by) ? 'AuthenticationEntryPoint' + (inBearer ? ' (토큰 확인 필터에서)' : '') : /^403 BearerTokenAccessDeniedHandler < /.test(by) && viaEtf ? 'AccessDeniedHandler' : '? ' + by;
  const want = [{ 200: '200 OK', 401: '401 Unauthorized', 403: '403 Forbidden' }[r.status], jwtAuth ? '예' : '아니오', ended, r.controller === 'true' ? '실행됨' : '실행 안 됨'];
  if (JSON.stringify(row) !== JSON.stringify(want)) errs.push('표\n   모형 ' + row.join(' | ') + '\n   실제 ' + want.join(' | '));
  // 지나는 곳: 요청 진입, 토큰 확인 필터, (익명 표시), 인가 판단, (컨트롤러), (예외 변환 필터), 응답
  const stages = ['IN', 'BEARER'].concat(anon ? ['ANON'] : [], r.authz !== '-' ? ['AUTHZ'] : [], r.controller === 'true' ? ['CTL'] : [], viaEtf ? ['ETF'] : [], ['OUT']);
  const model = sim.events.map(e => e.snap.cur);
  if (JSON.stringify(stages) !== JSON.stringify(model)) errs.push('지나는 곳\n   모형 ' + model.join(' > ') + '\n   실제 ' + stages.join(' > '));
  const blocked = sim.events.filter(e => e.snap.bad).map(e => e.snap.bad), wantBlocked = inBearer ? ['BEARER'] : /^denied@/.test(r.authz) ? ['AUTHZ', 'ETF'] : [];
  if (JSON.stringify(blocked) !== JSON.stringify(wantBlocked)) errs.push('막힌 곳 모형 ' + blocked + ' / 실제 ' + wantBlocked);
  // SecurityContext에 놓인 인증 정보 (토큰 확인 필터를 지난 뒤)
  const ctxModel = sim.events.map(e => e.snap.ctx).find(x => /^JwtAuthenticationToken/.test(x)), ctxAnon = sim.events.some(e => /^익명 사용자/.test(e.snap.ctx));
  if (jwtAuth) { const m = /^JwtAuthenticationToken:(\d+):\[FACTOR_BEARER, (ROLE_\w+)\]$/.exec(authAt); if (!m || ctxModel !== 'JwtAuthenticationToken · 회원 ' + m[1] + ' · ' + m[2]) errs.push('인증 정보 모형 ' + ctxModel + ' / 실제 ' + authAt); }
  else if (ctxModel) errs.push('모형에만 인증 정보가 있음');
  if (anon !== ctxAnon) errs.push('익명 표시 모형 ' + ctxAnon + ' / 실제 ' + anon);
  if (r.controller === 'true' && jwtAuth && !/^sub=7,role=(USER|ADMIN)$/.test(r.principal)) errs.push('@AuthenticationPrincipal Jwt ' + r.principal);
  if (r.afterChain !== 'null') errs.push('응답 뒤 SecurityContext가 비워지지 않음: ' + r.afterChain);
  if (r.dispatch !== 'REQUEST') errs.push('오류 페이지로 다시 넘어감: ' + r.dispatch);
  if (r.status === 418 || /^advice:/.test(r.body)) errs.push('@ControllerAdvice에 닿음');
  if (errs.length) bad(JSON.stringify(c) + ' ' + errs.join('\n  ')); else ok++;
}
console.log('일치 ' + ok + ' / ' + cs.length + '  (표 네 칸, 지나는 곳의 순서와 막힌 곳, SecurityContext의 인증 정보, 응답 뒤 비워짐, 오류 페이지로 넘어가지 않음, @ControllerAdvice에 닿지 않음)');

// 2. 글의 근거
const wwwOk = /^Bearer error="invalid_token", error_description="[^"]*Invalid signature"/.test(real['std|bad|public'].www) && /^Bearer error="insufficient_scope"/.test(real['std|user|admin'].www) && /^Bearer( |$)/.test(real['std|none|orders'].www) && !/error=/.test(real['std|none|orders'].www);
console.log('WWW-Authenticate 헤더(토큰 없음: Bearer, 틀린 토큰: invalid_token, 권한 부족: insufficient_scope): ' + wwwOk); if (!wwwOk) bad('헤더');
const customOk = real['custom|bad|public'] && real['custom|bad|public'].status === 200 && real['custom|bad|public'].controller === 'true';
console.log('직접 만든 필터가 틀린 토큰을 넘기면 /public/notice가 200: ' + customOk); if (!customOk) bad('custom 근거');
const sumText = cs.map(c => l.simulate(Object.assign({}, c)).summary.join(' ')).join(' ');
if (!/직접 만들어 틀린 토큰을 거절하지 않고 넘기게 짜면 이 요청은 200/.test(sumText)) bad('요약에 custom 근거 문장이 없음');
const hOk = real['handlers|none|orders'].status === 401 && real['handlers|none|orders'].body === '{"error":"login required"}' && real['handlers|bad|public'].status === 401 && real['handlers|bad|public'].body === '{"error":"login required"}' && real['handlers|user|admin'].status === 403 && real['handlers|user|admin'].body === '{"error":"forbidden"}';
console.log('oauth2ResourceServer에 진입점과 처리기를 넘기면 401·403 응답이 그 구현으로 바뀜: ' + hOk); if (!hOk) bad('handlers 근거');
const chain = meta['chain.std'] || '';
const order = ['BearerTokenAuthenticationFilter', 'AnonymousAuthenticationFilter', 'ExceptionTranslationFilter', 'AuthorizationFilter'].map(n => chain.split(' > ').indexOf(n));
const orderOk = order.every((v, i) => v >= 0 && (i === 0 || v > order[i - 1]));
console.log('필터 순서(토큰 확인 > 익명 > 예외 변환 > 인가): ' + orderOk); if (!orderOk) bad('필터 순서');
const stageOrder = l.STAGES.map(s => s[0]).join(','); if (stageOrder !== 'IN,BEARER,ANON,ETF,AUTHZ,CTL,OUT') bad('모형의 필터 배치 ' + stageOrder);
const beanOk = /JwtDecoder=NimbusJwtDecoder JwtAuthenticationConverter=\[jwtAuthenticationConverter\]/.test(meta['beans.std'] || '');
console.log('화면의 jwtDecoder, jwtAuthenticationConverter 빈이 등록되어 쓰임(role 클레임 → ROLE_ 권한): ' + beanOk); if (!beanOk) bad('빈');

// 3. 실행한 코드 = 화면의 코드
const code = l.code({}), sha = crypto.createHash('sha256').update(code).digest('hex');
const shaOk = meta['screen.sha256'] === sha;
console.log('실행한 설정 코드가 지금 화면의 코드와 같음(sha256): ' + shaOk); if (!shaOk) bad('화면 코드가 실행한 뒤에 바뀜. security_std_run.js를 다시 실행');
const enL = (() => { const list = []; new Function('Lab', fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'en', 'lessons', '30_security.js'), 'utf8'))({ register: x => list.push(x), fmt: String }); return list[0]; })();
const strip = t => t.split('\n').map(x => x.replace(/\s*\/\/.*$/, '')).filter(x => x.trim()).join('\n');
const enOk = strip(enL.code({})) === strip(code);
console.log('영어판의 설정 코드는 주석만 다름: ' + enOk); if (!enOk) bad('영어판 코드');
console.log(fail ? '\n대조 실패 ' + fail + '건' : '\n모두 일치');
process.exit(fail ? 1 : 0);
