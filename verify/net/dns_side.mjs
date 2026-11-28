// dns_probe.js가 PC 컨테이너 안에서 실행하는 묻는 쪽 (화면의 ask.mjs와 같은 호출). Node.js 22의 dns.Resolver(c-ares)는
// /etc/resolv.conf의 주소(이 실행에서는 PC 안의 캐시 dnsmasq, 127.0.0.1)에 묻는다. 결과를 JSON 한 줄로 찍는다.
//   node dns_side.mjs a|aaaa|cname|mx [시각]   시각(1970년부터의 초)을 주면 그때까지 기다렸다가 묻는다. 묻기 직전의 시각을 함께 찍는다
import { Resolver } from 'node:dns/promises';
const q = process.argv[2], at = +process.argv[3] || 0, r = new Resolver();
if (at) await new Promise(ok => setTimeout(ok, Math.max(0, at * 1000 - Date.now())));
const asked = Date.now() / 1000;
let out;
if (q === 'aaaa') out = await r.resolve6('shop.example', { ttl: true });
else if (q === 'mx') out = await r.resolveMx('shop.example');
else out = await r.resolve4(q === 'cname' ? 'www.shop.example' : 'shop.example', { ttl: true });
console.log(JSON.stringify({ asked, out }));
