// "캐시와 TTL" 실습(cache)을 실제 실행 결과와 대조한다. 사용: node verify/spring/cmp_cache.js
//  1. 모형의 270개 조합(초당 요청 수는 1·5·20건)을 cache_run_probe.out.txt(cache_run.js가 스프링 부트 4.1.1, 스프링 데이터 Redis 4.1.1, 실제 Redis와 MySQL로 30초씩 실행한 것)와 비교한다.
//     요청 하나하나의 종류(캐시에서 받음 h, 본문을 실행해 DB를 조회 d, 다른 요청의 조회를 기다림 w)와 옛 가격을 받았는지가 모형과 같은가, 결과 표의 여섯 열이 같은가.
//     @Cacheable이 없는 구성은 TTL 설정이 화면에 나오지 않으므로 한 번 실행한 것을 TTL 세 값에 함께 쓴다.
//  2. 결과 파일이 지금 화면의 코드로 만든 것인가(코드의 sha256). 화면의 코드는 cache_run.js가 스프링 데이터 Redis의 실제 클래스와 함께 컴파일한다
//     (예전에는 공식 시그니처만 옮긴 대역 cache_stubs/와 컴파일만 했다. 그 폴더는 이제 쓰지 않는다).
//  3. 실습의 글이 기대는 사실: 잠그는 writer의 잠금 키와 다시 확인하는 간격, 잠금이 캐시 전체에 걸리는 것, entryTtl을 적지 않으면 만료가 없는 것.
//  4. 화면의 @Cacheable 줄이 스프링만으로 실행한 프로브(src/CacheProbe.java)의 줄과 같은 글인가, 그 프로브 결과(cache_probe.out.txt)가 글(assume·설명·문제)과 맞는가.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { load, combos } = require('../model_rows.js');
const l = load('cache');
let fail = 0; const bad = m => { fail++; console.log('다름: ' + m); };

