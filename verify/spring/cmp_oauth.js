// "OAuth 로그인 흐름" 실습을 실제 실행 결과와 대조한다. 사용: node verify/spring/cmp_oauth.js   (실행 결과를 새로 만들려면 먼저 node verify/spring/oauth_flow_run.js)
//  oauth_flow_probe.out.txt: 화면의 application.yml로 띄운 스프링 시큐리티 7.1.1 OAuth2 클라이언트(우리 서비스), 스프링 시큐리티 7.1.1 인가 서버(카카오 인가 서버 자리),
//  리소스 서버로 만든 사용자 정보 API(카카오 API 서버 자리)를 127.0.0.1에서 돌려 네 가지 상황을 실행한 기록. 세 서버가 받은 요청이 순서대로 적혀 있다.
//  1. 상황마다 "주고받은 순서" 표의 모든 줄(누가 누구에게, 경로, 전달된 것)을 실제 기록에서 다시 만들어 모형과 비교하고, 그 줄에 해당하는 요청이 그 순서로 있었는지 본다.
//     결과 표의 세 칸(결과, 우리 서비스가 받은 것, 사용자 비밀번호를 본 곳)도 실제 기록에서 만든다.
//  2. 글의 근거: 비밀값 없는 요청과 틀린 비밀값의 응답, 쓴 코드를 다시 쓰면 invalid_grant, PKCE가 기본, 인가 코드의 수명.
//  3. 실행한 설정이 지금 화면의 application.yml과 같은지(sha256), 영어판의 설정이 주석만 다른지.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { load, combos } = require('../model_rows.js');
const l = load('oauth');
let fail = 0; const bad = m => { fail++; console.log('다름: ' + m); };
const lines = fs.readFileSync(path.join(__dirname, 'oauth_flow_probe.out.txt'), 'utf8').split(/\r?\n/).filter(Boolean);
console.log(lines[0]);
const fact = {}, logs = {};
for (const x of lines) {
  const m = /^(ok|deny|state|reuse) (\S+) => (.*)$/.exec(x); if (!m) continue;
  if (/^log\.\d+$/.test(m[2])) { const p = m[3].split('|'), o = { server: p[0], from: p[1].slice(5), req: p[2] }; p.slice(3).forEach(kv => { const i = kv.indexOf('='); o[kv.slice(0, i)] = kv.slice(i + 1); }); o.params = o.params.slice(1, -1).split(', ').filter(Boolean); (logs[m[1]] = logs[m[1]] || []).push(o); }
  else (fact[m[1]] = fact[m[1]] || {})[m[2]] = m[3];
}
const extra = k => (lines.find(x => x.indexOf('# extra ' + k) === 0) || '').split(' => ')[1] || '';

