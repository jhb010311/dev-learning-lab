// "계층 구조와 캡슐화" 실습의 모형 결과를 실제 리눅스 커널이 내보낸 프레임을 tcpdump로 잡아 잰 결과(layers_probe.out.txt)와 대조한다.
// 잡힌 프레임에는 FCS가 없으므로(veth에는 FCS가 없고, 실제 랜카드도 FCS를 하드웨어에서 붙이고 떼어 패킷 분석 도구에 보이지 않는다) 프레임마다 IEEE 802.3의 FCS 4바이트를 더해 "전선으로 나간 크기"를 만든다.
// 조합마다 여러 번 실행한 줄이 모두 모형과 같아야 일치로 센다. "# 기본 설정" 줄(리눅스 기본값 tcp_timestamps=1)은 대조하지 않고 차이만 보여 준다.
// 사용: node verify/net/cmp_layers.js
const fs = require('fs'), path = require('path');
const { load, combos } = require('../model_rows.js');
const lesson = load('layers');
const text = fs.readFileSync(path.join(__dirname, 'layers_probe.out.txt'), 'utf8');
const FCS = 4;
const parse = v => Object.fromEntries(v.split('|').map(x => { const i = x.indexOf('='); return [x.slice(0, i), x.slice(i + 1)]; }));
const runs = {}, deflt = {};
for (const l of text.split(/\r?\n/)) {
  const m = l.match(/^(# 기본 설정\(tcp_timestamps=1\) )?(\d+\|\d+) => (.*)$/); if (!m) continue;
  (m[1] ? deflt : runs)[m[2]] = (m[1] ? [] : runs[m[2]] || []).concat([parse(m[3])]);
}
// 실행에서 잡은 것만으로 결과 표의 다섯 칸을 만든다
function row(r) {
  const segs = r.segs.split(',').map(Number), frames = r.frames.split(',').map(Number), n = segs.length;
  const per = frames[0] - segs[0] + FCS, over = frames.reduce((a, f, i) => a + f - segs[i] + FCS, 0), total = frames.reduce((a, f) => a + f + FCS, 0);
  return { row: [r.mss_opt + '바이트', n + '개', segs[n - 1] + '바이트', over + '바이트 (' + per + '바이트 x ' + n + ')', total + '바이트'], segs, per, frames };
}
let ok = 0, n = 0;
for (const c of combos(lesson)) {
  n++;
  const key = c.size + '|' + c.mtu, got = runs[key];
  if (!got) { console.log('실행 결과에 없는 조합: ' + key); continue; }
  const sim = lesson.simulate(Object.assign({}, c));
  const bad = got.filter(r => {
    const w = row(r);
    // 표의 값 말고도: 조각별 크기, 계층마다의 머리말 크기(이더넷 14, IP 20, TCP 20), 가장 큰 IP 패킷이 MTU 이하, 주소와 포트, 받는 쪽이 같은 바이트를 받았는지, 잡힌 조각을 이은 것이 원래 메시지인지
    const extra = sim.k.segs.join(',') === r.segs && r.eth === String(lesson.ETH) && r.ip === String(lesson.IP) && r.tcp === String(lesson.TCP) && r.ethertype === '0x0800' &&
      +r.maxpkt <= +c.mtu && r.mac === sim.addr.cmac + '>' + sim.addr.smac && r.ip_addr === sim.addr.cip + '>' + sim.addr.sip && r.port === sim.addr.cp + '>' + sim.addr.sp &&
      r.got === String(c.size) && r.same === 'true' && r.rebuilt === 'true';
    const same = JSON.stringify(sim.row) === JSON.stringify(w.row) && extra;
    if (!same) console.log('다름: ' + key + '\n  모형 ' + sim.row.join(' / ') + ' · 조각 ' + sim.k.segs.join(',') + '\n  실행 ' + w.row.join(' / ') + ' · ' + JSON.stringify(r));
    return !same;
  });
  if (!bad.length) ok++;
}
console.log('# ' + (text.match(/^# 계층 구조와 캡슐화: (.*)$/m) || [])[1]);
console.log('# 리눅스 기본값(tcp_timestamps=1)으로 보냈을 때 (대조하지 않음): ' + Object.entries(deflt).map(([k, v]) => { const r = v[0], w = row(r); return k + ' → MSS 옵션 ' + r.mss_opt + ', TCP 머리말 ' + r.tcp + ', 조각 ' + r.segs; }).join(' / '));
console.log('일치 ' + ok + ' / ' + n + ' (실제 커널이 내보낸 프레임. 결과 표의 다섯 칸, 조각별 크기, 계층마다의 머리말 크기, 주소와 포트, 받은 바이트를 비교. FCS 4바이트는 잡히지 않아 표준의 값을 더함)');
