Lab.register({
  id: 'redis', nav: 'Redis의 한 줄 처리', cat: '대용량 트래픽', mode: 'step',
  title: '명령 하나가 느리면 모두가 기다린다',
  why: '자주 읽는 값을 매번 DB에서 가져오면 디스크와 쿼리 비용이 쌓이고, 애플리케이션 서버 각자의 메모리에 두면 서버가 여러 대일 때 서로 다른 값을 보게 된다. Redis는 여러 서버가 네트워크로 함께 접속하는 메모리 저장소로, 키 하나로 값을 바로 꺼내 DB 조회보다 가볍고 모든 서버가 같은 값을 보게 한다.',
  use: '상품 정보나 조회 결과를 몇 분 동안 보관해 DB 조회를 줄이는 캐시, 서버 여러 대가 같은 로그인 정보를 보는 세션 저장소, 조회수나 좋아요 수를 INCR로 세는 카운터에 흔히 쓴다. 잃으면 안 되는 원본 데이터나 여러 조건을 섞은 검색은 관계형 DB에 두고, Redis에는 다시 만들 수 있는 값을 두는 것이 보통이다.',
  intro: 'Redis는 명령을 스레드 하나가 한 번에 하나씩 차례로 실행합니다. 그래서 락 없이도 명령 하나하나가 끼어들 틈 없이 실행되지만, 오래 걸리는 명령이 하나 끼면 그 뒤의 모든 명령이 줄을 섭니다.',
  terms: ['Redis', '캐시', '원자성(Atomicity)과 CAS', '이벤트 루프'], ranks: ['nosql', 'cache'],
  controls: [
    { id: 'slow', label: '중간에 끼어드는 명령', type: 'select', value: 'keys', options: [['none', '없음 (빠른 명령만)'], ['keys', 'KEYS user:* (키 100만 개를 전부 훑음)'], ['scan', 'SCAN으로 나눠서 훑음 (COUNT 1000)'], ['big', '원소 50만 개짜리 리스트 통째로 조회 (LRANGE 0 -1)']] },
    { id: 'incr', label: '두 클라이언트가 같은 키에 동시에 INCR을 보낸다', type: 'check', value: false },
  ],
  presets: [
    { t: '처음 설정으로', q: '중간에 KEYS user:* 명령이 끼어들면 다른 클라이언트는 어떻게 되나', d: 'KEYS가 서버에서 실행되는 동안 다른 클라이언트의 명령은 응답을 받지 못합니다.', v: { slow: 'keys', incr: false } },
    { t: '빠른 명령만 있을 때', q: '끼어드는 명령 없이 빠른 명령만 있으면', d: '명령마다 서버에서 실행되는 시간은 1ms도 되지 않습니다.', v: { slow: 'none', incr: false } },
    { t: 'SCAN으로 바꾸면', q: 'KEYS 대신 SCAN으로 조금씩(COUNT 1000) 나눠서 훑으면', d: '조금씩 나눠 실행해서 사이사이에 다른 명령이 끼어들 수 있습니다.', v: { slow: 'scan', incr: false } },
    { t: '큰 컬렉션을 통째로 읽으면', q: 'KEYS 대신 원소 50만 개짜리 리스트를 LRANGE 0 -1로 통째로 조회하면', d: 'KEYS가 아니어도 값이 크면 같은 일이 생깁니다.', v: { slow: 'big', incr: false } },
    { t: '동시에 INCR', q: '끼어드는 명령 없이 두 클라이언트가 같은 키에 동시에 INCR을 보내면', d: '한 줄로 실행되므로 증가가 사라지지 않습니다.', v: { slow: 'none', incr: true } },
  ],
  code: function (c) {
    var s = { none: '', keys: '\n// 관리자 스크립트\nSet<String> keys = redis.keys("user:*");          // 전체 키를 한 번에 훑는다', scan: '\n// 관리자 스크립트\nScanOptions opt = ScanOptions.scanOptions().match("user:*").count(1000).build();\ntry (Cursor<String> cur = redis.scan(opt)) {       // 조금씩 나눠 훑는다. count(1000)은 한 번에 훑을 양의 힌트\n    cur.forEachRemaining(this::handle);            // handle은 예시로 만든 메서드\n}', big: '\n// 배치 작업\nList<String> all = redis.opsForList().range("events", 0, -1);   // 50만 개 전부' }[c.slow];
    return '// 필요한 부분만 남김. redis는 스프링의 StringRedisTemplate\n\n// 서비스 A, B: 평범한 캐시 조회\nString v = redis.opsForValue().get("product:1");\n' + (c.incr ? '\n// 서비스 A, B가 동시에\nredis.opsForValue().increment("view:1");           // 읽기+더하기+쓰기가 명령 하나\n' : '') + s;
  },
  label: function (c) { return { none: '빠른 명령만', keys: 'KEYS 포함', scan: 'SCAN 포함', big: '큰 리스트 조회 포함' }[c.slow] + (c.incr ? ' · 동시 INCR' : ''); },
  columns: ['끼어든 명령이 서버에서 실행된 시간', '서비스 A·B가 응답을 가장 오래 기다린 시간', 'view:1의 값'],
  // 실제 Redis에서 잰 값(verify/net/redis_run.js를 조합마다 다섯 번 실행한 것 가운데 서비스 A·B의 가장 긴 응답 시간이 가운데인 실행. cmp_redis.js --write가 이 여덟 줄을 써넣는다). 줄의 순서는 Redis가 실행한 순서다.
  // rows의 한 줄: [보낸 곳, 명령, 보낸 뒤 응답까지(ms), 서버에서 실행된 시간(마이크로초)]. SCAN이 연달아 실행된 구간은 [보낸 곳, 'SCAN', 첫 명령, 횟수, 응답까지의 평균(ms), 실행 시간의 평균(마이크로초)]
  M: {
    'none|0': { rows: [['A', 'GET product:1', 0.143, 5], ['B', 'GET product:2', 0.099, 1], ['A', 'GET product:3', 0.178, 3], ['B', 'SET cart:9 v', 0.227, 6], ['A', 'GET product:4', 0.159, 1]], admin: null },
    'none|1': { rows: [['A', 'GET product:1', 0.155, 5], ['B', 'GET product:2', 0.117, 1], ['A', 'INCR view:1', 0.122, 4], ['B', 'INCR view:1', 0.098, 1], ['A', 'GET product:3', 0.155, 3], ['B', 'SET cart:9 v', 0.134, 7], ['A', 'GET product:4', 0.149, 1]], admin: null },
    'keys|0': { rows: [['A', 'GET product:1', 0.146, 4], ['B', 'GET product:2', 0.123, 1], ['admin', 'KEYS user:*', 553.933, 242189], ['A', 'GET product:3', 240.5, 3], ['B', 'SET cart:9 v', 240.342, 5], ['A', 'GET product:4', 0.147, 1]], admin: null },
    'keys|1': { rows: [['A', 'GET product:1', 0.202, 5], ['B', 'GET product:2', 0.22, 1], ['A', 'INCR view:1', 0.188, 4], ['B', 'INCR view:1', 0.203, 1], ['admin', 'KEYS user:*', 623.036, 265052], ['A', 'GET product:3', 263.552, 3], ['B', 'SET cart:9 v', 263.337, 5], ['A', 'GET product:4', 0.218, 2]], admin: null },
    'scan|0': { rows: [['A', 'GET product:1', 0.132, 2], ['B', 'GET product:2', 0.1, 1], ['admin', 'SCAN', 'SCAN 0 MATCH user:* COUNT 1000', 13, 1.562, 401.1], ['A', 'GET product:3', 0.189, 2], ['B', 'SET cart:9 v', 0.223, 3], ['admin', 'SCAN', 'SCAN 862912 MATCH user:* COUNT 1000', 23, 0.901, 333.8], ['A', 'GET product:4', 0.615, 2], ['admin', 'SCAN', 'SCAN 752784 MATCH user:* COUNT 1000', 964, 1.001, 372.4]], admin: { calls: 1000, keys: 1000000, ms: 1024.425, avgUs: 371.9 } },
    'scan|1': { rows: [['A', 'GET product:1', 0.167, 5], ['B', 'GET product:2', 0.152, 1], ['A', 'INCR view:1', 0.153, 4], ['B', 'INCR view:1', 0.154, 1], ['admin', 'SCAN', 'SCAN 0 MATCH user:* COUNT 1000', 19, 1.092, 425.9], ['A', 'GET product:3', 0.432, 2], ['B', 'SET cart:9 v', 0.27, 5], ['admin', 'SCAN', 'SCAN 214816 MATCH user:* COUNT 1000', 21, 0.961, 374.5], ['A', 'GET product:4', 0.215, 3], ['admin', 'SCAN', 'SCAN 8784 MATCH user:* COUNT 1000', 960, 1.357, 544.2]], admin: { calls: 1000, keys: 1000000, ms: 1356.175, avgUs: 538.4 } },
    'big|0': { rows: [['A', 'GET product:1', 0.253, 6], ['B', 'GET product:2', 0.229, 1], ['admin', 'LRANGE events 0 -1', 273.248, 35655], ['A', 'GET product:3', 33.763, 6], ['B', 'SET cart:9 v', 33.515, 8], ['A', 'GET product:4', 0.241, 3]], admin: null },
    'big|1': { rows: [['A', 'GET product:1', 0.155, 7], ['B', 'GET product:2', 0.117, 2], ['A', 'INCR view:1', 0.148, 3], ['B', 'INCR view:1', 0.134, 1], ['admin', 'LRANGE events 0 -1', 298.472, 39996], ['A', 'GET product:3', 34.77, 7], ['B', 'SET cart:9 v', 34.185, 9], ['A', 'GET product:4', 0.227, 5]], admin: null },
  },
  simulate: function (c) {
    var d = this.M[c.slow + '|' + (c.incr ? 1 : 0)], ev = [], rows = [], sum = [], val = 10, slowMs = 0, slowCmd = '', worst = 0, maxRun = 0, first = d.rows[0][2];
    var who = { A: '서비스 A', B: '서비스 B', admin: c.slow === 'big' ? '배치' : '관리자' };
    var f = function (x) { return (x >= 1 ? x.toFixed(1) : x.toFixed(3)) + 'ms'; }, num = function (n) { return String(n).replace(/\B(?=(\d{3})+$)/g, ','); };
    function push(s, k) { ev.push({ s: s, k: k, snap: { rows: rows.slice(), val: val } }); }
    push('Redis는 여러 클라이언트의 명령을 받아 한 줄로 세운 뒤, 스레드 하나가 앞에서부터 하나씩 실행합니다. 명령 하나가 끝나야 다음 명령을 시작합니다. 아래의 시간은 실제 Redis에서 잰 값입니다.', '');
    d.rows.forEach(function (x, i) {
      var name = who[x[0]], svc = x[0] !== 'admin', scan = x[1] === 'SCAN', ms = scan ? x[4] : x[2], run = (scan ? x[5] : x[3]) / 1000, slow = !svc && !scan, lastScan = scan && d.rows.slice(i + 1).every(function (y) { return y[1] !== 'SCAN'; });
      var cmd = scan ? (x[2].indexOf('SCAN 0 ') === 0 ? 'SCAN 0' : 'SCAN <받은 커서>') + (x[3] > 1 ? ' … COUNT 1000, 이어서 ' + num(x[3]) + '번' : ' MATCH user:* COUNT 1000') : x[1];
      var waited = svc && slowMs > 0 && ms >= slowMs / 2, note = '';
      if (slow) { slowMs = run; slowCmd = cmd; } if (svc && ms > worst) worst = ms; if (run > maxRun) maxRun = run;
      if (x[1].indexOf('INCR') === 0) { val++; note = ' 응답으로 받은 값은 ' + val + '입니다. 읽고 더하고 쓰는 과정 전체가 명령 하나라서 중간에 다른 명령이 끼어들 수 없습니다.'; }
      rows.push({ cells: [name, cmd, { v: f(ms), cls: waited ? 'bad' : '' }, { v: f(run), cls: run > 10 ? 'bad' : '' }] });
      if (slow) push(name + '의 ' + cmd + ': 서버에서 ' + f(run) + ' 동안 실행됐습니다. 이 명령이 실행되는 동안 Redis는 다른 어떤 명령도 실행하지 못합니다. 보낸 쪽이 응답을 모두 받기까지는 ' + f(ms) + '가 걸렸습니다.', 'bad');
      else if (scan) push(name + '의 ' + cmd + ': ' + (x[3] > 1 ? '한 번마다 평균 ' + f(run) + ' 동안 실행됐고, 보낸 뒤 응답까지는 평균 ' + f(ms) + '가 걸렸습니다.' : '서버에서 ' + f(run) + ' 동안 실행됐고, 보낸 뒤 ' + f(ms) + ' 만에 응답을 받았습니다.') + (lastScan ? ' 커서가 0으로 돌아와 끝났습니다. SCAN을 모두 ' + num(d.admin.calls) + '번 보내 키 ' + num(d.admin.keys) + '개를 받았고, 처음부터 끝까지 ' + f(d.admin.ms) + '가 걸렸습니다.' : ' 응답으로 받은 커서를 다음 SCAN에 넘깁니다.'), '');
      else push(name + '의 ' + cmd + ': 보낸 뒤 ' + f(ms) + (waited ? ' 만에야 응답을 받았습니다. 서버에서 실행된 시간은 ' + f(run) + '뿐이고, 나머지는 앞의 ' + slowCmd + ' 명령이 끝나기를 기다린 시간입니다.' : ' 만에 응답을 받았습니다. 서버에서 실행된 시간은 ' + f(run) + '입니다.') + note, waited ? 'bad' : '');
    });
    if (c.slow === 'keys' || c.slow === 'big') sum.push('처음의 GET product:1은 ' + f(first) + ' 만에 응답을 받았는데, ' + slowCmd + ' 명령이 실행되는 동안 보낸 명령은 ' + f(worst) + '를 기다렸습니다. 그 명령이 서버에서 실행된 ' + f(slowMs) + ' 동안 Redis에 연결된 모든 서비스가 함께 멈춥니다. 타임아웃이 걸려 있으면 캐시 조회가 줄줄이 실패합니다. 운영 중인 Redis에서 KEYS, 큰 컬렉션 통째 조회, 큰 키 삭제(DEL) 같은 명령을 피해야 하는 이유입니다.');
    if (c.slow === 'scan') sum.push('SCAN은 전체를 한 번에 훑지 않고 조금씩 나눠 실행합니다. 한 번의 실행이 평균 ' + f(d.admin.avgUs / 1000) + '로 짧아서 그 사이에 다른 명령이 끼어들 수 있고, 훑는 동안 보낸 서비스 A·B의 명령은 길어야 ' + f(worst) + ' 만에 응답을 받았습니다. 대신 전체를 다 훑는 데는 SCAN을 ' + num(d.admin.calls) + '번 보내 ' + f(d.admin.ms) + '가 걸렸습니다. COUNT 1000은 한 번에 훑을 양의 힌트일 뿐 돌려줄 키 수가 아닙니다. MATCH를 함께 쓰면 거르고 남은 키만 돌아오므로 한 번에 받는 키가 그보다 적거나 0개일 수도 있습니다. 응답의 커서를 다음 SCAN에 넘기고, 커서가 0으로 돌아오면 끝입니다.');
    if (c.slow === 'none') sum.push('이 실행에서 명령이 서버에서 실행된 시간은 가장 긴 것이 ' + f(maxRun) + '였습니다. 명령 하나하나가 메모리에서 아주 빠르게 끝나기 때문에 스레드 하나로도 많은 명령을 처리합니다. 스레드가 하나라서 락 경쟁과 교대 비용이 없는 것도 빠른 이유입니다. 응답까지 걸린 시간의 대부분은 명령과 응답이 네트워크를 오가는 시간입니다.');
    if (c.incr) sum.push('두 클라이언트가 동시에 INCR을 보내도 Redis 안에서는 차례로 실행되므로 값이 정확히 2 올랐습니다. 애플리케이션에서 "GET으로 읽고, 더해서, SET으로 쓰기"를 하면 그 사이에 다른 클라이언트가 끼어들 수 있지만, 명령 하나로 끝내면 안전합니다. 여러 명령을 묶어야 하면 Lua 스크립트나 트랜잭션(MULTI)을 씁니다.');
    return { events: ev, summary: sum, row: [c.slow === 'none' ? '없음' : c.slow === 'scan' ? 'SCAN ' + num(d.admin.calls) + '번, 한 번에 평균 ' + f(d.admin.avgUs / 1000) : f(slowMs), f(worst), c.incr ? String(val) : '10 (INCR을 보내지 않음)'] };
  },
  render: function (v, sim, t, H, shown) {
    var last = shown[shown.length - 1], s = last ? last.snap : { rows: [], val: 10 };
    if (s.rows.length) H.table(v, ['보낸 곳', '명령', '응답까지 걸린 시간', '서버에서 실행된 시간'], s.rows, 'Redis가 실행한 순서'); else H.text(v, '아직 실행된 명령이 없습니다.');
  },
  // 그림: 여러 클라이언트가 보낸 명령이 한 줄로 서서 스레드 하나에 의해 차례로 실행된다.
  draw: function (P, sim, shown) {
    var last = shown[shown.length - 1], s = last ? last.snap : { rows: [], val: 10 }, rows = s.rows, n = rows.length;
    P.size(680, 122 + Math.max(1, n) * 32 + (sim.c.incr ? 50 : 0) + 16);
    P.box('th', 16, 16, 648, 38, { cls: 'hot', title: '명령을 실행하는 스레드는 하나뿐', right: '한 번에 명령 하나만 실행' });
    P.region('ord', 16, 68, 648, 48 + Math.max(1, n) * 32, '실행된 순서 (위에서 아래로)');
    rows.forEach(function (r, i) { var run = P.c(r.cells[3]), waitc = P.c(r.cells[2]); P.box('cmd' + i, 28, 102 + i * 32, 624, 27, { cls: (run === 'bad' ? 'bad' : waitc === 'bad' ? 'hot' : 'good') + (i === n - 1 ? ' now' : ''), title: P.v(r.cells[0]) + ': ' + P.v(r.cells[1]), right: '응답 ' + P.v(r.cells[2]) + ' · 실행 ' + P.v(r.cells[3]) }); });
    if (!n) P.text('none', 340, 124, '아직 실행된 명령이 없습니다', { cls: 'mut', anchor: 'middle' });
    if (sim.c.incr) P.box('val', 16, 128 + Math.max(1, n) * 32, 648, 34, { cls: 'plain', title: 'view:1의 값 (처음 10)', right: String(s.val) });
    P.note('빨간 줄은 서버에서 오래 실행된 명령, 노란 줄은 그 명령이 끝나기를 기다리느라 응답이 늦어진 명령, 굵은 테두리는 방금 실행된 명령입니다. "응답"은 보낸 뒤 응답을 받기까지 걸린 시간, "실행"은 서버에서 실행된 시간입니다.');
  },
  assume: '화면의 시간은 예시가 아니라 실제 Redis 8.10.2에서 잰 값입니다. Docker 컨테이너의 Redis(기본 설정)에 키 user:1~user:1000000과 원소 50만 개짜리 리스트 events를 넣고, 같은 Docker 네트워크의 다른 컨테이너에서 연결 세 개(서비스 A, 서비스 B, 관리자나 배치)로 위 순서대로 명령을 보냈습니다(verify/net/redis_run.js). 끼어드는 명령을 보내고 2ms 뒤에(SCAN은 20ms 뒤에) GET product:3과 SET cart:9를 보냈습니다. "응답까지 걸린 시간"은 보낸 쪽에서 잰 값이고, "서버에서 실행된 시간"과 실행 순서는 Redis의 SLOWLOG에 기록된 값입니다. 조합마다 다섯 번 실행했고, 화면에는 그 가운데 서비스 A·B의 가장 긴 응답 시간이 가운데(세 번째)인 실행의 값을 넣었습니다. 이 검증 환경에서는 다른 작업이 함께 돌고 있어 값이 크게 흔들렸습니다. 다섯 번에서 KEYS user:*는 서버에서 191~393ms 동안 실행됐고 그동안 보낸 GET과 SET은 189~388ms를 기다렸습니다. LRANGE events 0 -1은 20~50ms 동안 실행됐고 그동안 보낸 명령은 18~47ms를 기다렸습니다. SCAN은 매번 1,000번 만에 끝났고 한 번의 실행은 평균 0.3~0.7ms(가장 긴 한 번은 10.3ms)였으며, 훑는 동안 서비스 명령의 가장 긴 응답은 0.2~2.1ms였습니다. 끼어드는 명령이 없을 때 서비스 명령은 0.1~0.4ms 만에 응답을 받았습니다. 다섯 번 모두에서 GET product:3과 SET cart:9는 KEYS나 LRANGE의 실행이 끝나기 전에는 응답을 받지 못했고, view:1은 INCR 두 번 뒤에 정확히 12였습니다. 두 연결이 같은 키에 INCR을 20,000번씩 한꺼번에 보낸 뒤의 값도 정확히 40,000이었습니다. 화면의 자바 코드는 스프링 데이터 Redis 4.1.1(Lettuce 7.5.2)로 따로 실행해, 서버가 받은 명령이 GET, INCR, KEYS user:*, SCAN 0 MATCH user:* COUNT 1000(1,000번), LRANGE events 0 -1인 것을 확인했습니다. 시간은 데이터 크기와 장비, 그때의 부하에 따라 달라집니다. Redis 6부터 네트워크 입출력에는 여러 스레드를 쓸 수 있지만(이 실행은 기본값인 io-threads 1) 명령 실행은 여전히 한 스레드입니다.',
});
