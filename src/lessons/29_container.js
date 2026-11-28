Lab.register({
  id: 'container', nav: '컨테이너와 가상 머신', cat: '배포와 운영', mode: 'step',
  title: '컨테이너는 왜 가볍고 빨리 뜨나',
  why: '서버에 자바와 라이브러리를 직접 설치해 돌리면 서버마다 버전과 설정이 조금씩 달라지고, 이를 가상 머신으로 나누면 격리는 되지만 무겁다. 컨테이너는 자바와 라이브러리까지 이미지 하나로 만들어 어느 서버에서나 같은 환경으로 띄우고, 리눅스 커널의 네임스페이스와 cgroups로 프로세스를 떼어 놓고 쓸 자원을 제한해서, 운영체제를 따로 올리지 않고도 격리된 실행 환경을 만든다.',
  use: '스프링 부트 애플리케이션을 Docker 이미지로 만들어 개발 PC, 테스트 서버, 운영 서버에서 똑같이 실행하고, 쿠버네티스가 이 컨테이너들을 여러 서버에 띄우고 죽으면 다시 띄운다. 자바는 힙 말고도 메모리를 쓰므로 컨테이너 메모리 제한보다 힙을 충분히 작게 잡는다. 다른 운영체제를 돌려야 하면 가상 머신을 쓴다.',
  intro: '같은 애플리케이션을 여러 개 띄울 때, 가상 머신은 인스턴스마다 운영체제를 통째로 올리고 컨테이너는 호스트의 커널을 함께 씁니다. 방식과 개수를 바꿔 가며 올라가는 것들과 메모리 사용을 비교하고, 컨테이너에 메모리 제한을 걸었을 때 무슨 일이 생기는지도 보세요.',
  terms: ['컨테이너와 이미지', '컨테이너와 가상 머신의 차이', '네임스페이스와 cgroups'], ranks: ['container', 'cloud', 'deploy'],
  controls: [
    { id: 'kind', label: '격리 방식', type: 'select', value: 'container', options: [['vm', '가상 머신'], ['container', '컨테이너']] },
    { id: 'n', label: '띄울 인스턴스 수', type: 'range', min: 1, max: 6, value: 3, fmt: function (v) { return v + '개'; } },
    { id: 'limit', label: '컨테이너 메모리 제한', type: 'select', value: '1024', options: [['256', '256MB'], ['512', '512MB'], ['1024', '1GB']], show: function (c) { return c.kind === 'container'; }, hint: '애플리케이션은 실행 중 약 400MB를 씁니다.' },
  ],
  presets: [
    { t: '처음 설정으로', q: '메모리 제한이 1GB인 컨테이너 3개를 띄우면 운영체제와 메모리는 어떻게 쓰이나', d: '컨테이너 3개. 호스트의 커널을 함께 씁니다.', v: { kind: 'container', n: 3, limit: '1024' } },
    { t: '같은 것을 가상 머신으로', q: '같은 3개를 가상 머신으로 띄우면', d: '인스턴스마다 운영체제가 하나씩 더 올라갑니다.', v: { kind: 'vm', n: 3, limit: '1024' } },
    { t: '6개로 늘리면', q: '가상 머신을 6개 띄우면', d: '가상 머신마다 운영체제(게스트 커널)가 하나씩 더 뜹니다.', v: { kind: 'vm', n: 6, limit: '1024' } },
    { t: '컨테이너 6개', q: '컨테이너 방식 그대로 인스턴스를 6개로 늘리면', d: '애플리케이션이 쓰는 만큼만 늘어납니다.', v: { kind: 'container', n: 6, limit: '1024' } },
    { t: '메모리 제한을 256MB로', q: '띄울 인스턴스 수를 1개로, 컨테이너 메모리 제한을 256MB로 줄이면', d: '애플리케이션이 400MB를 쓰려다 강제 종료됩니다.', v: { kind: 'container', n: 1, limit: '256' } },
  ],
  code: function (c) {
    if (c.kind === 'vm') return '# 가상 머신 ' + c.n + '대\n# 각 VM: 가상 하드웨어 + 게스트 OS(커널 포함) + JDK + app.jar\n\n$ ssh vm-1\n$ java -jar app.jar';
    return '# Dockerfile\n# JRE가 들어 있는 기본 이미지\nFROM eclipse-temurin:21-jre\nCOPY build/libs/app.jar app.jar\n# 힙의 최대 크기를 384MB로 정함\nENTRYPOINT ["java", "-Xmx384m", "-jar", "app.jar"]\n\n# 실행 (컨테이너 ' + c.n + '개, 스왑 없이 메모리 ' + c.limit + 'MB까지)\n$ docker run -d --memory=' + c.limit + 'm --memory-swap=' + c.limit + 'm my-app:1.0';
  },
  label: function (c) { return (c.kind === 'vm' ? '가상 머신 ' : '컨테이너 ') + c.n + '개' + (c.kind === 'container' ? ' · 제한 ' + c.limit + 'MB' : ''); },
  columns: ['올라간 운영체제(커널)', '메모리 사용', '인스턴스 하나가 뜨는 데 걸리는 일', '결과'],
  simulate: function (c) {
    var vm = c.kind === 'vm', APP = 400, OS = 1024, ev = [], layers = [], inst = [], mem = 0, killed = false, sum = [];
    function push(s, k) { ev.push({ s: s, k: k, snap: { layers: layers.slice(), inst: inst.slice(), mem: mem } }); }
    layers.push(['하드웨어 (CPU, 메모리, 디스크)', '']); layers.push(['호스트 운영체제 (커널)', '']); mem = OS;
    push('물리 서버 한 대에 호스트 운영체제가 떠 있습니다. 여기에 애플리케이션 인스턴스 ' + c.n + '개를 서로 격리해서 띄우려 합니다.', '');
    if (vm) {
      layers.push(['하이퍼바이저 (가상 하드웨어를 만들어 줌)', 'hot']); push('하이퍼바이저가 물리 자원을 나눠 가짜 컴퓨터(가상 하드웨어)를 만듭니다.', '');
      for (var i = 1; i <= c.n; i++) { inst.push(['VM ' + i, '게스트 OS 부팅 중', 'b']); mem += OS; push('VM ' + i + ': 가상 하드웨어 위에서 게스트 운영체제를 처음부터 부팅합니다. 커널을 올리고 시스템 서비스를 시작하는 데 수십 초가 걸리고, 운영체제만으로 메모리를 약 1GB 씁니다.', ''); inst[i - 1] = ['VM ' + i, '게스트 OS(커널) + JDK + app', 'd']; mem += APP; push('VM ' + i + ': 부팅이 끝난 뒤 그 안에서 애플리케이션을 실행합니다. 이 VM은 자기만의 커널을 가지고 있어 다른 VM과 커널까지 분리됩니다.', ''); }
      sum.push('가상 머신은 인스턴스마다 운영체제를 통째로 가지므로 무겁고 느리게 뜨지만, 커널까지 분리되어 격리가 강합니다. 다른 종류의 운영체제도 올릴 수 있습니다.');
    } else {
      layers.push(['컨테이너 런타임 (Docker 등)', 'hot']); push('컨테이너 런타임은 가상 하드웨어를 만들지 않습니다. 호스트 커널의 기능으로 프로세스를 격리해서 실행할 뿐입니다.', '');
      for (var j = 1; j <= c.n; j++) {
        inst.push(['컨테이너 ' + j, '이미지 준비', 'b']); push('컨테이너 ' + j + ': 이미지(애플리케이션과 실행에 필요한 파일 묶음)를 읽기 전용으로 깔고, 그 위에서 프로세스를 시작합니다. 운영체제를 부팅하지 않으므로 프로세스 하나를 띄우는 시간이면 됩니다. 같은 이미지는 컨테이너끼리 공유합니다.', '');
        if (+c.limit < APP) { inst[j - 1] = ['컨테이너 ' + j, 'OOMKilled (메모리 제한 초과)', 'r']; killed = true; push('컨테이너 ' + j + ': 힙의 최대 크기를 -Xmx384m로 정해 두었으므로 JVM은 컨테이너 제한과 상관없이 힙을 늘리고, 애플리케이션이 약 400MB를 쓰려다 제한 ' + c.limit + 'MB에 닿습니다. 스왑도 막아 두었으므로(--memory-swap) 커널(cgroups)이 제한을 넘은 프로세스를 강제로 종료합니다. 종료 코드는 137이고, 로그에는 자바의 OutOfMemoryError가 남지 않습니다. 프로세스가 통째로 사라진 것입니다.', 'bad'); }
        else { inst[j - 1] = ['컨테이너 ' + j, '프로세스(JRE + app) · 제한 ' + c.limit + 'MB', 'd']; mem += APP; push('컨테이너 ' + j + ': 실행 중입니다. 네임스페이스 덕분에 이 프로세스는 자기만의 파일 시스템, 네트워크, 프로세스 목록을 가진 것처럼 보이지만, 실제로는 호스트 커널 위의 평범한 프로세스입니다. 컨테이너 안에서 보면 이 자바 프로세스의 PID가 1이고, 보이는 프로세스도 자기 하나뿐입니다.', 'good'); }
      }
      sum.push('컨테이너는 커널을 공유하므로 가볍고 빨리 뜹니다. 대신 격리는 가상 머신보다 약하고, 호스트와 같은 종류의 커널에서만 동작합니다. "보이는 범위"는 네임스페이스가, "쓸 수 있는 자원량"은 cgroups가 나눕니다.');
      if (killed) sum.push('메모리 제한보다 많이 쓰면 커널이 컨테이너를 강제 종료합니다(OOMKilled, 종료 코드 137). 그래서 -Xmx는 힙 밖에서 쓰는 메모리까지 생각해 컨테이너 제한보다 충분히 작게 잡습니다. -Xmx를 적지 않으면 JVM이 컨테이너 제한을 보고 최대 힙을 작게 정해서(JDK 21, 256MB 제한에서 121MB), 이 애플리케이션은 커널이 종료하기 전에 자바의 OutOfMemoryError로 끝납니다. 또 --memory-swap 없이 --memory만 주면 Docker가 같은 크기의 스왑을 더 허용해서, 256MB 제한이어도 종료되지 않고 스왑을 쓰며 계속 돕니다.');
    }
    return { events: ev, summary: sum, row: [(vm ? 1 + c.n : 1) + '개', '약 ' + mem + 'MB', vm ? '운영체제 부팅 + 앱 시작' : '프로세스 시작', killed ? '강제 종료 (OOMKilled)' : '정상 실행'] };
  },
  render: function (v, sim, t, H, shown) {
    var last = shown[shown.length - 1], s = last ? last.snap : { layers: [], inst: [], mem: 0 };
    H.title(v, '인스턴스 (위쪽 층)'); H.slots(v, s.inst.map(function (x) { return [x[0] + ': ' + x[1], x[2]]; }), '아직 없음');
  },
  // 그림: 아래에서 위로 쌓이는 층. 가상 머신은 인스턴스마다 운영체제 층이 하나씩 더 있고, 컨테이너는 프로세스만 있다.
  draw: function (P, sim, shown) {
    var c = sim.c, vm = c.kind === 'vm', last = shown[shown.length - 1], s = last ? last.snap : { layers: [], inst: [], mem: 0 }, n = c.n, w = (648 - (n - 1) * 8) / n;
    P.size(680, 330);
    P.text('kc', 16, 60, '운영체제(커널) ' + (s.layers.length >= 2 ? 1 + (vm ? s.inst.length : 0) : 0) + '개', { bold: true });
    P.text('mem', 664, 60, '메모리 사용 약 ' + s.mem + 'MB', { anchor: 'end', cls: 'mut' });
    s.layers.forEach(function (l, i) { P.box('layer' + i, 16, 280 - i * 38, 648, 34, { cls: l[1] === 'hot' ? 'hot' : 'plain', title: l[0], center: true }); });
    s.inst.forEach(function (x, j) {
      var ix = 16 + j * (w + 8), state = x[1];
      P.region('ins' + j, ix, 80, w, 118, x[0]);
      if (vm) {
        P.box('os' + j, ix + 7, 154, w - 14, 34, { cls: state.indexOf('부팅') >= 0 ? 'hot' : 'wait', title: '게스트 OS', center: true });
        if (state.indexOf('app') >= 0) P.box('app' + j, ix + 7, 114, w - 14, 34, { cls: 'good', title: 'JDK + app', center: true });
      } else P.box('app' + j, ix + 7, 138, w - 14, 50, state.indexOf('OOM') >= 0 ? { cls: 'bad', title: 'OOMKilled', sub: '제한 초과', center: true } : state.indexOf('이미지') >= 0 ? { cls: 'hot', title: '이미지 준비', sub: ' ', center: true } : { cls: 'good', title: 'JRE + app', sub: '제한 ' + c.limit + 'MB', center: true });
    });
    if (!s.layers.length) P.text('hint', 340, 180, '실행을 누르면 아래층부터 쌓습니다', { cls: 'mut', anchor: 'middle' });
    P.note(vm ? '아래에서 위로 쌓인 층입니다. 가상 머신은 인스턴스마다 파란 "게스트 OS" 층을 하나씩 따로 가집니다.' : '아래에서 위로 쌓인 층입니다. 컨테이너에는 게스트 OS 층이 없고, 모든 컨테이너가 맨 아래의 호스트 커널 하나를 함께 씁니다. 점선 상자는 서로 격리된 범위입니다.');
  },
  assume: '운영체제의 메모리 약 1GB와 가상 머신의 부팅 시간은 차이의 방향을 보이기 위한 대략적인 예시이며 실제 값은 구성에 따라 크게 다릅니다. 컨테이너 쪽은 Docker Desktop 29.8.1(리눅스 컨테이너, cgroup v2)에서 화면의 Dockerfile과 docker run 명령을 그대로 써서(이미지 이름만 바꿈) eclipse-temurin:21-jre(Temurin 21.0.13.1) 위에 예시로 만든 자바 애플리케이션(1MB 배열 345개를 쥐고 있는 프로그램)을 1개, 3개, 6개 띄워 확인했습니다. 컨테이너마다 docker stats의 메모리 사용량은 367~388MiB(약 385~407MB)였고, 256MB 제한에서는 모두 OOMKilled(종료 코드 137, 로그에 OutOfMemoryError 없음), 512MB와 1GB 제한에서는 모두 정상 실행이었습니다. 모든 컨테이너가 같은 커널(Docker Desktop이 띄운 리눅스 VM의 커널 6.18.33.2-microsoft-standard-WSL2)을 보았고, 안에서 본 자기 PID는 1, 보이는 프로세스는 자기 하나였고, docker run부터 준비까지 1~2초 걸렸습니다(이 PC에서 본 값). 컨테이너마다 새로 쓴 층은 수십 kB이고 이미지(358MB)는 함께 씁니다. 요약의 -Xmx를 뺀 경우(최대 힙 256MB 제한에서 121MB, 512MB에서 123MB, 1GB에서 247MB, 모두 OutOfMemoryError로 종료)와 --memory-swap을 뺀 경우(256MB 제한에서 스왑을 쓰며 계속 실행)도 실제로 띄워 본 결과입니다. Dockerfile은 줄 맨 앞의 #만 주석으로 보므로, 명령 뒤에 붙인 # 글은 오류가 됩니다(FROM 줄에 붙였더니 빌드가 실패했습니다). 가상 머신 쪽은 실행하지 않았습니다. 이 PC의 Docker Desktop VM에는 /dev/kvm이 없어 그 안에서 가상 머신을 띄울 수 없고, 윈도우의 하이퍼바이저를 따로 켜는 것은 시스템 설정을 바꾸는 일이라 하지 않았습니다. 가상 머신이 인스턴스마다 게스트 운영체제를 부팅한다는 설명과, 컨테이너가 네임스페이스와 cgroups로 격리된다는 설명은 Docker와 리눅스 커널 문서를 따랐습니다. 윈도우나 맥의 Docker Desktop은 내부에 리눅스 가상 머신을 하나 두고 그 안에서 컨테이너를 돌립니다.',
});
