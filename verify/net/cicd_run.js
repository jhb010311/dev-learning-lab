// "CI/CD 파이프라인" 실습(cicd)의 열다섯 가지 조합을 실제 git·Gradle·Docker·쿠버네티스로 실행한다.
// 사용: CICD_WORK=<git 저장소를 만들 빈 폴더> KIND_BIN=<kind 실행 파일> node verify/net/cicd_run.js → verify/net/cicd_probe.out.txt (25분쯤)
//   쿠버네티스 클러스터 labv-k8s(k8s_run.js가 KEEP_CLUSTER=1로 남긴 것)가 떠 있어야 한다.
// 실제로 도는 것
//   코드       : verify/net/cicd_project/base(예시로 만든 쇼핑 서버와 JUnit 테스트 두 개)를 CICD_WORK 아래의 새 git 저장소에 넣는다.
//               origin.git(맨 저장소)가 GitHub 역할이고, 개발자·CI·리뷰어는 저마다 clone해서 쓴다. 외부 서비스에는 접속하지 않는다.
//               이번 변경은 cicd_project/change/<문제>/의 파일로 덮어쓴 커밋이다.
//   빌드 도구  : Gradle 8.14.3(이 PC에 있던 배포본의 bin, lib를 eclipse-temurin:21-jdk에 넣은 이미지 labv-cicd-gradle). 화면의 ./gradlew 대신 같은 일을 하는 gradle 명령을 직접 부른다. JUnit은 Maven Central에서 받는다.
//   내 PC      : 그 이미지의 컨테이너. 개발자의 Gradle 캐시(볼륨)와 홈 폴더의 파일(~/.shop/price-table.txt)이 있다.
//   CI         : 매번 새 컨테이너(runs-on: ubuntu-latest 대신. eclipse-temurin:21-jdk는 Ubuntu 기반). 빈 홈 폴더, 빈 Gradle 캐시, 방금 clone한 코드만 있다.
//   포장       : docker build로 labv-cicd-app:<커밋 앞 7자리>(화면의 shop/app:${{ github.sha }} 대신). docker push 대신 kind 노드에 이미지를 직접 넣는다.
//   운영(손으로): 컨테이너 labv-cicd-prod 한 대(eclipse-temurin:21-jre, SHOP_TIMEOUT=3s). scp는 docker cp, systemctl restart는 docker restart로 대신한다.
//   운영(CI, CI/CD): 쿠버네티스 Deployment app(replicas 2, readinessProbe /health, preStop sleep 5, SHOP_TIMEOUT=3s)과 Service app. 이 매니페스트는 화면에 없어서 이 파일이 만든다.
//               CI/CD의 배포는 화면의 deploy 작업의 run 줄(실습 파일의 code()에서 뽑는다)을 bash로 그대로 실행한다.
//   사용자     : 운영에 0.05초마다 GET /price?amount=10000을 보낸다(정답 9000). 손으로 운영은 같은 Docker 네트워크의 curl 컨테이너, 쿠버네티스는 클러스터 안의 curl Pod.
const fs = require('fs'), path = require('path'), cp = require('child_process');
const { load, combos } = require('../model_rows.js');
const root = path.join(__dirname, '..', '..'), out = path.join(root, 'verify', 'out', 'cicd'), proj = path.join(__dirname, 'cicd_project');
const WORK = process.env.CICD_WORK; if (!WORK) throw new Error('CICD_WORK가 필요하다');
const KIND = process.env.KIND_BIN || 'kind', CLUSTER = 'labv-k8s', NODES = ['labv-k8s-control-plane', 'labv-k8s-worker', 'labv-k8s-worker2', 'labv-k8s-worker3'];
const GRADLE = 'E:/dev/gradle/wrapper/dists/gradle-8.14.3-all/10utluxaxniiv4wxiphsi49nj/gradle-8.14.3', JDKIMG = 'eclipse-temurin:21-jdk', JRE = 'eclipse-temurin:21-jre', CURL = 'curlimages/curl:latest';
const NET = 'labv-cicd-net', SUBNET = '172.30.123.0/24', PROD = 'labv-cicd-prod', USERS = 'labv-cicd-users', PROD_IP = '172.30.123.10';
const ENV = Object.assign({}, process.env, { KUBECONFIG: path.join(out, 'kubeconfig'), KUBECACHEDIR: path.join(out, 'kubecache'), MSYS_NO_PATHCONV: '1' });
const lesson = load('cicd');
const sh = (cmd, args, o) => cp.execFileSync(cmd, args, Object.assign({ encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: ENV, maxBuffer: 64 << 20 }, o || {}));
const shr = (cmd, args, o) => cp.spawnSync(cmd, args, Object.assign({ encoding: 'utf8', env: ENV, maxBuffer: 64 << 20 }, o || {}));
const kc = (args, input) => sh('kubectl', args, input ? { input, stdio: ['pipe', 'pipe', 'pipe'] } : {});
const git = (dir, args) => sh('git', ['-C', dir, '-c', 'user.name=lab', '-c', 'user.email=lab@example.invalid', '-c', 'init.defaultBranch=main', '-c', 'core.autocrlf=false'].concat(args)).trim();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const win = p => p.replace(/\\/g, '/');
const copyTree = (from, to) => fs.cpSync(from, to, { recursive: true });

