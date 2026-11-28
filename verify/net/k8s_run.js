// "쿠버네티스 자가 치유" 실습(k8s)의 다섯 가지 조합을 실제 쿠버네티스에서 실행한다. 사용: node verify/net/k8s_run.js → verify/net/k8s_probe.out.txt (15분쯤)
// 실제로 도는 것
//   쿠버네티스 : kind(쿠버네티스 SIG가 내는 도구, 환경 변수 KIND_BIN)로 띄운 클러스터 labv-k8s. 컨트롤 플레인 1대 + 워커 노드 3대(노드 1~3). 노드는 Docker 컨테이너이고
//               이미지는 kind 프로젝트가 내는 kindest/node(쿠버네티스 1.37.0). Docker 네트워크 labv-k8s-net(172.30.121.0/24), API 서버는 127.0.0.1:20150.
//               kubectl의 설정은 환경 변수 KUBECONFIG(전용 임시 파일), 캐시는 KUBECACHEDIR로 따로 둔다(사용자의 ~/.kube/config를 쓰지 않는다).
//               클러스터가 없으면 만들고, 끝나면 지운다(KEEP_CLUSTER=1이면 남긴다).
//   애플리케이션: verify/spring/src/K8sShopApp.java(스프링 부트 4.1.1 + 액추에이터, 예시로 만든 shop). 이미지 labv-k8s-shop:1.0(화면의 shop:1.0 대신)
//   Deployment : 화면의 YAML(실습 파일의 code()에서 뽑는다)을 이미지 이름만 바꿔 kubectl apply로 그대로 넣는다. Service shop(포트 80 → 8080)은 화면에 없어서 따로 만든다.
//   요청       : 클러스터 안의 curl Pod(labv-client, 컨트롤 플레인 노드에 둔다)가 Service 이름 shop으로 보낸다.
// 처음 상태를 실습과 같게 만드는 법: 노드 3을 잠시 스케줄 금지(cordon)로 두고 Pod 3개를 띄우면 노드 두 대에 1개, 2개로 나뉜다.
//   1개가 놓인 노드를 노드 1, 2개가 놓인 노드를 노드 2라고 부르고, 다 뜬 뒤 노드 3의 스케줄 금지를 푼다. Pod 이름은 노드 1의 것이 a, 노드 2의 것이 b, c(이름순).
// 사건(실습의 설정)
//   kill     : b를 Eviction API로 쫓아낸다(노드 자원 부족으로 쫓겨나는 것과 같은 축출. kubectl drain이 쓰는 API)
//   node     : 노드 2의 컨테이너를 docker stop으로 끈다(노드 2가 통째로 꺼짐). 끝나면 다시 켠다.
//   scale    : 화면의 YAML(replicas: 5)을 kubectl apply
//   hang     : b에 POST /lab/hang(톰캣 스레드가 모두 멈춤, 프로세스는 살아 있음)
//   notready : b에 POST /lab/db-down(readiness 실패). 40초 뒤 POST /lab/db-up
// 사건 뒤 0.5초마다 Pod 목록(이름, 노드, 상태, Ready, 재시작 수, 종료 표시)과 Service의 EndpointSlice(요청을 받는 Pod)를 읽어, 바뀔 때마다 적는다.
// 사건 전, 사건 직후, 끝난 뒤에는 Service로 요청 12번을 보내 어느 Pod가 응답했는지(못 받으면 FAIL) 적는다.
const fs = require('fs'), path = require('path'), cp = require('child_process');
const { load, combos } = require('../model_rows.js');
const JDK = 'E:/dev/jdk-21.0.12.1+1/bin', L = 'E:/dev/java-interview-lab/verify/spring';
const root = path.join(__dirname, '..', '..'), out = path.join(root, 'verify', 'out', 'k8s');
const KIND = process.env.KIND_BIN || 'kind', CLUSTER = 'labv-k8s', NET = 'labv-k8s-net', SUBNET = '172.30.121.0/24', IMG = 'labv-k8s-shop:1.0', CURL = 'curlimages/curl:latest';
const NODE_IMAGE = 'kindest/node:v1.37.0@sha256:a1ed56cfb0e7b93589bdf97c8cd566405a265939e3620fc4f5de89adff580ae5';
const ENV = Object.assign({}, process.env, { KUBECONFIG: path.join(out, 'kubeconfig'), KUBECACHEDIR: path.join(out, 'kubecache'), KIND_EXPERIMENTAL_DOCKER_NETWORK: NET });
const lesson = load('k8s');
const sh = (cmd, args, o) => cp.execFileSync(cmd, args, Object.assign({ encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: ENV, maxBuffer: 64 << 20 }, o || {}));
const shr = (cmd, args, o) => cp.spawnSync(cmd, args, Object.assign({ encoding: 'utf8', env: ENV, maxBuffer: 64 << 20 }, o || {}));
const kc = (args, input) => sh('kubectl', args, input ? { input, stdio: ['pipe', 'pipe', 'pipe'] } : {});
const sleep = ms => new Promise(r => setTimeout(r, ms));
const WEB = ['commons-logging-1.3.6.jar', 'jackson-annotations-2.21.jar', 'jackson-core-3.1.5.jar', 'jackson-databind-3.1.5.jar', 'jakarta.annotation-api-3.0.0.jar', 'jspecify-1.0.1.jar', 'jul-to-slf4j-2.0.18.jar', 'log4j-api-2.25.5.jar', 'log4j-to-slf4j-2.25.5.jar', 'logback-classic-1.5.38.jar', 'logback-core-1.5.38.jar', 'micrometer-commons-1.17.1.jar', 'micrometer-observation-1.17.1.jar', 'slf4j-api-2.0.18.jar', 'snakeyaml-2.6.jar', 'spring-aop-7.0.9.jar', 'spring-beans-7.0.9.jar', 'spring-boot-4.1.1.jar', 'spring-boot-autoconfigure-4.1.1.jar', 'spring-boot-http-converter-4.1.1.jar', 'spring-boot-jackson-4.1.1.jar', 'spring-boot-servlet-4.1.1.jar', 'spring-boot-starter-4.1.1.jar', 'spring-boot-starter-jackson-4.1.1.jar', 'spring-boot-starter-logging-4.1.1.jar', 'spring-boot-starter-tomcat-4.1.1.jar', 'spring-boot-starter-tomcat-runtime-4.1.1.jar', 'spring-boot-starter-webmvc-4.1.1.jar', 'spring-boot-tomcat-4.1.1.jar', 'spring-boot-web-server-4.1.1.jar', 'spring-boot-webmvc-4.1.1.jar', 'spring-context-7.0.9.jar', 'spring-core-7.0.9.jar', 'spring-expression-7.0.9.jar', 'spring-web-7.0.9.jar', 'spring-webmvc-7.0.9.jar', 'tomcat-embed-core-11.0.24.jar', 'tomcat-embed-el-11.0.24.jar', 'tomcat-embed-websocket-11.0.24.jar'].map(j => L + '/libs/' + j);
const ACT = ['spring-boot-actuator-4.1.1.jar', 'spring-boot-actuator-autoconfigure-4.1.1.jar', 'spring-boot-health-4.1.1.jar', 'spring-boot-micrometer-metrics-4.1.1.jar', 'spring-boot-micrometer-observation-4.1.1.jar', 'spring-boot-starter-actuator-4.1.1.jar', 'spring-boot-starter-micrometer-metrics-4.1.1.jar', 'micrometer-core-1.17.1.jar', 'micrometer-jakarta9-1.17.1.jar', 'HdrHistogram-2.2.2.jar'].map(j => L + '/libs-extra/' + j);

