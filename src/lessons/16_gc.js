Lab.register({
  id: 'gc', nav: 'GC와 메모리 누수', cat: 'JVM', mode: 'step',
  title: '버려진 객체는 누가 언제 치우나',
  why: 'C처럼 메모리를 직접 다루는 언어에서는 쓰고 난 메모리를 개발자가 직접 풀어 줘야 하고, 풀기를 잊거나 이미 푼 메모리를 다시 쓰는 실수가 프로그램을 망가뜨린다. 자바의 GC는 어디에서도 닿지 않는 객체를 JVM이 찾아 치우게 해서, 메모리를 돌려주는 코드를 개발자가 쓰지 않아도 되게 했다.',
  use: '자바 프로그램은 따로 켜지 않아도 JVM이 필요할 때마다 GC를 돌린다. 개발자가 GC를 들여다보는 때는 응답이 가끔 멈칫하는 원인을 찾을 때, 힙 크기와 G1 같은 GC 종류를 정할 때, OutOfMemoryError가 나서 GC 로그와 힙 덤프로 계속 남는 객체를 찾을 때다.',
  intro: '더 이상 쓰이지 않는 객체의 메모리를 JVM이 알아서 되찾는 일이 GC(가비지 컬렉션)입니다. 새 객체는 Eden에 만들어지고, Eden이 차면 Minor GC가 살아 있는 객체만 골라 옮깁니다. 여러 번 살아남은 객체는 Old로 올라가고, Old에 더 올릴 자리가 모자라면 힙 전체를 정리하는 Full GC가 돕니다. 쓰지 않는데도 어딘가에서 계속 참조하고 있어 GC가 치우지 못하는 객체가 쌓이는 것이 메모리 누수이며, 누수가 있을 때 힙이 어떻게 되는지도 봅니다.',
  terms: ['가비지 컬렉션(GC)', '도달 가능성과 GC 루트', 'Young 세대와 Old 세대', 'Minor GC와 Full GC', 'Stop-the-world(STW)', '메모리 누수', 'StackOverflowError와 OutOfMemoryError'], ranks: ['gc', 'jvm'],
  controls: [
    { id: 'rate', label: '한 틱에 만드는 객체 수', type: 'range', min: 2, max: 10, value: 5, fmt: function (v) { return v + '개'; } },
    { id: 'live', label: '한동안 계속 쓰이는 객체의 비율', type: 'range', min: 0, max: 50, step: 10, value: 10, fmt: function (v) { return v + '%'; }, hint: '나머지는 만든 직후 버려집니다(요청 처리 중에만 쓰는 객체).' },
    { id: 'heap', label: '힙 크기', type: 'select', value: 'mid', options: [['small', '작게 (Eden 12, Old 24)'], ['mid', '보통 (Eden 22, Old 44)'], ['large', '크게 (Eden 32, Old 64)']] },
    { id: 'leak', label: '메모리 누수가 있다 (static 목록에 담고 지우지 않음)', type: 'check', value: false },
  ],
  presets: [
    { t: '처음 설정으로', q: '한 틱에 객체 5개를 만들고 10%만 계속 쓰이는 보통 크기 힙은 어떻게 돌아가나', d: '대부분의 객체가 금방 버려집니다. Minor GC만으로 유지됩니다.', v: { rate: 5, live: 10, heap: 'mid', leak: false } },
    { t: '오래 사는 객체가 많으면', q: '한동안 계속 쓰이는 객체의 비율을 40%로 바꾸면', d: 'Old로 올라가는 객체가 늘어 Full GC가 돌기 시작합니다.', v: { rate: 5, live: 40, heap: 'mid', leak: false } },
    { t: '객체를 더 빨리 만들면', q: '한 틱에 만드는 객체 수를 10개로 바꾸면', d: 'Eden이 빨리 차서 Minor GC가 잦아집니다.', v: { rate: 10, live: 10, heap: 'mid', leak: false } },
    { t: '힙을 키우면', q: '한 틱에 객체를 10개 만드는데 힙을 Eden 32, Old 64로 키우면', d: 'GC 횟수가 줄어듭니다.', v: { rate: 10, live: 10, heap: 'large', leak: false } },
    { t: '메모리 누수', q: '객체를 static 목록에 담고 지우지 않는 메모리 누수가 있으면', d: 'Full GC를 거듭해도 빈자리가 줄어들기만 하다가 OutOfMemoryError로 끝납니다.', v: { rate: 5, live: 10, heap: 'mid', leak: true } },
    { t: '누수 상태에서 힙만 키우면', q: '메모리 누수가 있는 상태에서 힙만 Eden 32, Old 64로 키우면', d: '죽는 시점이 늦춰질 뿐입니다.', v: { rate: 5, live: 10, heap: 'large', leak: true } },
  ],
  SIZES: { small: [12, 2, 24], mid: [22, 4, 44], large: [32, 6, 64] },
  code: function (c) {
    var z = this.SIZES[c.heap], n = c.live / 10;
    function pad(x) { x += '  '; while (x.length < 58) x += ' '; return x; }
    return [
      '// 힙: Eden ' + z[0] + '칸, Survivor ' + z[1] + '칸, Old ' + z[2] + '칸 (한 칸 = 4MB)',
      '// EventLoop와 Event는 예시로 만든 이름입니다(import 생략, 필요한 부분만 남김).',
      'class EventLoop {',
      pad('    static final int CELL = 4 * 1024 * 1024 - 16;') + '// 객체 하나가 힙의 한 칸(4MB)을 차지하게 하는 배열 길이',
      pad('    static List<Event> held = new ArrayList<>(1000);') + '// 쓰는 동안 객체를 붙잡아 두는 목록',
      '',
      '    void run() {',
      '        long nextId = 0;',
      pad('        for (long tick = 1; tick <= 40; tick++) {') + '// 한 바퀴 = 한 틱',
      '            long now = tick;',
      pad('            held.removeIf(x -> x.until() <= now);') + '// 쓸 기간이 지난 것은 참조를 끊음',
      '            for (int i = 0; i < ' + c.rate + '; i++) create(nextId++, now);',
      '        }',
      '    }',
      '',
      '    void create(long id, long now) {',
      pad('        byte[] body = new byte[CELL];') + '// Eden에 생성 (한 칸)',
    ].concat(n || c.leak ? [pad('        long kind = id % 10;') + '// 0부터 9까지가 차례로 돌아온다'] : [], n ? [
      pad('        if (kind < ' + n + ') held.add(new Event(id, now + 10, body));') + '// ' + c.live + '%: 10틱 동안 참조됨',
    ] : [], c.leak ? [
      pad('        ' + (n ? 'else ' : '') + 'if (kind < ' + (n + 4) + ') held.add(new Event(id, Long.MAX_VALUE, body));') + '// 40%: 기한 없이 담겨 지워지지 않음 -> GC 불가',
    ] : [], [
      pad('    }') + '// 목록에 담지 않은 것은 여기서 버려짐',
      '}',
      'record Event(long id, long until, byte[] body) {}',
    ]).join('\n');
  },
  label: function (c) { return '틱당 ' + c.rate + '개 · 오래 사는 비율 ' + c.live + '% · 힙 ' + { small: '작게', mid: '보통', large: '크게' }[c.heap] + (c.leak ? ' · 누수' : ''); },
  columns: ['Minor GC', 'Full GC', '끝날 때 Old 사용', '결과'],
  // 모형: JDK 21의 Serial GC가 하는 일을 칸 단위로 옮긴 것이다. GcProbe가 같은 프로그램을 실제 JVM에서 돌려 GC 로그와 대조한다.
  simulate: function (c) {
    var z = this.SIZES[c.heap], EC = z[0], SC = z[1], OC = z[2], TICKS = 40, SLACK = 0.24, eden = [], from = [], old = [], ev = [], gc = [], minor = 0, full = 0, oom = false, nearFull = false, t = 0, id = 0, n = 0, avg = 0, dev = 0, guess = 0;
    function alive(o) { return o.die > t; }
    function cls(o) { return o.die === Infinity ? 'b' : o.die > t ? 'd' : 'r'; }
    function push(s, k, kind) { ev.push({ s: s, k: k, snap: { t: t, minor: minor, full: full, kind: kind, E: eden.map(cls), S: from.map(cls), O: old.map(cls) } }); }
    function room() { return OC - old.length + SLACK; }                 // Old의 빈자리. 칸으로 나누어떨어지지 않는 자투리(SLACK)가 조금 있다
    function r1(x) { return Math.round(x * 10) / 10; }
    // JVM은 Minor GC 때마다 승격된 양을 기록해 다음에 승격될 양을 넉넉하게 예상한다(가중 평균 + 편차의 3배)
    function record(s) { n++; var w = Math.max(10, Math.floor(100 / n)); avg = (100 - w) * avg / 100 + w * s / 100; if (s !== 0) dev = (100 - w) * dev / 100 + w * Math.abs(s - avg) / 100; guess = avg + 3 * dev; }
    function safe() { return room() >= guess || room() >= eden.length + from.length; }
    function fullGC(why, pre) {
      full++; var b = pre || [eden.length, from.length, old.length], total = eden.length + from.length + old.length, live = old.filter(alive).concat(eden.filter(alive), from.filter(alive));
      old = live.slice(0, OC); eden = live.slice(OC, OC + EC); from = live.slice(OC + EC);
      live.forEach(function (o) { o.age = 0; o.ev = false; });
      var was = nearFull; nearFull = !safe() && eden.length > 0;
      gc.push('F@' + t + ':' + b[0] + '>' + eden.length + ',' + b[1] + '>' + from.length + ',' + b[2] + '>' + old.length);
      push(t + '틱: ' + why + 'Full GC가 힙 전체(' + total + '개)를 검사했습니다. ' + (total - live.length ? '참조되지 않는 ' + (total - live.length) + '개를 치우고, ' : '치울 수 있는 객체가 하나도 없었고, ') + '살아 있는 ' + live.length + '개를 Old부터 차례로 채워 넣었습니다. ' + (eden.length ? 'Old가 가득 차서 ' + (eden.length + from.length) + '개는 Young 영역에 남았습니다.' + (nearFull && !was ? ' 힙이 거의 찼으므로, 이제 JVM은 Minor GC를 하지 않고 빈자리가 없을 때마다 Full GC를 합니다.' : '') : 'Young 영역은 비었고 Old는 ' + old.length + '/' + OC + '칸입니다.') + ' 그동안 애플리케이션의 모든 스레드가 멈춥니다.', 'bad', 'full');
    }
    function minorGC() {
      var young = eden.length + from.length, b = [eden.length, from.length, old.length];
      if (!safe()) {
        gc.push('B@' + t); record(0);
        push(t + '틱: Eden이 가득 찼습니다. 그런데 Old의 빈자리가 ' + (OC - old.length) + '칸뿐입니다. 최근의 Minor GC들에서 승격된 양으로 잡은 예상치(약 ' + r1(guess) + '칸)보다 적고, Young 영역의 ' + young + '개를 모두 받을 수도 없습니다. 승격하다가 자리가 모자랄 수 있으므로 JVM은 Minor GC를 하지 않고 Full GC로 넘어갑니다.', 'bad', 'skip');
        fullGC('', b); return;
      }
      var live = from.concat(eden).filter(alive).sort(function (x, y) { return x.id - y.id; }), dead = young - live.length, to = [], stay = [], aged = 0, over = 0, evs = 0;
      old.forEach(function (o) { if (o.ev) { if (alive(o)) evs++; o.ev = false; } });   // 본체가 먼저 Old로 가고 Survivor에 남아 있던 작은 Event 객체가 이번에 따라 올라간다
      live.forEach(function (o) {
        if (o.age < 1 && to.length < SC) { o.age++; to.push(o); }
        else if (old.length < OC) { if (o.age < 1) { o.ev = true; over++; } else aged++; old.push(o); }
        else stay.push(o);
      });
      record(old.length - b[2] + evs * 32 / 4194304);
      if (stay.length) {
        gc.push('P@' + t);
        push(t + '틱: Eden이 가득 차서 Minor GC를 시작했습니다. 살아 있는 객체를 Old로 올리다가 Old가 가득 차서 ' + stay.length + '개를 옮기지 못했습니다(승격 실패). JVM은 이 Minor GC를 끝내지 못하고 곧바로 Full GC로 넘어갑니다.', 'bad', 'skip');
        eden = stay.filter(function (o) { return eden.indexOf(o) >= 0; }); from = to.concat(stay.filter(function (o) { return eden.indexOf(o) < 0; }));
        fullGC('', b); return;
      }
      minor++; eden = []; from = to;
      gc.push('Y@' + t + ':' + b[0] + '>0,' + b[1] + '>' + from.length + ',' + b[2] + '>' + old.length);
      push(t + '틱: Eden이 가득 찼습니다. Minor GC가 Young 영역(' + young + '개)만 검사해서, 참조되지 않는 ' + dead + '개를 버리고 살아 있는 ' + live.length + '개를 옮겼습니다(Survivor로 ' + to.length + '개, Old로 승격 ' + (aged + over) + '개' + (aged + over ? ': ' + (aged ? 'Survivor에서 한 번 더 살아남은 ' + aged + '개' : '') + (aged && over ? ', ' : '') + (over ? 'Survivor에 자리가 없던 ' + over + '개' : '') : '') + '). Eden은 비었습니다. 그동안 애플리케이션의 모든 스레드가 멈춥니다.', '', 'minor');
    }
    // 새 객체를 둘 곳: Eden, (힙이 거의 찼을 때만) Survivor의 빈자리, 그래도 없으면 Old의 빈자리
    function place(o, afterGC) {
      if (eden.length < EC) { eden.push(o); return true; }
      if (nearFull && from.length < SC) { from.push(o); return true; }
      if ((afterGC || nearFull) && old.length < OC) { old.push(o); return true; }
      return false;
    }
    for (t = 1; t <= TICKS && !oom; t++) {
      for (var i = 0; i < c.rate && !oom; i++, id++) {
        var k = id % 10, o = { id: id, age: 0, ev: false, die: k < c.live / 10 ? t + 10 : c.leak && k < c.live / 10 + 4 ? Infinity : t };   // 기본: 만든 직후 버려짐
        if (place(o, false)) continue;
        if (nearFull) fullGC('힙에 새 객체를 둘 자리가 없습니다. ', null); else minorGC();
        if (place(o, true)) continue;
        fullGC('방금 GC를 했는데도 새 객체를 둘 자리가 없습니다. JVM은 OutOfMemoryError를 내기 전에 Full GC를 한 번 더 합니다. ', null);
        if (!place(o, true)) oom = true;
      }
      if (!oom) push(t + '틱: 객체 ' + c.rate + '개를 만들었습니다. Eden ' + eden.length + '/' + EC + '칸 사용 중.' + (nearFull && from.length ? ' Eden에 자리가 없으면 Survivor의 빈자리에도 만듭니다(Survivor ' + from.length + '/' + SC + '칸).' : ''), '', '');
    }
    if (oom) t--;
    if (oom) push(t + '틱: Full GC를 거듭했는데도 새 객체를 둘 자리가 생기지 않았습니다. 살아 있는(참조되는) 객체만으로 힙이 가득 찼기 때문입니다. java.lang.OutOfMemoryError: Java heap space가 발생합니다.', 'bad', 'oom');
    var leaked = old.concat(eden, from).filter(function (o) { return o.die === Infinity; }).length;
    var sum = [];
    if (oom) sum.push('OutOfMemoryError로 끝났습니다. ' + (c.leak ? '누수된 객체 ' + leaked + '개는 static 목록이 계속 참조하고 있어서 GC가 치울 수 없습니다. 끝으로 갈수록 Full GC가 연달아 돌지만 비워지는 칸은 줄어듭니다. 힙을 키우면 시점이 늦춰질 뿐 결과는 같습니다. 힙 덤프를 떠서 무엇이 쌓이는지 찾아 참조를 끊어야 합니다.' : '오래 사는 객체가 힙보다 많습니다. 누수가 아니라면 힙을 키우거나 객체를 오래 붙잡는 구조(캐시 크기 등)를 줄여야 합니다.'));
    else if (c.leak) sum.push('아직 죽지는 않았지만 누수된 객체 ' + leaked + '개가 힙에 계속 쌓이고 있습니다. Full GC 뒤에도 Old 사용량이 줄지 않고 올라가기만 하는 것이 누수의 신호입니다. 더 오래 돌리면 OutOfMemoryError로 끝납니다.');
    else if (full === 0) sum.push('대부분의 객체가 금방 버려져서 Minor GC만으로 충분했습니다. "대부분의 객체는 일찍 죽는다"는 가정이 맞을 때 세대를 나누는 방식이 효율적입니다.');
    else sum.push('Old로 승격되는 객체가 많아 Full GC가 ' + full + '번 돌았습니다. Full GC는 힙 전체를 검사하므로, 객체가 많은 실제 서비스에서는 Minor GC보다 오래 멈춰 응답 지연의 원인이 됩니다. 힙을 키우거나, 오래 붙잡는 객체를 줄이면 빈도가 내려갑니다.');
    return { events: ev, summary: sum, EC: EC, SC: SC, OC: OC, gc: gc, row: [minor + '번', full + '번', old.length + '/' + OC + '칸', oom ? 'OutOfMemoryError' : '정상'] };
  },
  render: function (v, sim, t, H, shown) {
    var last = shown[shown.length - 1], s = last ? last.snap : { t: 0, minor: 0, full: 0, E: [], S: [], O: [] };
    H.counters(v, [[s.t, '틱'], [s.minor, 'Minor GC'], [s.full, 'Full GC'], [s.E.length + s.S.length + s.O.length, '힙에 있는 객체']]);
  },
  // 그림: 힙의 세 영역을 칸으로 그린다. 새 객체는 Eden에, 살아남으면 Survivor를 거쳐 Old로 간다.
  draw: function (P, sim, shown) {
    var last = shown[shown.length - 1], s = last ? last.snap : { E: [], S: [], O: [] }, EC = sim.EC, SC = sim.SC, OC = sim.OC;
    var rows = Math.max(Math.ceil(EC / 8), Math.ceil(SC / 4), Math.ceil(OC / 16)), rh = 34 + rows * 20 + 8;
    P.size(680, rh + 78);
    function cells(pre, x, arr, cap, per) { for (var i = 0; i < cap; i++) P.box(pre + i, x + 10 + (i % per) * 20, 50 + Math.floor(i / per) * 20, 17, 17, { cls: arr[i] === 'd' ? 'good' : arr[i] === 'r' ? 'bad' : arr[i] === 'b' ? 'hot' : 'ghost' }); }
    P.region('E', 16, 16, 180, rh, 'Eden ' + s.E.length + '/' + EC); cells('e', 16, s.E, EC, 8);
    P.region('S', 212, 16, 104, rh, 'Survivor ' + s.S.length + '/' + SC); cells('s', 212, s.S, SC, 4);
    P.region('O', 332, 16, 332, rh, 'Old ' + s.O.length + '/' + OC); cells('o', 332, s.O, OC, 16);
    var kind = last ? last.snap.kind : 'none';
    P.box('msg', 16, rh + 30, 648, 30, { cls: kind === 'oom' || kind === 'full' || kind === 'skip' ? 'bad' : kind === 'minor' ? 'hot' : 'ghost', center: true, title: { oom: 'OutOfMemoryError: 참조되는 객체만으로 힙이 가득 참', full: 'Full GC: 힙 전체를 검사 (모든 스레드가 멈춤)', skip: 'Minor GC를 끝내지 못함: Old에 승격할 자리가 모자람', minor: 'Minor GC: Eden과 Survivor만 검사 (모든 스레드가 멈춤)', '': 'GC 없이 새 객체를 만드는 중', none: '실행을 누르면 시작합니다' }[kind] });
    P.note('초록은 아직 참조되는 객체, 빨강은 참조가 끊겼지만 아직 치워지지 않은 객체, 노랑은 누수된 객체(계속 참조됨), 점선은 빈 칸입니다.');
  },
  assume: 'JDK 21(Temurin 21.0.12)의 Serial GC가 하는 일을 칸 단위로 옮긴 모형이며, 객체 하나가 한 칸(4MB)을 차지합니다. 화면의 프로그램을 실제 JVM에서, 화면에서 고를 수 있는 324가지 조합으로 모두 실행해 GC 로그(-Xlog:gc*)와 대조했습니다. 조합마다 몇 틱에 어떤 GC가 돌았는지, 그때 Eden·Survivor·Old의 사용량이 몇 칸에서 몇 칸이 됐는지, 끝날 때의 Old 사용량과 OutOfMemoryError 여부가 모두 같았습니다(일치 324 / 324, GC 3,750번). 실행 옵션은 -XX:+UseSerialGC, 고정한 힙 크기(-Xms, -Xmx, -Xmn), -XX:SurvivorRatio=5, -XX:MaxTenuringThreshold=1, -XX:-UseTLAB, -XX:MarkSweepDeadRatio=0입니다. MaxTenuringThreshold=1은 두 번째 Minor GC에서 승격시키는 설정이며, 기본 최대치는 15이고 JVM이 상황에 따라 조정합니다. 영역마다 반 칸쯤의 여유를 더 주었고, 측정에 앞서 같은 코드를 작은 객체로 한 번 실행한 뒤 System.gc()로 힙을 정리했습니다(이 준비 단계의 GC는 세지 않았습니다). Minor GC 횟수에는 끝까지 수행된 것만 넣었습니다. JVM이 Old의 빈자리가 모자랄 것으로 보고 하지 않은 것과 승격에 실패해 끝내지 못한 것도 로그에는 Pause Young으로 남지만 횟수에서 뺐습니다. 누수가 있는데 40틱을 버틴 41가지 조합은 400틱까지 실행해 모두 OutOfMemoryError로 끝나는 것을 확인했습니다. 멈춤 시간은 화면에 넣지 않았습니다. 이 프로그램처럼 객체가 크고 수가 적으면 Pause Young과 Pause Full의 평균이 비슷했고(이 컴퓨터에서 14.2ms와 15.0ms), 10KB짜리 객체를 많이 만드는 프로그램을 Serial GC(64MB 힙)로 실행했을 때는 Pause Young 평균 1.3ms, Pause Full 평균 7.0ms였습니다. 이 시간은 실행할 때마다 달라집니다. 이 컴퓨터에서 옵션 없이 실행하면 JDK 21은 G1을 고릅니다. G1이나 ZGC는 힙을 더 잘게 나누고 애플리케이션과 동시에 일하는 등 방식이 달라서, 이 실습의 횟수와 순서는 Serial GC에서만 맞습니다. 새 객체 영역과 오래된 객체 영역을 나누어 다루고 참조가 남은 객체는 치우지 못한다는 원리는 같습니다.',
});
