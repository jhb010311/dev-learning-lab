Lab.register({
  id: 'gc', nav: 'GC and memory leaks', cat: 'JVM', mode: 'step',
  title: 'Who reclaims discarded objects, and when?',
  why: 'In a language where you handle memory directly, such as C, the developer must release memory after use, and mistakes such as forgetting to release it or using memory that has already been released break the program. Java\'s GC lets the JVM find and clear objects that cannot be reached from anywhere, so that developers do not have to write code that returns memory.',
  use: 'A Java program runs GC whenever the JVM needs it, without your turning it on. Developers look into GC when they search for the cause of an occasional pause in responses, when they decide the heap size and the kind of GC such as G1, and when an OutOfMemoryError occurs and they use the GC log and a heap dump to find objects that keep staying in memory.',
  intro: 'Garbage collection (GC) is the JVM automatically reclaiming the memory of objects that are no longer used. New objects are created in eden, and when eden fills up, a minor GC picks out only the live objects and moves them. Objects that survive several times are promoted to the old generation, and when the old generation does not have enough room for more promotions, a full GC runs and cleans up the whole heap. A memory leak is the buildup of objects that are no longer needed but cannot be collected because something still refers to them, and this lab also shows what happens to the heap when there is a leak.',
  terms: ['Garbage collection (GC)', 'Reachability and GC roots', 'Young generation and old generation', 'Minor GC and full GC', 'Stop-the-world (STW)', 'Memory leak', 'StackOverflowError and OutOfMemoryError'], ranks: ['gc', 'jvm'],
  controls: [
    { id: 'rate', label: 'Objects created per tick', type: 'range', min: 2, max: 10, value: 5, fmt: function (v) { return v + ' objects'; } },
    { id: 'live', label: 'Share of objects that stay in use for a while', type: 'range', min: 0, max: 50, step: 10, value: 10, fmt: function (v) { return v + '%'; }, hint: 'The rest are discarded right after they are created (objects that are used only while a request is handled).' },
    { id: 'heap', label: 'Heap size', type: 'select', value: 'mid', options: [['small', 'Small (eden 12, old 24)'], ['mid', 'Medium (eden 22, old 44)'], ['large', 'Large (eden 32, old 64)']] },
    { id: 'leak', label: 'There is a memory leak (objects are added to a static list and never removed)', type: 'check', value: false },
  ],
  presets: [
    { t: 'Default settings', q: 'How does a medium heap behave when each tick creates 5 objects and 10% of them stay in use for a while?', d: 'Most objects are discarded quickly. Minor GCs alone keep the program going.', v: { rate: 5, live: 10, heap: 'mid', leak: false } },
    { t: 'With many long-lived objects', q: 'What if you change the share of objects that stay in use for a while to 40%?', d: 'More objects are promoted to the old generation, and full GCs start to run.', v: { rate: 5, live: 40, heap: 'mid', leak: false } },
    { t: 'Creating objects faster', q: 'What if you change the number of objects created per tick to 10?', d: 'Eden fills up sooner, so minor GCs become more frequent.', v: { rate: 10, live: 10, heap: 'mid', leak: false } },
    { t: 'With a larger heap', q: 'What if each tick creates 10 objects and you change the heap size to Large (eden 32, old 64)?', d: 'The number of GCs goes down.', v: { rate: 10, live: 10, heap: 'large', leak: false } },
    { t: 'Memory leak', q: 'What if there is a memory leak, where objects are added to a static list and never removed?', d: 'Full GCs run again and again, but the free room only shrinks, and the run ends with an OutOfMemoryError.', v: { rate: 5, live: 10, heap: 'mid', leak: true } },
    { t: 'A leak with only a larger heap', q: 'What if there is a memory leak and you change only the heap size to Large (eden 32, old 64)?', d: 'This only delays the point of failure.', v: { rate: 5, live: 10, heap: 'large', leak: true } },
  ],
  SIZES: { small: [12, 2, 24], mid: [22, 4, 44], large: [32, 6, 64] },
  code: function (c) {
    var z = this.SIZES[c.heap], n = c.live / 10;
    function pad(x) { x += '  '; while (x.length < 58) x += ' '; return x; }
    return [
      '// Heap: eden ' + z[0] + ' slots, survivor ' + z[1] + ' slots, old ' + z[2] + ' slots (one slot = 4MB)',
      '// EventLoop and Event are names made up for this example (imports omitted, only the relevant parts kept).',
      'class EventLoop {',
      pad('    static final int CELL = 4 * 1024 * 1024 - 16;') + '// array length that makes one object fill one heap slot (4MB)',
      pad('    static List<Event> held = new ArrayList<>(1000);') + '// list that holds objects while they are in use',
      '',
      '    void run() {',
      '        long nextId = 0;',
      pad('        for (long tick = 1; tick <= 40; tick++) {') + '// one pass = one tick',
      '            long now = tick;',
      pad('            held.removeIf(x -> x.until() <= now);') + '// drops references whose time of use is over',
      '            for (int i = 0; i < ' + c.rate + '; i++) create(nextId++, now);',
      '        }',
      '    }',
      '',
      '    void create(long id, long now) {',
      pad('        byte[] body = new byte[CELL];') + '// created in eden (one slot)',
    ].concat(n || c.leak ? [pad('        long kind = id % 10;') + '// cycles through 0 to 9'] : [], n ? [
      pad('        if (kind < ' + n + ') held.add(new Event(id, now + 10, body));') + '// ' + c.live + '%: referenced for 10 ticks',
    ] : [], c.leak ? [
      pad('        ' + (n ? 'else ' : '') + 'if (kind < ' + (n + 4) + ') held.add(new Event(id, Long.MAX_VALUE, body));') + '// 40%: added with no time limit, never removed -> cannot be collected',
    ] : [], [
      pad('    }') + '// anything not added to the list is discarded here',
      '}',
      'record Event(long id, long until, byte[] body) {}',
    ]).join('\n');
  },
  label: function (c) { return 'Per tick: ' + c.rate + ' objects · long-lived: ' + c.live + '% · heap: ' + { small: 'small', mid: 'medium', large: 'large' }[c.heap] + (c.leak ? ' · leak' : ''); },
  columns: ['Minor GCs', 'Full GCs', 'Old generation in use at the end', 'Result'],
  // Model: what the Serial GC of JDK 21 does, expressed in slots. GcProbe runs the same program on a real JVM and checks the model against the GC log.
  simulate: function (c) {
    var z = this.SIZES[c.heap], EC = z[0], SC = z[1], OC = z[2], TICKS = 40, SLACK = 0.24, eden = [], from = [], old = [], ev = [], gc = [], minor = 0, full = 0, oom = false, nearFull = false, t = 0, id = 0, n = 0, avg = 0, dev = 0, guess = 0;
    function alive(o) { return o.die > t; }
    function cls(o) { return o.die === Infinity ? 'b' : o.die > t ? 'd' : 'r'; }
    function push(s, k, kind) { ev.push({ s: s, k: k, snap: { t: t, minor: minor, full: full, kind: kind, E: eden.map(cls), S: from.map(cls), O: old.map(cls) } }); }
    function room() { return OC - old.length + SLACK; }                 // free room in the old generation. There is a little leftover room (SLACK) that is not a whole slot
    function r1(x) { return Math.round(x * 10) / 10; }
    // At each minor GC the JVM records how much was promoted and makes a generous estimate of the next promotion (weighted average + 3 times the deviation)
    function record(s) { n++; var w = Math.max(10, Math.floor(100 / n)); avg = (100 - w) * avg / 100 + w * s / 100; if (s !== 0) dev = (100 - w) * dev / 100 + w * Math.abs(s - avg) / 100; guess = avg + 3 * dev; }
    function safe() { return room() >= guess || room() >= eden.length + from.length; }
    function fullGC(why, pre) {
      full++; var b = pre || [eden.length, from.length, old.length], total = eden.length + from.length + old.length, live = old.filter(alive).concat(eden.filter(alive), from.filter(alive));
      old = live.slice(0, OC); eden = live.slice(OC, OC + EC); from = live.slice(OC + EC);
      live.forEach(function (o) { o.age = 0; o.ev = false; });
      var was = nearFull; nearFull = !safe() && eden.length > 0;
      gc.push('F@' + t + ':' + b[0] + '>' + eden.length + ',' + b[1] + '>' + from.length + ',' + b[2] + '>' + old.length);
      push('Tick ' + t + ': ' + why + 'A full GC examines the whole heap (objects: ' + total + '). ' + (total - live.length ? 'It reclaims the objects that are not referenced (' + (total - live.length) + ') and ' : 'It finds no object that it can reclaim, and it ') + 'packs the live objects (' + live.length + ') into the heap, filling the old generation first. ' + (eden.length ? 'The old generation is full, so some objects stay in the young generation (' + (eden.length + from.length) + ').' + (nearFull && !was ? ' The heap is almost full, so from now on the JVM does not run minor GCs and runs a full GC whenever there is no free room.' : '') : 'The young generation is empty, and the old generation uses ' + old.length + '/' + OC + ' slots.') + ' All threads of the application are paused during this time.', 'bad', 'full');
    }
    function minorGC() {
      var young = eden.length + from.length, b = [eden.length, from.length, old.length];
      if (!safe()) {
        gc.push('B@' + t); record(0);
        push('Tick ' + t + ': Eden is full. But the old generation has only ' + (OC - old.length) + ' free slots. That is less than the estimate made from the amounts promoted in recent minor GCs (about ' + r1(guess) + ' slots), and it cannot take all the objects of the young generation (' + young + ') either. Promotion could run out of room, so the JVM does not run a minor GC and goes on to a full GC.', 'bad', 'skip');
        fullGC('', b); return;
      }
      var live = from.concat(eden).filter(alive).sort(function (x, y) { return x.id - y.id; }), dead = young - live.length, to = [], stay = [], aged = 0, over = 0, evs = 0;
      old.forEach(function (o) { if (o.ev) { if (alive(o)) evs++; o.ev = false; } });   // the small Event object that stayed in the survivor space when its body went to the old generation first now follows it
      live.forEach(function (o) {
        if (o.age < 1 && to.length < SC) { o.age++; to.push(o); }
        else if (old.length < OC) { if (o.age < 1) { o.ev = true; over++; } else aged++; old.push(o); }
        else stay.push(o);
      });
      record(old.length - b[2] + evs * 32 / 4194304);
      if (stay.length) {
        gc.push('P@' + t);
        push('Tick ' + t + ': Eden is full, so a minor GC starts. While it promotes live objects, the old generation fills up, and some objects cannot be moved (' + stay.length + '). This is a promotion failure. The JVM cannot finish this minor GC and goes straight on to a full GC.', 'bad', 'skip');
        eden = stay.filter(function (o) { return eden.indexOf(o) >= 0; }); from = to.concat(stay.filter(function (o) { return eden.indexOf(o) < 0; }));
        fullGC('', b); return;
      }
      minor++; eden = []; from = to;
      gc.push('Y@' + t + ':' + b[0] + '>0,' + b[1] + '>' + from.length + ',' + b[2] + '>' + old.length);
      push('Tick ' + t + ': Eden is full. A minor GC examines only the young generation (objects: ' + young + '). It discards the objects that are not referenced (' + dead + ') and moves the live objects (' + live.length + '). Moved to the survivor space: ' + to.length + '. Promoted to the old generation: ' + (aged + over) + (aged + over ? ' (' + (aged ? 'survived once more in the survivor space: ' + aged : '') + (aged && over ? ', ' : '') + (over ? 'no room in the survivor space: ' + over : '') + ')' : '') + '. Eden is now empty. All threads of the application are paused during this time.', '', 'minor');
    }
    // Where a new object can go: eden, a free slot in the survivor space (only when the heap is almost full), and if neither has room, a free slot in the old generation
    function place(o, afterGC) {
      if (eden.length < EC) { eden.push(o); return true; }
      if (nearFull && from.length < SC) { from.push(o); return true; }
      if ((afterGC || nearFull) && old.length < OC) { old.push(o); return true; }
      return false;
    }
    for (t = 1; t <= TICKS && !oom; t++) {
      for (var i = 0; i < c.rate && !oom; i++, id++) {
        var k = id % 10, o = { id: id, age: 0, ev: false, die: k < c.live / 10 ? t + 10 : c.leak && k < c.live / 10 + 4 ? Infinity : t };   // default: discarded right after it is created
        if (place(o, false)) continue;
        if (nearFull) fullGC('The heap has no room for a new object. ', null); else minorGC();
        if (place(o, true)) continue;
        fullGC('A GC has just run, but there is still no room for the new object. Before it throws an OutOfMemoryError, the JVM runs one more full GC. ', null);
        if (!place(o, true)) oom = true;
      }
      if (!oom) push('Tick ' + t + ': ' + c.rate + ' objects are created. Eden: ' + eden.length + '/' + EC + ' slots in use.' + (nearFull && from.length ? ' When eden has no room, objects are also created in free slots of the survivor space (survivor: ' + from.length + '/' + SC + ' slots).' : ''), '', '');
    }
    if (oom) t--;
    if (oom) push('Tick ' + t + ': Even after repeated full GCs, there is no room for a new object, because live (referenced) objects alone fill the heap. A java.lang.OutOfMemoryError: Java heap space is thrown.', 'bad', 'oom');
    var leaked = old.concat(eden, from).filter(function (o) { return o.die === Infinity; }).length;
    var sum = [];
    if (oom) sum.push('The run ended with an OutOfMemoryError. ' + (c.leak ? 'The static list still refers to the leaked objects (' + leaked + '), so the garbage collector cannot reclaim them. Toward the end, full GCs run one after another, but each one frees fewer slots. A larger heap only delays the failure, and the result is the same. You have to take a heap dump, find what is piling up, and remove the references.' : 'There are more long-lived objects than the heap can hold. If this is not a leak, you have to make the heap larger or cut down on whatever holds objects for a long time (the size of a cache, for example).'));
    else if (c.leak) sum.push('The program has not failed yet, but the leaked objects (' + leaked + ') keep piling up in the heap. Old generation usage that does not go down after a full GC and only keeps rising is the sign of a leak. If the program runs longer, it ends with an OutOfMemoryError.');
    else if (full === 0) sum.push('Most objects were discarded quickly, so minor GCs alone were enough. Dividing the heap into generations is efficient when the assumption that "most objects die young" holds.');
    else sum.push('Many objects were promoted to the old generation, which caused full GCs (' + full + ' in this run). A full GC examines the whole heap, so in a real service with many objects it pauses the application for longer than a minor GC and causes response delays. Making the heap larger or reducing the objects that are held for a long time lowers the frequency.');
    return { events: ev, summary: sum, EC: EC, SC: SC, OC: OC, gc: gc, row: [minor + '', full + '', old.length + '/' + OC + ' slots', oom ? 'OutOfMemoryError' : 'Normal'] };
  },
  render: function (v, sim, t, H, shown) {
    var last = shown[shown.length - 1], s = last ? last.snap : { t: 0, minor: 0, full: 0, E: [], S: [], O: [] };
    H.counters(v, [[s.t, 'Tick'], [s.minor, 'Minor GCs'], [s.full, 'Full GCs'], [s.E.length + s.S.length + s.O.length, 'Objects in the heap']]);
  },
  // Diagram: the three areas of the heap drawn as slots. New objects go into eden, and the ones that survive go through the survivor space to the old generation.
  draw: function (P, sim, shown) {
    var last = shown[shown.length - 1], s = last ? last.snap : { E: [], S: [], O: [] }, EC = sim.EC, SC = sim.SC, OC = sim.OC;
    var rows = Math.max(Math.ceil(EC / 8), Math.ceil(SC / 4), Math.ceil(OC / 16)), rh = 34 + rows * 20 + 8;
    P.size(680, rh + 78);
    function cells(pre, x, arr, cap, per) { for (var i = 0; i < cap; i++) P.box(pre + i, x + 10 + (i % per) * 20, 50 + Math.floor(i / per) * 20, 17, 17, { cls: arr[i] === 'd' ? 'good' : arr[i] === 'r' ? 'bad' : arr[i] === 'b' ? 'hot' : 'ghost' }); }
    P.region('E', 16, 16, 180, rh, 'Eden ' + s.E.length + '/' + EC); cells('e', 16, s.E, EC, 8);
    P.region('S', 212, 16, 104, rh, 'Survivor ' + s.S.length + '/' + SC); cells('s', 212, s.S, SC, 4);
    P.region('O', 332, 16, 332, rh, 'Old ' + s.O.length + '/' + OC); cells('o', 332, s.O, OC, 16);
    var kind = last ? last.snap.kind : 'none';
    P.box('msg', 16, rh + 30, 648, 30, { cls: kind === 'oom' || kind === 'full' || kind === 'skip' ? 'bad' : kind === 'minor' ? 'hot' : 'ghost', center: true, title: { oom: 'OutOfMemoryError: referenced objects alone fill the heap', full: 'Full GC: examines the whole heap (all threads pause)', skip: 'Minor GC not completed: not enough room in the old generation', minor: 'Minor GC: examines only eden and the survivor space (all threads pause)', '': 'Creating new objects with no GC', none: 'Click Run to start' }[kind] });
    P.note('Green marks an object that is still referenced, red marks an object whose references are gone but that has not been reclaimed yet, yellow marks a leaked object (still referenced), and a dashed outline marks an empty slot.');
  },
  assume: 'This model expresses in slots what the Serial GC of JDK 21 (Temurin 21.0.12) does, and one object fills one slot (4MB). The program on screen was run on a real JVM in all 324 combinations that you can choose on screen and checked against the GC log (-Xlog:gc*). For every combination, the tick at which each GC ran and its kind, the number of slots in use in eden, the survivor space, and the old generation before and after it, the old generation usage at the end, and whether an OutOfMemoryError occurred were all the same (324 / 324 matched, 3,750 GCs). The options were -XX:+UseSerialGC, a fixed heap size (-Xms, -Xmx, -Xmn), -XX:SurvivorRatio=5, -XX:MaxTenuringThreshold=1, -XX:-UseTLAB, and -XX:MarkSweepDeadRatio=0. MaxTenuringThreshold=1 makes objects get promoted at their second minor GC. The default maximum is 15, and the JVM adjusts it to the situation. Each area was given about half a slot of extra room, and before the measurement the same code was run once with small objects and the heap was cleaned up with System.gc() (the GCs of this preparation step are not counted). The count of minor GCs includes only the ones that ran to completion. The ones that the JVM did not run because it expected the old generation to lack room, and the ones that it could not finish because promotion failed, also appear in the log as Pause Young, but they are left out of the count. The 41 combinations that have a leak but lasted 40 ticks were run up to 400 ticks, and all of them ended with an OutOfMemoryError. Pause times are not shown on screen. With few, large objects as in this program, the averages of Pause Young and Pause Full were similar (14.2ms and 15.0ms on this computer), and when a program that creates many 10KB objects was run with the Serial GC (64MB heap), the average was 1.3ms for Pause Young and 7.0ms for Pause Full. These times differ on every run. Run with no options on this computer, JDK 21 selects G1. G1 and ZGC work differently, for example by dividing the heap into smaller parts and working concurrently with the application, so the counts and the order in this lab hold only for the Serial GC. The principle is the same: the area for new objects and the area for old objects are handled separately, and objects that are still referenced cannot be reclaimed.',
});
