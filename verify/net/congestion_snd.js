// "흐름 제어와 혼잡 제어" 대조의 보내는 쪽(리눅스 컨테이너 안에서 node로 실행).
// tcpdump로 나가는 데이터 세그먼트를 모두 적고, ss -ti를 5ms마다 읽어 커널의 cwnd, ssthresh, snd_wnd(상대가 알린 수신 윈도)를 적는다.
// 연결을 맺자마자 8MB를 한 번에 write해 보낼 것이 늘 남아 있게 한다. 결과는 JSON 한 줄.
// 사용: node congestion_snd.js 받는쪽주소 포트 실행ms
const net = require('net'), cp = require('child_process');
const [HOST, PORT, MS] = [process.argv[2], +process.argv[3], +process.argv[4]];
const td = cp.spawn('tcpdump', ['-i', 'eth0', '-n', '-tt', '-l', '-S', 'tcp and dst host ' + HOST + ' and dst port ' + PORT]);
let tdout = ''; td.stdout.on('data', d => tdout += d); td.stderr.on('data', () => {});
const samples = []; let stop = false, err = null;
function sample() {
  if (stop) return;
  cp.execFile('ss', ['-tin', 'dst', HOST + ':' + PORT], (e, o) => {
    const t = Date.now(), g = re => { const m = (o || '').match(re); return m ? +m[1] : null; };
    if (g(/cwnd:(\d+)/) !== null) samples.push([t, g(/cwnd:(\d+)/), g(/ssthresh:(\d+)/), g(/snd_wnd:(\d+)/), g(/unacked:(\d+)/) || 0]);
    setTimeout(sample, 5);
  });
}
setTimeout(() => {
  const s = net.connect(PORT, HOST);
  s.on('connect', () => { sample(); s.write(Buffer.alloc(8 << 20, 97)); setTimeout(() => { stop = true; s.destroy(); setTimeout(() => td.kill('SIGINT'), 300); }, MS); });
  s.on('error', e => { err = e.code; });
}, 700);
td.on('exit', () => {
  // 한 줄: 캡처 시각(ms), 데이터 길이, 순서 번호(절대값)
  const pk = tdout.split('\n').filter(l => / length (\d+)/.test(l) && +l.match(/ length (\d+)/)[1] > 0)
    .map(l => [+l.split(' ')[0] * 1000, +l.match(/ length (\d+)/)[1], +((l.match(/seq (\d+)/) || [])[1] || 0)]);
  console.log(JSON.stringify({ err, pk, samples }));
});