// 화면의 YAML(이미지 이름만 바꿈)
function screenYaml(c) {
  const y = lesson.code(c);
  if (!/\n {10}image: shop:1\.0\n/.test(y)) throw new Error('화면 YAML의 모양이 달라졌다');
  return y.replace('image: shop:1.0', 'image: ' + IMG);
}
const pods = () => JSON.parse(kc(['get', 'pods', '-l', 'app=shop', '-o', 'json'])).items.map(p => {
  const cs = (p.status.containerStatuses || [])[0] || {}, rd = (p.status.conditions || []).find(x => x.type === 'Ready');
  return { name: p.metadata.name, node: p.spec.nodeName || '', phase: p.status.phase, ready: !!(rd && rd.status === 'True'), restarts: cs.restartCount || 0, deleting: !!p.metadata.deletionTimestamp, ip: p.status.podIP || '',
    last: cs.lastState && cs.lastState.terminated ? cs.lastState.terminated.reason + ':' + cs.lastState.terminated.exitCode : '' };
}).sort((a, b) => a.name < b.name ? -1 : 1);
const endpoints = () => { const s = JSON.parse(kc(['get', 'endpointslices', '-l', 'kubernetes.io/service-name=shop', '-o', 'json'])).items, r = [];
  s.forEach(x => (x.endpoints || []).forEach(e => { if (e.conditions && e.conditions.ready) r.push(e.targetRef.name); })); return r.sort(); };
