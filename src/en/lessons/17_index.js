Lab.register({
  id: 'index', nav: 'Indexes and full table scans', cat: 'Database', mode: 'step',
  title: 'Why is the index not used even though it exists?',
  why: 'Without something arranged separately, even if only a few rows match the condition, the database must check every row one by one, so lookups get slower as the table grows. An index builds a B-tree from the values of a column and lets the search narrow down from the top, so that even with 10 million rows it finds the position of the wanted row after only a few levels.',
  use: 'Create it on columns that often appear in WHERE, JOIN, and ORDER BY, such as finding a member by email, looking up an order by order number, and cutting an order list by period. MySQL and PostgreSQL create an index automatically for a primary key and a UNIQUE constraint. For a column with few distinct values, where any value you look up matches about half of the rows, the number of rows to read hardly decreases even through an index, so the benefit is small.',
  intro: 'There are two ways to find the rows that match a condition: read the table from beginning to end (a full table scan), or find the positions in an index and read only those rows. Which one is cheaper depends on the share of rows the condition matches, and the optimizer chooses by looking at statistics.',
  terms: ['Index', 'B-tree index', 'Full table scan', 'Query execution plan (EXPLAIN)', 'Optimizer', 'Cardinality and selectivity'], ranks: ['index', 'tuning', 'dbengine'],
  controls: [
    { id: 'rows', label: 'Rows in the table', type: 'select', value: '100000', options: [['1000', '1,000 rows'], ['100000', '100,000 rows'], ['10000000', '10,000,000 rows']] },
    { id: 'sel', label: 'Share of rows that match the condition', type: 'select', value: '0.1', options: [['0.1', '0.1%'], ['1', '1%'], ['10', '10%'], ['20', '20%'], ['30', '30%'], ['50', '50%']] },
    { id: 'idx', label: 'The condition column has an index', type: 'check', value: true },
    { id: 'force', label: 'Force the index to be used (FORCE INDEX)', type: 'check', value: false, show: function (c) { return c.idx; } },
  ],
  presets: [
    { t: 'Default settings', q: 'Which method reads a table of 100,000 rows when 0.1% of the rows match the condition and the condition column has an index?', d: 'Of 100,000 rows, only 0.1% match the condition. The index reads only 100 rows.', v: { rows: '100000', sel: '0.1', idx: true, force: false } },
    { t: 'Same query, no index', q: 'What if you remove the index on the condition column for the same query?', d: 'To find 100 rows, it reads all 100,000 rows.', v: { rows: '100000', sel: '0.1', idx: false, force: false } },
    { t: 'When half the rows match', q: 'What if the share of rows that match the condition is 50%?', d: 'Even with an index, the optimizer chooses a full table scan.', v: { rows: '100000', sel: '50', idx: true, force: false } },
    { t: 'Forcing the index anyway', q: 'What if 50% of the rows match the condition and you force the index to be used with FORCE INDEX?', d: 'It reads only half the rows, but the cost the optimizer calculated is higher than for a full table scan.', v: { rows: '100000', sel: '50', idx: true, force: true } },
    { t: 'Near the boundary: 10% and 20%', q: 'What if the share of rows that match the condition is 10%?', d: 'Run it at 10%, then change to 20% and compare.', v: { rows: '100000', sel: '10', idx: true, force: false } },
    { t: 'No index on 10,000,000 rows', q: 'What if the table has 10,000,000 rows and the condition column has no index?', d: 'The rows read grow in proportion to the extra rows.', v: { rows: '10000000', sel: '0.1', idx: false, force: false } },
    { t: 'More rows move the boundary', q: 'What if the table has 10,000,000 rows, 10% of the rows match the condition, and the condition column has an index?', d: 'At 10% the index was chosen with 100,000 rows, but with 10,000,000 rows a full table scan is chosen.', v: { rows: '10000000', sel: '10', idx: true, force: false } },
  ],
  // Values calculated by MySQL 8.4.11 in the verification environment (verify/mysql/index_probe.out.txt). est: table rows in the statistics, h: height of the index (B-tree),
  // r: for each share, [cost of a full table scan with no index, cost of a full table scan when the index exists, rows the optimizer estimated the index would read, cost of the index range scan]
  M: {
    '1000': { est: 1000, h: 1, r: { '0.1': [101, 106, 1, 2], '1': [101, 105, 10, 8], '10': [101, 104, 100, 54], '20': [101, 103, 200, 70], '30': [101, 103, 300, 105], '50': [101, 103, 500, 175] } },
    '100000': { est: 99960, h: 2, r: { '0.1': [10068, 10106, 100, 48], '1': [10068, 10100, 1000, 452], '10': [10068, 10100, 10000, 4518], '20': [10068, 10097, 38342, 16912], '30': [10068, 10070, 49980, 17493], '50': [10068, 10070, 49980, 17493] } },
    '10000000': { est: 9723124, h: 3, r: { '0.1': [995049, 997649, 10000, 9593], '1': [995049, 997786, 199752, 161410], '10': [995049, 997085, 2047776, 1616950], '20': [995049, 996530, 4200004, 3258180], '30': [995049, 996087, 4861562, 3721460], '50': [995049, 995633, 4861562, 3669640] } },
  },
  code: function (c) {
    return (c.idx ? 'CREATE INDEX idx_orders_amount ON orders (amount);\n\n' : '-- no index on the amount column\n\n') + 'SELECT *\n  FROM orders' + (c.idx && c.force ? ' FORCE INDEX (idx_orders_amount)' : '') + '\n WHERE amount < ' + Math.round(+c.sel * 1000) + ';   -- ' + c.sel + '% of all rows';
  },
  label: function (c) { return this.num(+c.rows) + ' rows · ' + c.sel + '% match · index ' + (c.idx ? 'present' + (c.force ? ' (forced)' : '') : 'none'); },
  num: function (x) { return String(Math.round(x)).replace(/\B(?=(\d{3})+(?!\d))/g, ','); },
  columns: ['Method chosen', 'Rows read', 'Result rows', 'Rows discarded', 'Estimated cost'],
  simulate: function (c) {
    var N = +c.rows, matched = Math.max(1, Math.round(N * (+c.sel) / 100)), m = this.M[c.rows], r = m.r[c.sel], h = m.h, X = Math.round(+c.sel * 1000), num = this.num, ev = [];
    var costFull = c.idx ? r[1] : r[0], rr = r[2], costIdx = r[3], wouldIdx = costIdx < r[1], useIdx = c.idx && (c.force || wouldIdx), plan = useIdx ? 'index' : 'full';
    function push(s, k, stage) { ev.push({ s: s, k: k, snap: { stage: stage } }); }
    push('The query arrives. The orders table has ' + num(N) + ' rows and amount is spread evenly from 0 to 99,999, so the condition amount < ' + X + ' matches ' + num(matched) + ' rows (' + c.sel + '%). The optimizer does not know this in advance, so it decides how to run the query from estimates based on statistics.', '', 1);
    push('Method 1, full table scan: read the table from beginning to end, in order, and check the condition on each row. In the statistics the table has about ' + num(m.est) + ' rows. Reading in order is cheap per row. The estimated cost MySQL calculated is ' + num(costFull) + '.', '', 2);
    if (c.idx) push('Method 2, index: find the matching entries in the index, then go to the table one entry at a time to read the other columns. It reads fewer rows, but each one means jumping to a different place in the table, so the cost per row is higher. MySQL looked into the index and estimated that about ' + num(rr) + ' rows match the condition' + (rr !== matched ? ' (the real number is ' + num(matched) + ')' : '') + ', and calculated an estimated cost of ' + num(costIdx) + '.', '', 3);
    else push('Method 2 is not available. There is no index on the amount column, so a full table scan is the only choice.', 'bad', 3);
    if (c.idx && c.force && !wouldIdx) push('Without the hint, the optimizer would have chosen the full table scan, which has the lower estimated cost. With FORCE INDEX, MySQL treats a full table scan as very expensive, so the index is used.', 'bad', 4);
    else if (c.idx) push('The optimizer chooses the method with the lower estimated cost: ' + (useIdx ? 'the index' : 'a full table scan') + '.' + (useIdx ? (c.force ? ' The choice is the same without FORCE INDEX.' : '') : ' It judged that not using the index, even though one exists, is cheaper.'), useIdx ? 'good' : '', 4);
    if (useIdx) {
      push(h === 1 ? 'It finds the first position that matches the condition in the index (a B-tree). All ' + num(N) + ' entries of this index fit in one page, so the root page is also the leaf.' : 'Starting from the root of the index (a B-tree), it goes down to a leaf to find the first position that matches the condition. In each page, it narrows the range among the sorted keys. This index has ' + num(N) + ' entries and its height is ' + h + '. Reading ' + h + ' pages is enough to get there.', '', 5);
      push('From that position, it reads along the index to collect the matching entries (' + num(matched) + ' in all), and for each entry it reads the row from the table. The rows that do not match the condition were never read.', 'good', 6);
    } else {
      push('It reads all ' + num(N) + ' rows, from the first row of the table to the last. For each row it checks amount. Rows kept: ' + num(matched) + '. Rows discarded after being read: ' + num(N - matched) + '.', c.idx ? '' : 'bad', 6);
    }
    var read = useIdx ? matched : N, cost = useIdx ? costIdx : costFull, sum = [], first = ['0.1', '1', '10', '20', '30', '50'].filter(function (s) { return m.r[s][3] >= m.r[s][1]; })[0];
    if (!c.idx) sum.push('Without an index, the whole table must be read however many rows match. If the number of rows grows 10 times, the amount read grows 10 times. If you create an index on the same table, ' + (wouldIdx ? 'MySQL chooses the index and reads only the matching rows (' + num(matched) + ').' : 'MySQL still chooses a full table scan. An index does not help with a condition that matches this many rows.'));
    else if (useIdx && wouldIdx) sum.push('The lower the share of matching rows (the better the selectivity), the greater the benefit of the index. A full table scan would have had to read ' + num(N) + ' rows, but the index read only ' + num(matched) + '. The estimated costs the optimizer calculated are also ' + num(costFull) + ' for the full table scan and ' + num(costIdx) + ' for the index.');
    else if (useIdx) sum.push('Forcing the index reduced the rows read to ' + num(matched) + ', but the estimated costs the optimizer calculated without the hint are ' + num(costIdx) + ' for the index and ' + num(costFull) + ' for the full table scan, so the index is the more expensive one. It considered the reads that go to the table one row at a time to be that expensive. Use a hint only when you have evidence that the statistics are wrong.');
    else sum.push('When many rows match the condition, the optimizer calculates that the total cost of looking rows up one at a time exceeds the cost of reading the whole table in order. That is why a full table scan is chosen even though an index exists, and in EXPLAIN the index name appears in possible_keys while key is NULL. For this table of ' + num(N) + ' rows, the full table scan was chosen from ' + first + '% matching rows upward. This boundary changes with the size of the table, the statistics, and how much of the data is in memory.');
    return { events: ev, summary: sum, k: { N: N, matched: matched, costFull: costFull, costIdx: costIdx, useIdx: useIdx, h: h, read: read, cost: cost, est: m.est, rr: rr }, row: [useIdx ? 'Index' : 'Full table scan', num(read), num(matched), num(read - matched), num(cost)] };
  },
  render: function (v, sim, t, H, shown) {
    var c = sim.c, k = sim.k, num = this.num, last = shown[shown.length - 1], st = last ? last.snap.stage : 0, mx = Math.max(k.costFull, c.idx ? k.costIdx : 0);
    H.title(v, 'Estimated cost of the two methods, as calculated by the MySQL optimizer'); var ln = H.lanes(v);
    H.lane(ln, 'Full table scan', st >= 2 ? 'About ' + num(k.est) + ' rows expected to be read; cost ' + num(k.costFull) : 'Not calculated yet', st >= 4 && !k.useIdx ? 'good' : st >= 2 ? '' : 'none', st >= 2 ? k.costFull / mx : undefined);
    H.lane(ln, 'Index', !c.idx ? 'No index' : st >= 3 ? 'About ' + num(k.rr) + ' rows expected to be read; cost ' + num(k.costIdx) : 'Not calculated yet', !c.idx ? 'bad' : st >= 4 && k.useIdx ? 'good' : st >= 3 ? '' : 'none', c.idx && st >= 3 ? k.costIdx / mx : undefined);
    if (st >= 4) H.table(v, ['type', 'possible_keys', 'key'], [{ cells: [k.useIdx ? 'range' : 'ALL', c.idx ? 'idx_orders_amount' : 'NULL', k.useIdx ? 'idx_orders_amount' : 'NULL'] }], 'The same values as EXPLAIN run on MySQL 8.4 (main columns only)');
    if (st >= 6) H.counters(v, [[num(k.read), 'Rows read'], [num(k.matched), 'Result rows'], [num(k.read - k.matched), 'Rows read and discarded']]);
  },
  // Diagram: the index (B-tree) on the left and the table on the right. Both are drawn reduced to 20 cells.
  // In the leaf of the index, the matching entries sit together, but the table rows they point to are scattered.
  draw: function (P, sim, shown) {
    var c = sim.c, k = sim.k, last = shown[shown.length - 1], st = last ? last.snap.stage : 0, m = Math.max(1, Math.round(20 * (+c.sel) / 100));
    var perm = [3, 17, 8, 12, 0, 15, 6, 19, 10, 5], hit = {}, done = st >= 6, viaIdx = k.useIdx; perm.slice(0, m).forEach(function (r) { hit[r] = 1; });
    P.size(680, 330);
    P.region('ix', 16, 16, 340, 298, c.idx ? 'Index (sorted by amount value)' : 'Index');
    P.region('tb', 400, 16, 264, 298, 'orders table (in stored order)');
    for (var j = 0; j < 20; j++) P.box('r' + j, 416 + (j % 4) * 60, 56 + Math.floor(j / 4) * 48, 52, 36, { cls: hit[j] ? (done ? 'good' : 'wait') : done && !viaIdx ? 'bad' : 'plain', sub: hit[j] ? 'match' : '', center: true });
    if (!c.idx) P.text('noix', 186, 160, 'No index on the amount column', { cls: 'bad', anchor: 'middle' });
    else {
      var on = viaIdx && st >= 5;
      P.box('root', 136, 50, 100, 26, { cls: on ? 'hot' : 'plain', sub: 'Root', center: true });
      P.box('brL', 46, 104, 110, 26, { cls: on ? 'hot' : 'plain', sub: 'Internal', center: true });
      P.box('brR', 216, 104, 110, 26, { cls: 'plain', sub: 'Internal', center: true });
      P.arrow('a1', 'root:b:0.3', 'brL:t', { cls: on ? 'hot' : 'mut' }); P.arrow('a2', 'root:b:0.7', 'brR:t', { cls: 'mut' });
      P.text('lfl', 30, 166, 'Leaf: entries in value order', { cls: 'mut' });
      for (var i = 0; i < 20; i++) P.box('l' + i, 30 + i * 15.6, 176, 13, 24, { cls: i < m ? (viaIdx && done ? 'good' : on ? 'hot' : 'wait') : 'plain' });
      P.arrow('a3', 'brL:b', 'l4:t', { cls: on ? 'hot' : 'mut' }); P.arrow('a4', 'brR:b', 'l15:t', { cls: 'mut' });
      if (viaIdx && done) for (var q = 0; q < m; q++) P.arrow('p' + q, 'l' + q + ':b', 'r' + perm[q] + ':l', { cls: 'good' });
      if (!viaIdx && st >= 4) P.text('skip', 186, 260, 'The index exists but is not used', { cls: 'mut', anchor: 'middle' });
    }
    P.note('The table and the index are drawn reduced to 20 cells each (the number of B-tree levels also differs from the real one). Blue cells are rows that match the condition, green cells are rows that were read and became part of the result, red cells are rows that were read and then discarded, and white cells are rows that were not read. In the leaf of the index, the matching entries sit together in one place, but the table rows they point to are scattered, so each one must be looked up separately.');
  },
  assume: 'All 54 combinations were run on MySQL 8.4.11, with the orders table created anew for each table size, and compared with this lab. amount was spread evenly from 0 to 99,999, so that the condition amount < share × 1,000 matches exactly that share of the rows. The method chosen is the type and key shown by EXPLAIN, and rows read are the Handler_read_% values shown by SHOW SESSION STATUS after the query ran to the end (for a full table scan, Handler_read_rnd_next minus the one last call that detects the end, and for the index, Handler_read_next). The estimated costs and estimated row counts are the values MySQL calculated in the verification environment, rounded to integers and copied as they are. When the index exists, the two costs are the cost of table_scan and of range_scan_alternatives in range_analysis of the optimizer trace, and when there is no index, the cost of the full table scan is query_cost from EXPLAIN FORMAT=JSON. These values changed a little from run to run when the statistics were collected again or when different data was in the buffer pool, and the share from which a full table scan is chosen also depends on the environment. In the verification environment (a 128MB buffer pool), a full table scan was chosen from 30% with 1,000 rows, from 20% with 100,000 rows, and from 10% with 10,000,000 rows. For a wide range, MySQL estimated more matching rows than there really were (38,342 rows for the 20,000 rows that are 20% of 100,000 rows), and with 10,000,000 rows, where the table is larger than the buffer pool, it calculated a higher cost for reading one row through the index. With FORCE INDEX, MySQL 8.4 treats a full table scan as very expensive and also skips estimating the number of rows in the range. The height of the index was checked by reading PAGE_LEVEL of the root page from the data file (1 for 1,000 rows, 2 for 100,000 rows, and 3 for 10,000,000 rows). Execution times were measured once: reading 50% of 10,000,000 rows took about 5 seconds with a full table scan and about 408 seconds with FORCE INDEX, and at 20% it took about 4 seconds and about 9 seconds. The times changed a lot from run to run, depending on the state of the buffer pool. With an equality condition instead of a range condition, the result is different. When an index is created on a status column that has only two values, each in half of the rows, and the query uses status = \'CANCELED\', MySQL 8.4 chose the index (type ref), not a full table scan, at all three table sizes. If you select only columns that are in the index instead of SELECT *, the query does not need to go to the table, and the calculation changes. This is covered in the "Composite and covering indexes" lab.',
});
