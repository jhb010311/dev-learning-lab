// "NoSQL과 문서 모델" 실습의 모형 결과를 실제 실행 결과와 조합마다 대조한다.
//  - nosql_probe.out.txt (NoSqlProbe.java): MySQL 8.4에서 스무 조합. 관계형은 테이블 셋, 문서 모델은 화면의 코드 그대로 JSON 컬럼.
//  - nosql_probe_mongo.out.txt (nosql_probe_mongo.js): 전용 문서 DB인 MongoDB 8.0에서 문서 모델의 열 조합.
// 두 출력의 줄 모양이 같으므로(오류 코드|값 1|값 2|값 3) 같은 방법으로 결과 표의 세 열을 만들어 모형의 row와 견준다.
const fs = require('fs'), path = require('path');
const { load, combos } = require('../model_rows.js');
const lesson = load('nosql');
function read(file) {
  const all = fs.readFileSync(path.join(__dirname, file), 'utf8').split(/\r?\n/).filter(Boolean), real = {}, extra = {};
  for (const ln of all.filter(l => l.includes(' => '))) { const [k, v] = ln.split(' => '); if (k.startsWith('extra ')) extra[k.slice(6)] = v; else real[k] = v.split('|'); }
  return { head: all[0], real, extra };
}
function rowOf(c, r) {
  const [err, a, b, d] = r, n = +c.n, rel = c.model === 'rel';
  const react = err === '0' ? '성공' : err === '1054' ? '오류 1054 (없는 컬럼)' : '오류 ' + err;
  if (c.op === 'read') return [react, rel ? '테이블 ' + a + '개를 조인, 결과 ' + b + '행' : (a === '1' && b === '1' ? '문서 1개, 조인 없음' : '테이블 ' + a + '개, 결과 ' + b + '행'), '주문 1건과 그 항목 ' + d + '개를 얻음'];
  if (c.op === 'rename') return [react, rel ? a + '행 수정 (product 테이블)' : '문서 ' + a + '개 수정', '새 이름으로 보이는 주문: ' + n + '건 중 ' + b + '건' + (d === '0' ? '' : ' (옛 이름 ' + d + '건)')];
  const added = +a - n, scope = err !== '0' && added === 0 ? '저장 안 됨' : err === '0' && added === 1 ? '문서 1개 추가' : '주문 수 ' + n + ' -> ' + a;
  return [react, scope, c.op === 'newfield' ? 'gift가 있는 주문: ' + a + '건 중 ' + b + '건' : '수량 합계 ' + b + ' (실제 주문량 ' + d + ')'];
}
function compare(src, only) {
  const seen = new Set(); let ok = 0, total = 0; const bad = [];
  for (const c of combos(lesson)) {
    const k = c.model + '|' + c.op + '|' + c.n; if (seen.has(k)) continue; seen.add(k);
    if (only && c.model !== only) continue;
    total++;
    const r = src.real[k]; if (!r) { bad.push(k + '  실제 실행 결과가 없음'); continue; }
    const row = rowOf(c, r), model = lesson.simulate(Object.assign({}, c)).row;
    if (JSON.stringify(model) === JSON.stringify(row)) ok++; else bad.push(k + '\n   모형 ' + model.join(' / ') + '\n   실제 ' + row.join(' / '));
  }
  return { ok, total, bad };
}
const my = read('nosql_probe.out.txt'), mg = read('nosql_probe_mongo.out.txt');
console.log(my.head); console.log(mg.head);
const A = compare(my), B = compare(mg, 'doc');
console.log('일치 ' + A.ok + ' / ' + A.total + '  (MySQL: 관계형 10, JSON 컬럼으로 만든 문서 10)');
console.log('일치 ' + B.ok + ' / ' + B.total + '  (MongoDB: 문서 모델의 열 조합)');
A.bad.concat(B.bad).forEach(b => console.log('다름: ' + b));
// 화면의 설명에 쓴 그 밖의 사실
const real = my.real, extra = my.extra;
const nf = Object.keys(real).filter(k => k.startsWith('rel|newfield')).map(k => real[k].slice(4).join('|')), dn = Object.keys(real).filter(k => k.startsWith('doc|newfield')).map(k => real[k].slice(4).join('|'));
const mn = Object.keys(mg.real).filter(k => k.startsWith('doc|newfield')).map(k => mg.real[k].slice(4).join('|'));
const facts = [
  ['MySQL: 조인 없이 읽으면 테이블마다 한 번씩 쿼리 3번 (1행, 2행, 2행)', /쿼리 3번: orders 1행, order_item 2행, product 2행/.test(extra.separate || '')],
  ['MySQL: ALTER TABLE로 컬럼을 추가한 뒤에는 같은 INSERT가 들어가고 기존 행에도 gift 칸이 생김', nf.length === 3 && nf.every(x => /ALTER TABLE 뒤 같은 INSERT=0,gift 칸이 있는 주문=\d+,gift가 참인 주문=1/.test(x))],
  ['MySQL: gift가 없는 문서에서 gift를 읽으면 NULL', dn.length === 3 && dn.every(x => /읽은 값=NULL/.test(x))],
  ['MySQL: 문서 하나만 고치면 같은 상품의 이름이 두 가지로 남음', /이름 종류=기계식 키보드,키보드/.test(extra.partial || '')],
  ['MySQL: JSON_SCHEMA_VALID 제약을 걸면 필드 이름을 틀린 문서가 오류 3819로 거절되고 올바른 문서는 들어감', /^3819 \| 올바른 문서는 0/.test(extra.schemacheck || '')],
  ['MongoDB: 주문 하나를 _id로 읽을 때 실행 계획에 조인 단계가 없고 문서 1개만 읽음', /실행 계획 단계=[A-Z_>]*IXSCAN[A-Z_>]*,nReturned=1,totalDocsExamined=1,/.test((mg.real['doc|read|3'] || []).slice(4).join('|')) && !/LOOKUP/.test((mg.real['doc|read|3'] || []).join('|'))],
  ['MongoDB: gift가 없는 문서에는 그 필드가 아예 없음(mongosh에서 읽으면 undefined)', mn.length === 3 && mn.every(x => /읽은 값=undefined,그 문서에 gift 필드가 있는가=false/.test(x))],
  ['MongoDB: 문서 하나만 고치면 같은 상품의 이름이 두 가지로 남음', /이름 종류=기계식 키보드,키보드/.test(mg.extra.partial || '')],
  ['MongoDB: $jsonSchema 검사 규칙을 걸면 필드 이름을 틀린 문서가 오류 121로 거절되고 올바른 문서는 들어감', /^121:.* \| 올바른 문서는 0/.test(mg.extra.schemacheck || '')],
  ['MongoDB: 이름을 복사하지 않고 product_id만 둔 문서는 $lookup으로 다른 컬렉션을 붙여 읽을 수 있음', /문서 1개, 붙은 상품 마우스,키보드/.test(mg.extra.lookup || '')],
];
facts.forEach(f => console.log((f[1] ? '확인: ' : '다름: ') + f[0]));
if (A.bad.length || B.bad.length || A.ok !== A.total || B.ok !== B.total || facts.some(f => !f[1])) process.exitCode = 1;
