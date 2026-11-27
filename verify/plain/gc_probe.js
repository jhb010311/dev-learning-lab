// "GC와 메모리 누수" 실습의 모든 조합(틱당 2~10개 x 비율 0~50% x 힙 3 x 누수 2 = 324가지)을 실제 JVM에서 돌려 GC 로그를 읽는다.
// 실행: node verify/plain/gc_probe.js        (먼저 javac -d verify/out/gc verify/plain/GcProbe.java)
// 출력: verify/plain/GcProbe.out.txt
//   <틱당 개수>|<비율>|<힙>|<누수> => <끝까지 한 Pause Young 수>|<Pause Full 수>|<끝날 때 Old 칸 수>|<결과>|<GC 순서>|<Pause Young 시간 합 ms>|<Pause Full 시간 합 ms>
//   GC 순서의 한 항목: Y@틱:Eden 앞>뒤,Survivor 앞>뒤,Old 앞>뒤 (끝까지 한 Minor GC) / F@... (Full GC)
//                      B@틱 (Old에 자리가 모자랄 것으로 보고 Minor GC를 하지 않고 넘긴 것) / P@틱 (Minor GC를 하다가 승격에 실패한 것)
// JVM 옵션(모든 조합 공통): Serial GC, 힙 크기 고정, Eden:Survivor = 5:1, 두 번째 Minor GC에서 승격(MaxTenuringThreshold=1),
//   TLAB 끔(객체를 Eden에 바로 만든다), MarkSweepDeadRatio=0(Full GC가 죽은 객체의 자리를 남김없이 메운다).
// 한 칸 = 4MB. 영역마다 반 칸쯤의 여유를 더 준다(JVM이 시작하며 만든 객체와 작은 객체가 들어갈 자리).
const cp = require('child_process'), fs = require('fs'), path = require('path');
const J = 'E:/dev/jdk-21.0.12.1+1/bin/java.exe', OUT = path.join(__dirname, '..', 'out', 'gc'), CELLK = 4096;
const SIZES = { small: [12, 2, 24], mid: [22, 4, 44], large: [32, 6, 64] };
function flags(heap) {
  const [EC, SC, OC] = SIZES[heap], surv = SC * CELLK + 2048, young = EC * CELLK + 2048 + 2 * surv + 256, old = OC * CELLK + 1792, tot = young + old;
  return ['-XX:+UseSerialGC', '-XX:-UseTLAB', '-Xms' + tot + 'k', '-Xmx' + tot + 'k', '-Xmn' + young + 'k', '-XX:SurvivorRatio=5', '-XX:MaxTenuringThreshold=1', '-XX:MarkSweepDeadRatio=0'];
}
function run(c, ticks) {
  const args = flags(c.heap).concat(['-Dfile.encoding=UTF-8', '-Dstdout.encoding=UTF-8', '-Xlog:gc=trace,gc+heap=info,gc+heap+exit=info:stdout:tags', '-cp', OUT, 'GcProbe', 'run', String(c.rate), String(c.live), String(c.leak), String(ticks)]);
  let out = null;
  for (let i = 0; out === null; i++) { try { out = cp.execFileSync(J, args, { encoding: 'utf8', maxBuffer: 1 << 28 }); } catch (e) { if (i >= 3) throw e; } }   // JVM이 뜨지 못했을 때(컴퓨터의 자원 부족)만 다시 띄운다
  const ev = []; let tick = 0, cur = null, end = null, on = false, version = '', oldEnd = null, sizes = {};
  const cells = k => Math.round(k / CELLK);
  for (const ln of out.split(/\r?\n/)) {
    let m;
    if ((m = /^START (.*)/.exec(ln))) { version = m[1]; continue; }
    if (ln.startsWith('RUN')) { on = true; tick = 0; continue; }          // 여기부터가 측정 구간(준비 단계의 System.gc()는 세지 않는다)
    if ((m = /^T(\d+)/.exec(ln))) { tick = +m[1]; continue; }
    if ((m = /^END (.*)/.exec(ln))) { end = m[1]; continue; }
    if ((m = /tenured generation +total (\d+)K, used (\d+)K/.exec(ln))) { oldEnd = cells(+m[2]); sizes.old = +m[1]; continue; }
    if ((m = /eden space (\d+)K/.exec(ln))) sizes.eden = +m[1];
    if ((m = /from space (\d+)K/.exec(ln))) sizes.surv = +m[1];
    if (!on || !(m = /GC\((\d+)\) (.*)/.exec(ln))) continue;
    const id = +m[1], s = m[2];
    if (!cur || cur.id !== id) { cur = { id, tick }; ev.push(cur); }
    if (/Collection attempt not safe/.test(s)) cur.bail = true;
    if ((m = /DefNew: \d+K\(\d+K\)->\d+K\(\d+K\) Eden: (\d+)K\(\d+K\)->(\d+)K\(\d+K\) From: (\d+)K\(\d+K\)->(\d+)K/.exec(s))) { cur.E = [cells(+m[1]), cells(+m[2])]; cur.F = [cells(+m[3]), cells(+m[4])]; }
    if ((m = /Tenured: (\d+)K\(\d+K\)->(\d+)K/.exec(s))) cur.O = [cells(+m[1]), cells(+m[2])];
    if ((m = /Pause (Young|Full) \((.*)\) \d+M->\d+M\(\d+M\) ([\d.]+)ms/.exec(s))) { cur.kind = m[1]; cur.cause = m[2]; cur.ms = +m[3]; }
  }
  let minor = 0, full = 0, yms = 0, fms = 0;
  const seq = ev.map(e => {
    if (e.cause !== 'Allocation Failure') return '?' + e.cause;
    if (e.kind === 'Full') { full++; fms += e.ms; return 'F@' + e.tick + ':' + e.E.join('>') + ',' + e.F.join('>') + ',' + e.O.join('>'); }
    yms += e.ms;
    if (e.bail) return 'B@' + e.tick;
    if (!e.E) return 'P@' + e.tick;           // 시작은 했지만 힙의 변화가 기록되지 않은 Pause Young = 승격 실패로 끝내지 못한 것
    minor++; return 'Y@' + e.tick + ':' + e.E.join('>') + ',' + e.F.join('>') + ',' + e.O.join('>');
  });
  return { version, sizes, minor, full, oldEnd, end, seq, yms, fms, tick };
}
const lines = []; let head = null, ySum = 0, yN = 0, fSum = 0, fN = 0;
for (const heap of ['small', 'mid', 'large']) for (const leak of [false, true]) for (let live = 0; live <= 50; live += 10) for (let rate = 2; rate <= 10; rate++) {
  const c = { rate, live, heap, leak }, r = run(c, 40);
  if (!head) head = '# JDK ' + r.version + ', Serial GC, 옵션(보통 힙): ' + flags('mid').join(' ');
  if (rate === 2 && live === 0 && !leak) lines.push('extra|' + heap + ' 힙의 실제 크기 => Eden ' + r.sizes.eden + 'K, Survivor ' + r.sizes.surv + 'K, Old ' + r.sizes.old + 'K');
  lines.push([rate, live, heap, leak].join('|') + ' => ' + [r.minor, r.full, r.oldEnd, r.end.replace(/:.*/, ''), r.seq.join(';'), r.yms.toFixed(1), r.fms.toFixed(1)].join('|'));
  ySum += r.yms; fSum += r.fms; yN += r.seq.filter(x => x[0] === 'Y').length; fN += r.full;
  // 누수가 있는데 40틱 안에 죽지 않은 조합은 400틱까지 돌려 결국 어떻게 끝나는지 본다
  if (leak && r.end === '정상') { const l = run(c, 400); lines.push('long|' + [rate, live, heap].join('|') + ' => ' + l.end.replace(/:.*/, '') + '|' + l.tick + '틱'); }
  process.stderr.write('.');
}
lines.push('extra|이 프로그램(4MB 객체)의 멈춤 시간 => Pause Young ' + yN + '번 평균 ' + (ySum / yN).toFixed(1) + 'ms, Pause Full ' + fN + '번 평균 ' + (fSum / fN).toFixed(1) + 'ms');
// 보조 실행: 작은 객체가 많을 때의 멈춤 시간 (Serial GC, 64MB 힙, 나머지는 기본값)
{
  const out = cp.execFileSync(J, ['-XX:+UseSerialGC', '-Xmx64m', '-Dstdout.encoding=UTF-8', '-Xlog:gc', '-cp', OUT, 'GcProbe', 'pause'], { encoding: 'utf8', maxBuffer: 1 << 28 });
  const y = [], f = []; out.split(/\r?\n/).forEach(ln => { const m = /Pause (Young|Full) .* ([\d.]+)ms/.exec(ln); if (m) (m[1] === 'Young' ? y : f).push(+m[2]); });
  const av = a => (a.reduce((p, q) => p + q, 0) / a.length).toFixed(1);
  lines.push('extra|작은 객체(10KB)를 많이 만드는 프로그램의 멈춤 시간 => Pause Young ' + y.length + '번 평균 ' + av(y) + 'ms, Pause Full ' + f.length + '번 평균 ' + av(f) + 'ms');
}
// 옵션을 주지 않으면 이 컴퓨터에서 JVM이 고르는 수집기
{
  const out = cp.execFileSync(J, ['-Xlog:gc', '-version'], { encoding: 'utf8' }), m = /Using (\w+)/.exec(out);
  lines.push('extra|옵션 없이 실행하면 고르는 수집기 => ' + (m ? m[1] : '?'));
}
fs.writeFileSync(path.join(__dirname, 'GcProbe.out.txt'), [head].concat(lines).join('\n') + '\n');
console.log('\n' + head + '\n' + lines.filter(l => l.startsWith('extra')).join('\n') + '\n조합 ' + lines.filter(l => /^\d/.test(l)).length + '개, 긴 실행 ' + lines.filter(l => l.startsWith('long')).length + '개');