// Gradle을 컨테이너에서 실행한다. dev=true면 개발자 PC(Gradle 캐시와 홈 폴더의 파일이 있음), 아니면 깨끗한 CI 환경(빈 홈 폴더, 빈 캐시).
// 코드는 docker cp로 넣고 결과 jar를 docker cp로 꺼낸다(이 PC의 Docker Desktop은 Windows 폴더를 붙인 채 Gradle을 돌리던 중 멈춘 일이 있어 바인드 마운트를 쓰지 않는다).
// 개발자 PC의 Gradle 캐시는 이름 있는 볼륨 labv-cicd-devhome에 둔다.
const GIMG = 'labv-cicd-gradle:8.14.3', DEVHOME = 'labv-cicd-devhome', BUILD = 'labv-cicd-build';
function gradleImage() {
  const ctx = path.join(out, 'gradle-img'); fs.rmSync(ctx, { recursive: true, force: true }); fs.mkdirSync(ctx, { recursive: true });
  for (const d of ['bin', 'lib']) fs.cpSync(path.join(GRADLE, d), path.join(ctx, 'gradle', d), { recursive: true });
  fs.writeFileSync(path.join(ctx, 'Dockerfile'), 'FROM ' + JDKIMG + '\nCOPY gradle/ /opt/gradle/\n');
  sh('docker', ['build', '-q', '-t', GIMG, ctx]); fs.rmSync(ctx, { recursive: true, force: true });
}
function gradle(dir, args, dev) {
  shr('docker', ['rm', '-f', BUILD]);
  sh('docker', ['create', '--name', BUILD, '--network', 'bridge'].concat(dev ? ['-v', DEVHOME + ':/root/.gradle'] : [], [GIMG, '/opt/gradle/bin/gradle', '-p', '/work', '--no-daemon', '--console=plain'], args));
  sh('docker', ['cp', dir, BUILD + ':/work']);
  if (dev) sh('docker', ['cp', path.join(out, 'dev-shop'), BUILD + ':/root/.shop']);
  const r = shr('docker', ['start', '-a', BUILD]);
  const o = (r.stdout || '') + (r.stderr || '');
  if (!r.status) { fs.mkdirSync(path.join(dir, 'build', 'libs'), { recursive: true }); shr('docker', ['cp', BUILD + ':/work/build/libs/shop.jar', path.join(dir, 'build', 'libs', 'shop.jar')]); }
  shr('docker', ['rm', '-f', BUILD]);
  const failed = /> Task :compileJava FAILED/.test(o) ? 'compileJava' : /> Task :test FAILED/.test(o) ? 'test' : r.status ? '기타' : '';
  return { code: r.status, failed, ran: (o.match(/> Task :\w+/g) || []).map(x => x.slice(8)).join(','), err: ((/error: [^\n]*/.exec(o) || /(\w+Test > \w+\(\) FAILED[\s\S]{0,200})/.exec(o) || [''])[0]).replace(/\s+/g, ' ').slice(0, 220), out: r.status && !/FAILED/.test(o) ? o.slice(-600) : undefined };
}
function importImage(img) {
  const tar = path.join(out, img.replace(/[/:]/g, '_') + '.tar'); sh('docker', ['save', '--platform', 'linux/amd64', img, '-o', tar]); const buf = fs.readFileSync(tar);
  for (const n of NODES) sh('docker', ['exec', '-i', n, 'ctr', '--namespace=k8s.io', 'images', 'import', '--platform', 'linux/amd64', '--snapshotter=overlayfs', '-'], { input: buf, stdio: ['pipe', 'pipe', 'pipe'] });
  fs.rmSync(tar);
}
function packageImage(dir, tag) {   // 포장: jar로 컨테이너 이미지를 만든다
  const ctx = path.join(out, 'img-' + tag); fs.rmSync(ctx, { recursive: true, force: true }); fs.mkdirSync(ctx, { recursive: true });
  fs.copyFileSync(path.join(dir, 'build', 'libs', 'shop.jar'), path.join(ctx, 'app.jar'));
  fs.writeFileSync(path.join(ctx, 'Dockerfile'), 'FROM ' + JRE + '\nCOPY app.jar /app/app.jar\nENTRYPOINT ["java", "-jar", "/app/app.jar"]\n');
  sh('docker', ['build', '-q', '-t', 'labv-cicd-app:' + tag, ctx]); importImage('labv-cicd-app:' + tag); fs.rmSync(ctx, { recursive: true, force: true });
}
const manifest = tag => 'apiVersion: apps/v1\nkind: Deployment\nmetadata: { name: app }\nspec:\n  replicas: 2\n  selector: { matchLabels: { app: app } }\n  template:\n    metadata: { labels: { app: app } }\n    spec:\n      containers:\n        - name: app\n          image: labv-cicd-app:' + tag + '\n          env: [{ name: SHOP_TIMEOUT, value: "3s" }]\n          readinessProbe: { httpGet: { path: /health, port: 8080 }, periodSeconds: 2 }\n          lifecycle: { preStop: { exec: { command: ["sleep", "5"] } } }\n---\napiVersion: v1\nkind: Service\nmetadata: { name: app }\nspec:\n  selector: { app: app }\n  ports: [{ port: 80, targetPort: 8080 }]\n';
// 사용자 요청: 0.05초마다 /price?amount=10000. 결과 줄(9000, 다른 숫자, FAIL)을 센다
const LOOP = 'while true; do r=$(curl -s -m 1 "$U/price?amount=10000") || r=FAIL; [ -z "$r" ] && r=FAIL; echo "R $r"; sleep 0.05; done';
function usersStartK8s() { shr('kubectl', ['delete', 'pod', USERS, '--ignore-not-found', '--wait=true', '--grace-period=0', '--force']);
  kc(['run', USERS, '--image=' + CURL, '--image-pull-policy=Never', '--restart=Never', '--env=U=http://app', '--overrides', JSON.stringify({ spec: { nodeSelector: { 'node-role.kubernetes.io/control-plane': '' }, tolerations: [{ key: 'node-role.kubernetes.io/control-plane', operator: 'Exists', effect: 'NoSchedule' }] } }), '--', 'sh', '-c', LOOP]);
  kc(['wait', '--for=condition=Ready', 'pod/' + USERS, '--timeout=60s']); }
