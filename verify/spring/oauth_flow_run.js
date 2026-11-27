// "OAuth 로그인 흐름" 실습의 화면 설정(application.yml)으로 실제 OAuth2 클라이언트를 띄우고, 인가 서버와 API 서버까지 127.0.0.1에서 돌려 네 가지 상황을 실행한다.
// 사용: node verify/spring/oauth_flow_run.js   → verify/spring/oauth_flow_probe.out.txt   (src/OauthFlowProbe.java 참고)
// 화면의 설정에서 바꾸는 것은 세 가지뿐이다: 주소의 호스트(kauth.kakao.com, kapi.kakao.com, shop.example → 127.0.0.1의 포트), https → http, 가려 둔 client-secret → 시험값.
const fs = require('fs'), path = require('path'), cp = require('child_process'), crypto = require('crypto');
const { load } = require('../model_rows.js');
const JDK = 'E:/dev/jdk-21.0.12.1+1/bin', L = 'E:/dev/java-interview-lab/verify/spring', CP = [L + '/libs/*', L + '/libs-oauth2/*', L + '/libs-oauth-flow/*'].join(';');
const root = path.join(__dirname, '..', '..'), outDir = path.join(root, 'verify', 'out', 'oauth_flow');
const code = load('oauth').code({});
const map = [['https://kauth.kakao.com', 'http://127.0.0.1:19650'], ['https://kapi.kakao.com', 'http://127.0.0.1:19651'], ['https://shop.example', 'http://127.0.0.1:19652'], ['client-secret: "********"', 'client-secret: "lab-oauth-test-client-secret"']];
let yml = code;
for (const [a, b] of map) { if (!yml.includes(a)) throw new Error('화면 설정에 없는 글: ' + a); yml = yml.split(a).join(b); }
fs.mkdirSync(outDir, { recursive: true });
const cfg = path.join(outDir, 'application-oauth-client.yml');
fs.writeFileSync(cfg, yml + '\n');
const sha = crypto.createHash('sha256').update(code).digest('hex');
cp.execFileSync(JDK + '/javac', ['-encoding', 'UTF-8', '-parameters', '-proc:none', '-cp', CP, '-d', outDir, path.join(__dirname, 'src', 'OauthFlowProbe.java')], { stdio: 'inherit' });
cp.execFileSync(JDK + '/java', ['-Dfile.encoding=UTF-8', '-Dstdout.encoding=UTF-8', '-cp', CP + ';' + outDir, 'OauthFlowProbe', path.join(__dirname, 'oauth_flow_probe.out.txt'), cfg.replace(/\\/g, '/'), sha], { stdio: 'inherit' });
