Lab.register({
  id: 'ratelimit', nav: 'Rate limiting', cat: 'High traffic', mode: 'step',
  title: 'Three meanings of "accept only 5 requests per second"',
  why: 'If the number of requests is not limited, when requests beyond the processing capacity pile up, threads and DB connections run out, and all requests become slow or fail together. Rate limiting counts requests at the entrance and returns those over the limit with 429 before work starts, so that the requests that were accepted are still processed properly.',
  use: 'It is used on public APIs to set the number of calls per minute for each API key or user, and in places where repeated attempts must be blocked, such as login or sending verification text messages. When there are several servers, the counts each one has taken do not add up, so counting is done together in a shared store such as Redis or in an API gateway (Spring Cloud Gateway\'s RequestRateLimiter filter provides a token bucket implementation that counts with Redis).',
  intro: 'When requests arrive all at once, the server rejects some of them to protect itself (429 Too Many Requests). Even the same limit of "5 requests per second" lets different requests through, depending on how you count.',
  terms: ['Rate limiting', 'HTTP status codes', 'API gateway'], ranks: ['traffic', 'msa'],
  controls: [
    { id: 'algo', label: 'How requests are counted', type: 'select', value: 'fixed', options: [['fixed', 'Fixed window (the counter resets exactly on every second)'], ['sliding', 'Sliding window (the number of requests in the last 1 second)'], ['bucket', 'Token bucket (5 tokens, refilled at 5 per second)']] },
    { id: 'pat', label: 'Shape of the incoming requests', type: 'select', value: 'edge', options: [['even', 'Evenly (8 per second)'], ['edge', 'Piled up at a window boundary (10 requests between 0.8 and 1.2 seconds)'], ['burst', 'All at one instant (12 requests at the same time, at 2 seconds)']] },
  ],
  presets: [
    { t: 'Default settings', q: 'What happens when 10 requests arrive between 0.8 and 1.2 seconds at a fixed window that accepts 5 requests per second?', d: 'A fixed window. All 10 requests pass within 0.4 seconds, on both sides of the boundary.', v: { algo: 'fixed', pat: 'edge' } },
    { t: 'The same requests with a sliding window', q: 'What if you count the same requests with a sliding window?', d: 'No 1-second span lets through more than 5 requests.', v: { algo: 'sliding', pat: 'edge' } },
    { t: 'A sudden burst with a token bucket', q: 'What if you switch to a token bucket and 12 requests arrive at the same time, at 2 seconds?', d: 'As many requests as there are saved tokens pass at once.', v: { algo: 'bucket', pat: 'burst' } },
    { t: 'Evenly, 8 per second', q: 'What if a fixed window receives requests evenly, 8 per second?', d: '3 requests over the limit are rejected every second.', v: { algo: 'fixed', pat: 'even' } },
    { t: 'Even requests with a token bucket', q: 'What if you switch to a token bucket and requests arrive evenly, 8 per second?', d: 'Requests keep passing at the speed at which tokens are refilled.', v: { algo: 'bucket', pat: 'even' } },
  ],
  code: function (c) {
    return '// Only lines inside a method are shown (declarations and imports omitted; tooManyRequests is an example method)\n' + this.codeBody(c);
  },
  codeBody: function (c) {
    if (c.algo === 'fixed') return '// redis is a Jedis client object that sends commands to a Redis server (its method names match the Redis commands INCR and EXPIRE)\n// Fixed window: key = user + the current second\nString key = "rate:" + userId + ":" + (now / 1000);\nlong count = redis.incr(key);            // add 1 to the request count of this second\nif (count == 1) redis.expire(key, 1);    // disappears after 1 second\nif (count > 5) return tooManyRequests(); // 429';
    if (c.algo === 'sliding') return '// redis is a Jedis client object that sends commands to a Redis server (eval sends the Redis command EVAL)\n// Sliding window: record the time of every request that passed in the last 1 second\n// Deleting, counting, and recording are sent as one Lua script. Redis does not run any other command while it runs one script\nString script =\n    "redis.call(\'ZREMRANGEBYSCORE\', KEYS[1], 0, ARGV[1] - 1000) "   // delete records older than 1 second\n    + "if redis.call(\'ZCARD\', KEYS[1]) >= 5 then return 0 end "     // return 0 if there are already 5\n    + "redis.call(\'ZADD\', KEYS[1], ARGV[1], ARGV[2]) return 1";     // record this request and return 1\nString key = "rate:" + userId;\nObject passed = redis.eval(script, List.of(key), List.of(String.valueOf(now), requestId));\nif ((Long) passed == 0) return tooManyRequests();   // 429';
    return '// Token bucket: capacity 5, refilled at 5 per second\nBucket bucket = Bucket.builder()\n    .addLimit(limit -> limit.capacity(5)\n        .refillGreedy(5, Duration.ofSeconds(1)))\n    .build();\n\nif (!bucket.tryConsume(1)) return tooManyRequests();   // 429 if there is no token';
  },
  label: function (c) { return { fixed: 'Fixed window', sliding: 'Sliding window', bucket: 'Token bucket' }[c.algo] + ' · ' + { even: 'evenly, 8 per second', edge: 'piled up at the boundary', burst: 'all at one instant' }[c.pat]; },
  columns: ['Passed', 'Rejected (429)', 'Most requests passed in any 1-second span'],
  times: function (pat) {
    var t = [], i;
    if (pat === 'even') for (i = 0; i < 24; i++) t.push(Math.round(i * 125) / 1000);
    if (pat === 'edge') { for (i = 0; i < 5; i++) t.push(0.8 + i * 0.04); for (i = 0; i < 5; i++) t.push(1.02 + i * 0.04); for (i = 0; i < 4; i++) t.push(2.2 + i * 0.2); }
    if (pat === 'burst') { for (i = 0; i < 3; i++) t.push(0.3 + i * 0.5); for (i = 0; i < 12; i++) t.push(2); t.push(2.3, 2.6, 2.9); }
    return t.map(function (x) { return Math.round(x * 1000) / 1000; });
  },
  simulate: function (c) {
    var L = 5, ts = this.times(c.pat), ev = [], res = [], sum = [], win = {}, log = [], tokens = L, lastT = 0, fmt = function (x) { return (Math.round(x * 100) / 100).toFixed(2); };
    function push(s, k) { ev.push({ s: s, k: k, snap: { res: res.slice() } }); }
    ts.forEach(function (t, i) {
      var ok, why;
      if (c.algo === 'fixed') { var w = Math.floor(t); win[w] = (win[w] || 0) + 1; ok = win[w] <= L; why = 'The counter for the window starting at ' + w + 's is ' + win[w] + (ok ? '. That is 5 or less, so it passes.' : '. That is over 5, so it is rejected.'); }
      if (c.algo === 'sliding') { log = log.filter(function (x) { return x > t - 1 + 1e-9; }); ok = log.length < L; why = 'Requests that passed in the previous second: ' + log.length + '. ' + (ok ? 'That is fewer than 5, so it passes.' : 'That is already 5, so it is rejected.'); if (ok) log.push(t); }
      if (c.algo === 'bucket') { tokens = Math.min(L, tokens + (t - lastT) * L); lastT = t; ok = tokens >= 1 - 1e-9; why = 'Tokens in the bucket: ' + (Math.floor(tokens * 10 + 1e-6) / 10) + '. ' + (ok ? 'One is used and the request passes.' : 'There is less than 1 token, so it is rejected.'); if (ok) tokens -= 1; }
      res.push({ t: t, ok: ok });
      push('Request #' + (i + 1) + ' at ' + fmt(t) + 's: ' + why, ok ? '' : 'bad');
    });
    var pass = res.filter(function (r) { return r.ok; }), rej = res.length - pass.length, peak = 0;
    pass.forEach(function (p) { var n = pass.filter(function (q) { return q.t >= p.t - 1e-9 && q.t < p.t + 1 - 1e-9; }).length; if (n > peak) peak = n; });
    if (c.algo === 'fixed') sum.push(peak > L ? 'A fixed window resets its counter to 0 at every whole second, so if requests pile up just before and just after a boundary, up to twice the limit passes in a short time. It is the simplest to implement and uses little memory, but it has this gap.' : 'A fixed window is simple to implement. If requests pile up at a window boundary, up to twice the limit can pass for a moment.');
    if (c.algo === 'sliding') sum.push('A sliding window never lets through more than 5 requests in any 1-second span, so it is the most accurate. In exchange, it has to record the time of every request, which takes more memory and more computation. The code on the screen sends deleting, counting, and recording as one Lua script because, when they are sent as three separate commands, other requests get in between the counting command and the recording command. When code that sends the commands separately handled 12 simultaneous requests starting from no records, 20 times over, more than the limit of 5 passed in 13 of the 20 runs (11 at most).');
    if (c.algo === 'bucket') sum.push('A token bucket saves up the tokens that were not used, up to its capacity, and when requests pile up it lets that many through at once. After that, requests pass only at the speed at which tokens are refilled (5 per second). Use it when you want to allow some bursts while keeping the average rate.');
    sum.push('When you reject a request, it is good to send the 429 status code together with when the client may try again (the Retry-After header). If there are several servers, keep the counter in a shared store such as Redis so that the limit does not grow with the number of servers.');
    return { events: ev, summary: sum, n: res.length, row: ['' + pass.length, '' + rej, '' + peak] };
  },
  render: function (v, sim, t, H, shown) {
    var last = shown[shown.length - 1], res = last ? last.snap.res : [], ok = res.filter(function (r) { return r.ok; }).length;
    H.counters(v, [[res.length + ' / ' + sim.n, 'Requests arrived / all to be sent'], [ok, 'Passed'], [res.length - ok, 'Rejected (429)']]);
    [0, 1, 2].forEach(function (sec) { var it = res.filter(function (r) { return Math.floor(r.t) === sec; }); H.title(v, 'Requests that arrived between ' + sec + 's and ' + (sec + 1) + 's'); H.slots(v, it.map(function (r, i) { return [r.t.toFixed(2), (r.ok ? 'd' : 'r') + (r === res[res.length - 1] ? ' now' : '')]; }), 'None', true); });
    H.text(v, 'The number in each cell is the arrival time (in seconds). Green passed and red was rejected.');
  },
  // Diagram: the arrived requests are drawn as dots on a time axis. Requests that arrive at the same time stack upward.
  draw: function (P, sim, shown) {
    var last = shown[shown.length - 1], res = last ? last.snap.res : [], ok = res.filter(function (r) { return r.ok; }).length, count = {}, algo = sim.c.algo;
    P.size(680, 300);
    [0, 1, 2].forEach(function (sec) { P.region('w' + sec, 16 + sec * 218, 16, 212, 220, sec + 's to ' + (sec + 1) + 's'); });
    res.forEach(function (r, i) { var slot = Math.round(r.t * 20), kth = count[slot] = (count[slot] || 0) + 1, x = 20 + Math.min(r.t, 2.99) / 3 * 640 - 5; P.box('rq' + i, Math.max(18, Math.min(652, x)), 226 - kth * 14, 11, 11, { cls: (r.ok ? 'good' : 'bad') + (i === res.length - 1 ? ' now' : '') }); });
    P.box('ok', 16, 250, 318, 34, { cls: 'good', title: 'Passed', right: ok + (ok === 1 ? ' request' : ' requests') });
    P.box('no', 346, 250, 318, 34, { cls: res.length - ok ? 'bad' : 'ghost', title: 'Rejected (429)', right: (res.length - ok) + (res.length - ok === 1 ? ' request' : ' requests') });
    P.note('Each dot is one request, and time flows from left to right. Green passed and red was rejected. ' + (algo === 'fixed' ? 'A fixed window resets its counter to 0 at the dotted boundary, so requests piled up on both sides of the boundary can pass up to twice the limit.' : algo === 'sliding' ? 'A sliding window counts "from now back to 1 second ago", regardless of the dotted boundary.' : ''));
  },
  assume: 'The limit is fixed at 5 requests per second. The sliding window records the time of every request that passed (a sliding window log), and the token bucket is refilled as time passes, the way refillGreedy of Bucket4j does it. A real service counts separately for each user, IP address, or API key. Java and Spring provide no API of their own for the fixed window and the sliding window, so the code shows them written by hand with Redis commands. The code on the screen was put into method bodies as it is and the nine combinations were run on Redis 8.10.2, Jedis 8.1.0, and Bucket4j 8.23.0 (verify/spring/ratelimit_probe.out.txt; the Java program ran in a container on the same Docker network as Redis). When the code on the screen was run as it is (now is System.currentTimeMillis(), and Bucket4j uses its default clock) ten times, sending the requests at the times on the screen, the result table matched the screen in all ten runs for all nine combinations, and whether each request passed or was rejected also matched in all ten runs for eight combinations. Only in the combination of the sliding window with requests arriving evenly, 4 to 6 requests were passed or rejected the other way round from the screen in four of the ten runs (the number that passed was the same, 15). This combination has moments when two requests are exactly 1 second apart (such as 0 seconds and 1 second), so if the request 1 second earlier was handled 1 to 2 milliseconds late, its record has not been deleted yet. The screen calculates as if each request is handled exactly at its time. So the code was also run with the request times on the screen given to the now in the code and to the clock of Bucket4j (one line, withCustomTimePrecision, was added to Bucket4j to replace its clock), and then, for all nine combinations, whether each request passed and the counter value, the number of records, and the number of tokens (the integer part) matched the screen. When the 12 requests that arrive at one moment were handled at the same time by 12 threads, each with its own connection, the number that passed was the same. With code that sends the sliding window as three separate commands instead of one Lua script, handling 12 simultaneous requests starting from no records was repeated 20 times, and more than the limit of 5 passed in 13 of the 20 runs (11 at most). No HTTP server was started and the code on the screen was called directly, so the part that really sends a 429 response was not run (tooManyRequests is an example method).',
});