function usersStartProd() { shr('docker', ['rm', '-f', USERS]); sh('docker', ['run', '-d', '--name', USERS, '--network', NET, '-e', 'U=http://' + PROD_IP + ':8080', '--entrypoint', 'sh', CURL, '-c', LOOP]); }
function usersStop(k8s) {
  const t = k8s ? shr('kubectl', ['logs', USERS]).stdout : shr('docker', ['logs', USERS]).stdout;
  if (k8s) shr('kubectl', ['delete', 'pod', USERS, '--wait=false', '--grace-period=0', '--force']); else shr('docker', ['rm', '-f', USERS]);
  const r = t.split('\n').filter(x => x.startsWith('R ')).map(x => x.slice(2).trim()), c = { n: r.length, ok: 0, wrong: 0, fail: 0, wrongValues: [] };
  r.forEach(x => { if (x === '9000') c.ok++; else if (x === 'FAIL') c.fail++; else { c.wrong++; if (!c.wrongValues.includes(x)) c.wrongValues.push(x); } });
  return c;
}
function prodReset(jar) {
  shr('docker', ['rm', '-f', PROD]);
  sh('docker', ['create', '--name', PROD, '--network', NET, '--ip', PROD_IP, '-e', 'SHOP_TIMEOUT=3s', JRE, 'java', '-jar', '/app/app.jar']);
  const d = path.join(out, 'prod-app'); fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(d); fs.copyFileSync(jar, path.join(d, 'app.jar'));
  sh('docker', ['cp', d, PROD + ':/app']); fs.rmSync(d, { recursive: true, force: true }); sh('docker', ['start', PROD]);   // /app 폴더째 넣는다(만들기만 한 컨테이너에는 /app이 없다)
}
// 화면의 deploy 작업의 run 줄들 → bash 스크립트 (${{ github.sha }}와 이미지 이름만 바꿈)
function deployScript(c, tag) {
  const code = lesson.code(c), i = code.indexOf('\n  deploy:\n');
  if (i < 0) return null;
  const runs = [], ls = code.slice(i).split('\n');
  for (let k = 0; k < ls.length; k++) {
    const m = /^(\s*)- run: (.*)$/.exec(ls[k]); if (!m) continue;
    if (m[2] === '|') { const ind = m[1].length + 4, body = []; for (k++; k < ls.length && (ls[k].startsWith(' '.repeat(ind)) || !ls[k].trim()); k++) body.push(ls[k].slice(ind)); k--; runs.push(body.join('\n')); }
    else runs.push(m[2]);
  }
  return runs.map(r => r.replace(/shop\/app:\$\{\{ github\.sha \}\}/g, 'labv-cicd-app:' + tag)).join('\n');
}

