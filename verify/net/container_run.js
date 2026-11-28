// "컨테이너와 가상 머신" 실습(container)의 컨테이너 쪽 조합을 실제 Docker로 실행한다. 사용: node verify/net/container_run.js → verify/net/container_probe.out.txt (3분쯤)
// 실제로 도는 것
//   Docker Desktop 29.8.1의 리눅스 컨테이너(Docker Desktop이 띄운 리눅스 VM의 커널 위). 네트워크는 쓰지 않는다(--network none).
//   이미지: 화면의 Dockerfile(실습 파일의 code()에서 뽑는다)을 그대로 써서 labv-container-app:1.0으로 빌드한다(화면의 이름 my-app:1.0만 바꾼다).
//   애플리케이션: ContainerMemApp.java(예시로 만든 프로그램, 실행 중 약 400MB를 씀)를 javac와 jar로 build/libs/app.jar로 만든다.
//   docker run의 메모리 옵션(--memory, --memory-swap)도 화면의 명령에서 그대로 가져와, 컨테이너를 n개 띄운다.
// 조합마다 적는 것: 컨테이너마다 시작할 때 본 커널 버전·PID·보이는 프로세스 수·최대 힙, READY까지 걸린 시간, 상태·종료 코드·OOMKilled,
//   docker stats의 메모리 사용량(MiB), 로그에 OutOfMemoryError가 있었는지, docker ps -s의 컨테이너 크기(쓰기 층).
// 가상 머신 조합은 실행하지 못한다(이 PC의 Docker Desktop VM에 /dev/kvm이 없고, 하이퍼바이저를 켜는 것은 시스템 설정을 바꾸는 일이다). 그 사실도 적는다.
// 참고로 함께 적는 것(# extra): 화면의 옛 Dockerfile(줄 끝 주석)이 빌드되는가, -Xmx 없이 띄우면 어떻게 되는가, --memory-swap을 주지 않으면 어떻게 되는가.
const fs = require('fs'), path = require('path'), cp = require('child_process');
const { load, combos } = require('../model_rows.js');
const JDK = 'E:/dev/jdk-21.0.12.1+1/bin', IMG = 'labv-container-app:1.0', IMG_NOXMX = 'labv-container-noxmx:1.0', IMG_OLD = 'labv-container-old:1.0';
const root = path.join(__dirname, '..', '..'), out = path.join(root, 'verify', 'out', 'container');
const lesson = load('container');
const sh = (cmd, args, o) => cp.execFileSync(cmd, args, Object.assign({ encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }, o || {}));
const shr = (cmd, args) => cp.spawnSync(cmd, args, { encoding: 'utf8' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const NAMES = [1, 2, 3, 4, 5, 6].map(i => 'labv-container-' + i).concat(['labv-container-x']);
const rmAll = () => { shr('docker', ['rm', '-f'].concat(NAMES)); };

// 화면의 코드 → Dockerfile 글과 docker run의 옵션
function screen(c) {
  const code = lesson.code(c), d = /^# Dockerfile\n([\s\S]*?)\n\n/.exec(code), r = /\n\$ docker run (.*)$/.exec(code);
  if (!d || !r) throw new Error('화면 코드의 모양이 달라졌다');
  const args = r[1].trim().split(/\s+/);
  if (args[args.length - 1] !== 'my-app:1.0') throw new Error('이미지 이름이 달라졌다: ' + r[1]);
  return { dockerfile: d[1] + '\n', runArgs: args.slice(0, -1) };
}
function build(tag, dockerfile, dir) {
  fs.mkdirSync(path.join(dir, 'build', 'libs'), { recursive: true });
  fs.copyFileSync(path.join(out, 'app.jar'), path.join(dir, 'build', 'libs', 'app.jar'));
  fs.writeFileSync(path.join(dir, 'Dockerfile'), dockerfile);
  return shr('docker', ['build', '-q', '-t', tag, dir]);
}
const inspect = n => { const r = shr('docker', ['inspect', '-f', '{{.State.Status}}|{{.State.ExitCode}}|{{.State.OOMKilled}}', n]).stdout.trim().split('|'); return { status: r[0], exit: +r[1], oom: r[2] === 'true' }; };
const logs = n => { const r = shr('docker', ['logs', n]); return (r.stdout || '') + (r.stderr || ''); };
const mib = t => { const m = /^([\d.]+)\s*(B|KiB|MiB|GiB)/.exec(t.trim()); if (!m) return null; return Math.round(+m[1] * { B: 1 / 1048576, KiB: 1 / 1024, MiB: 1, GiB: 1024 }[m[2]] * 10) / 10; };
// 컨테이너 하나를 띄우고 READY가 나오거나 끝날 때까지 기다린다
async function startOne(name, runArgs, img, env) {
  const t0 = Date.now();
  sh('docker', ['run', '-d', '--name', name, '--network', 'none'].concat(runArgs.filter(a => a !== '-d'), env || [], [img]));
  for (let i = 0; i < 300; i++) {
    const l = logs(name), st = inspect(name);
    if (/READY/.test(l)) return { ms: Date.now() - t0, ready: true };
    if (st.status === 'exited') return { ms: Date.now() - t0, ready: false };
    await sleep(100);
  }
  return { ms: Date.now() - t0, ready: false, timeout: true };
}
function describe(name, extra) {
  const l = logs(name), st = inspect(name), s = /START kernel=(\S+) pid=(\d+) procs=(\d+) host=(\S+) maxHeapMB=(\d+)/.exec(l) || [];
  return Object.assign({ name, kernel: s[1] || null, pid: s[2] ? +s[2] : null, procs: s[3] ? +s[3] : null, maxHeapMB: s[5] ? +s[5] : null, readyLog: /READY/.test(l), oome: /OutOfMemoryError/.test(l) }, st, extra || {});
}

(async () => {
  fs.mkdirSync(path.join(out, 'cls'), { recursive: true });
  sh(JDK + '/javac', ['--release', '21', '-encoding', 'UTF-8', '-d', path.join(out, 'cls'), path.join(__dirname, 'ContainerMemApp.java')], { stdio: 'inherit' });
  fs.writeFileSync(path.join(out, 'manifest.txt'), 'Main-Class: ContainerMemApp\n');
  sh(JDK + '/jar', ['cfm', path.join(out, 'app.jar'), path.join(out, 'manifest.txt'), '-C', path.join(out, 'cls'), '.']);
  const all = combos(lesson), lines = [];
  rmAll();
  try {
    const kinds = new Set(all.filter(c => c.kind === 'container').map(c => screen(c).dockerfile));
    if (kinds.size !== 1) throw new Error('조합마다 Dockerfile이 다르다');
    const df = [...kinds][0], b = build(IMG, df, path.join(out, 'ctx'));
    if (b.status !== 0) throw new Error('화면의 Dockerfile 빌드 실패\n' + b.stderr);
    const dv = sh('docker', ['version', '--format', '{{.Server.Version}}']).trim(), info = sh('docker', ['info', '--format', '{{.KernelVersion}}|{{.OperatingSystem}}|{{.CgroupVersion}}']).trim().split('|');
    const jv = (shr('docker', ['run', '--rm', '--network', 'none', '--entrypoint', 'java', IMG, '-version']).stderr.split('\n')[1] || '').trim();
    lines.push('# Docker ' + dv + ' (' + info[1] + ', cgroup v' + info[2] + ') | Docker VM의 커널 ' + info[0] + ' | 이미지 ' + IMG + ' (FROM eclipse-temurin:21-jre: ' + jv + ')');
    lines.push('# dockerfile ' + JSON.stringify(df));
    const kvm = shr('docker', ['run', '--rm', '--network', 'none', '--device', '/dev/kvm', 'node:22-alpine', 'true']);
    lines.push('# vm 실행하지 못함: docker run --device /dev/kvm → ' + (kvm.status === 0 ? '성공(?)' : '실패 ' + (kvm.stderr.trim().split('\n')[0] || '').replace(/\s+/g, ' ').slice(0, 160)));
    for (const c of all) {
      if (c.kind !== 'container') { lines.push(JSON.stringify({ c, skipped: '가상 머신은 실행하지 못함' })); continue; }
      const s = screen(c), inst = [];
      for (let i = 1; i <= c.n; i++) inst.push(Object.assign({ name: NAMES[i - 1] }, await startOne(NAMES[i - 1], s.runArgs, IMG)));
      await sleep(2500);   // 모두 뜬 뒤 메모리가 자리 잡기를 잠시 기다린다
      const stats = {}; shr('docker', ['stats', '--no-stream', '--format', '{{.Name}}|{{.MemUsage}}'].concat(inst.map(x => x.name))).stdout.trim().split('\n').forEach(l => { const [n, u] = l.split('|'); stats[n] = mib(u || ''); });
      const size = {}; shr('docker', ['ps', '-a', '-s', '--filter', 'name=labv-container-', '--format', '{{.Names}}|{{.Size}}']).stdout.trim().split('\n').forEach(l => { const [n, z] = l.split('|'); size[n] = z; });
      const rec = inst.map(x => describe(x.name, { ms: x.ms, ready: x.ready, memMiB: inspect(x.name).status === 'running' ? stats[x.name] : null, size: size[x.name] }));
      lines.push(JSON.stringify({ c, run: 'docker run ' + s.runArgs.join(' ') + ' ' + IMG, inst: rec }));
      rmAll();
      process.stdout.write('\r' + JSON.stringify(c) + '          ');
    }
    process.stdout.write('\n');
    // 참고 1: 줄 끝에 # 주석을 단 옛 화면의 Dockerfile
    const old = build(IMG_OLD, 'FROM eclipse-temurin:21-jre           # JRE가 들어 있는 기본 이미지\nCOPY build/libs/app.jar app.jar\nENTRYPOINT ["java", "-jar", "app.jar"]\n', path.join(out, 'ctx_old'));
    lines.push('# extra 줄 끝 주석이 있는 Dockerfile: ' + (old.status === 0 ? '빌드됨' : '빌드 실패 ' + ((/(dockerfile parse error[^\n]*)/.exec(old.stderr) || [])[1] || old.stderr.trim().split('\n').pop())));
    // 참고 2: -Xmx 없이 (JVM이 컨테이너 제한을 보고 최대 힙을 정함)
    const nox = build(IMG_NOXMX, df.replace('"-Xmx384m", ', ''), path.join(out, 'ctx_noxmx'));
    if (nox.status !== 0) throw new Error('-Xmx 없는 이미지 빌드 실패');
    for (const lim of ['256', '512', '1024']) {
      const r = await startOne(NAMES[6], ['--memory=' + lim + 'm', '--memory-swap=' + lim + 'm'], IMG_NOXMX); await sleep(500);
      const d = describe(NAMES[6], r); lines.push('# extra -Xmx 없이 --memory=' + lim + 'm --memory-swap=' + lim + 'm: 최대 힙 ' + d.maxHeapMB + 'MB | READY ' + d.readyLog + ' | 상태 ' + d.status + ' 종료 코드 ' + d.exit + ' OOMKilled ' + d.oom + ' | 로그의 OutOfMemoryError ' + d.oome);
      rmAll();
    }
    // 참고 3: 화면의 이미지 그대로, --memory만 주고 --memory-swap은 주지 않음(Docker의 기본: 스왑을 같은 크기만큼 더 허용)
    { const r = await startOne(NAMES[6], ['--memory=256m'], IMG); await sleep(3000);
      const d = describe(NAMES[6], r), sw = shr('docker', ['exec', NAMES[6], 'cat', '/sys/fs/cgroup/memory.swap.current', '/sys/fs/cgroup/memory.swap.max']).stdout.trim().split('\n');
      lines.push('# extra --memory=256m만 (스왑 제한 없음): READY ' + d.readyLog + ' | 상태 ' + d.status + ' 종료 코드 ' + d.exit + ' OOMKilled ' + d.oom + ' | 스왑 사용 ' + Math.round(+sw[0] / 1048576) + 'MiB, 스왑 한도 ' + (isNaN(+sw[1]) ? sw[1] : Math.round(+sw[1] / 1048576) + 'MiB'));
      rmAll(); }
    fs.writeFileSync(path.join(__dirname, 'container_probe.out.txt'), lines.join('\n') + '\n');
    console.log(lines.filter(l => l[0] === '#').join('\n'));
  } finally {
    rmAll();
    shr('docker', ['rmi', IMG, IMG_NOXMX, IMG_OLD]);
  }
})().catch(e => { console.error(e); rmAll(); process.exit(1); });