// 1. 모형과 실행
const runLines = fs.readFileSync(path.join(__dirname, 'cache_run_probe.out.txt'), 'utf8').split(/\r?\n/).filter(Boolean);
console.log(runLines[0]); console.log(runLines[1]);
const RUN = {}; runLines.filter(x => x[0] !== '#').forEach(x => { const i = x.indexOf(' => '), f = {}; x.slice(i + 4).split('|').forEach(p => { const j = p.indexOf('='); f[p.slice(0, j)] = p.slice(j + 1); }); RUN[x.slice(0, i)] = f; });
const all = combos(l); let ok = 0, reqOk = 0, reqN = 0; const afterMax = [];
for (const c of all) {
  const key = (c.impl === 'none' ? 'none|-' : c.impl + '|' + c.ttl) + '|' + c.rps + '|' + c.dbt + '|' + c.chg, r = RUN[key], tag = JSON.stringify(c);
  if (!r) { bad('실행 기록 없음 ' + key); continue; }
  if (r.valid !== 'true') { bad(tag + ' 줄거리가 지켜지지 않은 실행만 남았다: ' + r.why); continue; }
  const sim = l.simulate(Object.assign({}, c)), kinds = sim.reqs.map(q => ({ hit: 'h', db: 'd', wait: 'w' }[q.kind])).join(''), old = sim.reqs.map(q => (q.ver === 'old' ? '1' : '0')).join('');
  reqN += sim.reqs.length;
  if (kinds === r.kinds && old === r.old) reqOk += sim.reqs.length;
  else { const i = [...kinds].findIndex((k, j) => k !== r.kinds[j] || old[j] !== r.old[j]); bad(tag + ' 요청 ' + (i + 1) + '(' + sim.reqs[i].t + '초)부터 다름: 모형 ' + kinds[i] + (old[i] === '1' ? '·옛 값' : '·새 값') + ' / 실행 ' + r.kinds[i] + (r.old[i] === '1' ? '·옛 값' : '·새 값')); }
  // 결과 표를 실행 기록에서 따로 만든다
  const n = r.kinds.length, hits = [...r.kinds].filter(k => k === 'h').length, db = [...r.kinds].filter(k => k === 'd').length, waits = [...r.kinds].filter(k => k === 'w').length;
  const stale = [...r.old].filter((o, i) => o === '1' && i / c.rps >= 5 - 1e-9).length;
  const row = [n + '건', Math.round(hits / n * 100) + '%', db + '번', r.peak + '건', c.chg ? stale + '건' : '원본을 바꾸지 않음', waits + '건'];
  if (JSON.stringify(row) === JSON.stringify(sim.row)) ok++; else bad(tag + ' 결과 표\n  모형 ' + sim.row.join(' | ') + '\n  실행 ' + row.join(' | '));
  // 3. 글이 기대는 사실
  if (c.impl === 'lockw') { if (r.lockSeen !== r.waits) bad(tag + ' 기다린 요청 ' + r.waits + '건 가운데 잠금 키 product~lock을 본 것은 ' + r.lockSeen + '건'); if (r.after !== '-') afterMax.push(+r.after.split('~')[1]); }
  else if (waits !== 0) bad(tag + ' 잠그지 않는 구성인데 기다린 요청이 있다');
  if (c.impl !== 'none') { const p = +r.pttl; if (c.ttl === 'inf' ? p !== -1 : !(p === -2 || (p > 0 && p <= c.ttl * 1000))) bad(tag + ' 끝난 뒤 키에 남은 수명 ' + r.pttl); }
}
console.log('모형과 실행: 결과 표 일치 ' + ok + ' / ' + all.length + ', 요청 하나하나(종류와 받은 가격) 일치 ' + reqOk + ' / ' + reqN);
const worlds = Object.values(RUN), retried = worlds.filter(r => +r.attempt > 1).length;
console.log('실행한 세계 ' + worlds.length + '개(@Cacheable이 없는 구성은 TTL과 관계없이 한 번). 줄거리가 지켜지지 않아 다시 실행한 세계 ' + retried + '개, 요청이 격자 시각보다 늦은 정도는 최대 ' + Math.max(...worlds.map(r => +r.late)) + 'ms');
if (worlds.length !== 234) bad('세계가 234개가 아니다');
const extra = {}; runLines.filter(x => x.startsWith('# extra otherKey|')).forEach(x => { const m = /otherKey\|(\w+)\|(\w+) => ms=([\d.]+)\|hit=(\w+)/.exec(x); (extra[m[1]] = extra[m[1]] || []).push({ ms: +m[3], hit: m[4] === 'true' }); });
const rng = a => Math.round(Math.min(...a.map(x => x.ms))) + '~' + Math.round(Math.max(...a.map(x => x.ms))) + 'ms';
if (!(extra.lockw && extra.lockw.length === 3 && extra.lockw.every(x => x.hit && x.ms > 500))) bad('잠그는 writer: 다른 상품(값이 캐시에 있음)을 찾는 호출이 잠금을 기다리지 않았다 ' + JSON.stringify(extra.lockw));
for (const k of ['plain', 'sync']) if (!(extra[k] && extra[k].length === 3 && extra[k].every(x => x.hit && x.ms < 200))) bad(k + ': 다른 상품을 찾는 호출이 오래 걸렸다 ' + JSON.stringify(extra[k]));
if (!(afterMax.length && Math.max(...afterMax) < 120)) bad('잠그는 writer: 기다리던 요청이 값을 받기까지 ' + Math.max(...afterMax) + 'ms');
console.log('글이 기대는 사실: 잠그는 writer에서 기다린 요청은 모두 잠금 키 product~lock을 보았고, 조회한 요청이 돌아온 뒤 최대 ' + Math.max(...afterMax) + 'ms 안에 값을 받음. 1초짜리 조회 도중 다른 상품(값이 캐시에 있음)을 찾는 호출은 잠그는 writer ' + rng(extra.lockw || [{ ms: NaN }]) + ', @Cacheable ' + rng(extra.plain || [{ ms: NaN }]) + ', sync = true·기본 writer ' + rng(extra.sync || [{ ms: NaN }]) + '. entryTtl을 적지 않은 구성의 키는 남은 수명 -1');

// 2. 화면 코드의 sha256
const sha = crypto.createHash('sha256').update([...new Set(all.map(c => l.code(c)))].join('\n---\n')).digest('hex');
if (!runLines[0].includes('code ' + sha)) bad('결과 파일이 지금 화면의 코드로 만든 것이 아니다(cache_run.js를 다시 실행)');

