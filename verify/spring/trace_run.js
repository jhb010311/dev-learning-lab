// "분산 추적"(trace) 실습의 여덟 가지 조합(느린 구간 4 × 추적 번호 전달 2)을 실제로 실행한다.
//   서비스: src/TraceProbe.java 하나를 역할만 바꿔 네 컨테이너로 띄운다(eclipse-temurin:21-jre, 같은 Docker 네트워크).
//     labv-trace-gw(게이트웨이) -> labv-trace-order(주문, 같은 네트워크의 MySQL 8.4 컨테이너 labv-trace-mysql에 SELECT SLEEP) -> labv-trace-pay(결제) -> labv-trace-pg(외부 결제사, 추적 없음)
//   추적을 켠 조합: 클래스패스에 libs-trace(스프링 부트 4.1.1의 Micrometer Tracing 1.7.1 + OpenTelemetry 1.62.0 브리지, 관측 자동 설정)를 더하고,
//     표본 비율을 1.0으로 둔다(스프링 부트 기본값은 0.1). 스팬은 TraceSpanFile(SpanExporter 빈)이 파일에 적는다.
//   끈 조합: libs만 둔다(추적 설정 없음).
//   조합마다 같은 요청을 다섯 번 보내 데운 뒤, 이어서 보낸 다섯 요청을 하나하나 결과로 삼는다. 응답 시간은 같은 네트워크의 curl 컨테이너에서 잰다.
//   덧붙여, 표본 비율을 기본값(0.1)으로 둔 채 요청 30개를 보내 traceparent의 trace-flags와 내보낸 스팬 수를 기록한다.
// 실행: node verify/spring/trace_run.js <작업 폴더>   결과: verify/spring/trace_probe.out.txt
'use strict';
const { spawnSync } = require('child_process'), fs = require('fs'), path = require('path');
const WORK = path.resolve(process.argv[2] || 'trace_work');
const LIB = 'E:/dev/java-interview-lab/verify/spring/libs', LIBT = 'E:/dev/java-interview-lab/verify/spring/libs-trace';
const CLS = path.resolve(__dirname, '..', 'out', 'trace');
const NET = 'labv-trace-net', SUBNET = '172.30.112.0/24', JRE = 'eclipse-temurin:21-jre';
const ROLES = [['gw', 'gateway'], ['order', 'order'], ['pay', 'payment'], ['pg', 'pg']];
function sh(args, opt) { const r = spawnSync('docker', args, Object.assign({ encoding: 'utf8' }, opt)); if (r.status !== 0 && !(opt && opt.ok)) throw new Error('docker ' + args.join(' ') + '\n' + r.stderr); return (r.stdout || '').trim(); }
function wait(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
function delays(slow) { return { D_GW: 5, D_ORDER_A: 10, D_ORDER_B: 10, D_DB: slow === 'db' ? 1800 : 30, D_PAY: slow === 'pay' ? 1500 : 40, D_PG: slow === 'pg' ? 2000 : 150 }; }
const MYSQL = 'labv-trace-mysql';
function startMysql() {
  sh(['rm', '-f', MYSQL], { ok: true });
  sh(['run', '-d', '--name', MYSQL, '--network', NET, '-e', 'MYSQL_ROOT_PASSWORD=labtest', '-e', 'MYSQL_DATABASE=lab_trace', 'mysql:8.4']);
  for (let i = 0; i < 120; i++) { const r = spawnSync('docker', ['exec', MYSQL, 'mysql', '-uroot', '-plabtest', '-h127.0.0.1', '-N', '-e', 'select version()'], { encoding: 'utf8' }); if (r.status === 0) return r.stdout.trim(); wait(1000); }
  throw new Error('MySQL 기동 실패');
}
function cleanup() { for (const [n] of ROLES) sh(['rm', '-f', 'labv-trace-' + n], { ok: true }); }

function startAll(dir, prop, d, sampling) {
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  for (const [n, role] of ROLES) {
    const traced = prop && role !== 'pg';
    const cp = traced ? '/libs/*:/libst/*:/classes' : '/libs/*:/classes';
    const env = []; for (const k in d) env.push('-e', k + '=' + d[k]);
    if (traced && sampling) env.push('-e', 'SAMPLING=' + sampling);
    const vol = ['-v', LIB + ':/libs:ro', '-v', CLS + ':/classes:ro', '-v', dir + ':/out'].concat(traced ? ['-v', LIBT + ':/libst:ro'] : []);
    sh(['run', '-d', '--name', 'labv-trace-' + n, '--network', NET].concat(env, vol, [JRE, 'java', '-Dfile.encoding=UTF-8', '-cp', cp, 'TraceProbe', role, '/out']));
  }
  for (let i = 0; i < 120; i++) { if (ROLES.every(([, r]) => fs.existsSync(path.join(dir, r + '.ready')))) return; wait(500); }
  throw new Error('기동 실패 ' + dir + '\n' + ROLES.map(([n]) => sh(['logs', '--tail', '30', 'labv-trace-' + n], { ok: true })).join('\n'));
}
function request() { return parseFloat(sh(['run', '--rm', '--network', NET, 'curlimages/curl', '-s', '-o', '/dev/null', '-w', '%{http_code} %{time_total}', '-X', 'POST', 'http://labv-trace-gw:8080/orders']).split(' ')[1]) * 1000; }
function stopAll() { for (const [n] of ROLES) sh(['stop', '-t', '20', 'labv-trace-' + n], { ok: true }); cleanup(); }
function lines(f) { return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean) : []; }

