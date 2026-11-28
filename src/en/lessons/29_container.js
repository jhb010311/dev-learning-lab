Lab.register({
  id: 'container', nav: 'Containers and virtual machines', cat: 'Deployment and operations', mode: 'step',
  title: 'Why are containers lightweight and quick to start?',
  why: 'If Java and libraries are installed directly on a server and run, versions and settings differ slightly from server to server, and dividing servers with virtual machines gives isolation but is heavy. A container makes Java and the libraries into one image so that it starts in the same environment on any server, and it separates processes with the Linux kernel\'s namespaces and cgroups and limits the resources they can use, creating an isolated execution environment without running a separate operating system.',
  use: 'A Spring Boot application is made into a Docker image and run the same way on a development PC, a test server, and a production server, and Kubernetes starts these containers on several servers and starts them again when they die. Java uses memory besides the heap, so the heap is set comfortably smaller than the container\'s memory limit. If you need to run a different operating system, use a virtual machine.',
  intro: 'When you start several copies of the same application, a virtual machine loads a whole operating system for every instance, while containers share the kernel of the host. Change the type and the number, and compare what gets loaded and how much memory is used. Also see what happens when you put a memory limit on a container.',
  terms: ['Containers and images', 'Containers versus virtual machines', 'Namespaces and cgroups'], ranks: ['container', 'cloud', 'deploy'],
  controls: [
    { id: 'kind', label: 'Isolation type', type: 'select', value: 'container', options: [['vm', 'Virtual machine'], ['container', 'Container']] },
    { id: 'n', label: 'Number of instances to start', type: 'range', min: 1, max: 6, value: 3, fmt: function (v) { return v + ''; } },
    { id: 'limit', label: 'Container memory limit', type: 'select', value: '1024', options: [['256', '256MB'], ['512', '512MB'], ['1024', '1GB']], show: function (c) { return c.kind === 'container'; }, hint: 'The application uses about 400MB while running.' },
  ],
  presets: [
    { t: 'Default settings', q: 'How are operating systems and memory used when you start 3 containers with a memory limit of 1GB?', d: '3 containers. They share the kernel of the host.', v: { kind: 'container', n: 3, limit: '1024' } },
    { t: 'The same thing as virtual machines', q: 'What if you change the isolation type to virtual machine?', d: 'One more operating system is loaded for each instance.', v: { kind: 'vm', n: 3, limit: '1024' } },
    { t: 'Increase to 6', q: 'What if the isolation type is virtual machine and you increase the number of instances to 6?', d: 'Virtual machines. The share taken by operating systems becomes 6 times as large.', v: { kind: 'vm', n: 6, limit: '1024' } },
    { t: '6 containers', q: 'What if you keep containers and increase the number of instances to 6?', d: 'It grows only by as much as the application uses.', v: { kind: 'container', n: 6, limit: '1024' } },
    { t: 'Memory limit of 256MB', q: 'What if you reduce the number of instances to 1 and the container memory limit to 256MB?', d: 'The application tries to use 400MB and is killed.', v: { kind: 'container', n: 1, limit: '256' } },
  ],
  code: function (c) {
    if (c.kind === 'vm') return '# Virtual machines: ' + c.n + '\n# Each VM: virtual hardware + guest OS (including a kernel) + JDK + app.jar\n\n$ ssh vm-1\n$ java -jar app.jar';
    return '# Dockerfile\n# A base image that includes a JRE\nFROM eclipse-temurin:21-jre\nCOPY build/libs/app.jar app.jar\n# Set the maximum heap size to 384MB\nENTRYPOINT ["java", "-Xmx384m", "-jar", "app.jar"]\n\n# Run (containers: ' + c.n + ', up to ' + c.limit + 'MB of memory, no swap)\n$ docker run -d --memory=' + c.limit + 'm --memory-swap=' + c.limit + 'm my-app:1.0';
  },
  label: function (c) { return (c.kind === 'vm' ? 'Virtual machines: ' : 'Containers: ') + c.n + (c.kind === 'container' ? ' · limit ' + c.limit + 'MB' : ''); },
  columns: ['Operating systems (kernels) loaded', 'Memory used', 'What it takes to start one instance', 'Result'],
  simulate: function (c) {
    var vm = c.kind === 'vm', APP = 400, OS = 1024, ev = [], layers = [], inst = [], mem = 0, killed = false, sum = [];
    function push(s, k) { ev.push({ s: s, k: k, snap: { layers: layers.slice(), inst: inst.slice(), mem: mem } }); }
    layers.push(['Hardware (CPU, memory, disk)', '']); layers.push(['Host operating system (kernel)', '']); mem = OS;
    push('The host operating system is running on one physical server. You want to start ' + c.n + (c.n === 1 ? ' application instance' : ' application instances') + ' on it, isolated from each other.', '');
    if (vm) {
      layers.push(['Hypervisor (creates the virtual hardware)', 'hot']); push('The hypervisor divides the physical resources and creates virtual computers (virtual hardware).', '');
      for (var i = 1; i <= c.n; i++) { inst.push(['VM ' + i, 'Booting guest OS', 'b']); mem += OS; push('VM ' + i + ': The guest operating system is booted from scratch on the virtual hardware. Loading the kernel and starting the system services takes tens of seconds, and the operating system alone uses about 1GB of memory.', ''); inst[i - 1] = ['VM ' + i, 'Guest OS (kernel) + JDK + app', 'd']; mem += APP; push('VM ' + i + ': After the boot finishes, the application runs inside it. This VM has its own kernel, so it is separated from the other VMs, down to the kernel.', ''); }
      sum.push('A virtual machine holds a whole operating system for each instance, so it is heavy and slow to start, but even the kernel is separated, so the isolation is strong. It can also run a different kind of operating system.');
    } else {
      layers.push(['Container runtime (such as Docker)', 'hot']); push('The container runtime does not create virtual hardware. It only runs processes in isolation, using features of the host kernel.', '');
      for (var j = 1; j <= c.n; j++) {
        inst.push(['Container ' + j, 'Preparing image', 'b']); push('Container ' + j + ': The image (a bundle of the application and the files it needs to run) is set up read-only, and a process is started on top of it. No operating system is booted, so it takes only as long as starting one process. Containers share the same image.', '');
        if (+c.limit < APP) { inst[j - 1] = ['Container ' + j, 'OOMKilled (memory limit exceeded)', 'r']; killed = true; push('Container ' + j + ': The maximum heap size is set with -Xmx384m, so the JVM grows the heap regardless of the container limit, and the application reaches the ' + c.limit + 'MB limit while trying to use about 400MB. Swap is also turned off (--memory-swap), so the kernel (cgroups) kills the process that goes over its limit. The exit code is 137, and no Java OutOfMemoryError appears in the log. The whole process is gone.', 'bad'); }
        else { inst[j - 1] = ['Container ' + j, 'Process (JRE + app) · limit ' + c.limit + 'MB', 'd']; mem += APP; push('Container ' + j + ': Running. Thanks to namespaces, this process appears to have its own file system, network, and process list, but in reality it is an ordinary process on the host kernel. Seen from inside the container, this Java process has PID 1, and it is the only process it can see.', 'good'); }
      }
      sum.push('Containers share the kernel, so they are lightweight and start quickly. In return, the isolation is weaker than that of a virtual machine, and they work only with the same kind of kernel as the host. Namespaces divide "what you can see," and cgroups divide "how many resources you can use."');
      if (killed) sum.push('If a container uses more than its memory limit, the kernel kills it (OOMKilled, exit code 137). So you set -Xmx well below the container limit, counting the memory used outside the heap. If you leave out -Xmx, the JVM looks at the container limit and sets a small maximum heap (JDK 21: 121MB with a 256MB limit), so this application ends with a Java OutOfMemoryError before the kernel kills it. Also, if you give only --memory without --memory-swap, Docker allows the same amount of swap on top, so even with a 256MB limit the container is not killed and keeps running using swap.');
    }
    return { events: ev, summary: sum, row: [(vm ? 1 + c.n : 1) + '', 'About ' + mem + 'MB', vm ? 'Boot the operating system + start the app' : 'Start a process', killed ? 'Killed (OOMKilled)' : 'Runs normally'] };
  },
  render: function (v, sim, t, H, shown) {
    var last = shown[shown.length - 1], s = last ? last.snap : { layers: [], inst: [], mem: 0 };
    H.title(v, 'Instances (upper layer)'); H.slots(v, s.inst.map(function (x) { return [x[0] + ': ' + x[1], x[2]]; }), 'None yet');
  },
  // Diagram: layers stacked from the bottom to the top. A virtual machine has one more operating system layer for each instance, and a container has only the process.
  draw: function (P, sim, shown) {
    var c = sim.c, vm = c.kind === 'vm', last = shown[shown.length - 1], s = last ? last.snap : { layers: [], inst: [], mem: 0 }, n = c.n, w = (648 - (n - 1) * 8) / n;
    P.size(680, 330);
    P.text('kc', 16, 60, 'Operating systems (kernels): ' + (s.layers.length >= 2 ? 1 + (vm ? s.inst.length : 0) : 0), { bold: true });
    P.text('mem', 664, 60, 'Memory used: about ' + s.mem + 'MB', { anchor: 'end', cls: 'mut' });
    s.layers.forEach(function (l, i) { P.box('layer' + i, 16, 280 - i * 38, 648, 34, { cls: l[1] === 'hot' ? 'hot' : 'plain', title: l[0], center: true }); });
    s.inst.forEach(function (x, j) {
      var ix = 16 + j * (w + 8), state = x[1];
      P.region('ins' + j, ix, 80, w, 118, x[0]);
      if (vm) {
        P.box('os' + j, ix + 7, 154, w - 14, 34, { cls: state.indexOf('Booting') >= 0 ? 'hot' : 'wait', title: 'Guest OS', center: true });
        if (state.indexOf('app') >= 0) P.box('app' + j, ix + 7, 114, w - 14, 34, { cls: 'good', title: 'JDK + app', center: true });
      } else P.box('app' + j, ix + 7, 138, w - 14, 50, state.indexOf('OOM') >= 0 ? { cls: 'bad', title: 'OOMKilled', sub: 'Over limit', center: true } : state.indexOf('image') >= 0 ? { cls: 'hot', title: 'Preparing', sub: ' ', center: true } : { cls: 'good', title: 'JRE + app', sub: 'Max ' + c.limit + 'MB', center: true });
    });
    if (!s.layers.length) P.text('hint', 340, 180, 'Click Run to stack the layers from the bottom', { cls: 'mut', anchor: 'middle' });
    P.note(vm ? 'These are layers stacked from the bottom to the top. A virtual machine has its own blue "Guest OS" layer for each instance.' : 'These are layers stacked from the bottom to the top. A container has no Guest OS layer, and all the containers share the one host kernel at the very bottom. The dotted boxes are the scopes isolated from each other.');
  },
  assume: 'The memory of about 1GB for an operating system and the boot time of a virtual machine are rough examples to show the direction of the difference, and the real values vary a great deal depending on the setup. The container side was checked on Docker Desktop 29.8.1 (Linux containers, cgroup v2) by using the Dockerfile and the docker run command on the screen as they are (only the image name changed) and starting 1, 3, and 6 containers of an example Java application (a program that holds 345 arrays of 1MB) on eclipse-temurin:21-jre (Temurin 21.0.13.1). The memory usage of each container in docker stats was 367 to 388MiB (about 385 to 407MB); with the 256MB limit all of them were OOMKilled (exit code 137, no OutOfMemoryError in the log), and with the 512MB and 1GB limits all of them ran normally. All the containers saw the same kernel (6.18.33.2-microsoft-standard-WSL2, the kernel of the Linux VM that Docker Desktop starts), the PID each one saw for itself inside was 1, the only process it could see was itself, and it took 1 to 2 seconds from docker run until it was ready (values seen on this computer). Each container wrote only tens of kB in its own layer and shares the image (358MB). The cases in the summary without -Xmx (maximum heap 121MB with a 256MB limit, 123MB with 512MB, 247MB with 1GB, all ended with OutOfMemoryError) and without --memory-swap (kept running using swap with a 256MB limit) are also results of actually starting the containers. A Dockerfile treats only a # at the start of a line as a comment, so # text after an instruction is an error (with it on the FROM line, the build failed). The virtual machine side was not run. The Docker Desktop VM on this computer has no /dev/kvm, so virtual machines cannot be started inside it, and turning on the Windows hypervisor separately changes system settings, so it was not done. The explanation that a virtual machine boots a guest operating system for each instance and that containers are isolated with namespaces and cgroups follows the Docker and Linux kernel documentation. Docker Desktop on Windows or Mac keeps one Linux virtual machine inside and runs the containers in it.',
});