let ok = 0; const cs = combos(l);
for (const c of cs) {
  const sc = c.sc, F = fact[sc] || {}, G = logs[sc] || [], sim = l.simulate(Object.assign({}, c)), errs = [], want = [], order = [];
  // 기록에서 조건에 맞는 요청을 찾는다. 찾으면 그 자리를 order에 적는다(줄의 순서가 실제 순서와 같은지 보려고)
  const find = (pred, from) => { const i = G.findIndex((o, j) => j >= (from || 0) && pred(o)); return i; };
  const row = (dir, via, what, ok2, at) => { want.push([dir, via, ok2 ? what : '실제 기록에서 확인되지 않음: ' + what]); if (at !== undefined && at >= 0) order.push(at); };
  const has = (o, names) => names.every(n => o.params.includes(n));
  // 1. 사용자가 버튼을 누름 → 우리 서비스가 브라우저를 인가 주소로 보냄
  const iClick = find(o => o.server === 'client' && o.from === 'browser' && o.req === 'GET /oauth2/authorization/kakao' && o.status === '302');
  row('사용자 → 우리 서비스', '브라우저', '"카카오로 로그인" 클릭', iClick >= 0, iClick);
  const iAuthz = find(o => o.server === 'as' && o.from === 'browser' && o.req === 'GET /oauth/authorize' && has(o, ['client_id', 'redirect_uri', 'scope', 'state', 'code_challenge', 'response_type']));
  const p2 = F['2.authorize.params'] || '';
  row('우리 서비스 → 카카오 인가 서버', '브라우저 리다이렉트', 'client_id, redirect_uri, scope, state=x9f2, code_challenge',
    iAuthz >= 0 && /^302 Location http:\/\/127\.0\.0\.1:19650\/oauth\/authorize\?/.test(F['1.click'] || '') && /세션 쿠키: true/.test(F['1.click']) && /response_type=code client_id=abc123 redirect_uri=http:\/\/127\.0\.0\.1:19652\/login\/oauth2\/code\/kakao scope=profile_nickname account_email state=<임의의 값 \d+자> code_challenge=<\d+자> code_challenge_method=S256/.test(p2), iAuthz);
  const iLogin = find(o => o.server === 'as' && o.from === 'browser' && o.req === 'POST /login' && o.userPassword === 'true' && o.status === '302');
  const iConsent = find(o => o.server === 'as' && o.from === 'browser' && o.req === 'POST /oauth/authorize');
  const consentPage = /^200 동의를 묻는 scope \[account_email, profile_nickname\]$/.test(F['3.as.consent.page'] || '');
  const tokenReqs = G.filter(o => o.req === 'POST /oauth/token' && o.from === 'server'), userReqs = G.filter(o => o.req === 'GET /v2/user/me');
  let res, got;
  if (sc === 'deny') {
    row('사용자 → 카카오 인가 서버', '브라우저', '로그인 후 동의 화면에서 "취소"', iLogin >= 0 && consentPage && iConsent > iLogin && !G[iConsent].params.includes('scope'), iConsent);
    const iBack = find(o => o.server === 'client' && o.from === 'browser' && o.req === 'GET /login/oauth2/code/kakao' && has(o, ['error', 'state']) && !o.params.includes('code'));
    row('카카오 인가 서버 → 우리 서비스', '브라우저 리다이렉트', 'error=access_denied, state=x9f2', iBack >= 0 && /error=access_denied \| state가 보낸 값과 같음: true \| code 있음: false/.test(F['4.as.redirect'] || '') && /^302 Location http:\/\/127\.0\.0\.1:19652\/login\?error$/.test(F['5.callback'] || ''), iBack);
    res = /^302 /.test(F['9.me'] || '') ? '로그인 실패 (동의 거부)' : '?';
  } else {
    row('사용자 → 카카오 인가 서버', '브라우저', '카카오 아이디·비밀번호 입력, 동의', iLogin >= 0 && consentPage && iConsent > iLogin && G[iConsent].params.includes('scope'), iConsent);
    if (sc === 'state') {
      const iF1 = find(o => o.server === 'client' && o.from === 'browser' && o.req === 'GET /login/oauth2/code/kakao' && has(o, ['code', 'state'])), iF2 = find(o => o.server === 'client' && o.from === 'browser' && o.req === 'GET /login/oauth2/code/kakao' && o.params.join() === 'code');
      row('공격자가 만든 링크 → 우리 서비스', '브라우저 리다이렉트', 'code=공격자의 코드, state=없음 또는 다른 값', iF1 >= 0 && iF2 >= 0 && /공격자의 code 있음: true \| 공격자의 state가 피해자의 state와 다름: true/.test(F['4.forged.link'] || '') && /code 있음: true \| state가 보낸 값과 같음: true/.test(F['3.victim.consented'] || ''), iF1);
      const rej = /^302 Location http:\/\/127\.0\.0\.1:19652\/login\?error$/;
      row('우리 서비스 → 사용자', '브라우저', '요청 거부', rej.test(F['5.callback.otherState'] || '') && rej.test(F['5.callback.noState'] || '') && G[iF1].status === '302' && G[iF2].status === '302', iF2);
      res = /^302 /.test(F['9.me'] || '') ? '거부 (위조된 요청 차단)' : '?';
    } else {
      const iBack = find(o => o.server === 'client' && o.from === 'browser' && o.req === 'GET /login/oauth2/code/kakao' && has(o, ['code', 'state']));
      const iTok = find(o => o.server === 'as' && o.from === 'server' && o.req === 'POST /oauth/token'), T = G[iTok] || { params: [] };
      const iUser = find(o => o.server === 'api' && o.from === 'server' && o.req === 'GET /v2/user/me'), U = G[iUser] || {};
      const stateSame = /code=<임의의 값 \d+자> \| state가 보낸 값과 같음: true/.test(F['4.as.redirect'] || '');
      // 기록은 요청이 끝난 순서로 적힌다. 돌아온 요청(iBack)은 그 안에서 토큰 교환과 사용자 정보 조회가 끝난 뒤에 끝나므로, 순서 비교에는 넣지 않는다
      row('카카오 인가 서버 → 우리 서비스', '브라우저 리다이렉트', 'code=Aq7Lp (인가 코드), state=x9f2', iBack >= 0 && stateSame && /\/login\/oauth2\/code\/kakao\?code&state /.test(F['4.as.redirect']));
      row('우리 서비스 → 우리 서비스', '서버 내부', 'state 비교: x9f2 = x9f2', stateSame && iTok >= 0);
      row('우리 서비스 → 카카오 인가 서버', '서버 간 직접 통신', 'code=Aq7Lp + client_secret + code_verifier', iTok >= 0 && has(T, ['code', 'client_secret', 'code_verifier', 'grant_type', 'redirect_uri']) && T.clientSecret === 'true', iTok);
      row('카카오 인가 서버 → 우리 서비스', '서버 간 직접 통신', '액세스 토큰 (+ 리프레시 토큰)', T.status === '200' && /access_token/.test(T.resKeys) && /refresh_token/.test(T.resKeys));
      if (sc === 'reuse') {
        const iAtk = find(o => o.server === 'as' && o.from === 'attacker' && o.req === 'POST /oauth/token'), A = G[iAtk] || { params: [] };
        row('공격자 → 카카오 인가 서버', '직접 요청', 'code=Aq7Lp (가로챈 코드, client_secret 없음)', iAtk >= 0 && A.params.includes('code') && !A.params.includes('client_secret') && !A.params.includes('code_verifier') && A.clientSecret === 'false', iAtk);
        row('카카오 인가 서버 → 공격자', '응답', '401 Unauthorized (클라이언트 인증 실패)', A.status === '401' && /^401 body=\(없음\)/.test(F['7.attacker'] || ''));
      }
      row('우리 서비스 → 카카오 API 서버', '서버 간 직접 통신', 'Authorization: Bearer (액세스 토큰)', iUser >= 0 && U.bearer === 'true', iUser);
      row('카카오 API 서버 → 우리 서비스', '서버 간 직접 통신', '카카오 회원 번호, 닉네임, 이메일', U.status === '200' && U.resKeys === '[email, id, nickname]');
      row('우리 서비스 → 사용자', '브라우저', '우리 서비스의 세션 쿠키 또는 JWT', /^302 Location http:\/\/127\.0\.0\.1:19652\/ \| 우리 서비스의 세션 쿠키가 새로 내려옴: true$/.test(F['8.callback'] || '') && /^200 name=1001 attributes=\[email, id, nickname\]/.test(F['9.me'] || ''), iBack);
      res = /^200 /.test(F['9.me'] || '') ? (sc === 'reuse' ? '로그인 성공 (공격자의 코드 재사용은 거부됨)' : '로그인 성공') : '?';
    }
  }
  got = tokenReqs.some(o => o.status === '200') && userReqs.some(o => o.status === '200') ? '액세스 토큰, 사용자 정보' : tokenReqs.length || userReqs.length ? '?' : '없음';
  // 사용자 비밀번호를 받은 서버, client_secret이 실린 요청
  const pwAt = [...new Set(G.filter(o => o.userPassword === 'true').map(o => o.server))].join(), secretVia = [...new Set(G.filter(o => o.clientSecret === 'true').map(o => o.server + '/' + o.from))].join();
  const wantRow = [res, got, pwAt === 'as' ? '카카오뿐' : '비밀번호를 받은 서버: ' + pwAt];
  const rows = sim.events[sim.events.length - 1].snap.rows.map(r => r.cells.map(x => (x && x.v !== undefined ? x.v : x)));
  if (JSON.stringify(rows) !== JSON.stringify(want)) errs.push('주고받은 순서\n' + rows.map((r, i) => '   모형 ' + r.join(' | ') + '\n   실제 ' + (want[i] || []).join(' | ')).join('\n'));
  if (JSON.stringify(sim.row) !== JSON.stringify(wantRow)) errs.push('결과 표 모형 ' + sim.row.join(' | ') + ' / 실제 ' + wantRow.join(' | '));
  if (order.some((v, i) => i > 0 && v <= order[i - 1])) errs.push('요청의 순서가 표와 다름: ' + order.join(' '));
  if (secretVia && secretVia !== 'as/server') errs.push('client_secret이 서버 간 요청 밖에 실림: ' + secretVia);
  if ((sc === 'deny' || sc === 'state') && (tokenReqs.length || userReqs.length)) errs.push('거부된 상황인데 토큰 요청이나 사용자 정보 요청이 있었음');
  if (G.some(o => o.from === 'browser' && (o.req === 'POST /oauth/token' || o.req === 'GET /v2/user/me'))) errs.push('토큰 교환이나 사용자 정보 조회가 브라우저를 거침');
  if (errs.length) bad(JSON.stringify(c) + '\n  ' + errs.join('\n  ')); else ok++;
}
console.log('일치 ' + ok + ' / ' + cs.length + '  (주고받은 순서의 모든 줄과 그 순서, 결과 표 세 칸, 비밀번호는 인가 서버만 받음, client_secret은 서버 간 요청에만 실림)');

