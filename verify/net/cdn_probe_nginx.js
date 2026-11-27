// "CDN" 실습의 모든 설정 조합(16)을 엣지 자리에 실제 nginx(proxy_cache)를 놓고 실행한다.
//  - 오리진: 이 컴퓨터의 Node http(127.0.0.1:19420). app.css를 주고 응답에 Cache-Control: public, s-maxage=<초>를 붙인다. 30초에 내용을 바꿀 수 있다.
//            조합마다 요청 수를 따로 센다(nginx가 X-Combo 헤더에 조합 번호를 적어 보낸다).
//  - 엣지: Docker의 nginx:1.27-alpine. 조합마다 server 블록 하나(포트 8000+번호, 캐시 영역 c<번호>)를 두어 서로 섞이지 않게 한다.
//          proxy_cache_key는 $request_uri(경로 + 쿼리 문자열), 응답 헤더 X-Cache에 nginx의 판단($upstream_cache_status)을 적는다.
//          사본을 보관할지와 유효 시간은 nginx가 오리진의 Cache-Control(s-maxage)을 읽어 스스로 정한다(proxy_cache_valid는 쓰지 않는다).
//  - 무효화: 오픈 소스 nginx에는 무효화 요청을 받는 지시어가 없다(proxy_cache_purge는 상용판). 그래서 그 주소의 캐시 파일
//            (이름이 캐시 키의 MD5)을 컨테이너 안에서 지운다.
//  - 사용자: 0초와 40초는 Node의 fetch, 10초와 80초는 curl. 시계는 빠르게 돌리지 않는다(실제로 80초 걸린다). 열여섯 조합을 함께 실행한다.
// 사용: node verify/net/cdn_probe_nginx.js      결과는 verify/net/cdn_probe_nginx.out.txt에 쓴다.
// 한 줄의 모양: 유효 시간|10초의 요청 주소|내용 변경|바꾼 뒤 조치 => 0초|10초|40초|80초|오리진에 온 요청 수   (칸마다 X-Cache 값,받은 내용,그 요청 때 오리진에 요청이 갔는지 0/1)
const http = require('http'), fs = require('fs'), path = require('path'), cp = require('child_process'), crypto = require('crypto');
const NAME = 'labv-cdn-nginx', OPORT = 19420, BASE = 19400, OLD = '.btn { color: blue; }   /* old */', NEW = '.btn { color: green; }  /* new */';
const U1 = '/app.css?v=1', UREF = '/app.css?v=1&ref=mail', U2 = '/app.css?v=2';
const sh = (cmd, args, opt) => cp.execFileSync(cmd, args, Object.assign({ encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }, opt || {}));
const run = (cmd, args) => new Promise(r => cp.execFile(cmd, args, { encoding: 'utf8' }, (e, so, se) => r({ exit: e ? e.code : 0, out: so, err: (se || '').trim() })));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const what = body => body.includes('old') ? 'old' : body.includes('new') ? 'new' : '?';

const jobs = [];
for (const ttl of [60, 300]) for (const q2 of ['same', 'ref']) for (const chg of [false, true]) for (const after of chg ? ['none', 'purge', 'ver'] : ['none']) jobs.push({ ttl, q2, chg, after, body: OLD, count: 0 });

const conf = 'events {}\nhttp {\n  access_log off;\n' + jobs.map((j, i) => '  proxy_cache_path /var/cache/nginx/c' + i + ' keys_zone=c' + i + ':1m;').join('\n') + '\n' +
  jobs.map((j, i) => '  server {\n    listen ' + (8000 + i) + ';\n    location / {\n      proxy_pass http://host.docker.internal:' + OPORT + ';\n      proxy_set_header X-Combo ' + i + ';\n      proxy_cache c' + i + ';\n      proxy_cache_key $request_uri;\n      add_header X-Cache $upstream_cache_status always;\n    }\n  }').join('\n') + '\n}\n';

async function viaFetch(url) { const r = await fetch(url); return r.headers.get('x-cache') + ',' + what(await r.text()); }
async function viaCurl(url) { const r = await run('curl', ['-sS', '--noproxy', '*', '-w', '\n%header{x-cache}', url]); if (r.exit) throw new Error('curl 실패: ' + r.err); const [body, xc] = r.out.split('\n'); return xc + ',' + what(body); }
const until = (start, sec) => sleep(Math.max(0, start + sec * 1000 - Date.now()));

