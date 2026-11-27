Lab.register({
  id: 'compidx', nav: '복합·커버링 인덱스', cat: '데이터베이스', mode: 'step',
  title: '복합 인덱스는 컬럼 순서대로만 쓸 수 있다',
  why: '컬럼마다 따로 만든 인덱스만 있으면, 조건이 여러 개인 조회에서 DB는 대개 그중 하나로만 범위를 좁히고 나머지 조건은 찾아낸 행을 하나씩 읽으며 걸러야 한다. 복합 인덱스는 함께 쓰는 컬럼들을 정해진 순서로 한 인덱스에 묶어, 여러 조건으로 한 번에 범위를 좁히고 그 컬럼들만 조회하는 쿼리는 인덱스만 읽어 답하게 한다.',
  use: '"한 회원의 결제 완료 주문을 최근 순으로"처럼 같은 조합의 조건과 정렬이 반복되는 목록 조회에 만든다. 등호로 비교하는 컬럼을 앞에, 범위 조건이나 정렬에 쓰는 컬럼을 뒤에 두는 것이 보통이다. 조건 조합이 제각각이라 한 순서로 맞출 수 없으면 자주 쓰는 조합만 골라 인덱스를 만들고, 인덱스가 늘수록 쓰기가 느려지는 것도 함께 따진다.',
  intro: '여러 컬럼을 묶은 인덱스는 첫 컬럼부터 차례로 정렬돼 있습니다. 그래서 WHERE 조건이 앞 컬럼부터 채워져야 탐색 범위를 좁힐 수 있고, 범위 조건을 만나면 그 뒤 컬럼은 범위를 좁히는 데 쓰이지 못합니다. 조회하는 컬럼이 모두 인덱스 안에 있어서 테이블을 찾아가지 않아도 되는 경우, 그 인덱스를 커버링 인덱스라고 합니다.',
  terms: ['복합 인덱스와 Leftmost Prefix', '커버링 인덱스', '클러스터드 인덱스와 세컨더리 인덱스', '카디널리티와 선택도', '실행 계획(EXPLAIN)'], ranks: ['index', 'tuning'],
  controls: [
    { id: 'ord', label: '인덱스의 컬럼 순서', type: 'select', value: 'msc', options: [['msc', '(member_id, status, created_at)'], ['mcs', '(member_id, created_at, status)']] },
    { id: 'm', label: 'WHERE member_id = 7', type: 'check', value: true },
    { id: 's', label: "WHERE status = 'PAID'", type: 'check', value: true },
    { id: 'd', label: "WHERE created_at >= '2026-09-01' (범위 조건)", type: 'check', value: true },
    { id: 'sel', label: '조회하는 컬럼', type: 'select', value: 'star', options: [['star', 'SELECT * (모든 컬럼)'], ['cov', 'SELECT member_id, status, created_at (인덱스에 있는 컬럼만)']] },
  ],
  presets: [
    { t: '처음 설정으로', q: '인덱스 컬럼 순서가 member_id, status, created_at일 때 세 조건을 모두 걸어 SELECT *로 조회하면 어떻게 읽히나', d: '세 조건이 인덱스 순서와 맞아 세 컬럼 모두 범위를 좁힙니다.', v: { ord: 'msc', m: true, s: true, d: true, sel: 'star' } },
    { t: '첫 컬럼 조건을 빼면', q: 'WHERE member_id = 7 조건을 빼면', d: 'member_id 조건이 없으면 이 인덱스로는 범위를 좁힐 수 없습니다.', v: { ord: 'msc', m: false, s: true, d: true, sel: 'star' } },
    { t: '가운데 컬럼 조건을 빼면', q: 'WHERE status = \'PAID\' 조건을 빼면', d: '첫 컬럼까지만 쓰이고, 날짜 조건은 인덱스를 읽으면서 걸러냅니다.', v: { ord: 'msc', m: true, s: false, d: true, sel: 'star' } },
    { t: '범위 조건 컬럼이 가운데 있으면', q: '인덱스의 컬럼 순서를 member_id, created_at, status로 바꾸면', d: '(member_id, created_at, status). 범위 뒤의 status는 범위를 좁히지 못합니다.', v: { ord: 'mcs', m: true, s: true, d: true, sel: 'star' } },
    { t: '인덱스에 있는 컬럼만 조회', q: '조회하는 컬럼을 member_id, status, created_at 세 개로만 줄이면', d: '테이블에 가지 않고 인덱스만 읽고 끝납니다(커버링 인덱스).', v: { ord: 'msc', m: true, s: true, d: true, sel: 'cov' } },
    { t: '첫 컬럼 조건 없이 인덱스 컬럼만 조회', q: 'member_id 조건과 created_at 범위 조건을 빼고 member_id, status, created_at만 조회하면', d: 'MySQL 8.4는 member_id 값마다 건너뛰며 status 범위만 읽습니다(스킵 스캔).', v: { ord: 'msc', m: false, s: true, d: false, sel: 'cov' } },
    { t: '건너뛸 컬럼에 값이 많으면', q: '같은 조회에서 인덱스의 컬럼 순서를 member_id, created_at, status로 바꾸면', d: '건너뛸 값의 묶음이 너무 많아, 스킵 스캔 대신 인덱스 전체를 훑습니다.', v: { ord: 'mcs', m: false, s: true, d: false, sel: 'cov' } },
  ],
  COLS: { m: ['member_id', 'member_id = 7', 0.001, 'eq', 1000], s: ['status', "status = 'PAID'", 0.5, 'eq', 3], d: ['created_at', "created_at >= '2026-09-01'", 0.1, 'range', 0] },
  order: function (c) { return c.ord === 'msc' ? ['m', 's', 'd'] : ['m', 'd', 's']; },
  code: function (c) {
    var C = this.COLS, w = ['m', 's', 'd'].filter(function (k) { return c[k]; }).map(function (k) { return C[k][1]; });
    return 'CREATE INDEX idx_orders ON orders (' + this.order(c).map(function (k) { return C[k][0]; }).join(', ') + ');\n\nSELECT ' + (c.sel === 'star' ? '*' : 'member_id, status, created_at') + '\n  FROM orders' + (w.length ? '\n WHERE ' + w.join('\n   AND ') : '') + ';';
  },
  label: function (c) { var C = this.COLS; return '(' + this.order(c).map(function (k) { return C[k][0]; }).join(', ') + ') · 조건 ' + (['m', 's', 'd'].filter(function (k) { return c[k]; }).map(function (k) { return C[k][0]; }).join(', ') || '없음') + ' · ' + (c.sel === 'star' ? 'SELECT *' : '인덱스 컬럼만'); },
  num: function (x) { return String(Math.round(x)).replace(/\B(?=(\d{3})+(?!\d))/g, ','); },
  columns: ['범위를 좁힌 컬럼', 'type', '인덱스에서 읽은 항목', '테이블에서 읽은 행', 'Extra'],
  plan: function (c) {
    var C = this.COLS, ord = this.order(c), N = 1000000, cov = c.sel === 'cov', used = [], filt = [], skip = [], i = 0, j, scan = N, out = N, groups = 1;
    while (i < 3 && c[ord[i]] && C[ord[i]][3] === 'eq') used.push(ord[i++]);   // 앞에서부터 "=" 조건이 이어지는 컬럼
    if (i < 3 && c[ord[i]]) used.push(ord[i++]);   // 바로 이어지는 범위 조건 컬럼까지 범위를 좁힌다
    else { for (j = i; j < 3 && !c[ord[j]];) j++;   // 조건이 없는 컬럼을 만났다. 인덱스 컬럼만 조회하고, 건너뛸 컬럼이 값이 많은 created_at이 아니면 MySQL 8.4는 스킵 스캔을 골랐다
      if (cov && j > i && j < 3 && ord.slice(i, j).indexOf('d') < 0) { skip = ord.slice(i, j); used.push(ord[j]); i = j + 1; } }
    for (; i < 3; i++) if (c[ord[i]]) filt.push(ord[i]);
    used.forEach(function (k) { scan *= C[k][2]; }); ['m', 's', 'd'].forEach(function (k) { if (c[k]) out *= C[k][2]; }); skip.forEach(function (k) { groups *= C[k][4]; });
    var type = skip.length ? 'range' : used.length ? (used.some(function (k) { return C[k][3] === 'range'; }) ? 'range' : 'ref') : cov ? 'index' : 'ALL';
    var afterFilter = scan; filt.forEach(function (k) { afterFilter *= C[k][2]; });
    var idxRead = type === 'ALL' ? 0 : scan, tblRead = type === 'ALL' ? N : cov ? 0 : afterFilter;
    var extra = type === 'ALL' ? 'Using where' : skip.length ? 'Using where; Using index for skip scan' : cov ? (filt.length || type === 'index' || type === 'range' ? 'Using where; Using index' : 'Using index') : filt.length || type === 'range' ? 'Using index condition' : '';
    if (!c.m && !c.s && !c.d) extra = cov ? 'Using index' : '';
    return { used: used, filt: filt, skip: skip, groups: groups, type: type, idxRead: idxRead, tblRead: tblRead, out: out, extra: extra, cov: cov, N: N };
  },
  simulate: function (c) {
    var C = this.COLS, p = this.plan(c), ord = this.order(c), num = this.num, ev = [], sum = [], names = function (a) { return a.map(function (k) { return C[k][0]; }).join(', '); }, kept = num(p.idxRead * p.filt.reduce(function (a, k) { return a * C[k][2]; }, 1));
    function push(s, k, stage) { ev.push({ s: s, k: k, snap: { stage: stage } }); }
    push('orders 테이블에는 100만 행이 있습니다. 인덱스는 ' + ord.map(function (k) { return C[k][0]; }).join(' → ') + ' 순서로 정렬돼 있습니다. 첫 컬럼이 같은 것끼리 모여 있고, 그 안에서 둘째 컬럼 순, 다시 그 안에서 셋째 컬럼 순입니다.', '', 1);
    ord.forEach(function (k, i) {
      var name = C[k][0];
      if (p.skip.indexOf(k) >= 0) push((i + 1) + '번째 컬럼 ' + name + ': 이 컬럼에는 조건이 없습니다.' + (k === p.skip[0] ? ' 보통은 여기서 순서가 끊깁니다. 그런데 이 쿼리는 인덱스에 있는 컬럼만 조회하고 뒤 컬럼에 조건이 있어서, MySQL 8.4는 이 컬럼의 값마다 뒤 컬럼의 범위를 따로 찾아 읽는 방법(스킵 스캔)을 골랐습니다.' : ' 앞 컬럼과 함께, 두 컬럼 값의 조합마다 건너뜁니다.'), '', 2 + i);
      else if (p.skip.length && p.used.indexOf(k) >= 0 && p.skip.indexOf(ord[i - 1]) >= 0) push((i + 1) + '번째 컬럼 ' + name + ': 조건 ' + C[k][1] + '이 있습니다. 건너뛴 컬럼(' + names(p.skip) + ')의 값 ' + num(p.groups) + '가지마다, 그 값 안에서 이 조건에 맞는 범위를 찾아 읽습니다.', 'good', 2 + i);
      else if (p.skip.length && p.filt.indexOf(k) >= 0) push((i + 1) + '번째 컬럼 ' + name + ': 조건은 있지만 범위를 좁히는 데는 쓰이지 않았습니다. 인덱스 항목을 읽으면서 이 값을 확인해 걸러냅니다.', 'bad', 2 + i);
      else if (p.used.indexOf(k) >= 0) push((i + 1) + '번째 컬럼 ' + name + ': 조건 ' + C[k][1] + '이 있고, ' + (i ? '앞 컬럼들이 모두 정해져 있으므로' : '인덱스의 첫 컬럼이므로') + ' 이 조건으로 읽을 범위를 좁힙니다.' + (C[k][3] === 'range' && i < ord.length - 1 ? ' 다만 범위 조건이라서, 이 범위 안에서는 다음 컬럼이 정렬돼 있지 않습니다. 뒤 컬럼은 범위를 좁히는 데 쓸 수 없습니다.' : ''), 'good', 2 + i);
      else if (p.filt.indexOf(k) >= 0 && p.type !== 'ALL') push((i + 1) + '번째 컬럼 ' + name + ': 조건은 있지만 앞에서 순서가 끊겨 범위를 좁히는 데는 쓰지 못합니다. 대신 인덱스 항목을 읽으면서 이 값을 확인해 걸러냅니다.', 'bad', 2 + i);
      else if (!c[k]) push((i + 1) + '번째 컬럼 ' + name + ': 이 컬럼에는 조건이 없습니다.' + (i < 2 ? ' 여기서 순서가 끊깁니다. 이 뒤의 컬럼은 전체에 걸쳐 정렬돼 있지 않으므로 범위를 좁히는 데 쓸 수 없습니다.' : ''), i < 2 ? 'bad' : '', 2 + i);
      else push((i + 1) + '번째 컬럼 ' + name + ': 조건은 있지만 첫 컬럼부터 순서가 끊겨 이 인덱스로 위치를 찾을 수 없습니다.', 'bad', 2 + i);
    });
    if (p.type === 'ALL') push('이 인덱스로는 시작 위치를 찾을 수 없고, 조회 컬럼이 인덱스에 다 들어 있지도 않습니다. 테이블 100만 행을 모두 읽으며 조건을 확인합니다(풀 스캔).' + (this.plan({ ord: c.ord, m: c.m, s: c.s, d: c.d, sel: 'cov' }).skip.length ? ' 스킵 스캔은 인덱스에 있는 컬럼만 조회할 때에만 쓰이므로, SELECT *인 이 쿼리에서는 쓰이지 않습니다.' : ''), 'bad', 5);
    else if (p.type === 'index') push('범위를 좁히지는 못하지만, 필요한 컬럼이 모두 인덱스 안에 있습니다. 테이블보다 작은 인덱스를 처음부터 끝까지 읽습니다(인덱스 풀 스캔). 항목 ' + num(p.idxRead) + '개를 읽습니다.' + (p.filt.length ? ' 읽으면서 조건을 확인해 ' + kept + '개만 남깁니다. 스킵 스캔을 하려면 값이 많은 created_at까지 건너뛰어야 해서, 옵티마이저가 고르지 않았습니다.' : ''), '', 5);
    else if (p.skip.length) push('건너뛴 컬럼의 값 ' + num(p.groups) + '가지마다 범위를 하나씩 읽어, 모두 합쳐 인덱스 항목 ' + num(p.idxRead) + '개를 읽습니다.' + (p.filt.length ? ' 읽으면서 나머지 조건을 확인해 ' + kept + '개만 남깁니다.' : ''), '', 5);
    else push('인덱스에서 좁혀진 범위의 항목 ' + num(p.idxRead) + '개를 읽습니다.' + (p.filt.length ? ' 읽으면서 나머지 조건을 확인해 ' + kept + '개만 남깁니다.' : ''), '', 5);
    if (p.type !== 'ALL') push(p.cov ? '조회하는 컬럼이 전부 인덱스에 들어 있으므로 테이블에 가지 않고 끝냅니다(커버링 인덱스). 테이블에서 읽은 행은 0입니다.' : 'SELECT *는 인덱스에 없는 컬럼도 필요합니다. 남은 ' + num(p.tblRead) + '건마다 테이블(클러스터드 인덱스)로 가서 행 전체를 읽어 옵니다.', p.cov ? 'good' : '', 6);
    var usedNames = (names(p.used) || '없음') + (p.skip.length ? ' (' + names(p.skip) + ' 건너뜀)' : '');
    if (p.skip.length) sum.push('조건이 앞 컬럼부터 이어지지 않았는데도 MySQL 8.4는 이 인덱스로 읽을 범위를 좁혔습니다. 조건이 없는 컬럼(' + names(p.skip) + ')의 값마다 뒤 컬럼의 범위를 따로 읽는 스킵 스캔이고, EXPLAIN의 Extra에 Using index for skip scan으로 나타납니다. 인덱스에 있는 컬럼만 조회할 때에만 쓸 수 있고, 쓸 수 있어도 옵티마이저가 비용을 따져서 고릅니다. 같은 조건에서 SELECT *로 바꾸면 쓰이지 않습니다.');
    else if (!p.used.length) sum.push('복합 인덱스는 보통 첫 컬럼의 조건이 없으면 탐색에 쓸 수 없습니다(인덱스에 있는 컬럼만 조회할 때 MySQL이 고르기도 하는 스킵 스캔 같은 예외가 있습니다). 자주 쓰는 조건의 컬럼, 그중에서도 "=" 조건으로 쓰이는 컬럼을 앞에 둡니다.');
    else if (p.filt.length) sum.push('순서가 끊긴 뒤의 조건(' + p.filt.map(function (k) { return C[k][0]; }).join(', ') + ')은 범위를 좁히지 못해, 필요한 것보다 많은 인덱스 항목을 읽었습니다. "=" 조건 컬럼을 앞에, 범위 조건 컬럼을 그 뒤에 두면 조건이 있는 컬럼은 모두 범위를 좁힙니다.');
    else if (p.used.length === 3) sum.push('조건이 인덱스 순서대로 빠짐없이 이어져 세 컬럼 모두 범위를 좁혔습니다. WHERE에 적는 순서는 상관없고, 인덱스의 컬럼 순서가 기준입니다.');
    if (p.cov && p.type !== 'ALL') sum.push('세컨더리 인덱스에는 인덱스 컬럼과 기본 키만 들어 있어, 다른 컬럼이 필요하면 테이블을 한 번 더 찾아가야 합니다. 필요한 컬럼이 인덱스에 다 있으면 그 왕복이 사라집니다. 이때의 인덱스를 커버링 인덱스라고 하고, EXPLAIN의 Extra에 Using index로 나타납니다. SELECT *를 피하라는 이유 중 하나입니다.');
    if (!sum.length) sum.push('범위를 좁히는 데 쓰인 컬럼: ' + usedNames + '. 인덱스 항목 ' + num(p.idxRead) + '개, 테이블 행 ' + num(p.tblRead) + '개를 읽어 결과 ' + num(p.out) + '건을 얻었습니다.');
    return { events: ev, summary: sum, p: p, row: [usedNames, p.type, num(p.idxRead) + '개', num(p.tblRead) + '행', p.extra || '(없음)'] };
  },
  render: function (v, sim, t, H, shown) {
    var p = sim.p, num = this.num, last = shown[shown.length - 1], st = last ? last.snap.stage : 0;
    if (st >= 5) { H.counters(v, [[num(p.idxRead), '인덱스에서 읽은 항목'], [st >= 6 || p.type === 'ALL' ? num(p.tblRead) : '?', '테이블에서 읽은 행'], [num(p.out), '결과 행']]);
      H.table(v, ['type', 'key', 'Extra'], [{ cells: [p.type, p.type === 'ALL' ? 'NULL' : 'idx_orders', p.extra || ''] }], 'MySQL 8.4에서 실행한 EXPLAIN과 같은 값 (주요 컬럼만)'); }
  },
  // 그림: 인덱스 전체를 긴 띠로 보고, 컬럼을 하나 지날 때마다 읽을 범위가 어떻게 좁아지는지(또는 못 좁히는지) 그린다.
  draw: function (P, sim, shown) {
    var c = sim.c, p = sim.p, C = this.COLS, ord = this.order(c), num = this.num, last = shown[shown.length - 1], st = last ? last.snap.stage : 0, segs = [[0, 1]];
    P.size(680, 330);
    P.region('ix', 16, 16, 648, 204, '인덱스 idx_orders 전체 (왼쪽 컬럼부터 차례로 정렬됨)');
    ord.forEach(function (k, i) {
      var y = 50 + i * 54, on = st >= 2 + i, used = p.used.indexOf(k) >= 0, filt = p.filt.indexOf(k) >= 0 && p.type !== 'ALL', skipped = p.skip.indexOf(k) >= 0, viaSkip = used && i > 0 && p.skip.indexOf(ord[i - 1]) >= 0, n = p.skip.indexOf('m') >= 0 ? 5 : 3, next = [];
      P.text('n' + i, 28, y + 17, (i + 1) + '. ' + C[k][0], { bold: true });
      P.box('bar' + i, 150, y, 500, 24, { cls: 'ghost' });
      if (!on) { P.text('d' + i, 150, y + 40, c[k] ? '조건: ' + C[k][1] : '조건 없음', { cls: 'mut' }); return; }
      if (viaSkip) { segs.forEach(function (g) { var w = (g[1] - g[0]) / n; for (var j = 0; j < n; j++) next.push([g[0] + w * j + w * (k === 's' ? 0.5 : 0.6), g[0] + w * (j + 1)]); }); segs = next; }   // 스킵 스캔: 건너뛴 컬럼의 값마다 범위가 따로 생긴다
      else if (used) segs = segs.map(function (g) { var w = g[1] - g[0]; return k === 'm' ? [g[0] + w * 0.4, g[0] + w * 0.6] : k === 's' ? [g[0] + w * 0.5, g[1]] : [g[1] - w * 0.4, g[1]]; });
      segs.forEach(function (g, j) { P.box('seg' + i + (j ? '_' + j : ''), 150 + 500 * g[0], y, Math.max(6, 500 * (g[1] - g[0])), 24, { cls: used ? 'good' : filt || c[k] ? 'bad' : 'wait' }); });
      P.text('d' + i, 150, y + 40, viaSkip ? C[k][1] + ' 조건으로 값마다 범위를 좁힘' : used ? C[k][1] + ' 조건으로 범위를 좁힘' : filt ? C[k][1] + ' 조건은 범위를 못 좁힘. 읽으면서 걸러냄' : c[k] ? C[k][1] + ' 조건을 쓰지 못함' : skipped ? '조건 없음. 값마다 건너뜀 (스킵 스캔)' : '조건 없음. 범위 그대로', { cls: used ? 'good' : filt || c[k] ? 'bad' : 'mut' });
    });
    P.region('rd', 16, 232, 648, 82, '읽은 양');
    var all = p.type === 'ALL';
    P.box('ir', 28, 264, 280, 36, st >= 5 ? { cls: all ? 'bad' : 'wait', title: all ? '인덱스로 위치를 못 찾음' : '인덱스에서 읽은 항목', right: num(p.idxRead) + '개' } : { cls: 'ghost', title: '인덱스에서 읽은 항목', right: '?' });
    P.box('tr', 372, 264, 280, 36, st >= 6 || (all && st >= 5) ? { cls: p.cov && !all ? 'good' : all ? 'bad' : 'wait', title: p.cov && !all ? '테이블에 가지 않음' : '테이블에서 읽은 행', right: num(p.tblRead) + '행' } : { cls: 'ghost', title: '테이블에서 읽은 행', right: '?' });
    if (st >= 6 && !all && !p.cov) P.arrow('go', 'ir:r', 'tr:l', { label: '건마다' });
    P.note('가로 띠 하나가 인덱스 전체입니다. 초록 부분이 그 컬럼까지 적용했을 때 읽어야 하는 범위이고, 빨간 부분은 조건이 있어도 범위를 좁히지 못한 것입니다. 스킵 스캔에서는 건너뛴 컬럼의 값마다 범위가 따로 생겨 초록 부분이 여러 조각으로 나뉩니다. 폭과 조각 수는 좁혀지는 모습을 보이기 위한 것이며 실제 비율과는 다릅니다.');
  },
  assume: 'MySQL 8.4.11에서 orders 테이블에 100만 행을 넣고 서른두 가지 조합을 모두 실행해 대조했습니다. 데이터는 회원 1,000명이 1,000행씩 가지고(member_id = 7은 전체의 0.1%), status는 세 가지 값 가운데 \'PAID\'가 50%, 날짜 조건에 맞는 행이 10%이며, 세 조건이 서로 영향을 주지 않게 만들었습니다. type과 Extra는 EXPLAIN에 나온 그대로입니다. 읽은 양은 쿼리를 끝까지 실행한 뒤 SHOW SESSION STATUS로 본 Handler_read_% 값입니다. 인덱스에서 읽은 항목은 Handler_read_next이고, Extra에 Using index condition(인덱스 컨디션 푸시다운)이 붙은 조합은 이 기능을 끄고 같은 계획으로 한 번 더 실행해 잰 값입니다. 켠 채로는 인덱스 단계에서 걸러지고 남은 항목만 세어지며, 그 남은 수가 테이블에서 읽은 행입니다. Extra에 Using index가 있는 조합은 테이블을 읽지 않으므로 0행으로 적었고, 풀 스캔은 Handler_read_rnd_next에서 끝을 확인하는 마지막 한 번을 뺀 값입니다. 스킵 스캔은 옵티마이저가 비용을 계산해 고르는 것이어서 데이터의 분포와 MySQL 버전에 따라 결과가 달라집니다. 이 데이터에서는 인덱스에 있는 컬럼만 조회하는 여섯 조합에서 골랐고, 값이 많은 created_at을 건너뛰어야 하는 두 조합에서는 옵티마이저가 비용을 따져 본 뒤 고르지 않았습니다(옵티마이저 트레이스로 확인). (member_id, created_at, status) 순서에서 세 조건을 모두 걸면 EXPLAIN의 key_len은 status까지 포함한 51로 나오지만, 실제로 읽은 인덱스 항목은 member_id와 created_at 조건에 맞는 100개였습니다.',
});