// 2. 글의 근거
const e1 = /^401 \{"error":"invalid_client"\}$/.test(extra('틀린 client_secret'));
console.log('틀린 client_secret을 보내면 401과 error=invalid_client: ' + e1); if (!e1) bad('invalid_client');
const e2 = /첫 번째 200 \[access_token, expires_in, refresh_token, scope, token_type\] \| 두 번째 400 \{"error":"invalid_grant"\}/.test(extra('같은 인가 코드를'));
console.log('같은 인가 코드를 client_secret, code_verifier와 함께 두 번 보내면 둘째는 400 invalid_grant: ' + e2); if (!e2) bad('코드 재사용');
const e3 = /error=invalid_request$/.test(extra('code_challenge 없이 인가 요청')) && /^400 \{"error":"invalid_grant"\}$/.test(extra('쓰지 않은 코드를 맞는 client_secret과 함께 보내되 code_verifier를 뺌'));
console.log('인가 서버는 code_challenge 없는 인가 요청을 거절하고, code_verifier 없는 토큰 요청도 거절함(PKCE가 기본): ' + e3); if (!e3) bad('PKCE');
const e4 = /기본값 PT5M \| 수명 2초인 코드를 3초 뒤에 보냄 => 400|기본값 PT5M \| 수명 2초인 코드를 3초 뒤에 보냄/.test(lines.find(x => /# extra 인가 코드의 수명/.test(x)) || '') && /400 \{"error":"invalid_grant"\}$/.test(lines.find(x => /# extra 인가 코드의 수명/.test(x)) || '');
console.log('인가 코드의 수명: 기본값 5분, 수명이 지난 코드는 400 invalid_grant: ' + e4); if (!e4) bad('수명');
const lens = /state=<임의의 값 44자>/.test(fact.ok['2.authorize.params']) && /code=<임의의 값 128자>/.test(fact.ok['4.as.redirect']);
console.log('assume에 적은 실제 값의 길이(state 44자, 인가 코드 128자): ' + lens); if (!lens || !/state는 44자, 인가 코드는 128자/.test(l.assume)) bad('값의 길이');
const verOk = /spring boot 4\.1\.1 \| spring security 7\.1\.1/.test(lines[0]) && /스프링 부트 4\.1\.1과 스프링 시큐리티 7\.1\.1의 OAuth2 클라이언트/.test(l.assume);
if (!verOk) bad('버전');

// 3. 실행한 설정 = 화면의 설정
const code = l.code({}), sha = crypto.createHash('sha256').update(code).digest('hex');
const shaOk = (lines.find(x => /^# screen\.sha256 /.test(x)) || '').split(' ')[2] === sha;
console.log('실행한 설정이 지금 화면의 application.yml과 같음(sha256): ' + shaOk); if (!shaOk) bad('화면 설정이 실행한 뒤에 바뀜. oauth_flow_run.js를 다시 실행');
const enL = (() => { const list = []; new Function('Lab', fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'en', 'lessons', '46_oauth.js'), 'utf8'))({ register: x => list.push(x), fmt: String }); return list[0]; })();
const strip = t => t.split('\n').map(x => x.replace(/\s*#.*$/, '')).filter(x => x.trim()).join('\n');
const enOk = strip(enL.code({})) === strip(code);
console.log('영어판의 설정은 주석만 다름: ' + enOk); if (!enOk) bad('영어판 설정');
console.log(fail ? '\n대조 실패 ' + fail + '건' : '\n모두 일치');
process.exit(fail ? 1 : 0);
