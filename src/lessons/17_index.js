Lab.register({
  id: 'index', nav: '인덱스와 풀 스캔', cat: '데이터베이스', mode: 'step',
  title: '인덱스가 있는데 왜 안 탈까',
  why: '따로 정리해 둔 것이 없으면 조건에 맞는 행이 몇 개뿐이어도 DB는 모든 행을 하나씩 확인해야 해서, 테이블이 커지는 만큼 조회도 느려진다. 인덱스는 컬럼 값으로 B-트리를 만들어 두고 위에서부터 범위를 좁혀 내려가게 해서, 1천만 행이어도 몇 단계만 거쳐 원하는 행의 위치를 찾게 한다.',
  use: '이메일로 회원 찾기, 주문 번호로 주문 조회, 기간으로 주문 목록 자르기처럼 WHERE, JOIN, ORDER BY에 자주 오는 컬럼에 만든다. MySQL과 PostgreSQL은 기본 키와 UNIQUE 제약에 인덱스를 자동으로 만든다. 값 종류가 적어 어느 값을 찾아도 행의 절반씩 걸리는 컬럼은, 인덱스로 찾아도 읽어야 하는 행이 거의 줄지 않아 효과가 적다.',
  intro: '조건에 맞는 행을 찾는 방법은 두 가지입니다. 테이블을 처음부터 끝까지 읽는 방법(풀 스캔)과, 인덱스에서 위치를 찾아 그 행만 읽는 방법입니다. 어느 쪽이 싼지는 조건에 걸리는 행의 비율에 달려 있고, 옵티마이저가 통계를 보고 고릅니다.',
  terms: ['인덱스', 'B-트리 인덱스', '풀 테이블 스캔', '실행 계획(EXPLAIN)', '옵티마이저', '카디널리티와 선택도'], ranks: ['index', 'tuning', 'dbengine'],
  controls: [
    { id: 'rows', label: '테이블 행 수', type: 'select', value: '100000', options: [['1000', '1천 행'], ['100000', '10만 행'], ['10000000', '1천만 행']] },
    { id: 'sel', label: '조건에 걸리는 행의 비율', type: 'select', value: '0.1', options: [['0.1', '0.1%'], ['1', '1%'], ['10', '10%'], ['20', '20%'], ['30', '30%'], ['50', '50%']] },
    { id: 'idx', label: '조건 컬럼에 인덱스가 있다', type: 'check', value: true },
    { id: 'force', label: '인덱스를 강제로 쓰게 한다 (FORCE INDEX)', type: 'check', value: false, show: function (c) { return c.idx; } },
  ],
  presets: [
    { t: '처음 설정으로', q: '10만 행 테이블에서 조건에 걸리는 행이 0.1%이고 조건 컬럼에 인덱스가 있으면 어떤 방법으로 읽나', d: '10만 행 중 0.1%만 조건에 맞습니다. 인덱스로 100행만 읽습니다.', v: { rows: '100000', sel: '0.1', idx: true, force: false } },
    { t: '같은 쿼리, 인덱스 없음', q: '같은 쿼리에서 조건 컬럼의 인덱스를 없애면', d: '100행을 찾으려고 10만 행을 다 읽습니다.', v: { rows: '100000', sel: '0.1', idx: false, force: false } },
    { t: '절반이 조건에 맞을 때', q: '조건에 걸리는 행의 비율을 50%로 바꾸면', d: '인덱스가 있어도 옵티마이저는 풀 스캔을 고릅니다.', v: { rows: '100000', sel: '50', idx: true, force: false } },
    { t: '그래도 인덱스를 강제하면', q: '조건에 걸리는 행이 50%인데 FORCE INDEX로 인덱스를 강제로 쓰게 하면', d: '읽는 행은 절반으로 줄지만, 옵티마이저가 계산한 비용은 풀 스캔보다 높습니다.', v: { rows: '100000', sel: '50', idx: true, force: true } },
    { t: '경계 근처: 10%와 20%', q: '조건에 걸리는 행의 비율을 10%로 바꾸면', d: '10%에서 실행해 보고 20%로 바꿔 비교해 보세요.', v: { rows: '100000', sel: '10', idx: true, force: false } },
    { t: '1천만 행에서 인덱스 없이', q: '테이블 행 수를 1천만 행으로 늘리고 조건 컬럼의 인덱스를 없애면', d: '행이 늘어난 만큼 읽는 행도 그대로 늘어납니다.', v: { rows: '10000000', sel: '0.1', idx: false, force: false } },
    { t: '행이 많아지면 경계도 달라진다', q: '1천만 행 테이블에서 조건에 걸리는 행이 10%이고 조건 컬럼에 인덱스가 있으면', d: '10만 행에서는 인덱스를 골랐던 10%인데, 1천만 행에서는 풀 스캔을 고릅니다.', v: { rows: '10000000', sel: '10', idx: true, force: false } },
  ],
  // MySQL 8.4.11이 검증 환경에서 계산한 값(verify/mysql/index_probe.out.txt). est: 통계에 잡힌 테이블 행 수, h: 인덱스(B-트리)의 높이,
  // r: 비율마다 [인덱스가 없을 때 풀 스캔의 비용, 인덱스가 있을 때 풀 스캔의 비용, 인덱스로 읽을 것으로 어림한 행 수, 인덱스 범위 스캔의 비용]
  M: {
    '1000': { est: 1000, h: 1, r: { '0.1': [101, 106, 1, 2], '1': [101, 105, 10, 8], '10': [101, 104, 100, 54], '20': [101, 103, 200, 70], '30': [101, 103, 300, 105], '50': [101, 103, 500, 175] } },
    '100000': { est: 99960, h: 2, r: { '0.1': [10068, 10106, 100, 48], '1': [10068, 10100, 1000, 452], '10': [10068, 10100, 10000, 4518], '20': [10068, 10097, 38342, 16912], '30': [10068, 10070, 49980, 17493], '50': [10068, 10070, 49980, 17493] } },
    '10000000': { est: 9723124, h: 3, r: { '0.1': [995049, 997649, 10000, 9593], '1': [995049, 997786, 199752, 161410], '10': [995049, 997085, 2047776, 1616950], '20': [995049, 996530, 4200004, 3258180], '30': [995049, 996087, 4861562, 3721460], '50': [995049, 995633, 4861562, 3669640] } },
  },
  code: function (c) {
    return (c.idx ? 'CREATE INDEX idx_orders_amount ON orders (amount);\n\n' : '-- amount 컬럼에 인덱스 없음\n\n') + 'SELECT *\n  FROM orders' + (c.idx && c.force ? ' FORCE INDEX (idx_orders_amount)' : '') + '\n WHERE amount < ' + Math.round(+c.sel * 1000) + ';   -- 전체의 ' + c.sel + '%';
  },
  label: function (c) { return this.num(+c.rows) + '행 · 조건 ' + c.sel + '% · 인덱스 ' + (c.idx ? '있음' + (c.force ? ' (강제)' : '') : '없음'); },
  num: function (x) { return String(Math.round(x)).replace(/\B(?=(\d{3})+(?!\d))/g, ','); },
  columns: ['선택된 방법', '읽은 행', '결과 행', '버린 행', '예상 비용'],
  simulate: function (c) {
    var N = +c.rows, matched = Math.max(1, Math.round(N * (+c.sel) / 100)), m = this.M[c.rows], r = m.r[c.sel], h = m.h, X = Math.round(+c.sel * 1000), num = this.num, ev = []; var J = function (v, a, b) { var s = String(v), ch = s.charCodeAt(s.length - 1), k = ch >= 0xAC00 && ch <= 0xD7A3 ? (ch - 0xAC00) % 28 : [1, 8, 0, 1, 0, 0, 1, 8, 8, 0]['0123456789'.indexOf(s.slice(-1))] || 0; return s + (a === '으로' ? (k && k !== 8 ? a : b) : k ? a : b); };   // 값 뒤에 붙일 조사를 고른다
    var costFull = c.idx ? r[1] : r[0], rr = r[2], costIdx = r[3], wouldIdx = costIdx < r[1], useIdx = c.idx && (c.force || wouldIdx), plan = useIdx ? 'index' : 'full';
    function push(s, k, stage) { ev.push({ s: s, k: k, snap: { stage: stage } }); }
    push('쿼리가 도착했습니다. orders 테이블에는 ' + num(N) + '행이 있고 amount는 0부터 99,999까지 고르게 퍼져 있어서, amount < ' + X + ' 조건에는 ' + num(matched) + '행(' + c.sel + '%)이 걸립니다. 옵티마이저는 이것을 미리 알지 못하므로, 통계 정보로 어림해서 실행 방법을 정합니다.', '', 1);
    push('방법 1, 풀 스캔: 테이블을 처음부터 끝까지 순서대로 읽으며 조건을 확인합니다. 통계에는 테이블이 약 ' + num(m.est) + '행으로 잡혀 있습니다. 순서대로 읽는 것은 한 건당 비용이 쌉니다. MySQL이 계산한 예상 비용은 ' + num(costFull) + '입니다.', '', 2);
    if (c.idx) push('방법 2, 인덱스: 인덱스에서 조건에 맞는 항목을 찾고, 한 건씩 테이블로 가서 나머지 컬럼을 읽습니다. 읽는 행은 적지만 한 건마다 테이블의 여기저기를 찾아가야 해서 건당 비용이 비쌉니다. MySQL은 인덱스를 살펴 조건에 약 ' + num(rr) + '행이 걸릴 것으로 어림했고' + (rr !== matched ? '(실제로는 ' + num(matched) + '행)' : '') + ', 예상 비용을 ' + J(num(costIdx), '으로', '로') + ' 계산했습니다.', '', 3);
    else push('방법 2는 없습니다. amount 컬럼에 인덱스가 없어서 풀 스캔 외에는 선택지가 없습니다.', 'bad', 3);
    if (c.idx && c.force && !wouldIdx) push('힌트가 없다면 옵티마이저는 예상 비용이 더 낮은 풀 스캔을 골랐을 것입니다. FORCE INDEX가 있으면 MySQL은 풀 스캔을 아주 비싼 방법으로 취급하므로 인덱스를 씁니다.', 'bad', 4);
    else if (c.idx) push('옵티마이저가 예상 비용이 더 낮은 ' + (useIdx ? '인덱스를' : '풀 스캔을') + ' 고릅니다.' + (useIdx ? (c.force ? ' FORCE INDEX가 없어도 같은 선택입니다.' : '') : ' 인덱스가 있어도 쓰지 않는 것이 더 싸다고 판단했습니다.'), useIdx ? 'good' : '', 4);
    if (useIdx) {
      push(h === 1 ? '인덱스(B-트리)에서 조건에 맞는 첫 위치를 찾습니다. 이 인덱스는 항목 ' + num(N) + '개가 페이지 하나에 모두 들어가서, 루트 페이지가 곧 잎입니다.' : '인덱스(B-트리)의 루트에서 출발해 잎까지 내려가 조건에 맞는 첫 위치를 찾습니다. 각 페이지에서는 정렬된 키 사이에서 범위를 좁혀 갑니다. 항목이 ' + num(N) + '개인 이 인덱스의 높이는 ' + h + '입니다. 페이지 ' + h + '개만 읽으면 도착합니다.', '', 5);
      push('찾은 위치부터 인덱스를 옆으로 읽어 나가며 조건에 맞는 ' + num(matched) + '건을 얻고, 건마다 테이블에서 해당 행을 읽어 옵니다. 조건에 맞지 않는 행은 읽지 않았습니다.', 'good', 6);
    } else {
      push('테이블의 첫 행부터 마지막 행까지 ' + num(N) + '행을 모두 읽습니다. 행마다 amount를 확인해 ' + num(matched) + '행만 남기고 ' + num(N - matched) + '행은 읽고 나서 버립니다.', c.idx ? '' : 'bad', 6);
    }
    var read = useIdx ? matched : N, cost = useIdx ? costIdx : costFull, sum = [], first = ['0.1', '1', '10', '20', '30', '50'].filter(function (s) { return m.r[s][3] >= m.r[s][1]; })[0];
    if (!c.idx) sum.push('인덱스가 없으면 결과가 몇 건이든 테이블 전체를 읽어야 합니다. 행이 10배가 되면 읽는 양도 10배가 됩니다. 같은 테이블에 인덱스를 만들면 ' + (wouldIdx ? 'MySQL은 인덱스를 골라 ' + num(matched) + '행만 읽습니다.' : 'MySQL은 그래도 풀 스캔을 고릅니다. 걸리는 행이 이만큼 많은 조건에는 인덱스가 도움이 되지 않습니다.'));
    else if (useIdx && wouldIdx) sum.push('조건에 걸리는 비율이 낮을수록(선택도가 좋을수록) 인덱스의 효과가 큽니다. 풀 스캔이었다면 ' + num(N) + '행을 읽어야 했는데 인덱스로 ' + num(matched) + '행만 읽었습니다. 옵티마이저가 계산한 예상 비용도 풀 스캔 ' + num(costFull) + ', 인덱스 ' + num(costIdx) + '입니다.');
    else if (useIdx) sum.push('인덱스를 강제해서 읽은 행은 ' + num(matched) + '행으로 줄었지만, 힌트 없이 옵티마이저가 계산한 예상 비용은 인덱스 ' + num(costIdx) + ', 풀 스캔 ' + J(num(costFull), '으로', '로') + ' 인덱스 쪽이 더 높습니다. 한 건씩 테이블을 찾아가는 읽기가 그만큼 비싸다고 본 것입니다. 힌트는 통계가 틀렸다는 근거가 있을 때만 씁니다.');
    else sum.push('조건에 걸리는 행이 많으면, 한 건씩 찾아가는 비용의 합이 전체를 순서대로 읽는 비용을 넘는다고 옵티마이저가 계산합니다. 그래서 인덱스가 있어도 풀 스캔이 선택되고, EXPLAIN에는 possible_keys에 인덱스 이름이 있는데 key는 NULL로 나옵니다. ' + num(N) + '행인 이 테이블에서는 걸리는 행이 ' + first + '%일 때부터 풀 스캔을 골랐습니다. 이 경계는 테이블의 크기와 통계, 데이터가 메모리에 올라와 있는 정도에 따라 달라집니다.');
    return { events: ev, summary: sum, k: { N: N, matched: matched, costFull: costFull, costIdx: costIdx, useIdx: useIdx, h: h, read: read, cost: cost, est: m.est, rr: rr }, row: [useIdx ? '인덱스' : '풀 스캔', num(read) + '행', num(matched) + '행', num(read - matched) + '행', num(cost)] };
  },
  render: function (v, sim, t, H, shown) {
    var c = sim.c, k = sim.k, num = this.num, last = shown[shown.length - 1], st = last ? last.snap.stage : 0, mx = Math.max(k.costFull, c.idx ? k.costIdx : 0);
    H.title(v, 'MySQL 옵티마이저가 계산한 두 방법의 예상 비용'); var ln = H.lanes(v);
    H.lane(ln, '풀 스캔', st >= 2 ? '약 ' + num(k.est) + '행을 읽는다고 보고 계산한 비용 ' + num(k.costFull) : '계산 전', st >= 4 && !k.useIdx ? 'good' : st >= 2 ? '' : 'none', st >= 2 ? k.costFull / mx : undefined);
    H.lane(ln, '인덱스', !c.idx ? '인덱스 없음' : st >= 3 ? '약 ' + num(k.rr) + '행을 읽는다고 보고 계산한 비용 ' + num(k.costIdx) : '계산 전', !c.idx ? 'bad' : st >= 4 && k.useIdx ? 'good' : st >= 3 ? '' : 'none', c.idx && st >= 3 ? k.costIdx / mx : undefined);
    if (st >= 4) H.table(v, ['type', 'possible_keys', 'key'], [{ cells: [k.useIdx ? 'range' : 'ALL', c.idx ? 'idx_orders_amount' : 'NULL', k.useIdx ? 'idx_orders_amount' : 'NULL'] }], 'MySQL 8.4에서 실행한 EXPLAIN과 같은 값 (주요 컬럼만)');
    if (st >= 6) H.counters(v, [[num(k.read), '읽은 행'], [num(k.matched), '결과 행'], [num(k.read - k.matched), '읽고 버린 행']]);
  },
  // 그림: 왼쪽에 인덱스(B-트리), 오른쪽에 테이블. 둘 다 20칸으로 줄여 그린다.
  // 인덱스의 잎에서는 조건에 맞는 항목이 붙어 있지만, 그것이 가리키는 테이블 행은 흩어져 있다.
  draw: function (P, sim, shown) {
    var c = sim.c, k = sim.k, last = shown[shown.length - 1], st = last ? last.snap.stage : 0, m = Math.max(1, Math.round(20 * (+c.sel) / 100));
    var perm = [3, 17, 8, 12, 0, 15, 6, 19, 10, 5], hit = {}, done = st >= 6, viaIdx = k.useIdx; perm.slice(0, m).forEach(function (r) { hit[r] = 1; });
    P.size(680, 330);
    P.region('ix', 16, 16, 340, 298, c.idx ? '인덱스 (amount 값 순서로 정렬)' : '인덱스');
    P.region('tb', 400, 16, 264, 298, 'orders 테이블 (저장된 순서)');
    for (var j = 0; j < 20; j++) P.box('r' + j, 416 + (j % 4) * 60, 56 + Math.floor(j / 4) * 48, 52, 36, { cls: hit[j] ? (done ? 'good' : 'wait') : done && !viaIdx ? 'bad' : 'plain', sub: hit[j] ? '맞음' : '', center: true });
    if (!c.idx) P.text('noix', 186, 160, 'amount 컬럼에 인덱스가 없습니다', { cls: 'bad', anchor: 'middle' });
    else {
      var on = viaIdx && st >= 5;
      P.box('root', 136, 50, 100, 26, { cls: on ? 'hot' : 'plain', sub: '루트', center: true });
      P.box('brL', 46, 104, 110, 26, { cls: on ? 'hot' : 'plain', sub: '가지', center: true });
      P.box('brR', 216, 104, 110, 26, { cls: 'plain', sub: '가지', center: true });
      P.arrow('a1', 'root:b:0.3', 'brL:t', { cls: on ? 'hot' : 'mut' }); P.arrow('a2', 'root:b:0.7', 'brR:t', { cls: 'mut' });
      P.text('lfl', 30, 166, '잎: 값 순서로 놓인 항목', { cls: 'mut' });
      for (var i = 0; i < 20; i++) P.box('l' + i, 30 + i * 15.6, 176, 13, 24, { cls: i < m ? (viaIdx && done ? 'good' : on ? 'hot' : 'wait') : 'plain' });
      P.arrow('a3', 'brL:b', 'l4:t', { cls: on ? 'hot' : 'mut' }); P.arrow('a4', 'brR:b', 'l15:t', { cls: 'mut' });
      if (viaIdx && done) for (var q = 0; q < m; q++) P.arrow('p' + q, 'l' + q + ':b', 'r' + perm[q] + ':l', { cls: 'good' });
      if (!viaIdx && st >= 4) P.text('skip', 186, 260, '인덱스가 있지만 쓰지 않습니다', { cls: 'mut', anchor: 'middle' });
    }
    P.note('테이블과 인덱스를 20칸으로 줄여 그렸습니다(B-트리의 층 수도 실제와 다릅니다). 파란 칸은 조건에 맞는 행, 초록은 읽어서 결과가 된 행, 빨강은 읽고 나서 버린 행, 흰 칸은 읽지 않은 행입니다. 인덱스의 잎에서는 조건에 맞는 항목이 한곳에 모여 있지만, 그것이 가리키는 테이블 행은 여기저기 흩어져 있어 한 건씩 찾아가야 합니다.');
  },
  assume: 'MySQL 8.4.11에서 행 수마다 orders 테이블을 새로 만들어 쉰네 가지 조합을 모두 실행해 대조했습니다. amount를 0부터 99,999까지 고르게 흩어 넣어, amount < 비율 × 1,000 조건에 정확히 그 비율의 행이 걸리게 했습니다. 선택된 방법은 EXPLAIN의 type과 key이고, 읽은 행은 쿼리를 끝까지 실행한 뒤 SHOW SESSION STATUS로 본 Handler_read_% 값입니다(풀 스캔은 Handler_read_rnd_next에서 끝을 확인하는 마지막 한 번을 뺀 값, 인덱스는 Handler_read_next). 예상 비용과 예상 행 수는 검증 환경의 MySQL이 계산한 값을 정수로 반올림해 그대로 옮긴 것입니다. 인덱스가 있을 때의 두 비용은 옵티마이저 트레이스의 range_analysis에 나온 table_scan과 range_scan_alternatives의 cost이고, 인덱스가 없을 때의 풀 스캔 비용은 EXPLAIN FORMAT=JSON의 query_cost입니다. 이 값들은 통계를 다시 모으거나 버퍼 풀에 올라와 있는 데이터가 달라지면 실행할 때마다 조금씩 바뀌었고, 어느 비율부터 풀 스캔을 고르는지도 환경에 따라 달라집니다. 검증 환경(버퍼 풀 128MB)에서는 1천 행은 30%, 10만 행은 20%, 1천만 행은 10%부터 풀 스캔을 골랐습니다. MySQL은 범위가 넓으면 걸리는 행 수를 실제보다 크게 어림했고(10만 행의 20%인 20,000행을 38,342행으로), 테이블이 버퍼 풀보다 큰 1천만 행에서는 인덱스로 한 건을 읽는 비용을 더 높게 계산했습니다. FORCE INDEX를 쓰면 MySQL 8.4는 풀 스캔을 아주 비싼 방법으로 취급하고, 범위에 걸리는 행 수의 어림도 건너뜁니다. 인덱스의 높이는 데이터 파일에서 루트 페이지의 PAGE_LEVEL을 읽어 확인했습니다(1천 행 1, 10만 행 2, 1천만 행 3). 실행 시간은 한 번 잰 값으로, 1천만 행의 50%를 읽을 때 풀 스캔은 약 5초, FORCE INDEX는 약 408초가 걸렸고 20%에서는 약 4초와 약 9초였습니다. 시간은 버퍼 풀의 상태에 따라 실행할 때마다 크게 달라졌습니다. 범위 조건이 아니라 등호 조건이면 결과가 다릅니다. 값이 두 가지뿐이고 절반씩인 status 컬럼에 인덱스를 만들고 status = \'CANCELED\'로 조회하면, MySQL 8.4는 세 크기 모두에서 풀 스캔이 아니라 인덱스(type이 ref)를 골랐습니다. SELECT *가 아니라 인덱스에 있는 컬럼만 조회하면 테이블에 가지 않아도 되어 계산이 달라지며, 이 내용은 "복합·커버링 인덱스" 실습에서 다룹니다.',
});
