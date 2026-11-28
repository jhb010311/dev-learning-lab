// "DNS" 실습의 모형 결과를 실제 DNS 소프트웨어(권한 있는 네임 서버 BIND 9, 재귀 리졸버 Unbound, PC의 캐시 dnsmasq, 묻는 쪽 Node.js dns.Resolver)로
// 실행한 결과(dns_probe.out.txt)와 대조한다. 실행 환경은 dns_probe.js 머리말 참고.
// 시간은 화면의 10분의 1로 줄여 실행했다(레코드 TTL 30초, 12초 전, 40초 전). 앞선 질문과 마지막 질문의 실제 간격(gap)이 12초(40초)에서 0.5초 안이어야 하고,
// 캐시에서 나온 답의 남은 TTL은 30초에서 그 간격을 뺀 값(±1초), 곧 화면의 남은 TTL 180초의 10분의 1이어야 한다.
// 사용: node verify/net/cmp_dns.js
const fs = require('fs'), path = require('path');
const { load, combos } = require('../model_rows.js');
const lesson = load('dns');
const text = fs.readFileSync(path.join(__dirname, 'dns_probe.out.txt'), 'utf8');
const real = {}, deflt = [];
text.split(/\r?\n/).forEach(l => {
  const i = l.indexOf(' => '); if (i < 0) return;
  if (l.startsWith('# 기본 설정')) deflt.push(l.slice(0, i).replace('# ', '') + ': ' + JSON.parse(l.slice(i + 4)).upstreamAsked.join(' → '));
  else if (!l.startsWith('#')) real[l.slice(0, i)] = JSON.parse(l.slice(i + 4));
});
const NAMES = { root: '루트', tld: '.example', shop: 'shop.example', cdn: 'cdn.example' }, SCALE = 10, TTL = 300, AGO = 120;
let ok = 0, n = 0;
for (const c of combos(lesson)) {
  n++;
  const key = [c.q, c.cache, c.changed].join('|'), r = real[key];
  if (!r) { console.log('실행 결과에 없는 조합: ' + key); continue; }
  const sim = lesson.simulate(Object.assign({}, c)), K = lesson.CASES[c.q];
  // 실행에서 일어난 일만으로 표의 값을 만든다: 받은 답, 질문이 어디까지 갔는지(리졸버의 tcpdump), 바꾼 값과 같은지
  const source = r.pcQueries === 0 ? 'PC의 캐시' : r.upstream.length === 0 ? '리졸버의 캐시' : r.lastAA ? '권한 있는 네임 서버' : '권한 없는 답';
  const val = c.q === 'cname' ? r.answer.split(' → ')[1] : r.answer;
  const reflected = !c.changed ? '바꾸지 않음' : val === r.newValue ? '반영됨 (새 값)' : val === r.oldValue ? '아직 예전 값' : '알 수 없는 값';
  const want = [r.answer, source, r.pcQueries + '번', r.upstream.length + '번' + (r.upstream.length ? ' (' + r.upstream.map(x => NAMES[x]).join(' → ') + ')' : ''), reflected];
  // 리졸버가 보낸 질문은 화면처럼 처음 질문 그대로이거나(루트, .example, shop.example 서버에) CNAME의 진짜 이름이어야 한다
  const qn = K.name + '.', asked = r.upstreamAsked.every(u => u.endsWith(' ' + K.type + '? ' + qn) || (c.q === 'cname' && u.endsWith(' A? ' + K.alias + '.')));
  // 캐시에서 나온 답은 남은 TTL(화면 180초 → 실행 18초), 방금 권한 있는 네임 서버에서 받은 답은 처음 TTL(화면 300초 → 실행 30초)
  const fromCache = c.cache === 'os' || c.cache === 'resolver', wantTtl = (fromCache ? TTL - AGO : TTL) / SCALE;
  const gapOk = c.cache === 'none' || (r.gap >= (c.cache === 'expired' ? 400 : AGO) / SCALE && r.gap < (c.cache === 'expired' ? 400 : AGO) / SCALE + 0.5);
  const ttlOk = gapOk && (r.ttlAnswer === null || Math.abs(r.ttlAnswer - (fromCache ? TTL / SCALE - r.gap : wantTtl)) <= 1);
  if (JSON.stringify(sim.row) === JSON.stringify(want) && asked && ttlOk) ok++;
  else console.log('다름: ' + key + '\n  모형 ' + sim.row.join(' / ') + '\n  실행 ' + want.join(' / ') + ' · TTL ' + r.ttlAnswer + '(기대 ' + wantTtl + ') · 간격 ' + r.gap + '초 · 질문 ' + r.upstreamAsked.join(', '));
}
console.log('# ' + (text.match(/^# DNS: (.*)$/m) || [])[1]);
if (deflt.length) console.log('# Unbound 기본값(qname-minimisation: yes)에서 리졸버가 보낸 질문 (대조하지 않음): ' + deflt.join(' / '));
console.log('일치 ' + ok + ' / ' + n);
