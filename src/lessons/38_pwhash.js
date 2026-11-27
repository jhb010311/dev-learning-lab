Lab.register({
  id: 'pwhash', nav: '비밀번호 해시', cat: '인증', mode: 'step',
  title: 'DB가 털렸을 때 비밀번호는 얼마나 버티나',
  why: '비밀번호를 평문으로 두면 DB가 유출되는 순간 그대로 드러나고, SHA-256 같은 빠른 해시로 바꿔 저장해도 공격자는 흔한 비밀번호를 아주 빠르게 대입해 맞춰 본다. bcrypt는 회원마다 다른 솔트를 자동으로 붙이고 계산 비용(cost)을 일부러 높여, 한 번 맞춰 보는 데 드는 시간을 늘려 대입 공격을 느리게 만든다.',
  use: '회원 가입과 로그인이 있는 서비스에서 비밀번호를 저장할 때 쓴다. 스프링 시큐리티에서는 PasswordEncoder로 바꿔 저장하고 로그인 때 matches로 비교하며, BCryptPasswordEncoder가 흔한 선택이다. 나중에 원래 값으로 되돌려 써야 하는 정보(외부 API 키 등)는 해시가 아니라 암호화해 저장한다.',
  intro: '회원 두 명이 우연히 같은 비밀번호(password123)를 씁니다. 비밀번호를 DB에 저장하는 방식에 따라, DB가 유출됐을 때 공격자가 원래 비밀번호를 알아내는 데 걸리는 시간이 크게 달라집니다. 해시는 원래 값으로 되돌릴 수 없게 계산해 낸 값입니다. 평문, 해시, 솔트를 넣은 해시, 일부러 느리게 만든 해시(bcrypt)를 비교합니다.',
  terms: ['해시 함수와 솔트', 'bcrypt', '대칭키 암호화와 비대칭키 암호화'], ranks: ['websec', 'auth'],
  controls: [
    { id: 'how', label: '저장 방식', type: 'select', value: 'sha', options: [['plain', '평문 그대로'], ['sha', 'SHA-256 해시'], ['salt', 'SHA-256 + 회원별 솔트'], ['bcrypt', 'bcrypt (솔트 포함, 느린 해시)']] },
    { id: 'cost', label: 'bcrypt 연산 비용 (cost)', type: 'select', value: '10', options: [['10', '10 (스프링 시큐리티 기본값)'], ['12', '12'], ['14', '14']], show: function (c) { return c.how === 'bcrypt'; } },
  ],
  presets: [
    { t: '처음 설정으로', q: '비밀번호를 SHA-256 해시로 저장한 DB가 털리면 얼마나 버티나', d: 'SHA-256. 같은 비밀번호는 같은 해시가 됩니다.', v: { how: 'sha', cost: '10' } },
    { t: '평문 저장', q: '비밀번호를 해시 없이 평문 그대로 저장하면', d: '유출 즉시 전부 노출됩니다.', v: { how: 'plain', cost: '10' } },
    { t: '솔트를 추가하면', q: 'SHA-256 해시에 회원별 솔트를 붙여 저장하면', d: '같은 비밀번호도 해시가 달라집니다. 하지만 해시 자체가 빠릅니다.', v: { how: 'salt', cost: '10' } },
    { t: 'bcrypt', q: 'bcrypt로 저장하고 cost는 기본값 10 그대로 두면', d: '일부러 느리게 만든 해시입니다. 같은 대입에 걸리는 시간이 초 단위에서 달 단위로 늘어납니다.', v: { how: 'bcrypt', cost: '10' } },
    { t: 'bcrypt cost 14', q: 'bcrypt로 저장하고 cost를 14로 바꾸면', d: '공격은 더 느려지지만 로그인 검증도 느려집니다.', v: { how: 'bcrypt', cost: '14' } },
  ],
  code: function (c) {
    return '// 메서드 안의 줄만 보임 (선언과 import는 생략. member·rawPassword는 예시로 만든 변수)\n' + this.codeBody(c);
  },
  codeBody: function (c) {
    if (c.how === 'plain') return '// 입력을 그대로 저장\nmember.setPassword(rawPassword);';
    if (c.how === 'sha') return 'MessageDigest md = MessageDigest.getInstance("SHA-256");\nbyte[] hash = md.digest(rawPassword.getBytes(UTF_8));\nmember.setPassword(HexFormat.of().formatHex(hash));';
    if (c.how === 'salt') return 'MessageDigest md = MessageDigest.getInstance("SHA-256");\nString salt = randomString(6);                  // 회원마다 다른 임의의 값 (randomString은 예시로 만든 메서드)\nbyte[] hash = md.digest((salt + rawPassword).getBytes(UTF_8));\nmember.setSalt(salt);                            // 솔트는 숨기지 않고 함께 저장\nmember.setPassword(HexFormat.of().formatHex(hash));';
    return 'PasswordEncoder encoder = new BCryptPasswordEncoder(' + c.cost + ');\n\n// 가입: 솔트 생성과 해시를 한 번에\nmember.setPassword(encoder.encode(rawPassword));\n\n// 로그인: 저장된 값에서 솔트와 cost를 꺼내 같은 방식으로 계산해 비교\nboolean ok = encoder.matches(rawPassword, member.getPassword());';
  },
  label: function (c) { return { plain: '평문', sha: 'SHA-256', salt: 'SHA-256 + 솔트', bcrypt: 'bcrypt cost ' + c.cost }[c.how]; },
  columns: ['두 회원의 저장값', '미리 계산한 표로 역추적', '사전 1억 개 대입 (회원 1명, CPU 코어 하나)', '로그인 1회 검증 시간'],
  // 검증 실행(PwHashProbe)에서 잰 값. sha: CPU 코어 하나가 1초에 계산한 SHA-256 횟수, bc: cost별 BCryptPasswordEncoder.matches 한 번의 시간(ms)
  M: { sha: 9026692, bc: { 10: 58.3, 12: 240.5, 14: 1090.8 } },
  // 검증 실행에서 BCryptPasswordEncoder.encode("password123")가 실제로 돌려준 값 (cost별로 두 번)
  BC: { 10: ['$2a$10$IL620VvDD/v8DrStGUQdNegWC9EK3XJtrZHQauidMRYCkkH9W6xlG', '$2a$10$2KY3mLJVm2sKHt1BzKi49.y6RFwLvKsxGd3CWb1/VvsdFY7x2oHp2'], 12: ['$2a$12$HX/FcxweikhFcCpZSa7sUuDfEfeTjsjzKHKW8jPDSA0DMdAdPXDJO', '$2a$12$j8qdjFWvQ2/NDcY2WoxtluQ0e2.qz7qF14Ecap5vdBHVtyECw042q'], 14: ['$2a$14$Wo9Z/CbpCf7./4MFmfYqOetuFQnKVINc9YV/YjI/4qqw4Ch5wT0bu', '$2a$14$hCA4yrFyrJt.Uju.c5thteM4kgvEaUhvKe207AY63zkF9q1kZcCwC'] },
  simulate: function (c) {
    var ev = [], sum = [], rows = [], H = c.how, M = this.M, bc = this.BC[+c.cost], ms = M.bc[+c.cost];
    var SHA = 'ef92b778bafe771e89245b89ecbc08a44a4e166c06659911881f383d4473e94f', S1 = '34ec6e5610ddbdd724d48b5b999df8a383d09d06a6035f836ef949881287ac53', S2 = '3f4ac84a9098fe3e661ef85f5f0543d060ae2b4a038b17f99d750dfda5df99ec';
    var stored = { plain: [['-', 'password123'], ['-', 'password123']], sha: [['-', SHA], ['-', SHA]], salt: [['x7Kp2q', S1], ['M4nT9z', S2]], bcrypt: [['(값 안에 포함)', bc[0]], ['(값 안에 포함)', bc[1]]] }[H];
    var speed = { plain: 0, sha: M.sha, salt: M.sha, bcrypt: 1000 / ms }[H], verify = { plain: '1ms 미만', sha: '1ms 미만', salt: '1ms 미만', bcrypt: '약 ' + Math.round(ms) + 'ms' }[H];
    function num(n) { return n >= 1e4 ? '약 ' + Math.round(n / 1e4) + '만 번' : '약 ' + Math.round(n) + '번'; }
    function dur(sec) { return sec < 1 ? '1초 미만' : sec < 90 ? '약 ' + Math.round(sec) + '초' : sec < 3600 ? '약 ' + Math.round(sec / 60) + '분' : sec < 86400 * 2 ? '약 ' + Math.round(sec / 3600) + '시간' : sec < 86400 * 365 * 2 ? '약 ' + Math.round(sec / 86400) + '일' : '약 ' + (Math.round(sec / 86400 / 365 * 10) / 10) + '년'; }
    var crack = H === 'plain' ? '필요 없음 (그대로 보임)' : dur(1e8 / speed), same = stored[0][1] === stored[1][1], table = H === 'plain' ? '필요 없음' : H === 'sha' ? '가능' : '불가능';
    function push(s, k, stage) { ev.push({ s: s, k: k, snap: { stage: stage } }); }
    push('회원 김철수와 이영희가 가입하면서 둘 다 비밀번호를 password123으로 정했습니다. 서버가 ' + this.label(c) + ' 방식으로 DB에 저장합니다.' + (H === 'bcrypt' ? ' bcrypt는 솔트를 스스로 만들어 결과 문자열 안에 함께 넣습니다.' : ''), '', 1);
    push(same ? '두 회원의 저장값이 완전히 같습니다. DB를 본 사람은 두 사람의 비밀번호가 같다는 것을 바로 알 수 있고, 하나를 알아내면 같은 값을 가진 모든 회원의 비밀번호를 알게 됩니다.' : '같은 비밀번호인데 저장값이 서로 다릅니다. 회원마다 다른 솔트를 섞어 해시했기 때문입니다. 저장값만 봐서는 두 사람의 비밀번호가 같은지 알 수 없습니다.', same ? 'bad' : 'good', 2);
    push('사고: 공격자가 DB의 회원 테이블을 통째로 빼냈습니다.', 'bad', 3);
    if (H === 'plain') push('비밀번호가 그대로 적혀 있습니다. 공격자는 아무 작업 없이 모든 회원의 비밀번호를 얻습니다. 사용자들이 다른 사이트에서도 같은 비밀번호를 쓰고 있다면 그곳까지 뚫립니다.', 'bad', 4);
    if (H === 'sha') push('해시는 거꾸로 계산할 수 없지만, 흔한 비밀번호의 해시는 미리 계산해 표로 만들어 둘 수 있습니다. 공격자는 저장값을 표에서 찾기만 하면 됩니다. password123의 SHA-256은 누구에게나 같은 값이기 때문입니다.', 'bad', 4);
    if (H === 'salt') push('솔트가 섞여 있어서 미리 계산해 둔 표는 쓸모가 없습니다. 공격자는 회원마다 그 회원의 솔트를 붙여 가며 후보 비밀번호를 하나씩 해시해 봐야 합니다. 그런데 SHA-256은 빠르게 계산되도록 만들어진 함수라서, CPU 코어 하나로도 1초에 ' + num(M.sha) + '을 시도할 수 있습니다.', 'bad', 4);
    if (H === 'bcrypt') push('bcrypt도 솔트가 있어 미리 계산한 표를 쓸 수 없고, 회원마다 따로 대입해야 합니다. 차이는 속도입니다. bcrypt는 한 번 계산하는 데 일부러 시간이 걸리도록 설계돼 있어서, 같은 CPU 코어 하나로 1초에 ' + num(1000 / ms) + '밖에 시도하지 못합니다(한 번에 ' + Math.round(ms) + 'ms).', 'good', 4);
    push(H === 'plain' ? '결과: 유출과 동시에 전부 노출.' : '흔한 비밀번호 1억 개를 회원 한 명에게 모두 대입해 보는 데 걸리는 시간은, CPU 코어 하나로 잰 속도로 계산하면 ' + crack + '입니다.' + (H === 'bcrypt' ? ' 솔트가 회원마다 달라서, 다른 회원의 비밀번호를 알아내려면 이 일을 회원마다 처음부터 다시 해야 합니다.' : ' password123처럼 사전의 앞쪽에 있는 흔한 비밀번호는 사실상 즉시 찾아냅니다.'), H === 'bcrypt' ? 'good' : 'bad', 5);
    if (H === 'plain') sum.push('평문 저장은 어떤 경우에도 해서는 안 됩니다. 운영자나 DB에 접근할 수 있는 누구든 비밀번호를 볼 수 있다는 뜻이기도 합니다.');
    if (H === 'sha') sum.push('SHA-256 같은 일반 해시 함수는 파일 검증처럼 빨라야 하는 용도로 만들어졌습니다. 비밀번호 저장에는 "빠르다"는 것이 약점입니다.');
    if (H === 'salt') sum.push('솔트는 같은 비밀번호가 같은 해시가 되는 것과 미리 계산한 표를 막아 줍니다. 그러나 대입 공격의 속도 자체는 줄이지 못합니다.');
    if (H === 'bcrypt') sum.push('비밀번호에는 bcrypt, scrypt, Argon2처럼 일부러 느리게 만든 전용 해시를 씁니다. cost를 1 올리면 계산 시간이 약 두 배가 됩니다. 공격자도 느려지지만 로그인 검증도 그만큼 느려지고 서버 CPU를 더 쓰므로, 로그인 한 번에 감당할 수 있는 시간 안에서 가장 높은 값을 고릅니다.');
    sum.push('비밀번호는 암호화가 아니라 해시로 저장합니다. 암호화는 열쇠가 있으면 원래 값으로 되돌릴 수 있지만, 해시는 되돌릴 방법이 없고 서버도 원래 비밀번호를 알 필요가 없습니다.');
    return { events: ev, summary: sum, stored: stored, same: same, k: { crack: crack, table: table, verify: verify }, row: [same ? '같음' : '다름', table, crack, verify] };
  },
  render: function (v, sim, t, H, shown) {
    var last = shown[shown.length - 1], st = last ? last.snap.stage : 0;
    if (st >= 1) H.table(v, ['회원', '가입 때 입력한 값 (테이블의 열이 아님)', '솔트 (저장됨)', 'DB에 저장된 값'], [['김철수', sim.stored[0]], ['이영희', sim.stored[1]]].map(function (r) { return { cells: [r[0], 'password123', r[1][0], { v: r[1][1], cls: st >= 2 ? (sim.same ? 'bad' : 'good') : '' }] }; }), '입력한 비밀번호와 member 테이블에 저장된 값');
    if (st >= 4) H.counters(v, [[sim.k.table, '미리 계산한 표로 역추적'], [st >= 5 ? sim.k.crack : '?', '사전 1억 개 대입에 걸리는 시간 (CPU 코어 하나)'], [sim.k.verify, '정상 로그인 1회 검증 시간']]);
    if (sim.c.how === 'bcrypt' && st >= 1) H.text(v, 'bcrypt 저장값의 구조: $2a$ (알고리즘) + ' + sim.c.cost + '$ (cost) + 솔트 22자 + 해시 31자. 표의 값은 BCryptPasswordEncoder가 실제로 만든 값입니다. 실행할 때마다 솔트를 새로 만들기 때문에 값은 매번 달라집니다.');
  },
  assume: 'SHA-256 값과 bcrypt 저장값은 검증 실행에서 JDK 21의 MessageDigest와 스프링 시큐리티 7.1.1의 BCryptPasswordEncoder가 실제로 만든 값입니다(솔트 x7Kp2q와 M4nT9z, 회원 이름은 예시로 정한 것). bcrypt는 실행할 때마다 솔트를 새로 만들어 값이 달라지므로, 처음 나온 값을 화면에 고정해 두고 실행할 때마다 matches로 다시 확인합니다. "미리 계산한 표"는 낱말 100만 개의 SHA-256을 계산해 둔 표에서 저장값을 실제로 찾아본 결과이고(솔트 없는 SHA-256만 찾아졌습니다), 흔한 비밀번호 목록을 저장값에 하나씩 맞춰 보는 대입도 실제로 실행해 SHA-256, 솔트를 넣은 SHA-256, bcrypt 모두에서 20번째 낱말 password123을 찾아냈습니다. 시간은 이 컴퓨터(AMD Ryzen 5 5600)의 CPU 코어 하나에서 JDK 21로 잰 값입니다. SHA-256은 1초에 약 903만 번, BCryptPasswordEncoder의 matches 한 번은 cost 10에서 58.3ms, 12에서 240.5ms, 14에서 1090.8ms였고(여러 번 잰 것 가운데 가장 빠른 값), cost를 1 올릴 때마다 1.95~2.17배가 됐습니다. "사전 1억 개 대입"의 시간은 이 속도에 1억을 곱해 계산한 값입니다. SHA-256 쪽은 실제로 1억 번을 계산해 11.8초가 걸리는 것을 확인했고, bcrypt 쪽은 계산값일 뿐 1억 번을 실행한 것이 아닙니다. 이 수치는 CPU와 실행 시점에 따라 달라집니다. 실제 공격자는 그래픽 카드 여러 장으로 이보다 훨씬 빠르게 대입하지만, 그 속도는 직접 재지 않았습니다. BCryptPasswordEncoder의 기본 cost가 10이라는 것과 저장값의 구조(60자)도 실행으로 확인했습니다.',
});
