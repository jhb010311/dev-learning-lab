// "NoSQL과 문서 모델" 실습에서 문서 모델 쪽의 열 가지 조합(하는 일 넷 x 주문 수)을 전용 문서 DB인 실제 MongoDB에서 실행한다.
// Docker Hub 공식 이미지 mongo:8.0으로 컨테이너(labv-nosql-mongo)를 띄우고, 그 안의 mongosh로 아래 MONGO 스크립트를 실행한 뒤 컨테이너를 지운다.
// 포트는 열지 않는다(컨테이너 안의 mongosh가 같은 컨테이너의 mongod에 붙는다).
// 실행하는 명령은 실습 화면의 코드에서 가져온다: code()가 문서 모델일 때 아래쪽에 주석으로 붙이는 MongoDB 명령("-- db.order_doc.…")의 주석 표시만 떼어 그대로 실행한다.
// 사용: node verify/mysql/nosql_probe_mongo.js      결과는 verify/mysql/nosql_probe_mongo.out.txt에 쓴다.
// 출력 한 줄: doc|하는 일|주문 수 => 오류 코드(없으면 0)|값 1|값 2|값 3|부가 정보   (값의 뜻은 NoSqlProbe.java와 같다)
const fs = require('fs'), path = require('path'), cp = require('child_process');
const { load } = require('../model_rows.js');
const lesson = load('nosql'), NAME = 'labv-nosql-mongo';
const sh = (args, opt) => cp.execFileSync('docker', args, Object.assign({ encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }, opt || {}));
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// 화면의 코드에서 MongoDB 명령을 꺼낸다. "-- db."로 시작하는 줄이 명령의 첫 줄이고, 그 뒤의 "--   …" 줄은 이어지는 줄이다.
const SCREEN = {};
for (const [op, ns] of [['read', [3]], ['rename', [2, 3, 5]], ['newfield', [2, 3, 5]], ['typo', [2, 3, 5]]]) for (const n of ns) {
  const lines = lesson.code({ model: 'doc', op, n }).split('\n'), at = lines.findIndex(l => /MongoDB/.test(l) && /mongosh/.test(l));
  if (at < 0) throw new Error('화면의 코드에 MongoDB 명령이 없음: ' + op);
  const stmts = [];
  for (const l of lines.slice(at + 1)) { if (!l.startsWith('-- ')) throw new Error('주석이 아닌 줄: ' + l); const t = l.slice(3); if (t.startsWith('db.')) stmts.push(t); else stmts[stmts.length - 1] += '\n' + t; }
  SCREEN[op + '|' + n] = stmts;
}

