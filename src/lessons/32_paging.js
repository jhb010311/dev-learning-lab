Lab.register({
  id: 'paging', nav: 'OFFSET과 키셋 페이징', cat: '데이터베이스', mode: 'step',
  title: '뒤쪽 페이지일수록 느려지는 이유',
  why: '페이지 번호로 나누는 OFFSET 방식은 DB가 건너뛸 행까지 모두 읽어야 해서, 데이터가 많은 목록의 뒤쪽 페이지나 계속 내려 보는 화면에서 점점 느려진다. 키셋(커서) 페이징은 페이지 번호 대신 마지막으로 받은 글의 정렬 키를 다음 요청의 조건으로 넘겨, 정렬 키에 인덱스가 있으면 몇 번째 페이지든 읽는 행의 수를 페이지 크기만큼으로 줄인다.',
  use: '피드, 댓글, 알림처럼 아래로 내리며 이어서 불러오는 화면과, 큰 테이블을 처음부터 끝까지 나눠 읽는 일괄 처리에 쓴다. 넘기는 사이에 새 글이 들어와도 같은 글이 두 번 나오지 않는다. 원하는 페이지 번호로 바로 이동해야 하는 게시판처럼 임의의 위치로 건너뛰어야 하는 화면에서는 OFFSET 방식을 쓴다.',
  intro: '게시글 목록을 최신순으로 페이지마다 나눠 보여 줍니다. OFFSET 방식은 앞 페이지의 행을 전부 읽고 버린 뒤에야 원하는 페이지에 도착합니다. 키셋(커서) 방식은 "마지막으로 본 글 다음부터"를 인덱스로 바로 찾아갑니다.',
  terms: ['OFFSET 페이징과 키셋(커서) 페이징', '인덱스', 'B-트리 인덱스'], ranks: ['tuning', 'index'],
  controls: [
    { id: 'how', label: '페이징 방식', type: 'select', value: 'offset', options: [['offset', 'OFFSET (페이지 번호)'], ['keyset', '키셋 (마지막으로 본 글의 id 기준)']] },
    { id: 'page', label: '보려는 페이지', type: 'select', value: '1000', options: [['1', '1페이지'], ['10', '10페이지'], ['100', '100페이지'], ['1000', '1,000페이지'], ['10000', '10,000페이지']] },
    { id: 'size', label: '한 페이지의 글 수', type: 'select', value: '20', options: [['10', '10개'], ['20', '20개'], ['50', '50개']] },
    { id: 'ins', label: '다음 페이지로 넘어가는 사이에 새 글 1개가 등록된다', type: 'check', value: false },
  ],
  presets: [
    { t: '처음 설정으로', q: 'OFFSET 방식으로 한 페이지 20개씩 1,000페이지를 보려면 DB는 행을 어떻게 읽나', d: 'OFFSET으로 1,000페이지. 2만 행을 읽어 20행만 씁니다.', v: { how: 'offset', page: '1000', size: '20', ins: false } },
    { t: '같은 위치를 키셋으로', q: '마지막으로 본 글의 id를 기준으로 하는 키셋 페이징을 쓰면', d: '필요한 20행만 읽습니다.', v: { how: 'keyset', page: '1000', size: '20', ins: false } },
    { t: 'OFFSET 1페이지', q: 'OFFSET 방식으로 1페이지를 보면', d: '앞쪽 페이지는 OFFSET도 빠릅니다.', v: { how: 'offset', page: '1', size: '20', ins: false } },
    { t: 'OFFSET 10,000페이지', q: 'OFFSET 방식으로 10,000페이지를 보면', d: '버리는 행이 20만 개가 됩니다.', v: { how: 'offset', page: '10000', size: '20', ins: false } },
    { t: '넘기는 사이 새 글 등록 (OFFSET)', q: 'OFFSET 방식으로 10페이지를 보다가 다음 페이지로 넘어가는 사이에 새 글 1개가 등록되면', d: '방금 본 글이 다음 페이지에 또 나옵니다.', v: { how: 'offset', page: '10', size: '20', ins: true } },
    { t: '넘기는 사이 새 글 등록 (키셋)', q: '키셋 페이징으로 10페이지를 보다가 다음 페이지로 넘어가는 사이에 새 글 1개가 등록되면', d: '기준이 글의 id라서 밀리지 않습니다.', v: { how: 'keyset', page: '10', size: '20', ins: true } },
  ],
  num: function (x) { return String(Math.round(x)).replace(/\B(?=(\d{3})+(?!\d))/g, ','); },
  code: function (c) {
    var p = +c.page, s = +c.size, last = 1000000 - (p - 1) * s + 1;
    if (c.how === 'offset') return '-- ' + this.num(p) + '페이지 (id 내림차순 = 최신순)\nSELECT id, title, created_at\n  FROM post\n ORDER BY id DESC\n LIMIT ' + s + ' OFFSET ' + (p - 1) * s + ';';
    return '-- 앞 페이지에서 마지막으로 본 글의 id = ' + last + '\nSELECT id, title, created_at\n  FROM post\n' + (p > 1 ? ' WHERE id < ' + last + '             -- 그 글보다 오래된 것부터\n' : '') + ' ORDER BY id DESC\n LIMIT ' + s + ';';
  },
  label: function (c) { return (c.how === 'offset' ? 'OFFSET' : '키셋') + ' · ' + this.num(+c.page) + '페이지 · ' + c.size + '개씩' + (c.ins ? ' · 새 글 등록' : ''); },
  columns: ['읽은 행', '버린 행', '돌려준 행', '새 글이 끼어들 때'],
  simulate: function (c) {
    var p = +c.page, s = +c.size, off = (p - 1) * s, num = this.num, ev = [], sum = [], N = 1000000, firstId = N - off, effect = '해당 없음';
    function push(x, k, snap) { ev.push({ s: x, k: k, snap: snap }); }
    var read, skip;
    if (c.how === 'offset') {
      read = off + s; skip = off;
      push('post 테이블에는 글이 100만 개 있고 id가 클수록 최신입니다. ' + num(p) + '페이지를 OFFSET ' + num(off) + '으로 요청합니다.', '', { read: 0, skip: 0, out: 0 });
      push('DB는 "' + num(off) + '번째 다음"이 어디인지 미리 알 수 없습니다. 가장 최신 글부터 인덱스를 따라 하나씩 세면서 읽습니다. ' + num(off) + '행을 읽고 그대로 버립니다.', off > 1000 ? 'bad' : '', { read: off, skip: off, out: 0 });
      push('그다음 ' + s + '행을 읽어 결과로 돌려줍니다. id ' + num(firstId) + '부터 ' + num(firstId - s + 1) + '까지입니다.', '', { read: read, skip: skip, out: s });
      sum.push(s + '행을 돌려주려고 ' + num(read) + '행을 읽고 ' + num(skip) + '행을 버렸습니다. 버리는 양은 페이지 번호에 비례해서 늘어납니다. 뒤쪽 페이지를 열 때마다 앞의 모든 행을 다시 읽는 셈입니다.');
    } else {
      read = s; skip = 0;
      push('post 테이블에는 글이 100만 개 있고 id가 클수록 최신입니다. 앞 페이지에서 마지막으로 본 글의 id를 기억해 두었다가 그것을 조건으로 요청합니다.', '', { read: 0, skip: 0, out: 0 });
      push(p > 1 ? 'DB는 id 인덱스(B-트리)에서 id < ' + num(firstId + 1) + '인 첫 위치를 몇 단계 만에 바로 찾아갑니다. 앞쪽 행은 한 건도 읽지 않습니다.' : '첫 페이지는 조건 없이 가장 최신 글부터 읽습니다.', 'good', { read: 0, skip: 0, out: 0, jump: p > 1 });
      push('그 위치부터 ' + s + '행을 읽어 돌려줍니다. id ' + num(firstId) + '부터 ' + num(firstId - s + 1) + '까지입니다.', 'good', { read: s, skip: 0, out: s });
      sum.push('몇 번째 페이지든 ' + s + '행만 읽습니다. 다만 "1,000페이지로 바로 가기"처럼 임의의 페이지로 건너뛸 수는 없고, 다음·이전으로만 이동할 수 있습니다. 무한 스크롤이나 "더 보기"에 맞는 방식입니다.');
    }
    if (c.ins) {
      if (c.how === 'offset') { effect = '중복 노출 1건'; push('사용자가 다음 페이지를 누르기 전에 새 글이 하나 등록됐습니다. 최신순 목록의 맨 앞에 새 글이 끼어들어 기존 글들이 전부 한 칸씩 뒤로 밀립니다.', '', { read: read, skip: skip, out: s, shift: 1 }); push('다음 페이지(' + num(p + 1) + '페이지)를 OFFSET ' + num(off + s) + '으로 요청합니다. 코드 칸의 OFFSET ' + num(off) + '에서 한 페이지만큼 더 간 값입니다. 한 칸씩 밀렸으므로, 방금 본 페이지의 마지막 글(id ' + num(firstId - s + 1) + ')이 다음 페이지의 첫 줄에 다시 나옵니다. 반대로 글이 삭제되면 한 건을 건너뛰게 됩니다.', 'bad', { read: read, skip: skip, out: s, dup: firstId - s + 1 }); sum.push('OFFSET은 "앞에서 몇 번째"라는 위치 기준이라서, 그 사이 데이터가 추가되거나 삭제되면 같은 글이 두 번 보이거나 빠집니다.'); }
      else { effect = '영향 없음'; push('사용자가 다음 페이지를 누르기 전에 새 글이 하나 등록됐습니다.', '', { read: read, skip: 0, out: s, shift: 1 }); push('다음 페이지(' + num(p + 1) + '페이지)는 이 페이지에서 마지막으로 본 글의 id(' + num(firstId - s + 1) + ')를 기준으로 "id < ' + num(firstId - s + 1) + '" 조건으로 요청합니다. 코드 칸의 쿼리는 이 페이지를 가져온 것이고, 다음 페이지에서는 기준 id가 이 값으로 바뀝니다. 기준이 위치가 아니라 글의 id이므로, 새 글이 앞에 끼어들어도 이어서 볼 글은 그대로입니다. 중복도 누락도 없습니다.', 'good', { read: read, skip: 0, out: s }); sum.push('키셋은 "이 글 다음부터"라는 값 기준이라서 중간에 데이터가 바뀌어도 목록이 밀리지 않습니다.'); }
    }
    return { events: ev, summary: sum, firstId: firstId, row: [num(read) + '행', num(skip) + '행', s + '행', effect] };
  },
  render: function (v, sim, t, H, shown) {
    var c = sim.c, num = this.num, last = shown[shown.length - 1], s = last ? last.snap : { read: 0, skip: 0, out: 0 }, size = +c.size, mx = Math.max(1, (+c.page - 1) * size + size);
    H.counters(v, [[num(s.read), '읽은 행'], [num(s.skip), '읽고 버린 행'], [num(s.out), '돌려준 행']]);
    var ln = H.lanes(v);
    H.lane(ln, '버린 행', num(s.skip) + '행', s.skip ? 'bad' : 'none', s.skip ? s.skip / mx : undefined);
    H.lane(ln, '쓴 행', num(s.out) + '행', s.out ? 'good' : 'none', s.out ? Math.max(0.01, s.out / mx) : undefined);
    if (s.out) H.text(v, '이 페이지에 나온 글: id ' + num(sim.firstId) + ' ~ ' + num(sim.firstId - size + 1) + (s.dup ? ' · 다음 페이지 첫 줄에 id ' + num(s.dup) + '번 글이 다시 나옴' : ''));
    if (s.shift) H.text(v, '새 글(id 1,000,001)이 목록 맨 앞에 추가됨');
  },
  // 그림: id 인덱스의 앞부분(가장 최신 글부터 이 페이지 끝까지)을 가로 띠로 그린다. 빨강은 읽고 버린 행, 초록은 돌려준 행, 점선은 읽지 않은 범위다. 폭은 행 수에 비례한다.
  draw: function (P, sim, shown) {
    var c = sim.c, num = this.num, last = shown[shown.length - 1], s = last ? last.snap : { read: 0, skip: 0, out: 0 }, p = +c.page, size = +c.size, off = (p - 1) * size, mx = off + size, key = c.how === 'keyset';
    var X = 28, W = 624, outW = Math.max(8, W * size / mx), outX = X + W - outW, jumped = key && p > 1 && (s.jump || s.out > 0);
    P.size(680, 276);
    P.region('ix', 16, 16, 648, 168, 'id 인덱스 (왼쪽이 가장 최신 글, 이 페이지 끝까지)');
    P.box('all', X, 68, W, 30, { cls: 'ghost' });
    if (s.skip) P.box('skip', X, 68, outX - X, 30, { cls: 'bad' });
    if (s.out) P.box('out', outX, 68, outW, 30, { cls: 'good' });
    if (jumped) P.arrow('jump', [X, 62], [outX, 62], { cls: 'good', label: '인덱스로 바로 찾아감' });
    P.text('l0', X, 118, 'id ' + num(1000000) + ' (가장 최신)', { cls: 'mut' });
    P.text('l1', X + W, 118, 'id ' + num(sim.firstId - size + 1) + ' (이 페이지 끝)', { cls: 'mut', anchor: 'end' });
    var say = !s.read && !jumped ? (key ? (p > 1 ? '앞 페이지에서 마지막으로 본 글의 id를 조건으로 요청함' : '첫 페이지라 조건 없이 요청함') : 'OFFSET ' + num(off) + '으로 요청함') : key ? (p > 1 ? '앞 ' + num(off) + '행은 읽지 않음' : '첫 페이지라 맨 앞부터 읽음') + (s.out ? ' · ' + num(s.out) + '행을 읽어 돌려줌' : '') : (s.skip ? num(s.skip) + '행을 읽고 버림' : '버린 행 없음') + (s.out ? ' · 다음 ' + num(s.out) + '행을 돌려줌' : '');
    P.text('say', X, 144, say, { cls: s.skip ? 'bad' : s.out ? 'good' : 'mut' });
    if (s.shift || s.dup) P.text('sh', X, 168, s.dup ? '새 글(id 1,000,001)이 맨 앞에 끼어듦 · 다음 페이지 첫 줄에 id ' + num(s.dup) + '번 글이 다시 나옴' : '새 글(id 1,000,001)이 맨 앞에 끼어듦', { cls: s.dup ? 'bad' : 'mut' });
    P.box('n1', 16, 200, 210, 36, { cls: s.read ? 'wait' : 'ghost', title: '읽은 행', right: num(s.read) + '행' });
    P.box('n2', 235, 200, 210, 36, { cls: s.skip ? 'bad' : 'ghost', title: '읽고 버린 행', right: num(s.skip) + '행' });
    P.box('n3', 454, 200, 210, 36, { cls: s.out ? 'good' : 'ghost', title: '돌려준 행', right: num(s.out) + '행' });
    P.note('가로 띠는 id 인덱스의 앞부분입니다. 빨강은 읽고 버린 행, 초록은 결과로 돌려준 행, 점선은 읽지 않은 범위이고, 폭은 행 수에 비례합니다(돌려준 행이 너무 좁으면 보이도록 넓혀 그렸습니다).');
  },
  assume: 'MySQL 8.4.11에서 post 테이블에 글 100만 개(id 1부터 1,000,000까지, id가 기본 키)를 넣고 예순 가지 조합을 모두 실행해 대조했습니다. 읽은 행은 쿼리를 실행한 뒤 SHOW SESSION STATUS로 본 Handler_read_key와 Handler_read_prev의 합(스토리지 엔진에서 행을 읽은 횟수)이고, 버린 행은 거기서 돌려받은 행 수를 뺀 값입니다. InnoDB는 인덱스의 맨 끝에서 시작하는 읽기 한 번을 Handler_read_last와 Handler_read_key 양쪽에 올리므로 한 번만 셌습니다. EXPLAIN에서 OFFSET 쿼리는 type이 index, key가 PRIMARY, Extra가 Backward index scan으로 나왔고, 조건이 있는 키셋 쿼리는 type이 range, key가 PRIMARY였습니다. MySQL(InnoDB)의 기본 키 인덱스에는 행 전체가 함께 저장돼 있어, 이 인덱스를 따라 읽는 것이 곧 행을 읽는 것입니다. 새 글이 끼어드는 경우는 다른 커넥션에서 글 하나를 실제로 등록한 뒤 다음 페이지를 읽었습니다. OFFSET에서는 다음 페이지의 첫 줄에 앞 페이지의 마지막 글이 다시 나왔고, 키셋에서는 그다음 글이 나왔습니다. 정렬 기준이 id가 아니라 등록 시각처럼 값이 겹칠 수 있는 컬럼이면, 키셋 조건에 (등록 시각, id)처럼 겹치지 않는 컬럼을 함께 써야 합니다.',
});
