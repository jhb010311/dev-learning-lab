Lab.register({
  id: 'congestion', nav: 'Flow control and congestion control', cat: 'Networking', mode: 'step',
  title: 'How does TCP decide how much to send at a time?',
  why: 'If the sender sends only at its own speed, the receiver\'s buffer or the queue of an intermediate router overflows and packets are discarded, and as everyone resends what was discarded, the path gets even more congested. TCP\'s flow control and congestion control let it reduce and increase the amount it sends by itself, according to the room the receiver announces and the state of the network that it guesses from loss, so that several connections share the same path.',
  use: 'The operating system\'s TCP does this on its own, so you do not handle it directly in Java code. That the speed is not at full for the first while when you send a large file to a faraway server over a new connection, and that the transfer speed drops greatly on a wireless network with frequent packet loss, come from this behavior. On a Linux server, you can change the congestion control method (CUBIC, BBR, and so on) with kernel settings.',
  intro: 'Even when TCP has a lot of data to send, it does not pour it all out at once. It sends only up to the smaller of two amounts: the amount the receiver can handle (the receive window) and the amount TCP estimates the network can handle (the congestion window). Respecting the first is flow control, and adjusting the second is congestion control.',
  terms: ['Flow control and congestion control', 'Receive window and congestion window', 'Slow start and congestion avoidance', 'TCP and UDP'],
  controls: [
    { id: 'loss', label: 'What happens on the way', type: 'select', value: 'dup', options: [['none', 'No loss'], ['dup', 'One segment is lost (detected by three duplicate ACKs)'], ['rto', 'Everything sent is lost (detected by a timeout)']] },
    { id: 'at', label: 'Round trip in which the loss happens', type: 'range', min: 3, max: 10, value: 6, step: 1, fmt: function (v) { return '#' + v; }, show: function (c) { return c.loss !== 'none'; } },
    { id: 'ssth', label: 'Initial slow start threshold (ssthresh)', type: 'select', value: '8', options: [['8', '8 segments'], ['16', '16 segments'], ['64', '64 segments (large enough)']] },
    { id: 'rwnd', label: 'Receive window of the receiver', type: 'select', value: '64', options: [['64', '64 segments'], ['12', '12 segments'], ['6', '6 segments (the receiver is slow)']] },
  ],
  fix: function (c) { return c.loss === 'none' && +c.at !== 6 ? { at: 6 } : null; },
  presets: [
    { t: 'Default settings', q: 'With a threshold of 8 segments and a receive window of 64 segments, how does the amount sent change when one segment is lost in round trip #6?', d: 'The window doubles until it reaches the threshold, then grows by one, and when a loss is detected it is cut in half.', v: { loss: 'dup', at: 6, ssth: '8', rwnd: '64' } },
    { t: 'The same loss, detected by a timeout', q: 'What if, instead of one segment, everything sent is lost and detected by a timeout?', d: 'It starts again from 1 segment, not from half.', v: { loss: 'rto', at: 6, ssth: '8', rwnd: '64' } },
    { t: 'With no loss', q: 'What if nothing is lost on the way?', d: 'It doubles up to the threshold, and after that keeps growing by one.', v: { loss: 'none', at: 6, ssth: '8', rwnd: '64' } },
    { t: 'When the receiver is slow', q: 'What if nothing is lost, the initial slow start threshold is 16 segments, and the receive window is 6 segments?', d: 'Even if the congestion window grows, it sends only up to the receive window of 6 segments.', v: { loss: 'none', at: 6, ssth: '16', rwnd: '6' } },
    { t: 'With a very large threshold', q: 'What if the loss happens in round trip #7 and the initial slow start threshold is 64 segments?', d: 'Slow start keeps doubling until it meets a loss.', v: { loss: 'dup', at: 7, ssth: '64', rwnd: '64' } },
    { t: 'A loss with a receive window of 12 segments', q: 'What if the loss happens in round trip #8, the initial threshold is 16 segments, and the receive window is 12 segments?', d: 'In RFC 5681, half is taken not of the congestion window but of the amount actually sent.', v: { loss: 'dup', at: 8, ssth: '16', rwnd: '12' } },
  ],
  code: function (c) {
    var s = '// The rules of RFC 5681, expressed in units of segments. This is done by TCP in the operating system, not by the program\nlet cwnd = 1;                  // congestion window: the amount the sender estimates the network can handle. It starts at 1 segment\nlet ssthresh = ' + c.ssth + ';' + (String(c.ssth).length < 2 ? ' ' : '') + '             // slow start threshold: grow fast up to here, and carefully beyond it\nlet acked = 0;                 // number of ACKs counted in congestion avoidance\nconst rwnd = ' + c.rwnd + ';' + (String(c.rwnd).length < 2 ? ' ' : '') + '               // receive window: the room the receiver reported in its ACKs\n\nfunction canSend() {           // the amount that can be sent at one time\n  return Math.min(cwnd, rwnd); // the smaller of the two\n}\nfunction onAck() {             // each time one ACK arrives for new data\n  if (cwnd < ssthresh) cwnd += 1;                        // slow start: doubles in one round trip\n  else if (++acked >= cwnd) { acked = 0; cwnd += 1; }    // congestion avoidance: 1 segment per round trip\n}';
    if (c.loss === 'dup') s += '\nfunction onThreeDuplicateAcks(flight) {   // the same ACK three times = one segment was lost\n  ssthresh = Math.max(Math.floor(flight / 2), 2);       // half of the amount sent\n  cwnd = ssthresh;  acked = 0;                           // continue from half\n}';
    if (c.loss === 'rto') s += '\nfunction onTimeout(flight) {              // no ACK before the retransmission timer expired\n  ssthresh = Math.max(Math.floor(flight / 2), 2);       // half of the amount sent\n  cwnd = 1;  acked = 0;                                  // start again from 1 segment (slow start)\n}';
    return s;
  },
  label: function (c) { return (c.loss === 'none' ? 'No loss' : (c.loss === 'dup' ? 'One segment lost' : 'Everything lost (timeout)') + ' in round trip ' + c.at) + ' · ssthresh ' + c.ssth + ' · receive window ' + c.rwnd; },
  columns: ['Amount sent in each round trip', 'Slow start threshold right after the loss', 'Congestion window right after the loss', 'Total sent in 12 round trips', 'Round trips blocked by the receive window'],
  ROUNDS: 12,
  // It is calculated one round trip at a time. It assumes that as many ACKs come back as segments were sent in that round trip, and applies them all at once with a formula.
  rounds: function (c) {
    var loss = c.loss, at = +c.at, rwnd = +c.rwnd, cwnd = 1, ssth = +c.ssth, acked = 0, out = [];
    for (var r = 1; r <= this.ROUNDS; r++) {
      var flight = Math.min(cwnd, rwnd), o = { r: r, cwnd: cwnd, ssth: ssth, rwnd: rwnd, flight: flight, phase: cwnd < ssth ? 'ss' : 'ca', capped: rwnd < cwnd, lost: loss !== 'none' && r === at, need: 0, grew: false };
      if (o.lost) {
        ssth = Math.max(Math.floor(flight / 2), 2); cwnd = loss === 'dup' ? ssth : 1; acked = 0; o.phase = 'loss';
      } else if (cwnd < ssth) {
        var need = ssth - cwnd;
        if (flight <= need) cwnd += flight; else { cwnd = ssth; acked += flight - need; o.need = need; }
        o.grew = true;
      } else {
        acked += flight;
        if (acked >= cwnd) { acked -= cwnd; cwnd += 1; o.grew = true; }
      }
      o.nextCwnd = cwnd; o.nextSsth = ssth; out.push(o);
    }
    return out;
  },
  simulate: function (c) {
    var R = this.rounds(c), ev = [], sum = [], rows = [], st = { rows: rows, cwnd: 1, ssth: +c.ssth }, total = 0, capped = 0, hit = null, firstCap = true, told = {};
    function push(s, k) { ev.push({ s: s, k: k, snap: JSON.parse(JSON.stringify(st)) }); }
    R.forEach(function (o) {
      total += o.flight; if (o.capped) capped++;
      var head = 'Round trip ' + o.r + ': ' + (o.r === 1 ? 'the congestion window is ' + seg(o.cwnd) + ' and the receive window is ' + seg(o.rwnd) + '. It sends ' + seg(o.flight) + ', the amount of the congestion window, which is the smaller of the two.' : 'the congestion window is ' + seg(o.cwnd) + ' and the receive window is ' + seg(o.rwnd) + (o.cwnd === o.rwnd ? '. The two are the same, so it sends ' : '. The smaller is the ' + (o.capped ? 'receive window, so it sends ' : 'congestion window, so it sends ')) + seg(o.flight) + '.');
      if (o.r === 1) head += ' Right after the connection is established, it does not know how much the network can handle, so it starts from 1 segment.';
      if (o.capped && firstCap) { head += ' Even if the congestion window has room, it does not send more than the receiver can handle. This is flow control.'; firstCap = false; }
      rows.push({ r: o.r, phase: o.phase, cwnd: o.cwnd, rwnd: o.rwnd, flight: o.flight, ssth: o.ssth, capped: o.capped });
      if (o.lost) {
        hit = o; told = {};
        push(head + (c.loss === 'dup' ? ' But the first segment was lost on the way. For every segment that arrives after it, the receiver repeats the same ACK, which says "I am still waiting for the segment before this one."' : ' But the network became so congested that everything that was sent was lost. No ACK comes back, and the retransmission timer expires.'), 'bad');
        st.cwnd = o.nextCwnd; st.ssth = o.nextSsth;
        push(c.loss === 'dup' ? 'Three duplicate ACKs have arrived. The sender does not wait for the timer and sends the lost segment again right away (fast retransmit). It treats the loss as a sign that the network is congested. It lowers the slow start threshold to ' + seg(o.nextSsth) + ', half of the ' + seg(o.flight) + ' it just sent, and it also reduces the congestion window to ' + seg(o.nextCwnd) + '. ACKs are still arriving, so it concludes that the path is not completely blocked and does not lower the window all the way to 1 segment.' : 'A timeout. No ACK came back at all, so it concludes that the network is severely congested. It lowers the slow start threshold to ' + seg(o.nextSsth) + ', half of the ' + seg(o.flight) + ' it just sent, and returns the congestion window to 1 segment, starting over from slow start.', 'hot');
        return;
      }
      var tail;
      if (o.phase === 'ss') tail = (told.ss ? ' Slow start continues. ' : ' The congestion window is smaller than the slow start threshold of ' + seg(o.ssth) + ', so this is slow start. The window grows by 1 segment each time an ACK comes back. ') + (o.need ? 'For the first ' + ack(o.need) + ', the window grows by 1 segment per ACK and reaches the slow start threshold of ' + seg(o.ssth) + ', and from there it moves on to congestion avoidance.' : 'It receives ' + ack(o.flight) + ', and the window becomes ' + seg(o.nextCwnd) + '.' + (o.flight === o.cwnd ? ' That is a doubling in one round trip.' : ' Fewer ACKs came back than the congestion window, so it does not grow all the way to double.'));
      else tail = (told.ca ? ' Congestion avoidance continues. ' : ' The congestion window is at least the slow start threshold of ' + seg(o.ssth) + ', so this is congestion avoidance. Now the window grows by 1 segment only after as many ACKs as the congestion window have arrived. ') + (o.grew ? 'In this round trip it becomes ' + seg(o.nextCwnd) + '.' + (o.capped || told.ca ? '' : ' It grows by 1 segment per round trip, carefully.') : 'Only ' + ack(o.flight) + ' came back in this round trip, so it stays the same for now.');
      st.cwnd = o.nextCwnd; st.ssth = o.nextSsth;
      told[o.phase] = true;
      push(head + tail, o.phase === 'ca' ? 'good' : '');
    });
    var flights = R.map(function (o) { return o.flight; });
    function seg(n) { return n + (n === 1 ? ' segment' : ' segments'); } function ack(n) { return n + (n === 1 ? ' ACK' : ' ACKs'); } if (hit && c.loss === 'dup') sum.push('When the loss is detected by three duplicate ACKs, the slow start threshold and the congestion window are reduced to half of the amount sent (' + seg(hit.nextSsth) + '), and the window grows by one again from there. It grows, and when it meets a loss it is reduced, over and over, so if you draw the amount sent, it forms a sawtooth.');
    if (hit && c.loss === 'rto') sum.push('When the loss is detected by a timeout, the congestion window is returned to 1 segment. It doubles again up to the slow start threshold (' + seg(hit.nextSsth) + '), and after that it grows by one. If the same loss had been detected by three duplicate ACKs, ' + this.rounds({ loss: 'dup', at: c.at, ssth: c.ssth, rwnd: c.rwnd }).reduce(function (a, o) { return a + o.flight; }, 0) + ' segments would have been sent in twelve round trips. The timeout backs off further.');
    if (!hit) sum.push('With no loss, the window climbs quickly to the slow start threshold in slow start, and then keeps growing little by little in congestion avoidance. The sender cannot know the limit of the network in advance, so it finds the limit by growing until a loss happens.');
    if (capped) sum.push('The receive window was smaller than the congestion window in ' + capped + (capped === 1 ? ' round trip' : ' round trips') + '. In those, however large the congestion window was, only as much as the receive window was sent. Flow control protects the receiver and congestion control protects the network in between; they are different mechanisms, and the amount actually sent is decided by the smaller of the two.');
    else sum.push('In this setting, the receive window was always ample, so the congestion window decided the amount sent.');
    if (hit && hit.capped) sum.push('Under the rules of RFC 5681, the slow start threshold after the loss is not half of the congestion window (' + seg(hit.cwnd) + ') but half of the amount actually sent (' + seg(hit.flight) + '). This is because while the sender was held back by the receive window, it never actually sent as much as the congestion window. Reno in Linux halves the congestion window at that moment rather than the amount sent, so in a real run this value comes out differently.');
    return { events: ev, summary: sum, R: R, top: Math.max.apply(null, R.map(function (o) { return o.cwnd; })),
      row: [flights.join(' '), hit ? seg(hit.nextSsth) : 'No loss', hit ? seg(hit.nextCwnd) : 'No loss', seg(total), capped + (capped === 1 ? ' round trip' : ' round trips')] };
  },
  render: function (v, sim, t, H, shown) {
    var last = shown[shown.length - 1], s = last ? last.snap : null;
    function seg(n) { return n + (n === 1 ? ' segment' : ' segments'); } if (!s) { H.text(v, 'Click Run to go through one round trip at a time. A segment is one piece of data that TCP sends at a time.'); return; }
    H.counters(v, [[seg(s.cwnd), 'Congestion window (next round trip)']]);
    var name = { ss: 'Slow start', ca: 'Congestion avoidance', loss: 'Loss' };
    H.table(v, ['Round trip', 'Phase', 'Congestion window', 'Receive window', 'Sent', 'Slow start threshold'], s.rows.map(function (r) { return { cells: [String(r.r), { v: name[r.phase], cls: r.phase === 'loss' ? 'bad' : r.phase === 'ca' ? 'good' : '' }, String(r.cwnd), String(r.rwnd), { v: String(r.flight), cls: r.capped ? 'hot' : '' }, String(r.ssth)] }; }), 'Values for each round trip (a yellow cell is an amount blocked by the receive window)');
  },
  // Diagram: a bar chart with the round trip number on the horizontal axis and the number of segments on the vertical axis. A colored bar is the amount sent in that round trip, a dashed bar is the congestion window, and the horizontal lines are the slow start threshold and the receive window.
  draw: function (P, sim, shown) {
    var last = shown[shown.length - 1], s = last ? last.snap : { rows: [], cwnd: 1, ssth: +sim.c.ssth }, top = sim.top, base = 252, full = 186, rwnd = +sim.c.rwnd;
    function hOf(x) { return Math.max(3, Math.round(x / top * full)); }
    P.size(680, 284);
    P.text('ya', 16, 24, 'Segments (the top is ' + top + ')', { cls: 'mut' });
    for (var r = 1; r <= 12; r++) P.text('x' + r, 64 + (r - 1) * 52, 272, String(r), { cls: 'mut', anchor: 'middle' });
    P.box('axis', 40, base, 624, 2, { cls: 'plain' });
    if (s.ssth <= top) { P.box('ssl', 40, base - hOf(s.ssth) - 1, 624, 2, { cls: 'hot' }); }
    P.text('sst', 664, 24, 'Slow start threshold ' + s.ssth + (s.ssth > top ? ' (above the chart)' : ' (yellow line)'), { anchor: 'end' });
    if (rwnd <= top) P.box('rwl', 40, base - hOf(rwnd) - 1, 624, 2, { cls: 'wait' });
    P.text('rwt', 664, 44, 'Receive window ' + rwnd + (rwnd > top ? ' (above the chart)' : ' (blue line)'), { cls: 'mut', anchor: 'end' });
    s.rows.forEach(function (o, k) {
      var x = 44 + k * 52, h = hOf(o.flight), cur = k === s.rows.length - 1;
      if (o.capped) P.box('g' + o.r, x, base - hOf(o.cwnd), 40, hOf(o.cwnd), { cls: 'ghost' });
      P.box('b' + o.r, x, base - h, 40, h, { cls: (o.phase === 'loss' ? 'bad' : o.phase === 'ca' ? 'good' : 'wait') + (cur ? ' now' : '') });
      P.text('n' + o.r, x + 20, base - (o.capped ? hOf(o.cwnd) : h) - 5, o.capped ? o.flight + '/' + o.cwnd : String(o.flight), { anchor: 'middle', bold: cur });
    });
    if (!s.rows.length) P.text('hint', 352, 150, 'Click Run to get one bar for each round trip', { cls: 'mut', anchor: 'middle' });
    P.note('Each bar is the amount sent in one round trip. A blue bar is slow start, a green bar is congestion avoidance, and a red bar is the round trip in which the loss happened. A dashed bar is the part of the congestion window that could not be used because of the receive window, and the number then is "sent/congestion window."');
  },
  assume: 'This is a model of the concept that follows the rules of RFC 5681. Every combination of settings (153, with the round trip of the loss set to every value from the 3rd to the 10th) was run twice with the TCP of a real Linux kernel (6.18, two Docker Linux containers) and checked. For the run, the congestion control of the sending container was changed to reno (the default is cubic), the initial congestion window was set to 1 segment (default 10 segments), the initial slow start threshold was set with a route setting to 8, 16, or 64 segments (by default none is set), and tail loss probe (TLP) was turned off (with it on, there is an extra round trip that sends one segment before the timeout). The receiver fixed its receive window with TCP_WINDOW_CLAMP, the round trip time was made 200 ms with tc netem, and the loss was made by iptables on the receiving side dropping the first segment or all segments of that round trip. The number of segments was measured with tcpdump, and the congestion window and threshold with ss -ti. For the nine settings with no loss, all five cells of the result table matched the run both times. For the 144 settings with a loss, only 18 matched in all five cells, and the differences come from Linux behaving differently from the standard rules. In the round trip after a loss is detected through duplicate ACKs, Linux sends a reduced amount during fast recovery (Linux uses PRR, RFC 6937), and it sends with the reduced congestion window only from the round trip after that, so it starts growing one round trip later than the model. Reno in Linux sets the threshold to half of the congestion window at that moment rather than half of the amount sent, so in settings held back by the receive window, the threshold differed from the model. After a timeout, there was one more round trip that sent 2 segments before it grew (the cause was not checked; F-RTO, RFC 5682, is the likely reason). While held back by the receive window, the kernel\'s congestion window did not keep growing as in the model. For some of the settings with a loss, even the two runs gave different values per round trip (for example, an ACK arrived late and the segments of one round trip were split into two bursts), and there are five settings in which all twelve round trips could not be measured. So the numbers after a loss are values calculated with the rules of RFC 5681, not values from real Linux. The rules followed are that the amount that can be sent is the smaller of the two windows (RFC 5681 section 3.1), equation (2) for slow start and the recommended method for congestion avoidance (section 3.1), equation (4) for the threshold after a loss (section 3.1), 1 segment after a timeout (section 3.1), and the value after fast recovery that follows three duplicate ACKs (section 3.2). Simplifications: sizes are counted in segments rather than bytes, and halves are rounded down. It assumes one ACK per segment and a receive window that does not change, and it leaves out what happens during fast recovery. The standard recommends an initial threshold that is large enough, and 8 and 16 are values chosen to show the change. The default algorithm of Linux and Windows is CUBIC (RFC 9438), so its growth curve and reduction ratio differ from this model.',
});
