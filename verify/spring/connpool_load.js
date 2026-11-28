// "커넥션 풀과 OSIV" 실습의 요청을 보내는 쪽. connpool_run.js가 node:22-alpine 컨테이너에서 실행한다(애플리케이션과 같은 네트워크 안, 주소는 모두 localhost).
// 사용: node connpool_load.js <시나리오 목록 JSON 파일>   → 시나리오마다 "LINE ..." 한 줄
// 하는 일
//   1. 외부 API 역할의 HTTP 서버를 19721에 띄운다. /track?ms=N 을 받으면 N ms 뒤에 응답하고 연결을 닫는다(호출마다 새 연결).
//   2. 시나리오마다 애플리케이션(19720)에 요청 n건을 0.1초 간격으로 보내고, 모두 끝나면 애플리케이션이 적어 둔 기록(/admin/results)을 받아 적는다.
const http = require('http'), fs = require('fs');
const APP = 19720, EXT = 19721;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const get = p => new Promise((res, rej) => { const r = http.get({ host: '127.0.0.1', port: APP, path: p, agent: false }, m => { let t = ''; m.setEncoding('utf8'); m.on('data', d => t += d); m.on('end', () => res({ status: m.statusCode, body: t })); }); r.on('error', rej); r.setTimeout(60000, () => r.destroy(new Error('timeout'))); });

async function scenario(n, q, ext) {
  const s = await get('/admin/scenario?q=' + q + '&ext=' + Math.round(+ext * 1000));
  if (!/\|active=0$/.test(s.body)) throw new Error('풀이 쉬는 상태가 아님 ' + s.body);
  const t0 = process.hrtime.bigint(), jobs = [];
  for (let r = 0; r < n; r++) jobs.push(new Promise(res => { const due = r * 100 - Number(process.hrtime.bigint() - t0) / 1e6; setTimeout(() => get((+ext > 0 ? '/ext' : '/noext') + '/orders/1').then(res, () => res({ status: 0 })), Math.max(0, due)); }));
  const rs = await Promise.all(jobs);
  await sleep(150);
  return (await get('/admin/results')).body + '|statuses=' + rs.map(x => x.status).join(',');
}

(async () => {
  const job = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  const stub = http.createServer((rq, rs) => { const ms = +(/ms=(\d+)/.exec(rq.url) || [0, 0])[1]; setTimeout(() => { rs.writeHead(200, { 'Content-Type': 'text/plain', Connection: 'close' }); rs.end('on the way'); }, ms); });
  await new Promise(r => stub.listen(EXT, '127.0.0.1', r));
  try {
    console.log('INFO ' + (await get('/admin/info')).body + '|' + (await get('/admin/lazy')).body + '|loadNode=' + process.version);
    await scenario(job.pool + 2, '0.1', '0.1'); await scenario(job.pool + 2, '0.1', '0');   // 준비 운동(기록하지 않는다)
    for (let rep = 0; rep < (job.repeat || 1); rep++) for (const c of job.scenarios) console.log('LINE ' + [job.pool, c.n, c.q, c.ext, job.osiv].join('|') + ' => ' + await scenario(c.n, c.q, c.ext));
  } finally { stub.close(); if (stub.closeAllConnections) stub.closeAllConnections(); }
})().catch(e => { console.error(e); process.exit(1); });