const nodesReady = () => JSON.parse(kc(['get', 'nodes', '-o', 'json'])).items.map(n => n.metadata.name + ':' + ((n.status.conditions.find(x => x.type === 'Ready') || {}).status === 'True' ? 'Ready' : 'NotReady') + ((n.spec.taints || []).map(t => '+' + t.key.replace('node.kubernetes.io/', '') + ':' + t.effect).join(''))).join(' ');
function askService(n) {
  const r = shr('kubectl', ['exec', 'labv-client', '--', 'sh', '-c', 'for i in $(seq 1 ' + n + '); do curl -s -m 2 http://shop/ || echo FAIL; done']);
  return r.stdout.trim().split('\n').map(x => x.replace(/^pod=/, '').trim());
}
const podCurl = (ip, method, p) => shr('kubectl', ['exec', 'labv-client', '--', 'curl', '-s', '-m', '5', '-X', method, 'http://' + ip + ':8080' + p]).stdout.trim();

async function waitFor(what, fn, ms) { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (await fn()) return Date.now() - t0; } catch (e) { /* 다시 */ } await sleep(1000); } throw new Error('기다림 시간 초과: ' + what); }

(async () => {
  fs.mkdirSync(path.join(out, 'img', 'lib'), { recursive: true }); fs.mkdirSync(path.join(out, 'img', 'classes'), { recursive: true });
  const jars = WEB.concat(ACT);
  sh(JDK + '/javac', ['-encoding', 'UTF-8', '-parameters', '-proc:none', '-cp', jars.join(';'), '-d', path.join(out, 'img', 'classes'), path.join(root, 'verify', 'spring', 'src', 'K8sShopApp.java')], { stdio: 'inherit' });
  jars.forEach(j => fs.copyFileSync(j, path.join(out, 'img', 'lib', path.basename(j))));
  fs.writeFileSync(path.join(out, 'img', 'Dockerfile'), 'FROM eclipse-temurin:21-jre\nCOPY lib/ /app/lib/\nCOPY classes/ /app/classes/\nENTRYPOINT ["java", "-cp", "/app/classes:/app/lib/*", "K8sShopApp", "--server.tomcat.threads.max=8"]\n');
  sh('docker', ['build', '-q', '-t', IMG, path.join(out, 'img')]);
  const lines = [];
  let created = false;
  if (!sh(KIND, ['get', 'clusters']).split('\n').includes(CLUSTER)) {
    if (!sh('docker', ['network', 'ls', '--format', '{{.Name}}']).split('\n').includes(NET)) sh('docker', ['network', 'create', '--subnet', SUBNET, NET]);
    fs.writeFileSync(path.join(out, 'kind.yaml'), 'kind: Cluster\napiVersion: kind.x-k8s.io/v1alpha4\nnetworking:\n  apiServerAddress: "127.0.0.1"\n  apiServerPort: 20150\nnodes:\n  - role: control-plane\n  - role: worker\n  - role: worker\n  - role: worker\n');
    sh(KIND, ['create', 'cluster', '--name', CLUSTER, '--image', NODE_IMAGE, '--config', path.join(out, 'kind.yaml'), '--wait', '180s'], { stdio: 'inherit' });
    created = true;
  } else sh(KIND, ['export', 'kubeconfig', '--name', CLUSTER]);
  try {
    // kind load docker-image는 Docker Desktop의 이미지 저장소(여러 플랫폼 이미지)에서 실패한다(ctr: content digest ... not found). linux/amd64만 저장해 노드마다 직접 넣는다
    for (const img of [IMG, CURL]) { const tar = path.join(out, img.replace(/[/:]/g, '_') + '.tar'); sh('docker', ['save', '--platform', 'linux/amd64', img, '-o', tar]); const buf = fs.readFileSync(tar);
      for (const n of ['labv-k8s-control-plane', 'labv-k8s-worker', 'labv-k8s-worker2', 'labv-k8s-worker3']) sh('docker', ['exec', '-i', n, 'ctr', '--namespace=k8s.io', 'images', 'import', '--platform', 'linux/amd64', '--snapshotter=overlayfs', '-'], { input: buf, stdio: ['pipe', 'pipe', 'pipe'] });
      fs.rmSync(tar); }
    const ver = JSON.parse(kc(['version', '-o', 'json'])), workers = ['labv-k8s-worker', 'labv-k8s-worker2', 'labv-k8s-worker3'];
    lines.push('# 쿠버네티스 ' + ver.serverVersion.gitVersion + ' (kind ' + sh(KIND, ['version']).trim().split(' ')[1] + ', 노드 이미지 ' + NODE_IMAGE.split('@')[0] + ', 컨테이너 런타임 ' + JSON.parse(kc(['get', 'nodes', '-o', 'json'])).items[0].status.nodeInfo.containerRuntimeVersion + ') | kubectl ' + ver.clientVersion.gitVersion + ' | 앱 ' + IMG + ' (스프링 부트 4.1.1)');
    shr('kubectl', ['delete', 'pod', 'labv-client', '--ignore-not-found', '--wait=true']);
    kc(['run', 'labv-client', '--image=' + CURL, '--image-pull-policy=Never', '--restart=Never', '--overrides', JSON.stringify({ spec: { nodeSelector: { 'node-role.kubernetes.io/control-plane': '' }, tolerations: [{ key: 'node-role.kubernetes.io/control-plane', operator: 'Exists', effect: 'NoSchedule' }] } }), '--', 'sleep', '100000']);
    kc(['apply', '-f', '-'], 'apiVersion: v1\nkind: Service\nmetadata: { name: shop }\nspec:\n  selector: { app: shop }\n  ports: [{ port: 80, targetPort: 8080 }]\n');
    kc(['wait', '--for=condition=Ready', 'pod/labv-client', '--timeout=120s']);
    const order = ['kill', 'scale', 'hang', 'notready', 'node'], all = combos(lesson).map(c => c.what);
    if (order.slice().sort().join() !== all.slice().sort().join()) throw new Error('조합 목록이 달라졌다');
    for (const what of order) {
      const c = { what }, rec = { c, timeline: [], asks: {} };
      shr('kubectl', ['delete', 'deployment', 'shop', '--ignore-not-found', '--wait=true']);
      await waitFor('Pod가 모두 지워짐', () => pods().length === 0, 120000);
      kc(['cordon', workers[2]]);
      const y3 = screenYaml({ what: 'kill' });   // 처음 상태는 언제나 replicas: 3
      kc(['apply', '-f', '-'], y3);
      kc(['rollout', 'status', 'deployment/shop', '--timeout=180s']);
      await waitFor('Service의 대상 3개', () => endpoints().length === 3, 60000);
      kc(['uncordon', workers[2]]);
      const p0 = pods(), byNode = {}; p0.forEach(p => (byNode[p.node] = byNode[p.node] || []).push(p.name));
      const n1 = Object.keys(byNode).find(n => byNode[n].length === 1), n2 = Object.keys(byNode).find(n => byNode[n].length === 2);
      if (!n1 || !n2) throw new Error('처음 배치가 1개·2개가 아님 ' + JSON.stringify(byNode));
      const nodeName = { [n1]: '노드 1', [n2]: '노드 2', [workers[2]]: '노드 3' }, letter = { [byNode[n1][0]]: 'a', [byNode[n2][0]]: 'b', [byNode[n2][1]]: 'c' };
      rec.nodes = nodeName; rec.start = p0.map(p => ({ l: letter[p.name], node: nodeName[p.node], ready: p.ready }));
      rec.asks.before = askService(12);
      const b = p0.find(p => letter[p.name] === 'b');
      let last = '', t0 = Date.now(), nextLetter = 'd';
      const snap = () => {
        const ps = pods(), ep = endpoints();
        ps.forEach(p => { if (!letter[p.name]) letter[p.name] = nextLetter, nextLetter = String.fromCharCode(nextLetter.charCodeAt(0) + 1); });
        const s = { pods: ps.map(p => ({ l: letter[p.name], node: nodeName[p.node] || p.node || '(배치 전)', phase: p.phase, ready: p.ready, restarts: p.restarts, deleting: p.deleting, last: p.last })), svc: ep.map(n => letter[n]).sort() };
        if (what === 'node') s.nodes = nodesReady().replace(/labv-k8s-worker3/g, '노드 3').replace(new RegExp(n1 + ':', 'g'), '노드 1:').replace(new RegExp(n2 + ':', 'g'), '노드 2:');
        const k = JSON.stringify(s); if (k !== last) { last = k; rec.timeline.push(Object.assign({ t: Math.round((Date.now() - t0) / 100) / 10 }, s)); }
        return s;
      };
      snap(); t0 = Date.now(); rec.timeline[0].t = 0;
      // 사건
      if (what === 'kill') { rec.did = 'Eviction ' + b.name; kc(['create', '--raw', '/api/v1/namespaces/default/pods/' + b.name + '/eviction', '-f', '-'], JSON.stringify({ apiVersion: 'policy/v1', kind: 'Eviction', metadata: { name: b.name, namespace: 'default' } })); }
      if (what === 'scale') { rec.did = 'apply replicas 5'; kc(['apply', '-f', '-'], screenYaml({ what: 'scale' })); }
      if (what === 'hang') rec.did = podCurl(b.ip, 'POST', '/lab/hang');
      if (what === 'notready') rec.did = podCurl(b.ip, 'POST', '/lab/db-down');
      if (what === 'node') { rec.did = 'docker stop ' + n2; sh('docker', ['stop', n2]); }
      const s0 = snap(); rec.asks.after = askService(12);
      // 끝날 때까지 지켜본다
      const done = {
        kill: s => s.pods.filter(p => p.ready && !p.deleting).length === 3 && s.svc.length === 3 && !s.pods.some(p => p.l === 'b'),
        scale: s => s.pods.filter(p => p.ready).length === 5 && s.svc.length === 5,
        hang: s => s.pods.some(p => p.l === 'b' && p.restarts >= 1 && p.ready) && s.svc.length === 3,
        notready: s => s.svc.length === 3 && rec.dbUp,
        node: s => s.pods.filter(p => p.ready && !p.deleting && p.node !== '노드 2').length === 3 && s.svc.length === 3,
      }[what];
      const limit = what === 'node' ? 900000 : 240000;
      while (true) {
        const s = snap(), t = Date.now() - t0;
        if (what === 'notready' && !rec.dbUp && t > 40000) { rec.asks.during = askService(12); rec.dbUp = podCurl(b.ip, 'POST', '/lab/db-up'); rec.dbUpAt = Math.round(t / 100) / 10; }
        if (what === 'node' && !rec.asks.during && s.svc.length === 1) rec.asks.during = askService(12);
        if (what === 'hang' && !rec.asks.during && !s.svc.includes('b')) rec.asks.during = askService(12);
        if (what === 'kill' && !rec.asks.during && s.svc.length === 2) rec.asks.during = askService(12);
        if (done(s)) break;
        if (t > limit) { rec.timeout = true; break; }
        await sleep(500);
      }
      await sleep(3000); snap();
      rec.asks.end = askService(12);
      rec.events = kc(['get', 'events', '--sort-by=.lastTimestamp', '-o', 'custom-columns=REASON:.reason,OBJ:.involvedObject.name,MSG:.message', '--no-headers']).split('\n').filter(x => /shop|labv-k8s-worker/.test(x)).map(x => x.replace(/\s+/g, ' ').trim()).slice(-40);
      kc(['delete', 'events', '--all']);
      Object.keys(letter).forEach(n => { rec.events = rec.events.map(e => e.split(n).join('<' + letter[n] + '>')); });
      if (what === 'node') { sh('docker', ['start', n2]); await waitFor('노드 2 복귀', () => !/노드 2:NotReady|NotReady/.test(nodesReady()), 300000); }
      lines.push(JSON.stringify(rec));
      fs.writeFileSync(path.join(out, 'partial.out.txt'), lines.join('\n') + '\n');   // 중간에 끊겨도 남게
      console.log(what + ' 끝 (' + rec.timeline[rec.timeline.length - 1].t + '초)' + (rec.timeout ? ' 시간 초과' : ''));
    }
    // 참고 1: 스프링 부트가 쿠버네티스 위에서 검사 주소를 스스로 켰는가, Pod 안의 환경 변수
    { kc(['scale', 'deployment/shop', '--replicas=1']); await waitFor('1개', () => pods().filter(p => !p.deleting).length === 1 && pods().length === 1, 120000);
      const p = pods()[0];
      lines.push('# extra 검사 주소: liveness ' + podCurl(p.ip, 'GET', '/actuator/health/liveness') + ' | readiness ' + podCurl(p.ip, 'GET', '/actuator/health/readiness') + ' | KUBERNETES_SERVICE_HOST ' + (shr('kubectl', ['exec', p.name, '--', 'sh', '-c', 'echo $KUBERNETES_SERVICE_HOST']).stdout.trim() ? '있음' : '없음'));
      // 참고 2: Pod를 지우는 것이 아니라 컨테이너의 프로세스만 죽으면(PID 1인 java에 SIGTERM) 무엇이 바뀌는가
      shr('kubectl', ['exec', p.name, '--', 'sh', '-c', 'kill 1']);
      await waitFor('재시작', () => { const q = pods(); return q.length === 1 && q[0].restarts >= 1 && q[0].ready; }, 120000);
      const q = pods()[0]; lines.push('# extra 컨테이너 프로세스 종료(kill 1): Pod 이름 ' + (q.name === p.name ? '그대로' : '바뀜') + ' | 재시작 수 ' + q.restarts + ' | 직전 종료 ' + q.last); }
    // 참고 3: 기본 값(노드 장애 감지, 축출까지의 시간)
    const tol = JSON.parse(kc(['get', 'pod', pods()[0].name, '-o', 'json'])).spec.tolerations.map(t => t.key.replace('node.kubernetes.io/', '') + ':' + t.effect + ':' + t.tolerationSeconds).join(' ');
    lines.push('# extra Pod에 자동으로 붙은 toleration: ' + tol);
    fs.writeFileSync(path.join(__dirname, 'k8s_probe.out.txt'), lines.join('\n') + '\n');
    console.log(lines.filter(l => l[0] === '#').join('\n'));
  } finally {
    shr('kubectl', ['delete', 'deployment', 'shop', '--ignore-not-found']);
    shr('kubectl', ['delete', 'service', 'shop', '--ignore-not-found']);
    shr('kubectl', ['delete', 'pod', 'labv-client', '--ignore-not-found', '--wait=false']);
    shr('docker', ['start', 'labv-k8s-worker', 'labv-k8s-worker2', 'labv-k8s-worker3']);
    if (process.env.KEEP_CLUSTER !== '1') { shr(KIND, ['delete', 'cluster', '--name', CLUSTER]); shr('docker', ['network', 'rm', NET]); }
    shr('docker', ['rmi', IMG]);
    for (const f of ['kubeconfig', 'kubecache']) fs.rmSync(path.join(out, f), { recursive: true, force: true });   // 임시 클러스터의 인증서가 든 파일
  }
})().catch(e => { console.error(e); process.exit(1); });