(async () => {
  fs.mkdirSync(path.join(out, 'dev-shop'), { recursive: true }); gradleImage(); shr('docker', ['volume', 'rm', DEVHOME]); sh('docker', ['volume', 'create', DEVHOME]);
  fs.writeFileSync(path.join(out, 'dev-shop', 'price-table.txt'), 'basic=10\n');   // 개발자 PC에만 있는 파일
  fs.rmSync(WORK, { recursive: true, force: true }); fs.mkdirSync(WORK, { recursive: true });
  sh(KIND, ['export', 'kubeconfig', '--name', CLUSTER]);
  const lines = [], all = combos(lesson);
  shr('docker', ['rm', '-f', PROD, USERS]); shr('docker', ['network', 'rm', NET]);
  sh('docker', ['network', 'create', '--subnet', SUBNET, NET]);
  try {
    importImage(CURL);
    // 처음 버전: base를 CI 환경에서 빌드해 이미지로 만들고 쿠버네티스와 손으로 운영에 올려 둔다
    const baseDir = path.join(WORK, 'base-build'); copyTree(path.join(proj, 'base'), baseDir);
    const b0 = gradle(baseDir, ['build'], false); if (b0.code) throw new Error('base 빌드 실패 ' + b0.err + ' ' + (b0.out || ''));
    const baseJar = path.join(out, 'base.jar'); fs.copyFileSync(path.join(baseDir, 'build', 'libs', 'shop.jar'), baseJar);
    packageImage(baseDir, 'base');
    kc(['apply', '-f', '-'], manifest('base')); kc(['rollout', 'status', 'deployment/app', '--timeout=120s']);
    const gv = (/Gradle (\d[\d.]*\d)/.exec(shr('docker', ['run', '--rm', GIMG, '/opt/gradle/bin/gradle', '--version']).stdout) || [])[1];
    lines.push('# git ' + sh('git', ['--version']).trim().replace('git version ', '') + ' | Gradle ' + gv + ' | ' + JDKIMG + ' (' + (shr('docker', ['run', '--rm', JDKIMG, 'java', '-version']).stderr.split('\n')[1] || '').trim() + ') | 쿠버네티스 ' + JSON.parse(kc(['version', '-o', 'json'])).serverVersion.gitVersion + ' (kind)');
    const PART = path.join(out, 'partial.out.txt'), done = {};   // 중간에 끊기면 끝난 조합은 다시 하지 않는다
    if (fs.existsSync(PART)) fs.readFileSync(PART, 'utf8').split('\n').filter(x => x[0] === '{').forEach(x => { done[JSON.stringify(JSON.parse(x).c)] = x; });
    for (const c of all) {
      if (done[JSON.stringify(c)]) { lines.push(done[JSON.stringify(c)]); continue; }
      const rec = { c, stages: [], hands: [] }, st = (name, result, who, extra) => rec.stages.push(Object.assign({ name, result, who }, extra || {})), hand = h => rec.hands.push(h);
      // 저장소: origin(맨 저장소)에 base를 main으로 넣는다
      const W = path.join(WORK, c.pipe + '-' + c.bug); fs.mkdirSync(W, { recursive: true });
      const origin = path.join(W, 'origin.git'); sh('git', ['init', '--bare', '-q', '-b', 'main', origin]);
      const dev = path.join(W, 'dev'); copyTree(path.join(proj, 'base'), dev);
      git(dev, ['init', '-q', '-b', 'main']); git(dev, ['add', '-A']); git(dev, ['commit', '-q', '-m', 'base']); git(dev, ['remote', 'add', 'origin', origin]); git(dev, ['push', '-q', 'origin', 'main']);
      // 이번 변경
      git(dev, ['checkout', '-q', '-b', 'change']); copyTree(path.join(proj, 'change', c.bug), dev); git(dev, ['add', '-A']); git(dev, ['commit', '-q', '-m', 'change: ' + c.bug]);
      rec.commit = git(dev, ['rev-parse', '--short=7', 'HEAD']);
      if (c.pipe === 'manual') {
        prodReset(baseJar); await sleep(1500);
        hand('빌드'); const b = gradle(dev, ['build', '-x', 'test'], true);   // 화면: ./gradlew build -x test
        st('빌드', b.code ? '실패' : '성공', '사람 (내 PC)', { ran: b.ran, err: b.err, failed: b.failed });
        if (!b.code) {
          st('테스트', '건너뜀', '-', { ran: b.ran });
          usersStartProd(); await sleep(3000);
          hand('서버에 복사'); sh('docker', ['cp', path.join(dev, 'build', 'libs', 'shop.jar'), PROD + ':/app/app.jar']);
          hand('재시작'); sh('docker', ['restart', PROD]);
          st('배포', '완료', '사람');
          await sleep(8000);
          const up = sh('docker', ['inspect', '-f', '{{.State.Status}}', PROD]).trim(), log = shr('docker', ['logs', PROD]);
          rec.users = usersStop(false); rec.prod = { status: up, log: ((log.stdout || '') + (log.stderr || '')).split('\n').filter(x => /Exception|STARTED/.test(x)).slice(-3) };
          const bad = up !== 'running' || rec.users.wrong > 0;
          st('운영', bad ? '장애' : '정상', bad ? (up !== 'running' ? '시작 실패' : '틀린 응답') : '-');
          if (bad) { hand('원인 찾기'); hand('이전 파일을 찾아 되돌리기'); sh('docker', ['cp', baseJar, PROD + ':/app/app.jar']); sh('docker', ['restart', PROD]); await sleep(2000);
            rec.recovered = shr('docker', ['run', '--rm', '--network', NET, CURL, '-s', '-m', '2', 'http://' + PROD_IP + ':8080/price?amount=10000']).stdout.trim(); }
        }
      } else {
        hand('코드 올리기 (push)'); git(dev, ['push', '-q', 'origin', 'change']); st('코드 올리기', '완료', '사람');
        // CI: 깨끗한 환경에 방금 올린 코드를 내려받아 빌드와 테스트
        const ci = path.join(W, 'ci-pr'); sh('git', ['-c', 'core.autocrlf=false', 'clone', '-q', '-b', 'change', origin, ci]); st('환경 준비', '완료', '자동', { clean: !fs.existsSync(path.join(ci, 'build')) });
        const b = gradle(ci, ['build'], false);   // 화면: ./gradlew build
        if (b.failed === 'compileJava') st('빌드', '실패', '자동', { ran: b.ran, err: b.err });
        else {
          st('빌드', b.code && b.failed !== 'test' ? '실패' : '성공', '자동', { ran: b.ran });
          if (b.failed === 'test') st('테스트', '실패', '자동', { err: b.err });
          else if (!b.code) {
            st('테스트', '통과', '자동');
            hand('코드 리뷰와 병합 승인'); const rv = path.join(W, 'reviewer'); sh('git', ['-c', 'core.autocrlf=false', 'clone', '-q', origin, rv]); git(rv, ['merge', '-q', '--no-ff', '-m', 'merge change', 'origin/change']); git(rv, ['push', '-q', 'origin', 'main']);
            st('리뷰와 병합', '완료', '사람');
            const cm = path.join(W, 'ci-main'); sh('git', ['-c', 'core.autocrlf=false', 'clone', '-q', '-b', 'main', origin, cm]); const tag = git(cm, ['rev-parse', '--short=7', 'HEAD']);
            const b2 = gradle(cm, ['build'], false); if (b2.code) throw new Error('main 빌드 실패');
            packageImage(cm, tag); st('포장', '완료', '자동', { image: 'labv-cicd-app:' + tag });
            usersStartK8s(); await sleep(3000);
            if (c.pipe === 'ci') {
              hand('배포 명령 실행'); kc(['set', 'image', 'deployment/app', 'app=labv-cicd-app:' + tag]); st('배포', '완료', '사람');
              const rs = shr('kubectl', ['rollout', 'status', 'deployment/app', '--timeout=60s']);   // 사람이 배포가 끝났는지 지켜본다
              rec.rollout = { code: rs.status, out: (rs.stdout + rs.stderr).trim().split('\n').slice(-2) };
              if (rs.status) { hand('배포가 끝나지 않는 것을 확인'); hand('이전 버전으로 되돌리기'); kc(['rollout', 'undo', 'deployment/app']); kc(['rollout', 'status', 'deployment/app', '--timeout=120s']); }
            } else {
              const script = deployScript(c, tag); rec.script = script;
              const r = shr('bash', ['-c', 'set -e\n' + script]);
              rec.deploy = { code: r.status, out: (r.stdout + r.stderr).trim().split('\n').slice(-4) };
              st('배포', r.status ? '실패 후 되돌림' : '완료', '자동');
            }
            await sleep(3000);
            rec.pods = JSON.parse(kc(['get', 'pods', '-l', 'app=app', '-o', 'json'])).items.map(p => { const s = (p.status.containerStatuses || [])[0] || {}; return { image: p.spec.containers[0].image, ready: !!s.ready, restarts: s.restartCount || 0, reason: s.state && s.state.waiting ? s.state.waiting.reason : '' }; });
            rec.users = usersStop(true);
            rec.image = JSON.parse(kc(['get', 'deployment', 'app', '-o', 'json'])).spec.template.spec.containers[0].image;
            rec.events = kc(['get', 'events', '--sort-by=.lastTimestamp', '-o', 'custom-columns=R:.reason,M:.message', '--no-headers']).split('\n').filter(x => /BackOff|Unhealthy|Failed|rolled back|Scaled/.test(x)).map(x => x.replace(/\s+/g, ' ').trim()).slice(-6);
            // 다음 조합을 위해 처음 버전으로
            kc(['delete', 'events', '--all']); kc(['set', 'image', 'deployment/app', 'app=labv-cicd-app:base']); kc(['rollout', 'status', 'deployment/app', '--timeout=120s']);
            if (tag !== 'base') shr('docker', ['rmi', 'labv-cicd-app:' + tag]);
          }
        }
      }
      lines.push(JSON.stringify(rec));
      fs.writeFileSync(path.join(out, 'partial.out.txt'), lines.join('\n') + '\n');
      console.log(JSON.stringify(c) + ' → ' + rec.stages.map(s => s.name + ':' + s.result).join(' > ') + ' | 사람: ' + rec.hands.join(' → ') + (rec.users ? ' | 사용자 ' + JSON.stringify(rec.users) : ''));
    }
    // 받은 라이브러리(CI 환경이 Maven Central에서 받은 것과 같은 목록이 개발자 캐시에 있다)
    // 받은 라이브러리: 깨끗한 CI 환경에서 base를 빌드(테스트 포함)한 뒤 그 컨테이너의 Gradle 캐시에 생긴 jar 목록
    shr('docker', ['rm', '-f', BUILD]); sh('docker', ['create', '--name', BUILD, '--network', 'bridge', GIMG, 'sh', '-c', '/opt/gradle/bin/gradle -p /work --no-daemon -q build && find /root/.gradle/caches/modules-2/files-2.1 -name "*.jar" -printf "%f %s\\n"']);
    sh('docker', ['cp', path.join(proj, 'base'), BUILD + ':/work']); const jr = shr('docker', ['start', '-a', BUILD]); shr('docker', ['rm', '-f', BUILD]);
    const jars = (jr.stdout || '').trim().split('\n').filter(x => /\.jar /.test(x));
    lines.push('# Maven Central에서 받은 jar: ' + jars.sort().join(', '));
    fs.writeFileSync(path.join(__dirname, 'cicd_probe.out.txt'), lines.join('\n') + '\n');
  } finally {
    shr('kubectl', ['delete', 'deployment', 'app', '--ignore-not-found']); shr('kubectl', ['delete', 'service', 'app', '--ignore-not-found']);
    shr('kubectl', ['delete', 'pod', USERS, '--ignore-not-found', '--wait=false']);
    shr('docker', ['rm', '-f', PROD, USERS]); shr('docker', ['network', 'rm', NET]); shr('docker', ['rmi', 'labv-cicd-app:base', GIMG]); shr('docker', ['rm', '-f', BUILD]); shr('docker', ['volume', 'rm', DEVHOME]);
    for (const f of ['kubeconfig', 'kubecache']) fs.rmSync(path.join(out, f), { recursive: true, force: true });
  }
})().catch(e => { console.error(e); process.exit(1); });