// 결과로 삼는 마지막 K개 요청을 하나씩 나눈다. 로그는 서비스마다 파일 끝의 줄(요청마다 게이트웨이 1줄, 주문 2줄, 결제 2줄), 헤더는 서비스마다 끝의 K줄.
function analyse(dir, prop, d, msList) {
  const K = msList.length;
  const spans = [].concat(...ROLES.map(([, r]) => lines(path.join(dir, r + '-spans.jsonl')).map(l => JSON.parse(l))));
  const logOf = (r, k) => lines(path.join(dir, r + '.log')).filter(l => / lab\s+:/.test(l)).slice(-k * K);
  const parse = l => { const m = l.match(/\] \[([0-9a-f]{32})-([0-9a-f]{16})\] /); return { traceId: m ? m[1] : '', spanId: m ? m[2] : '', msg: l.replace(/^.*? lab\s+: /, '').trim(), raw: l }; };
  const gl = logOf('gateway', 1), ol = logOf('order', 2), pl = logOf('payment', 2);
  const hd = {}; for (const [, r] of ROLES) hd[r] = lines(path.join(dir, r + '-headers.txt')).slice(-K);
  const roots = spans.filter(s => s.service === 'gateway' && s.kind === 'SERVER').sort((a, b) => a.start - b.start).slice(-K);
  const res = { sumDelay: d.D_GW + d.D_ORDER_A + d.D_ORDER_B + d.D_DB + d.D_PAY + d.D_PG, exportedSpans: spans.length, runs: [] };
  for (let j = 0; j < K; j++) {
    const run = { totalMs: Math.round(msList[j]) };
    run.logs = [gl[j], ol[2 * j], ol[2 * j + 1], pl[2 * j], pl[2 * j + 1]].map(l => parse(l || ''));
    run.headers = {}; for (const [, r] of ROLES) run.headers[r] = hd[r][j] || null;
    if (prop) {
      const tid = roots[j].traceId, mine = spans.filter(s => s.traceId === tid).sort((a, b) => a.start - b.start), t0 = mine[0].start;
      run.traceId = tid;
      run.spans = mine.map(s => {
        const kids = mine.filter(k => k.parent === s.spanId), dur = (s.end - s.start) / 1e6;
        return { service: s.service, name: s.name, kind: s.kind, traceId: s.traceId, spanId: s.spanId, parent: s.parent, sampled: s.sampled, startMs: +((s.start - t0) / 1e6).toFixed(1), durMs: +dur.toFixed(1), selfMs: +(dur - kids.reduce((a, k) => a + (k.end - k.start) / 1e6, 0)).toFixed(1), uri: s.attrs['http.url'] || s.attrs['uri'] || null };
      });
    }
    res.runs.push(run);
  }
  return res;
}

function main() {
  fs.mkdirSync(WORK, { recursive: true }); cleanup();
  sh(['network', 'rm', NET], { ok: true }); sh(['network', 'create', '--subnet', SUBNET, NET]);
  const mysqlVersion = startMysql();
  const out = [];
  try {
    for (const prop of [true, false]) for (const slow of ['none', 'db', 'pay', 'pg']) {
      const d = delays(slow), dir = path.join(WORK, slow + '-' + prop);
      startAll(dir, prop, d, '1.0');
      for (let i = 0; i < 5; i++) request(); const ms = []; for (let i = 0; i < 5; i++) ms.push(request());
      stopAll();
      const r = analyse(dir, prop, d, ms);
      out.push(JSON.stringify({ c: { slow, prop }, r }));
      console.log(slow, prop, r.sumDelay, r.runs.map(x => x.totalMs).join(','), prop ? r.runs.map(x => Math.max(...x.spans.map(y => y.selfMs))).join(',') : '');
    }
    // 기본 표본 비율(0.1)
    const d = delays('none'), dir = path.join(WORK, 'default-sampling');
    startAll(dir, true, d, null);
    for (let i = 0; i < 30; i++) request();
    stopAll();
    const hs = lines(path.join(dir, 'order-headers.txt')).map(l => (l.match(/traceparent=(\S+)/) || [])[1]);
    const flags = {}; hs.forEach(h => { const f = h ? h.split('-')[3] : 'null'; flags[f] = (flags[f] || 0) + 1; });
    const spans = [].concat(...ROLES.map(([, r]) => lines(path.join(dir, r + '-spans.jsonl'))));
    const glog = lines(path.join(dir, 'gateway.log')).filter(l => l.includes('POST /orders')).map(l => (l.match(/\] \[([0-9a-f]{32})-([0-9a-f]{16})\] /) || [])[1]);
    out.push(JSON.stringify({ extra: 'default-sampling', requests: 30, traceFlags: flags, exportedSpans: spans.length, exportedTraces: new Set(spans.map(s => JSON.parse(s).traceId)).size, gatewayLogWithTraceId: glog.filter(Boolean).length }));
    console.log(out[out.length - 1]);
  } finally { cleanup(); sh(['rm', '-f', MYSQL], { ok: true }); sh(['network', 'rm', NET], { ok: true }); }
  out.unshift(JSON.stringify({ mysql: mysqlVersion }));
  fs.writeFileSync(path.join(__dirname, 'trace_probe.out.txt'), out.join('\n') + '\n');
}
main();