async function combo(j, i) {
  const base = 'http://127.0.0.1:' + (BASE + i), start = Date.now(), got = [];
  const req = async (fn, u) => { const before = j.count, r = await fn(base + u); got.push(r + ',' + (j.count - before)); };
  await req(viaFetch, U1);                                                    // 0초
  await until(start, 10); await req(viaCurl, j.q2 === 'ref' ? UREF : U1);     // 10초
  await until(start, 30);
  if (j.chg) {                                                                // 30초: 배포(와 무효화)
    j.body = NEW;
    if (j.after === 'purge') { const md5 = crypto.createHash('md5').update(U1).digest('hex'); j.purged = sh('docker', ['exec', NAME, 'sh', '-c', 'rm -v /var/cache/nginx/c' + i + '/' + md5]).trim(); }
  }
  const U3 = j.chg && j.after === 'ver' ? U2 : U1;
  await until(start, 40); await req(viaFetch, U3);                            // 40초
  await until(start, 80); await req(viaCurl, U3);                             // 80초
  return [j.ttl, j.q2, j.chg, j.after].join('|') + ' => ' + got.concat(j.count).join('|');
}

(async () => {
  const origin = http.createServer((req, res) => { const j = jobs[+req.headers['x-combo']]; if (!j) { res.writeHead(400); return res.end(); } j.count++; res.writeHead(200, { 'Content-Type': 'text/css', 'Cache-Control': 'public, s-maxage=' + j.ttl }); res.end(j.body); });
  await new Promise(r => origin.listen(OPORT, '0.0.0.0', r));   // 컨테이너의 nginx가 host.docker.internal로 들어올 수 있게 연다(끝나면 닫는다)
  const confFile = path.join(__dirname, '..', 'out', 'cdn', 'nginx.conf');
  fs.mkdirSync(path.dirname(confFile), { recursive: true }); fs.writeFileSync(confFile, conf);
  try { sh('docker', ['rm', '-f', NAME]); } catch (e) {}
  const env = Object.assign({}, process.env, { MSYS_NO_PATHCONV: '1' });
  sh('docker', ['run', '-d', '--name', NAME, '--add-host', 'host.docker.internal:host-gateway', '-p', '127.0.0.1:' + BASE + '-' + (BASE + jobs.length - 1) + ':8000-' + (8000 + jobs.length - 1), '-v', confFile.replace(/\\/g, '/') + ':/etc/nginx/nginx.conf:ro', 'nginx:1.27-alpine'], { env });
  let out;
  try {
    for (let k = 0; k < 50; k++) { try { await fetch('http://127.0.0.1:' + BASE + '/ping'); break; } catch (e) { await sleep(200); } }
    jobs.forEach(j => { j.count = 0; });                         // 준비 확인 요청(/ping)은 세지 않는다. /ping은 다른 주소라 사본에 영향이 없다
    const nginxV = cp.spawnSync('docker', ['exec', NAME, 'nginx', '-v'], { encoding: 'utf8' }).stderr.trim();
    out = ['# ' + nginxV + ' (nginx:1.27-alpine, proxy_cache) · node ' + process.version + ' · ' + (await run('curl', ['--version'])).out.split(/\r?\n/)[0].split(' ').slice(0, 2).join(' ') + ' · 시계는 실제 시간(80초)'];
    out.push(...await Promise.all(jobs.map(combo)));
    jobs.forEach((j, i) => { if (j.purged) out.push('# 무효화 ' + i + ': ' + j.purged); });
    out.push('# nginx.conf의 server 블록 하나: ' + conf.split('  server {')[1].replace(/\s+/g, ' ').trim());
  } finally {
    try { sh('docker', ['rm', '-f', NAME]); } catch (e) {}
    await new Promise(r => { origin.close(r); origin.closeAllConnections(); });
  }
  fs.writeFileSync(path.join(__dirname, 'cdn_probe_nginx.out.txt'), out.join('\n') + '\n');
  console.log(out.join('\n'));
})();
