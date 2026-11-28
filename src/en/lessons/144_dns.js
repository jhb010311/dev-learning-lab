Lab.register({
  id: 'dns', nav: 'DNS', cat: 'Networking', mode: 'step',
  title: 'Who knows the IP address of a domain name, and when does a change show up?',
  why: 'An IP address is hard for people to remember, and when a server is moved and its address changes, every user and program that knows the address must learn the new one. DNS keeps the pairs of names and addresses on servers managed by the owner of the name and lets anyone ask them, so that people remember only the name, and when the address changes only one record on that server needs to be changed.',
  use: 'It is used everywhere you connect by name, from typing an address in a browser to the address with which a Spring application connects to a database or an external API. When you move a server, shorten the TTL beforehand and then change the record, so that the old address left in caches disappears quickly. The mail-receiving server (MX) and the value for verifying domain ownership (TXT) are also announced as DNS records.',
  intro: 'A computer cannot connect to a name like shop.example; it needs an IP address. DNS is what turns a name into an address. The servers that know the answer are not in one place but are divided into several levels, and an answer that has been received stays in a cache for a set time (the TTL) so that it is not asked for again.',
  terms: ['DNS', 'DNS record', 'Recursive resolver and authoritative name server', 'DNS cache and TTL'],
  controls: [
    { id: 'q', label: 'What to ask for', type: 'select', value: 'a', options: [['a', 'IPv4 address of shop.example (A)'], ['aaaa', 'IPv6 address of shop.example (AAAA)'], ['cname', 'Address of www.shop.example (through a CNAME)'], ['mx', 'Mail server of shop.example (MX)']] },
    { id: 'cache', label: 'State of the caches', type: 'select', value: 'none', options: [['none', 'Nowhere (a name asked for the first time)'], ['resolver', 'In the resolver\'s cache (another user asked 120s ago)'], ['os', 'In the PC\'s cache (asked 120s ago)'], ['expired', 'The PC asked 400s ago (the TTL of 300s has passed)']] },
    { id: 'changed', label: 'The administrator changed the value of the record a moment ago', type: 'check', value: false, hint: 'Only the value on the authoritative name server changes. Answers already in a cache stay as they are.' },
  ],
  presets: [
    { t: 'Default settings', q: 'How does the PC get the answer when it asks for the IPv4 address of shop.example (A) and no cache has the name?', d: 'A name asked for the first time. The resolver asks from the root server down, one server at a time, to find the answer.', v: { q: 'a', cache: 'none', changed: false } },
    { t: 'A name that was just asked for', q: 'What if the PC\'s cache has an answer from a query made 120s ago?', d: 'The answer is in the PC\'s cache, so no one is asked.', v: { q: 'a', cache: 'os', changed: false } },
    { t: 'Record changed, but traffic still goes to the old address', q: 'What if the resolver\'s cache has an answer another user asked 120s ago, and the administrator changed the value of the record a moment ago?', d: 'The TTL has not run out in the resolver\'s cache, so it gets the old value.', v: { q: 'a', cache: 'resolver', changed: true } },
    { t: 'After the TTL has passed', q: 'What if the PC asked 400s ago, so the TTL of 300s has passed, and the administrator changed the value of the record a moment ago?', d: 'It asks again and gets the new value. It does not start from the root server.', v: { q: 'a', cache: 'expired', changed: true } },
    { t: 'A name that goes through a CNAME', q: 'What if you ask for the address of www.shop.example (through a CNAME)?', d: 'It finds the canonical name of the alias, and then looks up that name once more.', v: { q: 'cname', cache: 'none', changed: false } },
    { t: 'Finding the mail server', q: 'What if you ask for the mail server of shop.example (MX)?', d: 'An MX record gives the name of the mail server, not an address.', v: { q: 'mx', cache: 'none', changed: false } },
  ],
  CASES: {
    a: { name: 'shop.example', type: 'A', old: '203.0.113.10', neu: '203.0.113.99' },
    aaaa: { name: 'shop.example', type: 'AAAA', old: '2001:db8::10', neu: '2001:db8::99' },
    cname: { name: 'www.shop.example', type: 'A', alias: 'shop.cdn.example', old: '203.0.113.80', neu: '203.0.113.81' },
    mx: { name: 'shop.example', type: 'MX', old: '10 mail.shop.example', neu: '10 mail2.shop.example' },
  },
  code: function (c) {
    var C = this.CASES, K = C[c.q];
    var ch = function (q) { return c.changed && c.q === q ? '   ; changed a moment ago (it was ' + C[q].old + ' before)' : ''; }, v = function (q) { return c.changed && c.q === q ? C[q].neu : C[q].old; };
    var call = c.q === 'aaaa' ? 'resolve6(\'shop.example\', { ttl: true })' : c.q === 'mx' ? 'resolveMx(\'shop.example\')' : 'resolve4(\'' + K.name + '\', { ttl: true })';
    return '; Records held by the authoritative name server for shop.example (name, TTL, type, value)\nshop.example.        300  IN  A      ' + v('a') + ch('a') + '\nshop.example.        300  IN  AAAA   ' + v('aaaa') + ch('aaaa') + '\nshop.example.        300  IN  MX     ' + v('mx') + '.' + ch('mx') + '\nwww.shop.example.    300  IN  CNAME  shop.cdn.example.\n\n; Records held by the authoritative name server for cdn.example\nshop.cdn.example.    300  IN  A      ' + v('cname') + ch('cname') + '\n\n// The asking side (Node.js, file name ask.mjs). It asks the recursive resolver in the network settings and receives the answer\nimport { Resolver } from \'node:dns/promises\';\nconsole.log(await new Resolver().' + call + ');';
  },
  label: function (c) { return { a: 'A', aaaa: 'AAAA', cname: 'A via CNAME', mx: 'MX' }[c.q] + ' · ' + { none: 'no cache', resolver: 'resolver cache', os: 'PC cache', expired: 'TTL passed' }[c.cache] + (c.changed ? ' · record changed' : ''); },
  columns: ['Answer received', 'Where the answer came from', 'Queries from the PC to the resolver', 'Queries from the resolver to name servers', 'Was the changed value reflected?'],
  simulate: function (c) {
    var K = this.CASES[c.q], cn = c.q === 'cname', TTL = 300, AGO = 120, LEFT = TTL - AGO, OLD = 400, NS = 172800, ev = [], sum = [];
    var st = { msgs: [], pc: [], rs: [], pcq: 0, upq: 0, ans: '', src: '', stale: false };   // stale: whether it has come out that the answer received is the old value from before the change
    function push(s, kind) { ev.push({ s: s, k: kind || '', snap: JSON.parse(JSON.stringify(st)) }); }
    function msg(f, t, s, cls) { st.msgs.push({ f: f, t: t, s: s, cls: cls || '' }); }
    var cached = c.cache === 'os' || c.cache === 'resolver', val = c.changed && !cached ? K.neu : K.old, show = function (v) { return cn ? K.alias + ' → ' + v : v; };
    var answer = show(val), ask = K.name + ' ' + K.type + ' ?', path = [];
    // turn the records in a cache into rows of the table
    function recs(v, ttl) { return cn ? [[K.name, 'CNAME', K.alias, ttl], [K.alias, 'A', v, ttl]] : [[K.name, K.type, v, ttl]]; }
    function deleg(left) { var d = [['example', 'NS', '.example server', left + 's'], ['shop.example', 'NS', 'name server of shop.example', left + 's']]; if (cn) d.push(['cdn.example', 'NS', 'name server of cdn.example', left + 's']); return d; }
    var need = { a: 'The browser needs an IP address to connect to shop.example. What to look up is the A record (IPv4 address) of shop.example.', aaaa: 'The browser needs an IPv6 address to connect to shop.example over IPv6. What to look up is the AAAA record (IPv6 address) of shop.example.', cname: 'The browser needs an IP address to connect to www.shop.example. What to look up is the A record (IPv4 address) of www.shop.example.', mx: 'To send mail to shop.example, you need to know where the servers that receive mail for that domain are. What to look up is the MX record of shop.example.' }[c.q];
    var chg = { a: 'changed the address in the A record to ' + K.neu, aaaa: 'changed the address in the AAAA record to ' + K.neu, cname: 'changed the address in the A record of the canonical name (' + K.alias + ') to ' + K.neu, mx: 'changed the mail server in the MX record to ' + K.neu.slice(3) }[c.q];
    // the state of the caches at the start
    if (c.cache === 'os') { st.pc = recs(K.old, LEFT + 's'); st.rs = recs(K.old, LEFT + 's').concat(deleg(NS - AGO)); }
    if (c.cache === 'resolver') st.rs = recs(K.old, LEFT + 's').concat(deleg(NS - AGO));
    if (c.cache === 'expired') { st.pc = recs(K.old, 'TTL passed'); st.rs = recs(K.old, 'TTL passed').concat(deleg(NS - OLD)); }
    // 1. the cache of the PC
    if (c.cache === 'os') {
      msg('pc', '', 'In cache (' + LEFT + 's left)', 'good'); st.ans = show(K.old); st.src = 'PC\'s cache';
      push(need + ' First it looks at the cache of the PC (the place where the operating system and the browser remember answers they received earlier). There is an answer that was received when the same thing was asked ' + AGO + 's ago, and of the TTL of ' + TTL + 's, ' + LEFT + 's is left. It uses the answer from the cache as it is. No question goes out over the network.', 'good');
      if (c.changed) st.stale = true;
      if (c.changed) push('But a moment ago the administrator ' + chg + '. The only thing that changed is the value on the authoritative name server, and the PC has no way to know it. It asks again and gets the new value only after ' + LEFT + 's, when the TTL in its cache ends.', 'bad');
    } else {
      if (c.cache === 'expired') { msg('pc', '', 'Cached answer: TTL passed'); st.pc = []; push(need + ' First it looks at the cache of the PC. There was an answer received earlier, but it is from ' + OLD + 's ago, so the TTL of ' + TTL + 's has passed. An answer whose TTL has passed is not used and is discarded.'); }
      else { msg('pc', '', 'Not in cache'); push(need + ' First it looks at the cache of the PC (the place where the operating system and the browser remember answers they received earlier). ' + (c.cache === 'none' ? 'It is a name asked for the first time, so there is nothing.' : 'The PC has never asked for it, so there is nothing.')); }
      // 2. the recursive resolver
      msg('pc', 'rs', ask); st.pcq = 1;
      var intro2 = 'The PC asks the recursive resolver. A recursive resolver is a DNS server that looks for the answer on your behalf. It is usually run by an internet provider or a company, and its address is in the network settings. The resolver also looks at its own cache first. ';
      if (c.cache === 'resolver') {
        msg('rs', '', 'In cache (' + LEFT + 's left)', 'good');
        push(intro2 + 'Another user asked for the same thing ' + AGO + 's ago, so it has the answer, and ' + LEFT + 's of the TTL is left.', 'good');
        msg('rs', 'pc', 'Answer: ' + K.old + (K.type === 'MX' ? '' : ' (TTL ' + LEFT + ')'), 'good'); st.pc = recs(K.old, LEFT + 's'); st.ans = show(K.old); st.src = 'Resolver\'s cache';
        push('The resolver returns the answer from its cache right away, without asking the root server or the authoritative name server. The TTL written in the answer is not the original ' + TTL + 's but the ' + LEFT + 's that remain. The PC also remembers the answer only for those ' + LEFT + 's.', 'good');
        if (c.changed) st.stale = true;
        if (c.changed) push('But a moment ago the administrator ' + chg + '. While the TTL in its cache remains, the resolver does not ask the authoritative name server again, so every user of this resolver gets the old value for the remaining ' + LEFT + 's.', 'bad');
      } else {
        var chNote = c.changed ? ' This is the new value that the administrator changed a moment ago.' : '';
        if (c.cache === 'none') {
          msg('rs', '', 'Not in cache');
          push(intro2 + 'There is nothing. The only thing the resolver knows from the start is the addresses of the root servers.');
          msg('rs', 'root', ask); msg('root', 'rs', 'Referral: .example server'); st.upq++; path.push('root'); st.rs.push(['example', 'NS', '.example server', NS + 's']);
          push('Resolver → root server: The resolver sends the same question to the root server. The root server does not have the answer. Instead, it looks at the end of the name (.example) and gives the addresses of the servers responsible for names ending in .example (the TLD servers). A response like this, which tells the resolver which server to ask next, is a referral. Handing a part of the name space down to the servers below is called delegation.');
          msg('rs', 'tld', ask); msg('tld', 'rs', 'Referral: shop.example server'); st.upq++; path.push('.example'); st.rs.push(['shop.example', 'NS', 'name server of shop.example', NS + 's']);
          push('Resolver → .example server: It sends the same question again. This server does not have the answer either, and it gives the addresses of the name servers responsible for shop.example.');
        } else {
          msg('rs', '', 'Answer expired; delegation kept'); st.rs = deleg(NS - OLD);
          push(intro2 + 'The answer was deleted because its TTL had passed. But it still remembers the delegation information, "which name servers are responsible for shop.example", because its TTL is much longer (in this example ' + NS + 's, which is 2 days).');
        }
        var skip = c.cache === 'expired' ? ' The delegation information is in the cache, so it skips the root server and the .example server and asks directly.' : '';
        st.upq++; path.push('shop.example'); msg('rs', 'shop', ask);
        if (!cn) {
          msg('shop', 'rs', 'Answer: ' + (K.type === 'MX' ? 'MX ' + val : K.type + ' ' + val + ' (TTL ' + TTL + ')'), 'good'); st.rs = recs(val, TTL + 's').concat(st.rs);
          push('Resolver → authoritative name server of shop.example: This is the server that holds the original records of this domain.' + skip + ' It gives the answer: ' + K.name + ' ' + K.type + ' ' + val + ', TTL ' + TTL + 's.' + chNote, 'good');
        } else {
          msg('shop', 'rs', 'CNAME ' + K.alias); st.rs = [[K.name, 'CNAME', K.alias, TTL + 's']].concat(st.rs);
          push('Resolver → authoritative name server of shop.example: This is the server that holds the original records of this domain.' + skip + ' A CNAME record came back for a question about an A record: ' + K.name + ' CNAME ' + K.alias + ', TTL ' + TTL + 's. It means that ' + K.name + ' is an alias and its canonical name (the real name) is ' + K.alias + '. The address is not known yet.');
          if (c.cache === 'none') {
            msg('rs', 'tld', K.alias + ' A ?'); msg('tld', 'rs', 'Referral: cdn.example server'); st.upq++; path.push('.example'); st.rs.push(['cdn.example', 'NS', 'name server of cdn.example', NS + 's']);
            push('The resolver searches again from the start for the canonical name (' + K.alias + '). It learned which server is responsible for .example a moment ago, so it skips the root server and asks the .example server. It gets the address of the name server responsible for cdn.example.');
          }
          msg('rs', 'cdn', K.alias + ' A ?'); msg('cdn', 'rs', 'Answer: A ' + val + ' (TTL ' + TTL + ')', 'good'); st.upq++; path.push('cdn.example'); st.rs = [st.rs[0], [K.alias, 'A', val, TTL + 's']].concat(st.rs.slice(1));
          push('Resolver → authoritative name server of cdn.example: ' + (c.cache === 'expired' ? 'It searches again with the canonical name (' + K.alias + '). The delegation information for cdn.example is also in the cache, so it asks directly. ' : '') + 'It gives the answer: ' + K.alias + ' A ' + val + ', TTL ' + TTL + 's.' + chNote, 'good');
        }
        msg('rs', 'pc', 'Answer: ' + val + (K.type === 'MX' ? '' : ' (TTL ' + TTL + ')'), 'good'); st.pc = recs(val, TTL + 's'); st.ans = answer; st.src = 'Authoritative name server';
        push('The resolver puts the records it received in its own cache and returns the answer to the PC. For the next ' + TTL + 's, it answers anyone who asks the same thing from its cache.' + (c.cache === 'none' ? ' It also remembers the delegation information it learned on the way.' : '') + ' The PC also puts the answer it received in its cache for the TTL.' + (c.changed ? ' No cache held the old value, so the new value was reflected right away.' : ''), 'good');
      }
    }
    var stale = c.changed && cached;
    push(c.q === 'mx' ? 'Mail is sent to the ' + st.ans.slice(3) + ' server. The IP address of this name is looked up once more with an A record (the name server may also include it in the MX answer).' + (stale ? ' This is the old server from before the administrator changed it.' : '') : 'The browser connects to the address it received (' + (cn ? val : st.ans) + ').' + (stale ? ' This is the old address from before the administrator changed it.' : ''), stale ? 'bad' : 'good');
    var reflected = !c.changed ? 'Not changed' : cached ? 'Still the old value' : 'Reflected (new value)';
    if (c.cache === 'none') sum.push('No server has the answer for every name. A root server tells you which servers handle the last part of a name (.example, .com, .kr), those servers tell you the name server for each domain, and the original answer is held by the authoritative name server of that domain. The PC asks only one resolver, and the resolver does the step-by-step asking on its behalf.');
    if (cached) sum.push('An answer that has been received stays in the cache for the TTL, and during that time it is not asked for again. There are caches on the PC and on the resolver. Thanks to this, most lookups finish without reaching a root server.');
    if (c.cache === 'expired') sum.push('Once the TTL has passed, it asks again. Even so, it does not start from the root server again. This is because which name servers are responsible for the domain is remembered separately, with a longer TTL.');
    if (stale) sum.push('Even if you change a record, an answer that is already in a cache is used until its TTL ends. So each user gets the new value at a different time, and at the latest it takes as long as the TTL before the change. If you plan to move a server, shorten the TTL in advance, and keep the old server running for a while after the move.');
    if (c.changed && !cached) sum.push('This time no cache held the old value, so the new value was received right away.');
    sum.push({ a: 'An A record connects a name to an IPv4 address. It is the most basic record.', aaaa: 'An AAAA record connects a name to an IPv6 address. An IPv6 address is 128 bits, four times the length of an IPv4 address (32 bits), and the name of the record is A written four times, AAAA. One name can have both A and AAAA records.', cname: 'A CNAME record connects a name to another name, not to an address. When the side that owns the canonical name (a CDN or a hosting company) changes the server address, you do not need to fix your record. In exchange, the canonical name has to be looked up once more.', mx: 'An MX record tells you the name of the server that receives mail sent to the domain. The number in front is the priority, and when there are several records, the server with the smaller number is tried first.' }[c.q]);
    return { events: ev, summary: sum, answer: answer, path: path, cn: cn, row: [answer, st.src, st.pcq + '', st.upq + (path.length ? ' (' + path.join(' → ') + ')' : ''), reflected] };
  },
  render: function (v, sim, t, H, shown) {
    var last = shown[shown.length - 1], s = last ? last.snap : { msgs: [], pc: [], rs: [], pcq: 0, upq: 0, ans: '', src: '' }, c = sim.c;
    if (!last) H.text(v, 'Click Run to look for the answer in order, starting with the cache of the PC.');
    var ln = H.lanes(v);
    H.lane(ln, 'Where the answer came from', s.src || 'None yet', s.src ? (s.src === 'Authoritative name server' ? 'good' : 'wait') : 'none');
    var rows = function (list) { return list.length ? list.map(function (r) { return { cls: r[3] === 'TTL passed' ? 'gone' : '', cells: [r[0], r[1], r[2], r[3]] }; }) : [{ cells: ['(empty)', '', '', ''] }]; };
    H.table(v, ['Name', 'Type', 'Value', 'TTL left'], rows(s.pc), 'Cache of the PC');
    H.table(v, ['Name', 'Type', 'Value', 'TTL left'], rows(s.rs), 'Cache of the recursive resolver (NS is delegation information that says "which server is responsible for this name")');
    var kind = c.q === 'cname' ? 'CNAME' : this.CASES[c.q].type;
    H.table(v, ['Type', 'What it connects the name to', 'Example'], [['A', 'IPv4 address', 'shop.example → 203.0.113.10'], ['AAAA', 'IPv6 address', 'shop.example → 2001:db8::10'], ['CNAME', 'Another name (this name is an alias)', 'www.shop.example → shop.cdn.example'], ['MX', 'Name and priority of the server that receives mail', 'shop.example → 10 mail.shop.example']].map(function (r) { return { cells: [{ v: r[0], cls: r[0] === kind ? 'hot' : '' }, r[1], r[2]] }; }), 'Record types');
  },
  // Diagram: the PC, the recursive resolver, the root server, the .example server, and the authoritative name server are placed side by side, and the questions and answers between them are drawn from top to bottom. When the answer comes from a cache, the arrows end there.
  draw: function (P, sim, shown) {
    var last = shown[shown.length - 1], s = last ? last.snap : { msgs: [], pc: [], rs: [], pcq: 0, upq: 0, ans: '', src: '' };
    var actors = sim.cn ? [['pc', 'PC', 'wait'], ['rs', 'Resolver', 'wait'], ['root', 'Root'], ['tld', '.example'], ['shop', 'shop.example'], ['cdn', 'cdn.example']] : [['pc', 'PC', 'wait'], ['rs', 'Resolver', 'wait'], ['root', 'Root server'], ['tld', '.example'], ['shop', 'Authoritative']];
    var end = P.seq(actors, s.msgs.map(function (m) { return m.t ? { f: m.f, t: m.t, s: m.s, cls: m.cls } : { f: m.f, s: m.s, cls: m.cls }; }), { keep: Math.max(1, sim.events[sim.events.length - 1].snap.msgs.length) });
    P.box('cnt', 16, end + 14, 262, 34, { cls: 'plain', title: 'Questions sent', right: 'PC ' + s.pcq + ' · resolver ' + s.upq });
    P.box('ans', 286, end + 14, 378, 34, { cls: s.ans ? (s.stale ? 'bad' : 'good') : 'ghost', title: 'Answer received', right: s.ans || 'None yet' });
    P.size(680, end + 64);
    P.note('Each arrow is one question or one answer, and time flows from top to bottom. A box is the result of looking in the cache at that server. Resolver is the recursive resolver, and Authoritative is the authoritative name server that holds the original records of the domain (when a CNAME is involved, shop.example and cdn.example stand for the authoritative name servers of those domains). If the cache has the answer, the arrows end there and do not reach the servers on the right.');
  },
  assume: 'All 32 combinations were run with real DNS software and checked. Four Linux containers were placed on one Docker network. In the place of the authoritative name servers were four BIND 9.20 servers (each serving the root zone, the example. zone, the shop.example zone, or the cdn.example zone at its own address); in the place of the recursive resolver was Unbound 1.25; in the place of the PC\'s cache was dnsmasq 2.92 inside the PC container; and the asking side is Node.js 22\'s dns.Resolver, the same as the code on the screen. The remaining container is "another user" who asks the resolver directly with dig. The root server is not a real root server of the internet but a root zone made for this run, and the resolver was given only its address (root-hints). No external DNS was queried. For each combination, the resolver and the PC\'s cache were started fresh to empty them, and the resolver was made to fetch the list of root servers first (priming) before starting. tcpdump in the resolver container captured every DNS message exchanged while the last question was asked, and the number of times the PC asked the resolver, which name servers the resolver asked what and in which order, and whether the last answer had the authoritative answer flag (AA) were checked. For the combinations that change the record, the zone file on the authoritative name server was edited and reloaded. Time was scaled down to one tenth of the screen and actually waited out. The record TTL was 30 seconds, "120 seconds ago" was 12 seconds ago, "400 seconds ago" was 40 seconds ago, and the TTL of the delegation information (NS) stayed at 172800 seconds. The remaining TTL of an answer from a cache was 18 seconds (180 seconds on the screen), and an answer just received from the authoritative name server had 30 seconds (300 seconds on the screen). Some settings were changed to match the screen. Unbound\'s qname-minimisation was turned off. With the default (on, RFC 9156), the number and order of questions were the same, but the resolver asked the root server only for example. and the .example server only for shop.example, sending only part of the name. dnsmasq does not cache MX by default (asking the same MX question twice sent both to the resolver), so cache-rr=MX was added. This network has no IPv6, so Unbound\'s do-ip6 was turned off, and DNSSEC validation was not done. The DNS cache of the operating system differs from one operating system to another (the DNS Client service on Windows, systemd-resolved on Linux, and so on). Here dnsmasq played that role. Browsers and operating systems sometimes do not keep the TTL as it is and remember an answer for a shorter or longer time. The meaning of the records follows RFC 1035 sections 3.3 and 3.4.1 (A, CNAME, MX) and RFC 3596 (AAAA); looking up the canonical name again when a CNAME is found follows RFC 1034 section 3.6.2; the resolver\'s procedure follows RFC 1034 section 5.3.3; and the TTL of the cache follows RFC 1035 section 6.1.3. A resolver on the real internet does more, such as choosing one of several root servers and name servers and caching answers that say a name does not exist. All addresses are in ranges reserved for documentation.',
});