// 4. @Cacheable 줄과 스프링만으로 실행한 프로브
const probeSrc = fs.readFileSync(path.join(__dirname, 'src', 'CacheProbe.java'), 'utf8');
const annLines = new Set(all.flatMap(c => l.code(c).split('\n').filter(x => /^\s*@Cacheable/.test(x)).map(x => x.trim())));
annLines.forEach(a => { if (!probeSrc.includes(a)) bad('화면의 ' + a + ' 줄이 프로브에 없음'); });
const lines = fs.readFileSync(path.join(__dirname, 'cache_probe.out.txt'), 'utf8').split(/\r?\n/).filter(Boolean);
const P = {}; lines.slice(1).forEach(s => { const k = s.slice(0, s.indexOf(' => ')), v = s.slice(s.indexOf(' => ') + 4), f = {}; if (v.startsWith('error=')) f.error = v.slice(6); else v.split('|').forEach(p => { const j = p.indexOf('='); f[p.slice(0, j)] = p.slice(j + 1); }); P[k] = f; });
const facts = {
  '@Cacheable만: 스레드 20개 동시 호출에 본문 20번': P.plain_map && P.plain_map.loads === P.plain_map.threads && P.plain_map.threads === '20',
  'sync = true + ConcurrentMapCache: 본문 1번, 모두 같은 객체': P.sync_map && P.sync_map.loads === '1' && P.sync_map.distinctValues === '1',
  'sync = true는 캐시의 get(key, valueLoader)를 부른다': P.sync_map && P.sync_map.cacheGetWithLoader === '20' && P.sync_map.cacheGet === '0',
  'sync = true여도 잠그지 않는 구현이면 본문 20번': P.sync_nolock && P.sync_nolock.loads === '20',
  '값이 저장된 뒤 한 번 더 부르면 본문을 실행하지 않음': P.sync_map && P.sync_map.loadsAfterOneMoreCall === '1' && P.plain_map.loadsAfterOneMoreCall === '20',
  'sync = true와 unless를 함께 쓰면 IllegalStateException': P.sync_unless && /^java\.lang\.IllegalStateException: A sync=true operation does not support the unless attribute/.test(P.sync_unless.error || ''),
};
const assume = l.assume, kb = require('../../kb/kb_cache.js').map(r => r[2]).join(' '), quiz = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'quiz_cache.js'), 'utf8');
facts['assume의 숫자(20번·1번·20번)가 프로브와 같음'] = /@Cacheable은 본문을 20번, sync = true와 ConcurrentMapCacheManager는 1번 실행했고, sync = true여도 get\(key, valueLoader\)를 잠그지 않는 캐시 구현에서는 20번/.test(assume);
facts['kb의 숫자와 예외 이름이 프로브와 같음'] = /본문이 1번만 실행되었다\(sync가 없으면 20번\)/.test(kb) && /여도 20번 실행된다/.test(kb) && /unless와 함께 쓸 수 없다\(IllegalStateException\)/.test(kb);
facts['문제의 예외 메시지가 프로브와 같음'] = quiz.includes('"A sync=true operation does not support the unless attribute"');
facts['assume에 적은 "다시 실행한 세계" 수가 결과 파일과 같음'] = assume.includes('234개 가운데 ' + retried + '개');
facts['assume에 적은 "기다리던 요청이 값을 받기까지"가 결과 파일과 같음'] = assume.includes('돌아온 뒤 ' + Math.ceil(Math.max(...afterMax)) + '밀리초 안에');
let fok = 0; for (const [k, v] of Object.entries(facts)) { if (v) fok++; else bad('사실 불일치: ' + k); }
console.log('스프링만으로 실행한 프로브(' + lines[0].replace(/^# /, '') + ')와 글의 사실 ' + fok + ' / ' + Object.keys(facts).length + ', 화면의 @Cacheable 줄 ' + annLines.size + '개가 프로브의 줄과 같음');
console.log(fail ? '\n대조 실패 ' + fail + '개' : '\n일치 ' + ok + ' / ' + all.length);
process.exit(fail ? 1 : 0);
