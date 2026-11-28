// gateway 실습의 클라이언트. 게이트웨이와 같은 Docker 네트워크의 node:22-alpine 컨테이너 안에서 실행된다.
//   node gateway_client.js wait
//   node gateway_client.js pass <auth:true|false>          요청 10건을 한 번, 차례로 보냄
//   node gateway_client.js reps <auth:true|false> <횟수>    요청 10건을 여러 번 보내 요청마다 받은 서버를 셈
// 요청 목록과 토큰 없는 요청의 자리(2, 6번째 = 0부터 셀 때 2와 6)는 실습 simulate의 reqs, noAuth와 같다.
'use strict';
const fs = require('fs'), crypto = require('crypto');
const GW = 'http://labv-gateway-gw:8080';
const REQS = [['GET', '/orders/1'], ['POST', '/payments'], ['GET', '/members/me'], ['POST', '/orders'], ['GET', '/orders/2'], ['GET', '/members/7'], ['POST', '/orders'], ['GET', '/payments/9'], ['GET', '/orders/3'], ['GET', '/orders/4']];
const NOAUTH = new Set([2, 6]);
function b64(x) { return Buffer.from(x).toString('base64url'); }
function token() {
  const key = fs.readFileSync('/keys/token-private.pem', 'utf8'), now = Math.floor(Date.now() / 1000);
  const h = b64(JSON.stringify({ alg: 'RS256', typ: 'JWT' })), p = b64(JSON.stringify({ sub: 'user-1', iat: now, exp: now + 3600 }));
  return h + '.' + p + '.' + crypto.sign('RSA-SHA256', Buffer.from(h + '.' + p), key).toString('base64url');
}
async function send(i, auth, tok) {
  const [m, u] = REQS[i], headers = {};
  if (!(auth && NOAUTH.has(i))) headers.Authorization = 'Bearer ' + tok;
  const r = await fetch(GW + u, { method: m, headers });
  const body = (await r.text()).trim();
  return { i, req: m + ' ' + u, status: r.status, body: r.status === 200 ? body : body.replace(/\s+/g, ' ').slice(0, 60), www: r.headers.get('www-authenticate') || '' };
}
(async () => {
  const [mode, a, n] = process.argv.slice(2), auth = a === 'true', tok = token();
  if (mode === 'wait') {
    for (let k = 0; k < 120; k++) { try { const r = await fetch(GW + '/'); if (r.status === 401) { console.log('ready'); return; } } catch (e) { } await new Promise(r => setTimeout(r, 500)); }
    console.log('timeout'); process.exit(1);
  }
  if (mode === 'pass') { const out = []; for (let i = 0; i < REQS.length; i++) out.push(await send(i, auth, tok)); console.log(JSON.stringify(out)); return; }
  if (mode === 'reps') {
    const cnt = REQS.map(() => ({}));
    for (let k = 0; k < +n; k++) for (let i = 0; i < REQS.length; i++) { const r = await send(i, auth, tok), d = r.status === 200 ? r.body : String(r.status); cnt[i][d] = (cnt[i][d] || 0) + 1; }
    console.log(JSON.stringify(cnt)); return;
  }
})().catch(e => { console.error(e); process.exit(1); });