// mongosh가 실행하는 스크립트. 컬렉션 order_doc에 문서 하나가 주문 하나다.
const MONGO = 'const SCREEN = ' + JSON.stringify(SCREEN) + ';\n' + String.raw`
const WHO = ['kim', 'lee', 'park', 'choi', 'jung'];
db = db.getSiblingDB('lab_nosql');
const col = db.order_doc;
function setup(n) {
  col.drop();
  for (let i = 1; i <= n; i++) col.insertOne({ _id: i, member: WHO[i - 1], items: [{ product_id: 1, name: '키보드', qty: 1 }, { product_id: 2, name: '마우스', qty: 2 }] });
}
function attempt(f) { try { f(); return '0'; } catch (e) { return String(e.code) + ':' + (e.codeName || e.message); } }
function stages(p) { const out = []; (function walk(x) { if (!x || typeof x !== 'object') return; if (x.stage) out.push(x.stage); for (const k in x) walk(x[k]); })(p); return out.join('>'); }
function run(op, n) {
  setup(n);
  const S = SCREEN[op + '|' + n]; let err = '0', a = '-', b = '-', d = '-', extra = '';
  if (op === 'read') {
    // 값 1 = 읽는 데 쓴 컬렉션 수(조인 단계 $lookup이 없으면 1), 값 2 = 돌려받은 문서 수, 값 3 = 그 문서의 items 배열 길이
    const docs = eval(S[0]).toArray(), ex = eval(S[0]).explain('executionStats'), st = stages(ex.queryPlanner.winningPlan);
    a = /LOOKUP/.test(st) ? '2' : '1'; b = String(docs.length); d = String(docs[0].items.length);
    extra = '실행 계획 단계=' + st + ',nReturned=' + ex.executionStats.nReturned + ',totalDocsExamined=' + ex.executionStats.totalDocsExamined + ',member=' + docs[0].member + ',첫 항목 이름=' + docs[0].items[0].name;
  } else if (op === 'rename') {
    // 값 1 = 고친 문서 수(modifiedCount), 값 2 = 새 이름으로 보이는 주문 수, 값 3 = 옛 이름으로 보이는 주문 수
    const r = eval(S[0]);
    a = String(r.modifiedCount); b = String(col.countDocuments({ 'items.name': '기계식 키보드' })); d = String(col.countDocuments({ 'items.name': '키보드' }));
    extra = 'matchedCount=' + r.matchedCount;
  } else if (op === 'newfield') {
    // 값 1 = 실행 뒤 문서 수, 값 2 = gift가 있는 문서 수
    err = attempt(() => eval(S[0])).split(':')[0];
    a = String(col.countDocuments({})); b = String(col.countDocuments({ gift: { $exists: true } }));
    const one = col.findOne({ _id: 1 });
    extra = 'gift가 없는 문서에서 읽은 값=' + String(one.gift) + ',그 문서에 gift 필드가 있는가=' + Object.prototype.hasOwnProperty.call(one, 'gift');
  } else {
    // 값 1 = 실행 뒤 문서 수, 값 2 = 수량 합계, 값 3 = 실제로 주문된 수량(넣으려던 3개를 포함)
    err = attempt(() => eval(S[0])).split(':')[0];
    a = String(col.countDocuments({})); b = String(eval(S[1]).toArray()[0].total); d = String(3 * n + (err === '0' ? 3 : 0));
  }
  print('doc|' + op + '|' + n + ' => ' + err + '|' + a + '|' + b + '|' + d + '|' + extra);
}
print('# mongodb ' + db.version() + ' (mongo:8.0 이미지, mongosh ' + version() + ') | 컬렉션 order_doc, 문서 하나가 주문 하나 | 실행한 명령은 화면의 코드에서 가져옴');
run('read', 3);
for (const op of ['rename', 'newfield', 'typo']) for (const n of [2, 3, 5]) run(op, n);
print('# 실행한 명령의 예(주문 3건): ' + ['read', 'rename', 'newfield', 'typo'].map(op => SCREEN[op + '|3'].join(' ; ').replace(/\s+/g, ' ')).join(' || '));
// 화면의 설명에 쓴 그 밖의 사실
setup(3);
col.updateOne({ _id: 1, 'items.name': '키보드' }, { $set: { 'items.$.name': '기계식 키보드' } });
print('extra partial => 문서 1개만 고친 뒤 상품 1의 이름 종류=' + col.aggregate([{ $unwind: '$items' }, { $match: { 'items.product_id': 1 } }, { $group: { _id: '$items.name' } }, { $sort: { _id: 1 } }]).toArray().map(x => x._id).join(','));
// 컬렉션에 모양을 검사하는 규칙($jsonSchema)을 걸면 필드 이름을 틀린 문서가 거절된다
setup(3);
db.runCommand({ collMod: 'order_doc', validator: { $jsonSchema: { bsonType: 'object', required: ['member', 'items'], properties: { items: { bsonType: 'array', items: { bsonType: 'object', required: ['product_id', 'name', 'qty'] } } } } } });
const badDoc = attempt(() => col.insertOne({ _id: 4, member: 'han', items: [{ product_id: 1, name: '키보드', quantity: 3 }] }));
const goodDoc = attempt(() => col.insertOne({ _id: 5, member: 'han', items: [{ product_id: 1, name: '키보드', qty: 3 }] }));
print('extra schemacheck => ' + badDoc + ' | 올바른 문서는 ' + goodDoc);
// 조인이 필요해지는 경우: 상품 이름을 문서에 복사하지 않고 product_id만 두면 읽을 때 $lookup(다른 컬렉션을 붙이는 단계)이 필요하다
col.drop(); db.product.drop();
db.product.insertMany([{ _id: 1, name: '키보드' }, { _id: 2, name: '마우스' }]);
col.insertOne({ _id: 1, member: 'kim', items: [{ product_id: 1, qty: 1 }, { product_id: 2, qty: 2 }] });
const lk = col.aggregate([{ $match: { _id: 1 } }, { $lookup: { from: 'product', localField: 'items.product_id', foreignField: '_id', as: 'products' } }]).toArray();
print('extra lookup => 이름을 복사하지 않은 문서를 $lookup으로 읽음: 문서 ' + lk.length + '개, 붙은 상품 ' + lk[0].products.map(p => p.name).sort().join(','));
col.drop(); db.product.drop();
`;

const scriptFile = path.join(__dirname, '..', 'out', 'nosql', 'mongo_probe_script.js');
fs.mkdirSync(path.dirname(scriptFile), { recursive: true }); fs.writeFileSync(scriptFile, MONGO);
try { sh(['rm', '-f', '-v', NAME]); } catch (e) { }
sh(['run', '-d', '--name', NAME, 'mongo:8.0']);
let out;
try {
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { sleep(1000); try { up = /1/.test(sh(['exec', NAME, 'mongosh', '--quiet', '--eval', 'db.runCommand({ ping: 1 }).ok'])); } catch (e) { } }
  if (!up) throw new Error('MongoDB가 뜨지 않음');
  sh(['cp', scriptFile, NAME + ':/tmp/probe.js']);
  out = sh(['exec', NAME, 'mongosh', '--quiet', '--file', '/tmp/probe.js']).split(/\r?\n/).filter(Boolean);
} finally { try { sh(['rm', '-f', '-v', NAME]); } catch (e) { } }
fs.writeFileSync(path.join(__dirname, 'nosql_probe_mongo.out.txt'), out.join('\n') + '\n');
console.log(out.join('\n'));
