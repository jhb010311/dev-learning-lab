// "웹 공격 세 가지" 실습의 여덟 가지 조합을 실제 실행 결과(webattack_run.out.txt, webattack_run.js)와 대조한다.
// 사용: node verify/spring/cmp_webattack.js
// 실행: 스프링 부트 4.1.1 + 스프링 시큐리티 7.1.1 + Thymeleaf 3.1.5 서버(화면의 코드를 실습 파일에서 뽑아 만듦), MySQL 8.4, 이 PC의 Chrome(창 없이).
// 대조하는 것: 결과 표의 세 열, 단계의 상자에 적힌 값(서버가 만든 SQL, DB가 받은 SQL, 피해자 브라우저가 받은 HTML, 공격자 폼),
//             단계 글이 말하는 동작(쿠키가 붙었는지, 403/302, 이체 메서드가 실행됐는지, 스크립트가 실행됐는지, 훔친 세션 ID로 계정을 쓸 수 있는지),
//             그리고 요약에 적은 사실(UNION, 여러 문장, 서버 쪽 준비문, 스프링 부트의 HttpOnly 기본값, Lax의 GET과 같은 사이트, 지정 안 한 SameSite의 2분 예외, SameSite=None에는 Secure).
const fs = require('fs'), path = require('path');
const { load, combos } = require('../model_rows.js');
const L = load('webattack');
const lines = fs.readFileSync(path.join(__dirname, 'webattack_run.out.txt'), 'utf8').split(/\r?\n/).filter(Boolean);
console.log(lines[0]);
const R = {};
lines.filter(l => !l.startsWith('#')).forEach(l => { const i = l.indexOf(' => '), f = {}; l.slice(i + 4).split('|').forEach(p => { const k = p.indexOf('='); f[p.slice(0, k)] = p.slice(k + 1).replace(/¦/g, '|').replace(/\\n/g, '\n'); }); R[l.slice(0, i)] = f; });
const norm = t => t.replace(/\s+/g, ' ').trim();
const sim = c => { const r = L.simulate(Object.assign({ atk: 'sqli', d1: 'none', d2: 'none', d3: 'none' }, c)); return { row: r.row, text: r.events.map(e => e.s).join('\n'), sum: r.summary.join('\n'), box: r.events[r.events.length - 1].snap.box, code: L.code(Object.assign({ atk: 'sqli', d1: 'none', d2: 'none', d3: 'none' }, c)) }; };
const props = code => code.split('\n').filter(l => /^server\.[\w.-]+=\S+$/.test(l)).map(l => '--' + l).join(' ');
const boxOf = (s, title) => (s.box.find(b => b[0].startsWith(title)) || [])[1] || '';
const sqlSent = f => (/statement\/sql\/select=([^;]*?)(?: ;; |$)/.exec(f['server-received'] || '') || [])[1] || '';

