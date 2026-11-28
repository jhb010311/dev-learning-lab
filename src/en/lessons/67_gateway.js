Lab.register({
  id: 'gateway', nav: 'Gateway and gradual migration', cat: 'Microservices', mode: 'step',
  title: 'Breaking up a huge server piece by piece without stopping it',
  why: 'If an old, huge server is replaced with a newly built system all at once, you have to wait a long time until the new system is completely built, and a problem that appears on the day of the switch spreads to every feature at the same time. If an API gateway in front decides where each route\'s requests go, you can move features to new services one at a time, and send only the route that has a problem back to the existing server.',
  use: 'It serves as the entrance to a system split into several services: the web and mobile apps call several services through one address, and requests without a login token are stopped before they reach the internal services. In a migration that moves an existing server to new services bit by bit, it is used to change where each route is sent. In Spring, Spring Cloud Gateway is used, and a reverse proxy such as Nginx is sometimes used to split only the paths.',
  intro: 'You put a gateway in front of an existing server (a monolith) that holds every feature in one lump, and hand requests over to new services one route at a time. The address that users see does not change.',
  terms: ['API gateway', 'Strangler fig pattern', 'Monolithic architecture and microservice architecture', 'Reverse proxy', 'Rolling, blue-green, and canary deployments'], ranks: ['msa', 'design', 'deploy'],
  controls: [
    { id: 'stage', label: 'Migration stage', type: 'select', value: '1', options: [['0', 'Stage 0: everything on the existing server'], ['1', 'Stage 1: only orders on the new service'], ['2', 'Stage 2: orders and payments on new services'], ['3', 'Stage 3: everything on new services (existing server shut down)']] },
    { id: 'ratio', label: 'Share of order requests sent to the new service', type: 'select', value: '100', options: [['10', '10% (the rest go to the existing server)'], ['50', '50%'], ['100', '100%']], show: function (c) { return c.stage === '1'; } },
    { id: 'auth', label: 'Some requests have no login token', type: 'check', value: false },
  ],
  presets: [
    { t: 'Default settings', q: 'At Stage 1 (only orders on the new service) with 100% of order requests sent to the new service, where does each request go?', d: 'Only the order route is handed over to the new service.', v: { stage: '1', ratio: '100', auth: false } },
    { t: 'Only 10% of orders first', q: 'What if you send only 10% of order requests to the new service (the rest go to the existing server)?', d: 'Verifies the new service with a small share of real requests.', v: { stage: '1', ratio: '10', auth: false } },
    { t: 'Before migration', q: 'What if you set the migration stage to Stage 0: everything on the existing server?', d: 'Every request goes to the existing server.', v: { stage: '0', ratio: '100', auth: false } },
    { t: 'Migration complete', q: 'What if you set the migration stage to Stage 3: everything on new services (existing server shut down)?', d: 'No requests go to the existing server, so it can be shut down.', v: { stage: '3', ratio: '100', auth: false } },
    { t: 'Requests with no token', q: 'What if you set Stage 2 (orders and payments on new services) and some requests have no login token?', d: 'The gateway filters them out at the entrance.', v: { stage: '2', ratio: '100', auth: true } },
  ],
  code: function (c) {
    var r = [];
    if (+c.stage >= 1) r.push('        - id: order\n          uri: http://order-service\n          predicates:\n            - Path=/orders/**' + (c.stage === '1' && c.ratio !== '100' ? '\n            - Weight=order-group, ' + c.ratio + '        # ' + c.ratio + '% to the new service\n        - id: order-legacy\n          uri: http://legacy-monolith\n          predicates:\n            - Path=/orders/**\n            - Weight=order-group, ' + (100 - c.ratio) + '        # the rest goes to the existing server' : ''));
    if (+c.stage >= 2) r.push('        - id: payment\n          uri: http://payment-service\n          predicates:\n            - Path=/payments/**');
    if (+c.stage >= 3) r.push('        - id: member\n          uri: http://member-service\n          predicates:\n            - Path=/members/**');
    if (+c.stage < 3) r.push('        - id: legacy                   # ' + (c.stage === '0' ? 'everything goes to the existing server' : 'everything else goes to the existing server') + '\n          uri: http://legacy-monolith\n          predicates:\n            - Path=/**');
    return '# Dependencies: spring-cloud-starter-gateway-server-webflux, spring-boot-starter-security-oauth2-resource-server\n# Property names of Spring Cloud Gateway 4.3 (Spring Cloud 2025.0) and later (earlier versions use spring.cloud.gateway.routes)\nspring.cloud.gateway.server.webflux:\n  routes:\n' + r.join('\n') + '\n\n# Token validation: the Spring Security resource server (JWT) requires a token on every request\nspring.security.oauth2.resourceserver.jwt:\n  public-key-location: classpath:token-public.pem   # public key that verifies the signature (the file name is an example)';
  },
  label: function (c) { return ['Before migration', 'Orders migrated' + (c.ratio !== '100' ? ' (' + c.ratio + '%)' : ''), 'Orders and payments migrated', 'Everything migrated'][+c.stage] + (c.auth ? ' · includes requests with no token' : ''); },
  columns: ['Requests to the existing server', 'Requests to the new service', 'Rejected at the gateway', 'Existing server can be shut down'],
  simulate: function (c) {
    var st = +c.stage, ratio = +c.ratio, ev = [], rows = [], sum = [], old = 0, neu = 0, rej = 0, rnd = 0;
    var reqs = [['GET /orders/1', 'orders'], ['POST /payments', 'payments'], ['GET /members/me', 'members'], ['POST /orders', 'orders'], ['GET /orders/2', 'orders'], ['GET /members/7', 'members'], ['POST /orders', 'orders'], ['GET /payments/9', 'payments'], ['GET /orders/3', 'orders'], ['GET /orders/4', 'orders']];
    function push(s, k) { ev.push({ s: s, k: k, snap: { rows: rows.slice(), old: old, neu: neu, rej: rej, rnd: rnd } }); }
    push('All of the user\'s requests come in through one place, the gateway. The gateway first does the common work (on this screen, token validation by Spring Security), then looks at the path and decides which server behind it to pass the request to. The user does not know how many servers are behind it.', '');
    reqs.forEach(function (r, i) {
      var noAuth = c.auth && (i === 2 || i === 6), to;
      if (noAuth && i === 2) { rej++; rows.push({ cells: [r[0], '(no token)', { v: 'Rejected by the gateway with 401', cls: 'bad' }] }); push(r[0] + ': There is no token. Spring Security does not pass the request on, and responds with 401 (WWW-Authenticate: Bearer) right away. The services behind it need less duplicated code of their own for rejecting requests that have no token.', 'bad'); return; }
      if (noAuth) { rej++; rows.push({ cells: [r[0], '(no token)', { v: 'Rejected by the gateway with 403', cls: 'bad' }] }); push(r[0] + ': There is no token. This time it is rejected with 403, not 401. Spring Security runs a CSRF check first on requests that change data, such as POST, and only requests that carry a Bearer token are exempt from that check. Either way, the request does not reach the servers behind the gateway.', 'bad'); return; }
      var moved = (r[1] === 'orders' && st >= 1) || (r[1] === 'payments' && st >= 2) || (r[1] === 'members' && st >= 3);
      if (moved && r[1] === 'orders' && st === 1 && ratio < 100) {
        rnd++; rows.push({ cells: [r[0], '/orders/** (order or order-legacy)', { v: 'Order service (new) or existing server', cls: 'wait' }] });
        push(r[0] + ': The path starts with /orders. ' + (rnd === 1 ? 'The two routes order and order-legacy are in the same Weight group (order-group), so for each request the gateway draws one random number from 0 up to 1; if it falls in the ' + ratio + '% range, the request goes to order (the new service), otherwise to order-legacy (the existing server). Where this request goes differs from run to run.' : 'This request also draws a fresh random number and goes to the new service with a probability of ' + ratio + '%. Even requests from the same user can go to a different server than the previous request.'), '');
        return;
      }
      to = moved ? { orders: 'Order service (new)', payments: 'Payment service (new)', members: 'Member service (new)' }[r[1]] : 'Existing server (monolith)';
      if (moved) neu++; else old++;
      rows.push({ cells: [r[0], moved ? '/' + r[1] + '/**' : '/**', { v: to, cls: moved ? 'good' : '' }] });
      push(r[0] + ': The path starts with /' + r[1] + '. ' + (moved ? 'This path is configured to be passed to the new service.' : 'It is not a path with its own rule, so it goes to the existing server.') + ' → ' + to, moved ? 'good' : '');
    });
    if (st === 0) sum.push('Nothing has been moved yet. Putting the gateway in place first is the first step of the migration. After that, you can hand routes over one at a time just by changing the configuration.');
    if (st === 1 || st === 2) sum.push('You do not move every feature at once; you split them off one route at a time. If something goes wrong with a new service, you can change the configuration back and send the requests to the existing server again (the data the new service has written has to be handled separately). Because the new system gradually wraps around the existing one and replaces it, this approach is called the strangler fig pattern.');
    if (rnd) sum.push('Even when you hand a route over, you first send only a share of the requests and verify the new service with real requests. The Weight predicate draws a random number for each request, so how many of the ' + rnd + ' order requests go to the new service is not fixed, and the share gets closer to the setting as the number of requests grows. Requests from the same user are also drawn separately each time and move between the two servers, so the two servers work with the same data; that is why how to split the database is the hardest problem.');
    if (st === 3) sum.push('The number of requests going to the existing server is now 0. You can shut the existing server down.');
    if (c.auth) sum.push('A GET request with no token is rejected with 401, and a POST request with no token is caught by the CSRF check first and rejected with 403; neither reaches the servers behind the gateway. This is the gateway handling a cross-cutting concern such as authentication at the entrance. In return, everything stops if the gateway goes down, so run several instances of it, and do not put business logic in it.');
    return { events: ev, summary: sum, row: [rnd ? old + '–' + (old + rnd) + '' : old + '', rnd ? '0–' + rnd + ' (' + ratio + '% each)' : neu + '', rej + '', old + rnd === 0 ? 'Yes' : 'No'] };
  },
  render: function (v, sim, t, H, shown) {
    var last = shown[shown.length - 1], s = last ? last.snap : { rows: [], old: 0, neu: 0, rej: 0, rnd: 0 };
    if (s.rows.length) H.table(v, ['Request', 'Matching route rule', 'Sent to'], s.rows, 'Routing at the gateway'); else H.text(v, 'No requests have arrived yet.');
  },
  // Diagram: every request passes through the gateway and goes to the existing server or a new service. Requests split by ratio are written on the gateway as "picked at random".
  draw: function (P, sim, shown) {
    var last = shown[shown.length - 1], s = last ? last.snap : { rows: [], old: 0, neu: 0, rej: 0, rnd: 0 }, ratio = sim.c.ratio;
    var msgs = s.rows.map(function (r) { var req = P.v(r.cells[0]), to = P.v(r.cells[2]); return to.indexOf('Rejected') >= 0 ? { f: 'c', t: 'g', s: req + ': ' + (to.indexOf('403') >= 0 ? '403' : '401') + ', rejected', cls: 'bad' } : to.indexOf(' or ') >= 0 ? { f: 'g', s: req + ': picked at random (' + ratio + '% to the new service)', cls: 'wait' } : { f: 'c', t: to.indexOf('(new)') >= 0 ? 'n' : 'o', s: req, cls: to.indexOf('(new)') >= 0 ? 'good' : '' }; });
    var end = P.seq([['c', 'Client', 'wait'], ['g', 'API gateway', 'hot'], ['o', 'Existing server'], ['n', 'New services', 'good']], msgs, { keep: 8 });
    P.box('co', 16, end + 14, 208, 34, { cls: 'plain', title: 'To existing server', right: s.rnd ? s.old + '–' + (s.old + s.rnd) + '' : s.old + '' });
    P.box('cn', 236, end + 14, 208, 34, { cls: 'good', title: 'To new service', right: s.rnd ? '0–' + s.rnd + '' : s.neu + '' });
    P.box('cr', 456, end + 14, 208, 34, { cls: s.rej ? 'bad' : 'ghost', title: 'Rejected at entrance', right: s.rej + '' });
    P.size(680, end + 64);
    P.note('The arrows are drawn across the line of the gateway, but in reality the gateway receives the request and sends it on again to the server behind it.');
  },
  assume: 'This is a fixed example of 10 requests. All twenty-four combinations were run and compared by starting the gateway from the application.yml on the screen as is, with Spring Boot 4.1.1, Spring Cloud Gateway 5.0.5 (Spring Cloud 2025.1.5, WebFlux and Reactor Netty), and the Spring Security 7.1.1 resource server, with the four servers behind it replaced by nginx 1.27.5 that returns the name of each server (legacy-monolith and the other server names are examples). The tokens are RS256 JWTs made for the test, and the security configuration is the default one that Spring Boot creates automatically (CSRF protection is on). The Weight predicate picks a route for each request with a random number from ThreadLocalRandom (WeightCalculatorWebFilter in Spring Cloud Gateway), so for the settings that split by ratio, the same 10 requests were sent 500 times to check that order requests go only to the two servers and that the share is close to the setting (in one run on this computer, 10.0% and 9.8% for 10%, and 49.7% and 51.6% for 50%). Other common features such as rate limiting and logging, and the hardest parts of moving a feature, separating the data and synchronizing the two systems, are not covered.',
});
