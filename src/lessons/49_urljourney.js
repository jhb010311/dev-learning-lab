Lab.register({
  id: 'journey', nav: '주소 입력부터 응답까지', cat: '네트워크', mode: 'step',
  title: '주소창에 입력하고 엔터를 누르면',
  why: '주소 하나를 열려면 이름을 IP 주소로 바꾸는 일, 연결을 맺는 일, 엿보지 못하게 암호화하는 일, 요청을 알맞은 서버로 보내는 일, 실제로 결과를 만드는 일이 모두 필요하다. 웹 요청은 이 일들을 DNS, TCP, TLS, 리버스 프록시, WAS가 하나씩 나눠 맡는 구조로 처리되어서, 서버를 옮기거나 인증서를 바꾸거나 서버를 늘려도 다른 단계는 고치지 않아도 되게 한다.',
  use: '페이지가 느릴 때 어느 단계에서 시간이 드는지 나눠 볼 때 쓴다. 브라우저 개발자 도구의 네트워크 탭과 curl의 시간 측정이 DNS 조회, 연결, TLS, 첫 바이트까지의 시간을 따로 보여 준다. 서버를 배치할 때도 정적 파일은 nginx나 CDN에, 실행해야 결과가 나오는 요청은 WAS에 맡기는 식으로 이 단계 구분을 따른다.',
  intro: '브라우저가 주소 하나를 여는 동안 DNS 조회, TCP 연결, TLS 핸드셰이크, HTTP 요청, 리버스 프록시, 애플리케이션 서버, DB가 차례로 관여합니다. 어떤 단계는 캐시나 연결 재사용으로 건너뛸 수 있습니다.',
  terms: ['DNS', '웹 서버와 WAS', '리버스 프록시', 'CDN', 'HTTPS와 TLS', '3-way handshake'], ranks: ['network', 'was', 'http'],
  controls: [
    { id: 'what', label: '요청하는 것', type: 'select', value: 'api', options: [['api', '동적 페이지 (/orders, DB 조회 필요)'], ['static', '정적 파일 (/static/logo.png)']] },
    { id: 'dns', label: '도메인의 IP 주소를 이미 알고 있다 (DNS 캐시)', type: 'check', value: false },
    { id: 'conn', label: '이 서버와 맺어 둔 연결이 남아 있다 (연결 재사용)', type: 'check', value: false },
    { id: 'cdn', label: '정적 파일을 CDN에서 받는다', type: 'check', value: false, show: function (c) { return c.what === 'static'; } },
  ],
  presets: [
    { t: '처음 설정으로', q: '처음 방문해 /orders 동적 페이지를 요청하면 어떤 단계를 거치나', d: '처음 방문. 모든 단계를 거칩니다.', v: { what: 'api', dns: false, conn: false, cdn: false } },
    { t: '같은 사이트의 두 번째 요청', q: '도메인의 IP 주소를 이미 알고 있고 맺어 둔 연결도 남아 있는 상태에서 같은 사이트에 다시 요청하면', d: 'DNS와 연결 수립을 건너뜁니다.', v: { what: 'api', dns: true, conn: true, cdn: false } },
    { t: '정적 파일', q: '도메인의 IP 주소를 이미 알고 있고 맺어 둔 연결도 남아 있는 상태에서 정적 파일 /static/logo.png를 요청하면', d: '웹 서버(nginx)가 직접 응답합니다. 애플리케이션 서버까지 가지 않습니다.', v: { what: 'static', dns: true, conn: true, cdn: false } },
    { t: '정적 파일을 CDN에서', q: 'IP 주소를 알고 있고 맺어 둔 연결도 남아 있는 상태에서 /static/logo.png를 CDN에서 받으면', d: '사용자와 가까운 서버가 응답합니다.', v: { what: 'static', dns: true, conn: true, cdn: true } },
  ],
  code: function (c) {
    return '# nginx (리버스 프록시)\nserver {\n    listen 443 ssl;\n    server_name shop.example;\n    ssl_certificate     /etc/nginx/certs/shop.example.crt;   # 인증서\n    ssl_certificate_key /etc/nginx/certs/shop.example.key;   # 개인키\n\n    location /static/ {                  # 정적 파일은 직접 응답\n        root /var/www;\n    }\n    location / {                         # 나머지는 애플리케이션 서버로 전달\n        proxy_pass http://127.0.0.1:8080;\n        proxy_set_header X-Forwarded-For $remote_addr;\n    }\n}';
  },
  label: function (c) { return (c.what === 'api' ? '동적 페이지' : '정적 파일' + (c.cdn ? ' (CDN)' : '')) + ' · DNS 캐시 ' + (c.dns ? '있음' : '없음') + ' · 연결 재사용 ' + (c.conn ? '함' : '안 함'); },
  columns: ['브라우저가 기다린 왕복', '거친 단계', '건너뛴 단계', '응답을 만든 곳'],
  simulate: function (c) {
    var ev = [], rows = [], total = 0, skipped = 0, sum = [], cdn = c.what === 'static' && c.cdn, one = 0.5, maker;
    function step(name, rt, s, k, skip) { if (skip) skipped++; else total += rt; rows.push({ cls: skip ? 'gone' : '', cells: [name, skip ? '건너뜀' : rt === 1 ? '왕복 1번' : rt ? '왕복의 절반' : '-', { v: skip ? '-' : total + '번', cls: k === 'good' ? 'good' : '' }] }); ev.push({ s: s, k: k, snap: { rows: rows.slice(), total: total } }); }
    step('주소 해석', 0, '브라우저가 주소 https://shop.example' + (c.what === 'api' ? '/orders' : '/static/logo.png') + '를 프로토콜(https), 호스트(shop.example), 경로로 나눕니다. https이므로 443번 포트로 접속할 것입니다.', '');
    if (c.dns || c.conn) step('DNS 조회', 0, c.dns ? '도메인의 IP 주소가 브라우저나 운영체제의 캐시에 남아 있습니다. DNS 서버에 묻지 않습니다.' : '이 서버와 맺어 둔 연결을 그대로 쓸 것이므로 IP 주소를 다시 알아낼 필요가 없습니다. DNS 캐시에 주소가 남아 있지 않아도 DNS 서버에 묻지 않습니다.', 'good', true);
    else step('DNS 조회', 1, 'shop.example의 IP 주소를 모릅니다. DNS 서버에 물어 IP 주소를 받아 옵니다. DNS 서버까지 한 번 왕복합니다' + (cdn ? '. CDN을 쓰는 도메인이라 사용자와 가까운 CDN 서버의 주소가 돌아옵니다.' : '.') + ' 결과는 정해진 시간(TTL) 동안 캐시에 보관됩니다.', '');
    if (c.conn) { step('TCP 연결', 0, '이 서버와 맺어 둔 연결이 아직 살아 있습니다(keep-alive). 새로 연결하지 않고 그대로 씁니다.', 'good', true); step('TLS 핸드셰이크', 0, '기존 연결은 이미 암호화돼 있습니다. 핸드셰이크도 다시 하지 않습니다.', 'good', true); }
    else { step('TCP 연결', 1, '그 IP의 443번 포트로 TCP 연결을 맺습니다(3-way handshake). 서버까지 한 번 왕복하는 시간이 듭니다.', ''); step('TLS 핸드셰이크', 1, 'TLS 핸드셰이크로 서버의 인증서를 확인하고 암호화 키를 합의합니다. 한 번 더 왕복합니다(TLS 1.3 기준).', ''); }
    step('HTTP 요청 전송', one, '암호화된 연결 위로 HTTP 요청을 보냅니다. 요청 줄, 헤더(Host, 쿠키, User-Agent 등)가 서버로 갑니다. 서버까지 한 방향으로 가는 시간(왕복의 절반)이 듭니다.', '');
    if (cdn) { maker = 'CDN 서버'; step('CDN 서버', 0, '사용자와 가까운 곳에 있는 CDN 서버가 요청을 받습니다. 보관하고 있던 logo.png 사본을 바로 돌려줍니다. 원래 서버(오리진)에는 요청이 가지 않습니다.', 'good'); }
    else {
      step('리버스 프록시 (nginx)', 0, '가장 먼저 요청을 받는 것은 nginx입니다. TLS를 풀고, 경로를 보고 어디서 처리할지 정합니다.', '');
      if (c.what === 'static') { maker = '웹 서버 (nginx)'; step('정적 파일 응답', 0, '/static/ 경로이므로 nginx가 디스크의 파일을 직접 읽어 응답합니다. 애플리케이션 서버를 거치지 않습니다.', 'good'); }
      else { maker = '애플리케이션 서버 (스프링)';
        step('애플리케이션 서버 (톰캣)', 0, 'nginx가 요청을 뒤쪽의 톰캣(8080 포트)으로 넘깁니다. 톰캣이 스레드 풀에서 스레드 하나를 배정하고, 필터를 거쳐 스프링의 DispatcherServlet으로 전달합니다.', '');
        step('스프링 (컨트롤러 → 서비스)', 0, 'DispatcherServlet이 /orders를 처리할 컨트롤러를 찾아 실행합니다. 컨트롤러는 서비스를, 서비스는 리포지토리를 호출합니다.', '');
        step('DB 조회', 0, '커넥션 풀에서 커넥션을 빌려 SQL을 실행하고 결과를 받은 뒤, 커넥션을 풀에 돌려줍니다.', '');
        step('응답 생성', 0, '조회 결과를 JSON이나 HTML로 바꿔 응답을 만듭니다. 응답은 톰캣, nginx를 거쳐 되돌아갑니다.', '');
      }
    }
    step('응답 수신과 화면 표시', one, '응답이 서버에서 브라우저까지 한 방향으로 와서 도착합니다. HTML이라면 브라우저가 해석하면서 그 안의 CSS, 스크립트, 이미지 주소를 발견하고, 그것들에 대해 같은 과정을 반복합니다.', 'good');
    if (!c.conn) sum.push((!c.dns ? '첫 요청에서는 DNS 조회, TCP 연결, TLS 핸드셰이크가' : '이번 요청에서는 TCP 연결과 TLS 핸드셰이크가') + ' 실제 요청보다 먼저 일어나, 요청 하나에 왕복이 ' + total + '번 듭니다. 연결을 다시 쓰면 1번입니다. 서버가 아무리 빨라도 이 왕복들은 줄지 않으므로, 연결을 유지해 재사용하는 것(keep-alive, HTTP/2)이 체감 속도에 큰 영향을 줍니다.'); else if (!c.dns) sum.push('맺어 둔 연결을 다시 쓰면 DNS 캐시가 비어 있어도 DNS 조회를 하지 않습니다. 이름을 IP 주소로 바꾸는 일은 새 연결을 맺을 때만 필요합니다.');
    if (c.what === 'static' && !cdn) sum.push('정적 파일은 웹 서버가 직접 내어 줍니다. 애플리케이션 서버(WAS)는 실행해야 결과가 나오는 요청만 맡습니다. 리버스 프록시를 앞에 두면 TLS 처리, 정적 파일, 부하 분산, 내부 서버 숨기기를 한곳에서 할 수 있습니다.');
    if (cdn) sum.push('CDN은 정적 파일의 사본을 세계 여러 곳에 두고 가까운 곳에서 응답합니다. 왕복 횟수는 그대로지만 한 번의 왕복에 드는 시간이 짧아지고, 원래 서버로 오는 요청이 줄어듭니다.');
    if (c.what === 'api') sum.push('서버 안에서는 요청이 nginx, 톰캣, 스프링, DB를 차례로 거칩니다. 어느 구간에서 시간이 얼마나 드는지는 요청과 쿼리에 따라 다릅니다. 성능 문제를 볼 때 어느 구간에서 시간이 드는지부터 나눠 보는 이유입니다.');
    return { events: ev, summary: sum, row: [total + '번', (rows.length - skipped) + '개', skipped + '개', maker] };
  },
  render: function (v, sim, t, H, shown) {
    var last = shown[shown.length - 1], s = last ? last.snap : { rows: [], total: 0 };
    if (s.rows.length) H.table(v, ['단계', '상대와 주고받은 왕복', '누적 왕복'], s.rows, '거친 단계'); else H.text(v, '실행을 누르면 시작합니다.');
  },
  // 그림: 브라우저에서 출발한 요청이 DNS, 프록시, 애플리케이션 서버, DB를 차례로 거치는 순서.
  draw: function (P, sim, shown) {
    var c = sim.c, last = shown[shown.length - 1], s = last ? last.snap : { rows: [], total: 0 }, stat = c.what === 'static', cdn = stat && c.cdn, edge = cdn ? 'cdn' : 'px';
    var actors = [['b', '브라우저', 'wait'], ['dns', 'DNS']].concat(cdn ? [['cdn', 'CDN 서버']] : [['px', 'nginx (프록시)']]).concat(stat ? [] : [['app', '톰캣 + 스프링'], ['db', 'DB']]);
    var map = { '주소 해석': ['b'], 'DNS 조회': ['b', 'dns'], 'TCP 연결': ['b', edge], 'TLS 핸드셰이크': ['b', edge], 'HTTP 요청 전송': ['b', edge], '리버스 프록시 (nginx)': ['px'], '애플리케이션 서버 (톰캣)': ['px', 'app'], '스프링 (컨트롤러 → 서비스)': ['app'], 'DB 조회': ['app', 'db'], '응답 생성': ['app', 'px'], '응답 수신과 화면 표시': [edge, 'b'], '정적 파일 응답': [edge], 'CDN 서버': ['cdn'] };
    var msgs = s.rows.map(function (r) { var name = P.v(r.cells[0]), m = map[name] || ['b']; return { f: m[0], t: m[1], s: name.replace(/ \(.*\)$/, '') + (P.v(r.cells[1]) === '-' ? '' : ' ' + P.v(r.cells[1])), cls: P.c(r.cells[2]) }; });
    var end = P.seq(actors, msgs, { keep: 11 });
    P.box('tot', 16, end + 14, 648, 34, { cls: 'plain', title: '지금까지 브라우저가 기다린 왕복', right: s.total + '번' });
    P.size(680, end + 64);
    P.note('화살표는 그 단계에서 누가 누구에게 갔는지를 나타냅니다. 왕복 수는 브라우저가 상대에게 보내고 답을 받기까지 오간 횟수입니다.');
  },
  assume: '열여섯 가지 조합의 단계를 실제 소프트웨어로 실행해, 단계마다 그 일이 일어났는지와 왕복 횟수, 응답을 만든 곳이 모형과 같은 것을 확인했습니다. 구성은 Docker 네트워크 하나에 DNS 서버(dnsmasq 2.92), 화면의 설정을 쓴 nginx 1.27.5, 스프링 부트 4.1.1(내장 톰캣 11.0.24, HikariCP, MySQL 8.4)을 두고, 브라우저 역할은 curl 8.22가 맡았습니다. 실제 브라우저로 실행한 것은 아닙니다. 왕복 횟수는 curl 쪽에서 나가는 패킷에 100ms 지연을 넣고(tc netem) curl이 잰 시간을 100ms로 나눠 셌습니다. 요청과 응답의 왕복은 서버가 처리한 시간을 빼고 셌고, 전체를 두 번 실행해 두 번 모두 같은 값이 나왔습니다. 첫 요청은 DNS 조회, TCP 연결, TLS 핸드셰이크(TLS 1.3), 요청과 응답에 한 번씩 모두 4번이었고, 연결을 다시 쓴 요청은 1번이었습니다. 시간 자체는 거리와 네트워크에 따라 달라지므로 화면에 적지 않았습니다. DNS 서버에 질의가 실제로 갔는지는 dnsmasq의 기록으로 확인했습니다. DNS 캐시는 curl의 것(60초 유지)이고, 캐시가 지난 뒤에도 연결이 남아 있으면 질의가 나가지 않는 것을 확인했습니다. 서버 쪽에서는 nginx가 TLS를 풀고 /static/은 뒤로 넘기지 않고 직접 응답한 것, 나머지 요청이 8080 포트의 톰캣 스레드, 필터, DispatcherServlet, 컨트롤러, 서비스, 리포지토리를 차례로 거쳐 커넥션 풀에서 빌린 커넥션으로 SQL을 실행한 것을 각 서버의 기록으로 확인했습니다. 화면의 nginx 설정은 스프링 부트가 같은 컴퓨터(127.0.0.1:8080)에 있는 경우이고, 실행에서는 다른 컨테이너의 8080 포트로 넘겼습니다. CDN은 상용 서비스가 아니라 nginx의 proxy_cache로 대신했고, DNS가 그 서버의 주소를 돌려주며 사본으로 답해 원래 서버에 요청이 가지 않는 것까지 확인했습니다. CDN이 사용자와 가까워 왕복 시간이 짧다는 것은 실행으로 재지 않았습니다. TLS 1.2의 핸드셰이크에 왕복이 한 번 더 든다는 것과 브라우저가 TLS 세션 재사용이나 HTTP/3로 왕복을 더 줄이기도 한다는 것은 이 실습에서 실행해 보지 않았습니다.',
});
