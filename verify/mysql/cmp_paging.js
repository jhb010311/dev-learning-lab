// "OFFSET과 키셋 페이징" 실습의 모형 결과를 실제 MySQL 8.4 실행 결과(paging_probe.out.txt)와 예순 가지 조합에서 대조한다.
// 읽은 행 = 쿼리를 실행한 뒤의 Handler_read_key + Handler_read_prev(+ next, rnd, rnd_next. 이 실습에서는 모두 0). LIMIT에서 멈추므로 끝을 확인하는 호출은 없다.
//   InnoDB는 인덱스의 맨 끝에서 시작하는 읽기 한 번을 Handler_read_last와 Handler_read_key 양쪽에 올리므로(index_last가 index_read를 부른다) first와 last는 더하지 않는다.
//   Handler 값은 쿼리마다 새로 연 커넥션에서 실행 앞뒤의 차이로 잰다. 같은 문장의 rows_examined(performance_schema.events_statements_history)와도 같은지 본다.
// 버린 행 = 읽은 행 - 돌려받은 행. 돌려준 행과 글의 id는 결과 집합에서 그대로 얻는다.
// 새 글이 끼어들 때 = 다른 커넥션이 글 하나를 넣은 뒤 읽은 다음 페이지의 첫 글이 앞 페이지의 마지막 글과 같으면 중복, 바로 다음 글이면 영향 없음.
const fs = require('fs'), path = require('path');
const { load, combos } = require('../model_rows.js');
const lesson = load('paging');
const all = fs.readFileSync(path.join(__dirname, 'paging_probe.out.txt'), 'utf8').split(/\r?\n/).filter(Boolean);
console.log(all[0]);
const num = x => String(Math.round(x)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const kv = v => Object.fromEntries(v.split('|').map(x => [x.slice(0, x.indexOf('=')), x.slice(x.indexOf('=') + 1)]));
const total = r => ['key', 'next', 'prev', 'rnd', 'rnd_next'].reduce((a, k) => a + +r[k], 0);
function parse(v) {
  const parts = v.split(' ## ')[0].split(' || '), [e, r] = parts[0].split(' :: '), o = { e: kv(e), r: kv(r) };
  parts.slice(1).forEach(p => { if (p.startsWith('newId=')) o.newId = +p.slice(6); else if (p.startsWith('next: ')) o.next = kv(p.slice(6)); else if (p.startsWith('afterDelete: ')) o.del = kv(p.slice(13)); });
  return o;
}
const real = {}; all.filter(l => !l.startsWith('#') && l.includes(' => ')).forEach(l => { const i = l.indexOf(' => '); real[l.slice(0, i)] = parse(l.slice(i + 4)); });
const seen = new Set(); let ok = 0, n = 0;
for (const c of combos(lesson)) {
  const key = [c.how, c.page, c.size, c.ins].join('|');
  if (seen.has(key)) continue; seen.add(key); n++;
  const r = real[key], sim = lesson.simulate(Object.assign({}, c)), bad = [], s = +c.size, p = +c.page;
  if (!r) { console.log('Probe 출력에 없는 조합: ' + key); continue; }
  const read = total(r.r), out = +r.r.out;
  let effect = '해당 없음';
  if (c.ins) effect = !r.next ? '다음 페이지를 읽지 않음' : +r.next.firstId === +r.r.lastId ? '중복 노출 1건' : +r.next.firstId === +r.r.lastId - 1 ? '영향 없음' : '다음 페이지의 첫 글 ' + r.next.firstId;
  const want = [num(read) + '행', num(read - out) + '행', out + '행', effect];
  if (JSON.stringify(sim.row) !== JSON.stringify(want)) bad.push('결과 표  모형 ' + sim.row.join(' | ') + '  실제 ' + want.join(' | '));
  // 이 페이지에 나온 글의 id 범위
  if (sim.firstId !== +r.r.firstId || sim.firstId - s + 1 !== +r.r.lastId) bad.push('글의 id  모형 ' + sim.firstId + '~' + (sim.firstId - s + 1) + '  실제 ' + r.r.firstId + '~' + r.r.lastId);
  // 단계가 말하는 동작: OFFSET은 id 인덱스를 최신 글부터 따라가며 읽고(type=index, 기본 키), 키셋은 조건에 맞는 위치를 인덱스에서 찾아 거기서부터 읽는다(type=range, 기본 키)
  const wantType = c.how === 'keyset' && p > 1 ? 'range' : 'index';
  if (r.e.type !== wantType || r.e.key !== 'PRIMARY' || !/Backward index scan/.test(r.e.Extra)) bad.push('실행 계획  ' + JSON.stringify(r.e));
  if (wantType === 'index' && !(+r.r.last === 1 && +r.r.key === 1 && +r.r.prev === (p - 1) * s + s - 1)) bad.push('맨 끝에서 시작해 거꾸로 따라가는 읽기가 아님: ' + JSON.stringify(r.r));
  if (c.how === 'keyset' && p > 1 && !(+r.r.key === 1 && +r.r.prev === s - 1 && +r.r.last === 0)) bad.push('키셋의 읽기가 "위치를 한 번 찾고 이어서 읽기"가 아님: ' + JSON.stringify(r.r));
  // 같은 쿼리의 rows_examined(performance_schema)도 읽은 행 수와 같아야 한다
  if (+r.r.examined !== read || +r.r.sent !== out) bad.push('rows_examined ' + r.r.examined + ', rows_sent ' + r.r.sent + '가 읽은 행 ' + read + ', 돌려준 행 ' + out + '과 다름');
  if (c.ins && r.newId !== 1000001) bad.push('새 글의 id  실제 ' + r.newId);
  if (c.ins && r.next && +r.next.out !== s) bad.push('다음 페이지의 행 수  실제 ' + r.next.out);
  // 단계 문장 "글이 삭제되면 한 건을 건너뛰게 됩니다": 가장 최신 글을 지운 뒤의 다음 페이지는 앞 페이지의 마지막 글 바로 다음 글(id가 1 작은 글)을 건너뛰고 그다음 글부터 나온다
  if (c.ins && c.how === 'offset' && !(r.del && +r.del.firstId === +r.r.lastId - 2)) bad.push('삭제 뒤 다음 페이지의 첫 글  실제 ' + (r.del ? r.del.firstId : '없음') + '  (앞 페이지의 마지막 글 ' + r.r.lastId + ')');
  if (bad.length) console.log('다름: ' + key + '\n   ' + bad.join('\n   ')); else ok++;
}
console.log('일치 ' + ok + ' / ' + n + (Object.keys(real).length === n ? '' : '  (Probe 출력의 조합 수 ' + Object.keys(real).length + '개와 다름)'));
console.log(all[all.length - 1]);
