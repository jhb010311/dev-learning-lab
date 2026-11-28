Lab.register({
  id: 'gateway', nav: '게이트웨이와 점진적 전환', cat: 'MSA', mode: 'step',
  title: '거대한 서버를 멈추지 않고 조금씩 떼어 내기',
  why: '오래된 거대한 서버를 새로 만든 시스템으로 한 번에 바꾸면, 새 시스템이 다 만들어질 때까지 오래 기다려야 하고 바꾸는 날 생긴 문제가 모든 기능에 한꺼번에 번진다. 앞단의 API 게이트웨이가 경로마다 요청을 보낼 곳을 정하게 하면, 기능을 하나씩 새 서비스로 옮기고 문제가 생긴 경로만 기존 서버로 되돌릴 수 있다.',
  use: '여러 서비스로 나뉜 시스템의 입구로 쓰여, 웹과 모바일 앱이 주소 하나로 여러 서비스를 부르게 하고 로그인 토큰이 없는 요청은 내부 서비스까지 가지 않게 막는다. 기존 서버를 새 서비스로 조금씩 옮기는 전환 작업에서는 경로별로 보낼 곳을 바꾸는 데 쓴다. 스프링에서는 Spring Cloud Gateway를 쓰고, Nginx 같은 리버스 프록시로 경로만 나누기도 한다.',
  intro: '모든 기능이 한 덩어리인 기존 서버(모놀리스) 앞에 게이트웨이를 두고, 경로별로 요청을 새 서비스로 조금씩 넘깁니다. 사용자가 보는 주소는 그대로입니다.',
  terms: ['API 게이트웨이', 'Strangler Fig 패턴', '모놀리식과 MSA(마이크로서비스)', '리버스 프록시', '롤링, 블루-그린, 카나리 배포'], ranks: ['msa', 'design', 'deploy'],
  controls: [
    { id: 'stage', label: '전환 단계', type: 'select', value: '1', options: [['0', '0단계: 전부 기존 서버'], ['1', '1단계: 주문만 새 서비스로'], ['2', '2단계: 주문과 결제를 새 서비스로'], ['3', '3단계: 전부 새 서비스로 (기존 서버 종료)']] },
    { id: 'ratio', label: '주문 요청 중 새 서비스로 보내는 비율', type: 'select', value: '100', options: [['10', '10% (나머지는 기존 서버)'], ['50', '50%'], ['100', '100%']], show: function (c) { return c.stage === '1'; } },
    { id: 'auth', label: '로그인 토큰이 없는 요청이 섞여 있다', type: 'check', value: false },
  ],
  presets: [
    { t: '처음 설정으로', q: '전환 단계 1단계(주문만 새 서비스로)에서 주문 요청을 100% 새 서비스로 보낼 때 요청은 어디로 가나', d: '주문 경로만 새 서비스로 넘겼습니다.', v: { stage: '1', ratio: '100', auth: false } },
    { t: '주문의 10%만 먼저', q: '주문 요청의 10%만 새 서비스로 보내고 나머지는 기존 서버로 보내면', d: '새 서비스를 실제 요청 일부로 검증합니다.', v: { stage: '1', ratio: '10', auth: false } },
    { t: '전환 전', q: '전부 기존 서버로 보내는 0단계로 바꾸면', d: '모든 요청이 기존 서버로 갑니다.', v: { stage: '0', ratio: '100', auth: false } },
    { t: '전환 완료', q: '전부 새 서비스로 보내고 기존 서버를 종료하는 3단계로 바꾸면', d: '기존 서버로 가는 요청이 없어 종료할 수 있습니다.', v: { stage: '3', ratio: '100', auth: false } },
    { t: '토큰 없는 요청', q: '주문과 결제를 새 서비스로 보내는 2단계로 바꾸고 로그인 토큰이 없는 요청까지 섞으면', d: '게이트웨이가 입구에서 걸러 냅니다.', v: { stage: '2', ratio: '100', auth: true } },
  ],
  code: function (c) {
    var r = [];
    if (+c.stage >= 1) r.push('        - id: order\n          uri: http://order-service\n          predicates:\n            - Path=/orders/**' + (c.stage === '1' && c.ratio !== '100' ? '\n            - Weight=order-group, ' + c.ratio + '        # ' + c.ratio + '%만 새 서비스로\n        - id: order-legacy\n          uri: http://legacy-monolith\n          predicates:\n            - Path=/orders/**\n            - Weight=order-group, ' + (100 - c.ratio) + '        # 나머지는 기존 서버로' : ''));
    if (+c.stage >= 2) r.push('        - id: payment\n          uri: http://payment-service\n          predicates:\n            - Path=/payments/**');
    if (+c.stage >= 3) r.push('        - id: member\n          uri: http://member-service\n          predicates:\n            - Path=/members/**');
    if (+c.stage < 3) r.push('        - id: legacy                   # ' + (c.stage === '0' ? '전부 기존 서버로' : '나머지는 전부 기존 서버로') + '\n          uri: http://legacy-monolith\n          predicates:\n            - Path=/**');
    return '# 의존성: spring-cloud-starter-gateway-server-webflux, spring-boot-starter-security-oauth2-resource-server\n# Spring Cloud Gateway 4.3(Spring Cloud 2025.0) 이후의 속성 이름 (그 전 버전은 spring.cloud.gateway.routes)\nspring.cloud.gateway.server.webflux:\n  routes:\n' + r.join('\n') + '\n\n# 토큰 검증: 스프링 시큐리티의 리소스 서버(JWT)가 모든 요청에 토큰을 요구한다\nspring.security.oauth2.resourceserver.jwt:\n  public-key-location: classpath:token-public.pem   # 서명을 확인할 공개 키 (파일 이름은 예시)';
  },
  label: function (c) { return ['전환 전', '주문만 이전' + (c.ratio !== '100' ? ' (' + c.ratio + '%)' : ''), '주문·결제 이전', '전부 이전'][+c.stage] + (c.auth ? ' · 토큰 없는 요청 포함' : ''); },
  columns: ['기존 서버로 간 요청', '새 서비스로 간 요청', '게이트웨이에서 거절', '기존 서버 종료 가능'],
  simulate: function (c) {
    var st = +c.stage, ratio = +c.ratio, ev = [], rows = [], sum = [], old = 0, neu = 0, rej = 0, rnd = 0;
    var reqs = [['GET /orders/1', 'orders'], ['POST /payments', 'payments'], ['GET /members/me', 'members'], ['POST /orders', 'orders'], ['GET /orders/2', 'orders'], ['GET /members/7', 'members'], ['POST /orders', 'orders'], ['GET /payments/9', 'payments'], ['GET /orders/3', 'orders'], ['GET /orders/4', 'orders']];
    function push(s, k) { ev.push({ s: s, k: k, snap: { rows: rows.slice(), old: old, neu: neu, rej: rej, rnd: rnd } }); }
    push('사용자의 모든 요청은 게이트웨이 한 곳으로 들어옵니다. 게이트웨이는 공통 작업(이 화면에서는 스프링 시큐리티의 토큰 검증)을 먼저 처리한 뒤, 경로를 보고 뒤쪽의 어느 서버로 넘길지 정합니다. 사용자는 뒤에 서버가 몇 개 있는지 알지 못합니다.', '');
    reqs.forEach(function (r, i) {
      var noAuth = c.auth && (i === 2 || i === 6), to;
      if (noAuth && i === 2) { rej++; rows.push({ cells: [r[0], '(토큰 없음)', { v: '게이트웨이가 401로 거절', cls: 'bad' }] }); push(r[0] + ': 토큰이 없습니다. 스프링 시큐리티가 요청을 뒤로 넘기지 않고 바로 401(WWW-Authenticate: Bearer)로 응답합니다. 뒤쪽 서비스들은 토큰 없는 요청을 직접 걸러 내는 코드를 중복해서 가질 필요가 줄어듭니다.', 'bad'); return; }
      if (noAuth) { rej++; rows.push({ cells: [r[0], '(토큰 없음)', { v: '게이트웨이가 403으로 거절', cls: 'bad' }] }); push(r[0] + ': 토큰이 없습니다. 이번에는 401이 아니라 403으로 거절됩니다. 스프링 시큐리티는 POST처럼 데이터를 바꾸는 요청에 CSRF 검사를 먼저 하고, Bearer 토큰이 붙은 요청만 그 검사에서 빼 주기 때문입니다. 어느 쪽이든 뒤쪽 서버까지 가지 않습니다.', 'bad'); return; }
      var moved = (r[1] === 'orders' && st >= 1) || (r[1] === 'payments' && st >= 2) || (r[1] === 'members' && st >= 3);
      if (moved && r[1] === 'orders' && st === 1 && ratio < 100) {
        rnd++; rows.push({ cells: [r[0], '/orders/** (order 또는 order-legacy)', { v: '주문 서비스 (새) 또는 기존 서버', cls: 'wait' }] });
        push(r[0] + ': 경로가 /orders로 시작합니다. ' + (rnd === 1 ? 'order와 order-legacy 두 경로가 같은 Weight 그룹(order-group)에 있어, 게이트웨이가 요청마다 0 이상 1 미만의 난수를 하나 뽑아 ' + ratio + '% 구간에 들면 order(새 서비스), 나머지 구간이면 order-legacy(기존 서버)로 보냅니다. 이 요청이 어느 쪽으로 갈지는 실행할 때마다 다릅니다.' : '이 요청도 난수를 새로 뽑아 ' + ratio + '% 확률로 새 서비스로 갑니다. 같은 사용자의 요청이라도 앞 요청과 다른 서버로 갈 수 있습니다.'), '');
        return;
      }
      to = moved ? { orders: '주문 서비스 (새)', payments: '결제 서비스 (새)', members: '회원 서비스 (새)' }[r[1]] : '기존 서버 (모놀리스)';
      if (moved) neu++; else old++;
      rows.push({ cells: [r[0], moved ? '/' + r[1] + '/**' : '/**', { v: to, cls: moved ? 'good' : '' }] });
      push(r[0] + ': 경로가 /' + r[1] + '로 시작합니다. ' + (moved ? '이 경로는 새 서비스로 넘기도록 설정돼 있습니다.' : '따로 지정된 경로가 아니므로 기존 서버로 갑니다.') + ' → ' + to, moved ? 'good' : '');
    });
    if (st === 0) sum.push('아직 아무것도 옮기지 않았습니다. 게이트웨이를 먼저 세워 두는 것이 전환의 첫 단계입니다. 이후에는 설정만 바꿔 경로를 하나씩 넘길 수 있습니다.');
    if (st === 1 || st === 2) sum.push('기능을 한 번에 다 옮기지 않고 경로 단위로 떼어 냅니다. 새 서비스에 문제가 생기면 설정을 되돌려 요청을 다시 기존 서버로 보낼 수 있습니다(새 서비스가 쓴 데이터는 따로 챙겨야 합니다). 기존 시스템을 조금씩 감싸며 대체해 간다고 해서 Strangler Fig(교살자 무화과) 패턴이라고 부릅니다.');
    if (rnd) sum.push('경로를 넘길 때도 일부 비율만 먼저 보내 실제 요청으로 검증합니다. Weight 조건은 요청마다 난수를 뽑아 고르므로, 주문 요청 ' + rnd + '건 가운데 몇 건이 새 서비스로 갈지는 정해져 있지 않고 요청이 많을수록 비율이 설정에 가까워집니다. 같은 사용자의 요청도 매번 따로 뽑아 두 서버를 오가므로 두 서버가 같은 데이터를 함께 다루게 되고, 그래서 DB를 어떻게 나눌지가 가장 어려운 문제입니다.');
    if (st === 3) sum.push('기존 서버로 가는 요청이 0건이 됐습니다. 이제 기존 서버를 내릴 수 있습니다.');
    if (c.auth) sum.push('토큰 없는 GET 요청은 401, 토큰 없는 POST 요청은 CSRF 검사에 먼저 걸려 403으로 거절되고, 어느 쪽도 뒤쪽 서버에는 닿지 않습니다. 게이트웨이가 인증 같은 공통 관심사를 입구에서 처리하는 것입니다. 대신 게이트웨이가 죽으면 전체가 멈추므로 여러 대로 띄우고, 업무 로직은 넣지 않습니다.');
    return { events: ev, summary: sum, row: [rnd ? old + '~' + (old + rnd) + '건' : old + '건', rnd ? '0~' + rnd + '건 (건마다 ' + ratio + '%)' : neu + '건', rej + '건', old + rnd === 0 ? '예' : '아니오'] };
  },
  render: function (v, sim, t, H, shown) {
    var last = shown[shown.length - 1], s = last ? last.snap : { rows: [], old: 0, neu: 0, rej: 0, rnd: 0 };
    if (s.rows.length) H.table(v, ['요청', '맞은 경로 규칙', '넘겨진 곳'], s.rows, '게이트웨이의 라우팅'); else H.text(v, '아직 들어온 요청이 없습니다.');
  },
  // 그림: 모든 요청이 게이트웨이를 지나 기존 서버나 새 서비스로 간다. 비율로 나누는 요청은 게이트웨이 위에 "난수로 고름"으로 적는다.
  draw: function (P, sim, shown) {
    var last = shown[shown.length - 1], s = last ? last.snap : { rows: [], old: 0, neu: 0, rej: 0, rnd: 0 }, ratio = sim.c.ratio;
    var msgs = s.rows.map(function (r) { var req = P.v(r.cells[0]), to = P.v(r.cells[2]); return to.indexOf('거절') >= 0 ? { f: 'c', t: 'g', s: req + ': ' + (to.indexOf('403') >= 0 ? '403' : '401') + '으로 거절', cls: 'bad' } : to.indexOf('또는') >= 0 ? { f: 'g', s: req + ': 난수로 고름 (' + ratio + '%는 새 서비스로)', cls: 'wait' } : { f: 'c', t: to.indexOf('새') >= 0 ? 'n' : 'o', s: req, cls: to.indexOf('새') >= 0 ? 'good' : '' }; });
    var end = P.seq([['c', '클라이언트', 'wait'], ['g', 'API 게이트웨이', 'hot'], ['o', '기존 서버 (모놀리스)'], ['n', '새 서비스들', 'good']], msgs, { keep: 8 });
    P.box('co', 16, end + 14, 208, 34, { cls: 'plain', title: '기존 서버로', right: s.rnd ? s.old + '~' + (s.old + s.rnd) + '건' : s.old + '건' });
    P.box('cn', 236, end + 14, 208, 34, { cls: 'good', title: '새 서비스로', right: s.rnd ? '0~' + s.rnd + '건' : s.neu + '건' });
    P.box('cr', 456, end + 14, 208, 34, { cls: s.rej ? 'bad' : 'ghost', title: '입구에서 거절', right: s.rej + '건' });
    P.size(680, end + 64);
    P.note('화살표는 게이트웨이의 선을 가로질러 그렸지만, 실제로는 게이트웨이가 요청을 받아서 뒤쪽 서버로 다시 보냅니다.');
  },
  assume: '요청 10건의 고정된 예입니다. 화면의 application.yml을 그대로 써서 스프링 부트 4.1.1, Spring Cloud Gateway 5.0.5(Spring Cloud 2025.1.5, WebFlux와 Reactor Netty), 스프링 시큐리티 7.1.1의 리소스 서버로 게이트웨이를 띄우고, 뒤쪽 서버 넷은 자기 이름을 돌려주는 nginx 1.27.5로 대신해 스물네 가지 조합을 모두 실행해 대조했습니다(서버 이름 legacy-monolith 등은 예시로 지음). 토큰은 시험용으로 만든 RS256 JWT이고, 보안 설정은 스프링 부트가 자동으로 만든 기본 설정 그대로입니다(CSRF 검사가 켜져 있음). Weight 조건은 요청마다 ThreadLocalRandom의 난수로 경로를 고르므로(Spring Cloud Gateway의 WeightCalculatorWebFilter), 비율을 나누는 설정은 같은 10건을 500번 보내 주문 요청이 두 서버로만 가는지와 비율이 설정에 가까운지를 확인했습니다(이 컴퓨터에서 한 번 실행했을 때 10%는 10.0%·9.8%, 50%는 49.7%·51.6%). 요청 수 제한이나 로그 같은 다른 공통 기능, 기능을 옮길 때 가장 어려운 데이터 분리와 두 시스템 사이의 동기화는 다루지 않았습니다.',
});
