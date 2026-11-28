Lab.register({
  id: 'k8s', nav: '쿠버네티스 자가 치유', cat: '배포와 운영', mode: 'step',
  title: '컨테이너가 죽으면 누가 다시 띄우나',
  why: '서버 여러 대에 컨테이너를 띄워 운영하면, 컨테이너가 죽거나 서버가 꺼질 때마다 사람이 알아채고 어느 서버에 다시 띄울지 정해 명령해야 한다. 밤중의 장애나 수십 개의 컨테이너를 이렇게 손으로 감당하기는 어렵다. 쿠버네티스는 그 판단과 조치를 클러스터가 스스로 반복하게 해서, 사람이 매번 명령하지 않아도 되게 한다.',
  use: '컨테이너로 만든 서비스를 여러 서버에 나눠 운영하는 곳에서 쓴다. 배포 때 Pod를 차례로 새 버전으로 바꾸는 롤링 업데이트, 부하에 따라 개수를 늘리는 오토스케일링, 스프링 부트 액추에이터의 liveness·readiness 검사와 묶은 장애 대응이 흔한 쓰임이다. 서버 한두 대로 도는 작은 서비스에는 운영 부담이 커서 Docker Compose 같은 더 단순한 도구를 대신 쓰기도 한다.',
  intro: '쿠버네티스에는 "이 애플리케이션을 3개 띄워 둬라"처럼 원하는 상태를 적어 둡니다. 쿠버네티스는 실제 상태를 계속 지켜보다가 원하는 상태와 달라지면 스스로 맞춥니다. 죽은 Pod를 사람이 손대지 않아도 새것으로 바꿔 놓는 이런 동작을 자가 치유라고 합니다.',
  terms: ['Kubernetes', 'Pod, Deployment, Service', '헬스 체크(Liveness, Readiness)', '오토스케일링', '컨테이너와 이미지'], ranks: ['container', 'deploy', 'cloud'],
  controls: [
    { id: 'what', label: '일어나는 일', type: 'select', value: 'kill', options: [['kill', 'Pod 하나가 갑자기 죽는다'], ['node', '노드(서버) 한 대가 통째로 죽는다'], ['scale', '복제본 수를 3에서 5로 바꾼다'], ['hang', '애플리케이션이 멈췄다 (프로세스는 살아 있음)'], ['notready', '애플리케이션이 잠시 요청을 받을 수 없다 (DB 연결 끊김)']] },
  ],
  presets: [
    { t: '처음 설정으로', q: '복제본이 3개일 때 Pod 하나가 갑자기 죽으면 누가 다시 띄우나', d: 'Pod 하나가 죽습니다. 새 Pod가 자동으로 만들어집니다.', v: { what: 'kill' } },
    { t: '노드가 죽으면', q: '노드(서버) 한 대가 통째로 죽으면', d: '그 노드에 있던 Pod가 다른 노드에 다시 만들어집니다.', v: { what: 'node' } },
    { t: '복제본 수를 늘리면', q: '복제본 수를 3에서 5로 바꾸면', d: '숫자만 바꾸면 쿠버네티스가 모자란 만큼 만듭니다.', v: { what: 'scale' } },
    { t: '프로세스는 살아 있는데 멈췄다면', q: '애플리케이션이 멈췄는데 프로세스는 살아 있으면', d: 'liveness 검사가 실패해 컨테이너를 재시작합니다.', v: { what: 'hang' } },
    { t: '잠시 요청을 못 받는 상태라면', q: '애플리케이션이 DB 연결이 끊겨 잠시 요청을 받을 수 없으면', d: 'readiness 검사가 실패해 요청만 끊습니다. 재시작하지 않습니다.', v: { what: 'notready' } },
  ],
  code: function (c) {
    return 'apiVersion: apps/v1\nkind: Deployment\nmetadata: { name: shop }\nspec:\n  replicas: ' + (c.what === 'scale' ? '5                 # 3에서 5로 수정' : '3                 # 원하는 상태: Pod 3개') + '\n  selector:\n    matchLabels: { app: shop }\n  template:\n    metadata:\n      labels: { app: shop }\n    spec:\n      containers:\n        - name: app\n          image: shop:1.0\n          livenessProbe:        # 실패하면 컨테이너 재시작\n            httpGet: { path: /actuator/health/liveness, port: 8080 }\n          readinessProbe:       # 실패하면 요청 대상에서만 제외\n            httpGet: { path: /actuator/health/readiness, port: 8080 }';
  },
  label: function (c) { return { kill: 'Pod 하나 죽음', node: '노드 한 대 죽음', scale: '복제본 3 → 5', hang: '애플리케이션 멈춤', notready: '잠시 요청 불가' }[c.what]; },
  columns: ['쿠버네티스가 한 일', '사람이 한 일', '복구 후 Pod 수'],
  simulate: function (c) {
    var ev = [], sum = [], want = 3, pods = [{ n: 'shop-a', node: '노드 1', st: '실행 중', svc: true }, { n: 'shop-b', node: '노드 2', st: '실행 중', svc: true }, { n: 'shop-c', node: '노드 2', st: '실행 중', svc: true }], did, human = '없음';
    function push(s, k) { ev.push({ s: s, k: k, snap: { want: want, pods: pods.map(function (p) { return { n: p.n, node: p.node, st: p.st, svc: p.svc }; }) } }); }
    push('평소 상태입니다. Deployment에 "복제본 3개"라고 적혀 있고, 실제로 Pod 3개가 노드 세 대 가운데 두 대(노드 1, 노드 2)에 나뉘어 실행 중입니다. Service가 요청을 세 Pod에 나눠 보냅니다.', '');
    if (c.what === 'kill') {
      pods[1].st = '죽음'; pods[1].svc = false; push('shop-b Pod가 사라졌습니다(예: 노드의 자원이 모자라 쫓겨남). Service는 이 Pod로 요청을 보내지 않게 됩니다. 실제 Pod 수는 2개가 됐습니다.', 'bad');
      push('컨트롤러가 상태를 비교합니다. 원하는 수 3, 실제 2. 하나가 모자랍니다. 누가 알려 주지 않아도 이 비교는 계속 반복되고 있습니다.', '');
      pods[1] = { n: 'shop-d', node: '노드 3', st: '시작 중', svc: false }; push('새 Pod shop-d를 만듭니다. 스케줄러가 여유 있는 노드(여기서는 Pod가 하나도 없는 노드 3)를 골라 배치하고, 그 노드의 kubelet이 컨테이너를 띄웁니다. 사라진 Pod를 살리는 것이 아니라 새것으로 교체합니다.', '');
      pods[1].st = '실행 중'; pods[1].svc = true; push('shop-d가 준비 상태 검사(readiness)를 통과했습니다. Service가 요청을 보내기 시작합니다. 다시 3개입니다.', 'good');
      did = '새 Pod 1개 생성'; sum.push('사람이 손대지 않았는데 Pod가 다시 3개가 됐습니다. 이것이 자가 치유입니다. Pod는 언제든 죽고 교체될 수 있는 일회용으로 다룹니다. 그래서 Pod가 교체되면 컨테이너 안의 파일과 세션은 사라지므로 상태는 외부 저장소(볼륨, DB, Redis)에 두고, Pod의 IP 대신 Service의 고정된 이름으로 접근합니다. 한편 Pod는 그대로 두고 컨테이너의 프로세스만 죽으면, 새 Pod를 만들지 않고 kubelet이 같은 Pod 안에서 컨테이너를 다시 시작합니다.');
    }
    if (c.what === 'node') {
      pods[1].st = '연락 끊김'; pods[2].st = '연락 끊김'; push('노드 2가 통째로 꺼졌습니다. 그 위에 있던 shop-b, shop-c와 연락이 끊깁니다. Service는 아직 두 Pod를 대상에서 빼지 않아서, 그리로 간 요청은 응답을 받지 못합니다.', 'bad');
      pods[1].st = '죽음'; pods[1].svc = false; pods[2].st = '죽음'; pods[2].svc = false; push('컨트롤 플레인이 노드 2의 응답이 끊긴 것을 알아채고(기본 설정에서 약 50초) 노드를 NotReady로 바꿉니다. 그 위의 Pod들은 준비되지 않은 것으로 표시되어 Service의 대상에서 빠집니다. Pod를 지운 것은 아니어서 아직 새 Pod를 만들지 않고, 요청은 shop-a 혼자 받습니다.', '');
      pods.push({ n: 'shop-d', node: '노드 1', st: '시작 중', svc: false }); pods.push({ n: 'shop-e', node: '노드 3', st: '시작 중', svc: false }); push('노드가 응답하지 않은 채 5분(Pod에 자동으로 붙는 toleration의 기본값 300초)이 지나면 두 Pod에 삭제 표시가 붙습니다. 원하는 수 3, 실제 1이 되어, 모자란 2개를 살아 있는 노드에 새로 만듭니다. 옛 Pod 둘은 노드가 꺼져 있어 지워지지 못하고 Terminating으로 남습니다.', '');
      pods[3].st = '실행 중'; pods[3].svc = true; pods[4].st = '실행 중'; pods[4].svc = true; push('새 Pod들이 준비되어 요청을 받습니다. 그 사이 6분 가까이 shop-a 혼자 요청을 감당했습니다.', 'good');
      did = '새 Pod 2개를 다른 노드에 생성'; sum.push('노드 장애에도 견디려면 Pod가 여러 노드에 흩어져 있어야 합니다. 세 개가 모두 한 노드에 있었다면 서비스가 몇 분 동안 완전히 멈췄을 것입니다. 노드 장애는 감지와 축출에 기본 설정으로 몇 분이 걸리므로, 그동안 남은 Pod가 요청을 감당할 수 있어야 합니다.');
    }
    if (c.what === 'scale') {
      want = 5; human = 'replicas 숫자 수정'; push('운영자가 Deployment의 replicas를 5로 고쳤습니다. 한 일은 "원하는 상태"의 숫자를 바꾼 것뿐입니다. Pod를 직접 만들라는 명령은 하지 않았습니다.', '');
      push('컨트롤러가 비교합니다. 원하는 수 5, 실제 3. 두 개가 모자랍니다.', '');
      pods.push({ n: 'shop-d', node: '노드 1', st: '시작 중', svc: false }); pods.push({ n: 'shop-e', node: '노드 3', st: '시작 중', svc: false }); push('Pod 두 개를 새로 만듭니다.', '');
      pods[3].st = '실행 중'; pods[3].svc = true; pods[4].st = '실행 중'; pods[4].svc = true; push('준비가 끝나 Service의 대상에 추가됩니다. 요청이 Pod 5개에 나뉩니다.', 'good');
      did = '새 Pod 2개 생성'; sum.push('쿠버네티스에는 "무엇을 하라"가 아니라 "어떤 상태여야 한다"를 알려 줍니다(선언형). 복제본 수를 CPU 사용률에 따라 자동으로 바꿔 주는 것이 오토스케일러(HPA)입니다.');
    }
    if (c.what === 'hang') {
      pods[1].st = '멈춤 (프로세스는 있음)'; push('shop-b의 애플리케이션에서 요청을 처리하는 스레드가 모두 멈춰(예: 교착 상태) 응답하지 않습니다. 프로세스는 살아 있어서 쿠버네티스가 보기에 컨테이너는 "실행 중"입니다. 그대로 두면 이 Pod로 간 요청은 계속 실패합니다.', 'bad');
      pods[1].st = 'liveness 검사 실패'; pods[1].svc = false; push('kubelet이 주기적으로 보내는 liveness 검사(기본 10초마다, 1초 안에 응답이 없으면 실패)가 세 번 연속 실패합니다. "이 컨테이너는 스스로 회복할 수 없는 상태"라고 판단합니다. 같은 때 readiness 검사도 실패해 Service의 대상에서 빠집니다.', '');
      pods[1].st = '컨테이너 재시작 중'; push('kubelet이 그 컨테이너에 종료 신호(SIGTERM)를 보냅니다. 멈춘 요청이 끝나지 않아 애플리케이션이 스스로 끝나지 못하자, 기다리는 한도(기본 30초)가 지난 뒤 강제로 종료하고(SIGKILL, 종료 코드 137) 같은 Pod 안에서 다시 시작합니다.', '');
      pods[1].st = '실행 중'; pods[1].svc = true; push('애플리케이션이 다시 떠서 검사를 통과하고 요청을 받습니다.', 'good');
      did = '컨테이너 재시작'; sum.push('liveness 검사는 "재시작하면 나아지는 문제"를 잡기 위한 것입니다. DB 연결 같은 외부 의존성을 liveness에 넣으면 DB 장애 때 모든 Pod가 끝없이 재시작되므로, 애플리케이션 자체의 상태만 보게 합니다.');
    }
    if (c.what === 'notready') {
      pods[1].st = 'readiness 검사 실패'; pods[1].svc = false; push('shop-b가 DB 연결을 잃어 지금은 요청을 처리할 수 없습니다. readiness 검사가 실패합니다. 쿠버네티스는 이 Pod를 Service의 요청 대상에서 뺍니다. 컨테이너는 그대로 둡니다.', 'bad');
      push('요청은 나머지 두 Pod로만 갑니다. shop-b는 재시작되지 않고 스스로 회복하기를 기다립니다. Pod 수는 여전히 3개라서 새 Pod도 만들지 않습니다.', '');
      pods[1].st = '실행 중'; pods[1].svc = true; push('shop-b가 DB에 다시 연결됐습니다. readiness 검사를 통과하자 Service가 다시 요청을 보냅니다.', 'good');
      did = '요청 대상에서 뺐다가 다시 포함'; sum.push('readiness 검사는 "잠깐 못 받을 뿐 곧 괜찮아지는 상태"를 다룹니다. 기동 직후 준비가 덜 됐을 때나 배포 중에도 같은 원리로 요청을 막습니다. liveness는 재시작, readiness는 요청 차단이라는 차이가 핵심입니다.');
    }
    sum.push('컨트롤러는 원하는 상태와 실제 상태를 끊임없이 비교해 차이를 메웁니다. 이 반복이 쿠버네티스의 기본 동작 원리입니다.');
    return { events: ev, summary: sum, row: [did, human, pods.filter(function (p) { return p.st === '실행 중'; }).length + '개'] };
  },
  render: function (v, sim, t, H, shown) {
    var last = shown[shown.length - 1], s = last ? last.snap : null;
    if (!s) { H.text(v, '실행을 누르면 시작합니다.'); return; }
    H.table(v, ['Pod', '노드', '상태', 'Service가 요청을 보내는가'], s.pods.map(function (p) { return { cls: p.st === '죽음' ? 'gone' : '', cells: [p.n, p.node, { v: p.st, cls: p.st === '실행 중' ? 'good' : p.st === '죽음' || p.st.indexOf('실패') >= 0 || p.st.indexOf('멈춤') >= 0 ? 'bad' : 'hot' }, { v: p.svc ? '예' : '아니오', cls: p.svc ? '' : 'bad' }] }; }), 'Pod 목록');
  },
  // 그림: 위에 Deployment(원하는 상태)와 Service, 아래에 노드 세 대와 그 위의 Pod. Service의 화살표는 요청이 가는 Pod.
  draw: function (P, sim, shown) {
    var c = sim.c, last = shown[shown.length - 1], s = last ? last.snap : { want: 3, pods: [] }, exist = s.pods.filter(function (p) { return p.st !== '죽음'; }).length, notOk = s.pods.some(function (p) { return p.st !== '죽음' && p.st !== '실행 중'; }), to = s.pods.filter(function (p) { return p.svc; }).length, nodeDown = c.what === 'node' && shown.length >= 2;
    P.size(680, 330);
    P.box('dep', 16, 16, 300, 44, { cls: 'plain', title: 'Deployment (원하는 상태)', right: 'Pod ' + s.want + '개' });
    P.box('svc', 364, 16, 300, 44, { cls: 'wait', title: 'Service (요청을 나눠 보냄)', right: to + '곳으로' });
    P.text('cmp', 16, 84, '지금 있는 Pod ' + exist + '개, 원하는 수' + (exist < s.want ? '보다 모자람' : '와 같음') + (to < exist ? ' · 그중 요청을 받는 Pod ' + to + '개' : ''), { cls: exist < s.want ? 'bad' : notOk ? '' : 'good' });
    ['노드 1', '노드 2', '노드 3'].forEach(function (name, i) {
      var x = 16 + i * 222, k = 0;
      P.region('node' + i, x, 100, 204, 214, name + (nodeDown && i === 1 ? ' (꺼짐)' : ''));
      s.pods.forEach(function (p) {
        if (p.node !== name) return; var id = 'pod_' + p.n, st = p.st;
        P.box(id, x + 12, 136 + k * 56, 180, 48, { cls: st === '실행 중' ? 'good' : st === '죽음' || st.indexOf('실패') >= 0 || st.indexOf('멈춤') >= 0 ? 'bad' : 'hot', title: p.n, sub: st });
        if (p.svc) P.arrow('rq_' + p.n, 'svc:b:' + (0.2 + i * 0.3), id + (k ? ':r' : ':t'), { cls: 'good' });
        k++;
      });
    });
    P.note('초록 화살표는 Service가 요청을 보내는 Pod입니다. 새 Pod는 준비가 끝난 뒤에야 화살표가 연결됩니다.');
  },
  assume: '복제본 3개, 노드 세 대의 단순한 구성입니다. 다섯 가지 모두 실제 쿠버네티스 1.37.0 클러스터(kind 0.33.0으로 이 PC의 Docker 위에 띄운 컨트롤 플레인 1대와 워커 노드 3대)에 화면의 Deployment를 그대로 넣고(이미지 이름만 바꿈) 실행해 확인했습니다. 애플리케이션은 스프링 부트 4.1.1과 액추에이터로 예시로 만든 프로그램이고, /actuator/health/liveness와 readiness는 스프링 부트가 쿠버네티스 위에서 도는 것을 알아채고 스스로 켰습니다. 화면에 없는 Service(포트 80에서 8080으로)는 따로 만들었습니다. 처음 배치(노드 1에 하나, 노드 2에 둘)는 노드 3을 잠시 스케줄 금지로 두고 Pod를 띄워 만들었습니다. 사건은 이렇게 일으켰습니다: Pod를 Eviction API로 쫓아냄, 노드 2의 컨테이너를 멈춤, replicas를 5로 고친 YAML을 다시 적용, 톰캣의 요청 스레드를 모두 멈춤, 스프링 부트에 ReadinessState.REFUSING_TRAFFIC을 알림(DB 연결이 끊긴 상황을 대신함). 걸린 시간은 이 PC에서 잰 값으로, 쫓겨난 Pod의 교체는 약 12초, 멈춘 애플리케이션은 약 30초 뒤 Service에서 빠지고 약 60초 뒤 재시작되어 약 70초 뒤 다시 요청을 받았고, 노드 장애는 약 58초 뒤 Service에서 빠지고 약 355초 뒤 새 Pod가 만들어져 약 371초 뒤 3개가 됐습니다(노드 감지 시간과 toleration 300초는 기본 설정). 새 Pod가 놓인 노드는 그때 스케줄러가 정한 것입니다. 컨테이너의 프로세스만 죽인 경우(PID 1에 SIGTERM)는 같은 Pod에서 재시작 수가 1 늘었습니다. Deployment, 컨트롤러, 두 가지 검사의 정의는 쿠버네티스 공식 문서를 따랐습니다.',
});