const CHECK = {
  'sqli|none': (s, P) => {
    const f = R['sqli|none'], u = R['x|sqli|union-concat'];
    P(s.row[0] === '성공' && f.result === '로그인 성공' && +f.rows >= 1, '공격 결과: 모형 ' + s.row[0] + ' / 실제 ' + f.result + '(조회된 행 ' + f.rows + ')');
    P(/비밀번호 없이 로그인/.test(s.row[1]) && /다른 데이터 조회도 가능/.test(s.row[1]) && u.result === '로그인 성공' && /관리자만 보는 메모/.test(u.first), '피해: 비밀번호 없이 로그인, UNION으로 다른 테이블(secret_memo)의 값이 나옴: ' + u.first);
    P(s.row[2] === '-', '막은 지점 없음');
    P(norm(boxOf(s, '서버가 만든 SQL')) === norm(sqlSent(f)), '상자 "서버가 만든 SQL" = MySQL이 받은 문장: ' + sqlSent(f));
    P(+f.rows === 2 && /모두/.test(boxOf(s, 'DB의 실행 결과')), '회원 행이 모두(2행) 조회됨');
    P(boxOf(sim({ atk: 'sqli' }), '공격자가 로그인 폼에 넣은 값').includes('비밀번호: ' + f.password), '공격 값이 화면의 값과 같음');
  },
  'sqli|bind': (s, P) => {
    const f = R['sqli|bind'], sp = R['x|sqli|bind-server-prepared'], ub = R['x|sqli|union-bind'], ok = R['x|sqli|right-password-bind'];
    P(s.row.join('|') === '실패|없음|파라미터 바인딩' && f.result === '로그인 실패' && f.rows === '0', '결과: 모형 ' + s.row.join(' | ') + ' / 실제 ' + f.result + ' ' + f.rows + '행');
    P(norm(boxOf(s, 'DB가 받은 SQL (MySQL Connector/J 기본 설정)')) === norm(sqlSent(f)), '상자 "DB가 받은 SQL" = MySQL이 받은 문장: ' + sqlSent(f));
    P(sp.rows === '0' && /statement\/com\/Prepare/.test(sp['server-received']) && /statement\/com\/Execute/.test(sp['server-received']) && /prepared-statement=SELECT \* FROM member WHERE email = \? AND password = \?/.test(sp['server-received']) && /useServerPrepStmts=true/.test(s.text), 'useServerPrepStmts=true: 틀(?)을 준비하고 따로 실행, 0행: ' + sp['server-received']);
    P(ub.result === '로그인 실패', 'UNION 값도 바인딩하면 0행');
    P(ok.result === '로그인 성공', '바른 비밀번호는 바인딩으로도 로그인됨(막기만 하는 것이 아님)');
  },
  'xss|none': (s, P) => {
    const f = R['xss|none'];
    P(s.row.join('|') === '성공|세션 탈취 (계정 도용)|-' && f.scriptElements === '1' && /JSESSIONID=/.test(f.attackerGot) && f.stolenIsVictimSession === 'true' && f.takeoverMe === 'kim', '결과: 모형 ' + s.row.join(' | ') + ' / 실제 스크립트 실행, 공격자가 받은 것 ' + f.attackerGot + ', 훔친 세션 ID로 /me → ' + f.takeoverMe);
    P(/httpOnly=false/.test(f.setCookie) && /http-only=false/.test(s.code), '세션 쿠키에 HttpOnly 없음(화면의 http-only=false)');
    P(boxOf(s, '피해자 브라우저가 받은 HTML').includes('<script>') && f.html.startsWith('<p><script>'), '받은 HTML에 <script>가 그대로: ' + f.html);
  },
  'xss|escape': (s, P) => {
    const f = R['xss|escape'];
    P(s.row.join('|') === '실패|없음|출력 이스케이프' && f.scriptElements === '0' && f.attackerGot === '(요청 없음)', '결과: 모형 ' + s.row.join(' | ') + ' / 실제 script 요소 ' + f.scriptElements + '개, 공격자 ' + f.attackerGot);
    P(/&lt;script&gt;/.test(f.html) && /&lt;\/script&gt;/.test(f.html) && boxOf(s, '피해자 브라우저가 받은 HTML').includes('&lt;script&gt;'), '받은 HTML의 < >가 &lt; &gt;로: ' + f.html);
    P(f.shownText.startsWith('<script>'), '화면에는 코드가 글자로 보임: ' + f.shownText.split('\n')[0]);
  },
  'xss|httponly': (s, P) => {
    const f = R['xss|httponly'];
    P(s.row.join('|') === '일부 성공|쿠키는 지켰지만 피해자 권한으로 요청 가능|HttpOnly (쿠키 읽기만 막음)', '모형 ' + s.row.join(' | '));
    P(f.scriptElements === '1' && /^v=$/.test(f.attackerGot) && f.documentCookie === '(빈 글)' && f.takeoverMe === '-', '스크립트는 실행됐지만 document.cookie에 세션 ID가 없음: 공격자가 받은 것 ' + f.attackerGot);
    P(+f.extraActAsVictimComments >= 1, '같은 페이지의 스크립트가 피해자 이름으로 댓글을 씀(덧붙인 확인): ' + f.extraActAsVictimComments + '건');
    P(/httpOnly=true/.test(f.setCookie), '세션 쿠키에 HttpOnly 있음');
  },
  'csrf|none': (s, P) => {
    const f = R['csrf|none'];
    P(s.row.join('|') === '성공|피해자 계좌에서 이체 실행|-' && f.post === 'cookie=피해자의 세션 쿠키,_csrf=없음,status=200' && f.transfer === 'TRANSFER|by=kim|to=공격자 계좌|amount=1000000', '결과: 모형 ' + s.row.join(' | ') + ' / 실제 ' + f.post + ' ' + f.transfer);
    P(/sameSite=None/.test(f.setCookie) && /secure=true/.test(f.setCookie), '세션 쿠키 SameSite=None; Secure: ' + f.setCookie);
  },
  'csrf|token': (s, P) => {
    const f = R['csrf|token'];
    P(s.row[0] === '실패' && s.row[1] === '없음' && /CSRF 토큰/.test(s.row[2]) && f.post === 'cookie=피해자의 세션 쿠키,_csrf=없음,status=403' && f.transfer === '(실행 안 됨)', '결과: 모형 ' + s.row.join(' | ') + ' / 실제 ' + f.post + ' ' + f.transfer);
    P(/403/.test(s.text) && /쿠키를 붙여 보냈습니다/.test(s.text), '단계 글: 쿠키는 붙어 왔고 403');
    P(/^있음/.test(f.ownFormHiddenCsrf) && /_csrf=있음,status=200/.test(f.ownFormPost) && f.ownFormTransfer === 'TRANSFER|by=kim|to=친구 계좌|amount=1000', 'th:action 폼에 _csrf 숨은 입력이 들어가고, 그 폼의 POST는 이체됨: ' + f.ownFormHiddenCsrf);
  },
  'csrf|samesite': (s, P) => {
    const f = R['csrf|samesite'];
    P(s.row[0] === '실패' && s.row[1] === '없음' && /보조 방어/.test(s.row[2]) && f.post === 'cookie=없음,_csrf=없음,status=302,location=/login' && f.transfer === '(실행 안 됨)' && /\/login$/.test(f.landed), '결과: 모형 ' + s.row.join(' | ') + ' / 실제 ' + f.post + ' → ' + f.landed);
    P(/sameSite=Lax/.test(f.setCookie) && /로그인 화면으로 돌려보냅니다/.test(s.text), '세션 쿠키 SameSite=Lax, 단계 글: 로그인 화면으로');
    P(/^\/me kim$/.test(f.laxLinkGetMe) && /링크로 넘어가는 GET에는 쿠키를 붙이므로/.test(s.sum), '요약: 다른 사이트에서 링크로 넘어가는 GET에는 Lax 쿠키가 붙음: ' + f.laxLinkGetMe);
    P(f.subdomainPost === '피해자의 세션 쿠키가 붙음' && /by=kim/.test(f.subdomainTransfer) && /blog\.bank\.example/.test(s.sum), '요약: 같은 사이트의 다른 서브도메인에서 보낸 POST에는 Lax 쿠키가 붙고 이체됨: ' + f.subdomainTransfer);
    const n = R['csrf|x-nosamesite'];
    P(/sameSite=\(지정 안 함\)/.test(n.setCookie) && n.soon_post.startsWith('cookie=피해자의 세션 쿠키') && +n.soon_secondsAfterLogin < 120 && n.later_post.startsWith('cookie=없음') && +n.later_secondsAfterLogin > 120 && /2분/.test(s.sum), '요약: 지정하지 않은 SameSite는 발급 ' + n.soon_secondsAfterLogin + '초 뒤에는 붙고 ' + n.later_secondsAfterLogin + '초 뒤에는 안 붙음');
  },
};
// SameSite=None에는 Secure가 있어야 한다(화면의 방어 없음 코드의 주석)
const ns = R['csrf|x-none-without-secure'];
const extra = [['SameSite=None인데 Secure가 없으면 브라우저가 세션 쿠키를 받지 않아 로그인이 유지되지 않음', !/JSESSIONID/.test(ns.cookiesStored) && /^\/login/.test(ns.meInBrowser) && /SameSite=None은 Secure와 함께 써야 한다/.test(sim({ atk: 'csrf', d3: 'none' }).code)],
  ['스프링 부트 기본 설정의 세션 쿠키에는 HttpOnly가 붙어 스크립트가 세션 ID를 읽지 못함', /httpOnly=true/.test(R['xss|default'].setCookie) && R['xss|default'].attackerGot === 'v=' && /기본으로 붙이므로/.test(sim({ atk: 'xss', d2: 'none' }).sum)],
  ['여러 문장: Connector/J 기본(allowMultiQueries=false)은 문법 오류로 DELETE가 실행되지 않고, allowMultiQueries=true는 DELETE까지 실행됨', /SQLSyntaxErrorException/.test(R['x|sqli|multi-default'].error) && R['x|sqli|multi-default'].after === R['x|sqli|multi-default'].before && R['x|sqli|multi-allowMultiQueries'].after === '0' && /allowMultiQueries=false/.test(sim({ atk: 'sqli' }).sum)],
  ['댓글이 화면의 글 그대로 저장됨', ['none', 'escape', 'httponly'].every(d => R['xss|' + d].stored === 'lee sameAsScreen=1')]];
let ok = 0, n = 0; const seen = new Set();
for (const c of combos(L)) {
  const key = c.atk + '|' + (c.atk === 'sqli' ? c.d1 : c.atk === 'xss' ? c.d2 : c.d3);
  if (seen.has(key)) continue; seen.add(key); n++;
  const s = sim(c), probs = [];
  CHECK[key](s, (cond, msg) => { if (!cond) probs.push(msg); });
  // 화면의 application.properties 줄 = 실제로 서버에 준 실행 인자
  const f = R[key];
  if (c.atk !== 'sqli' && f.args !== undefined && f.args !== (props(s.code) || '(쿠키 설정 없음)')) probs.push('서버에 준 설정이 화면과 다름: ' + f.args + ' / 화면 ' + props(s.code));
  if (probs.length) console.log('다름: ' + key + '\n   ' + probs.join('\n   ')); else ok++;
}
extra.forEach(e => { if (!e[1]) console.log('덧붙인 확인 실패: ' + e[0]); });
console.log('일치 ' + ok + ' / ' + n + ' (덧붙인 확인 ' + extra.filter(e => e[1]).length + ' / ' + extra.length + ')');
process.exit(ok === n && extra.every(e => e[1]) ? 0 : 1);
