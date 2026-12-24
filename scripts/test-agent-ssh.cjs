const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { Server, Client } = require('ssh2');
const { SshAgentAdapter } = require('../electron/agent/ssh-adapter.cjs');
const { SshTerminalManager } = require('../electron/ssh-terminal.cjs');
const { TerminalShellExecutor } = require('../electron/agent/terminal-adapter.cjs');

const results = [];
const check = (name, cond, extra = '') => {
  results.push({ name, ok: !!cond, extra });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
};

(async () => {
  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const commands = [];
  const shellLines = [];
  let shellCtrlC = 0;
  const server = new Server({ hostKeys: [privateKey] }, (client) => {
    client.on('authentication', (ctx) => {
      if (ctx.method === 'password' && ctx.username === 'tester' && ctx.password === 'secret-pass') ctx.accept();
      else ctx.reject(['password']);
    });
    client.on('ready', () => {
      client.on('session', (accept) => {
        const session = accept();
        session.on('pty', (accept) => accept && accept());
        session.on('window-change', (accept) => accept && accept());
        session.on('shell', (accept) => {
          const stream = accept();
          let lineBuffer = '';
          stream.write('mock-shell$ ');
          stream.on('data', (chunk) => {
            const text = chunk.toString('utf8');
            for (const ch of text) {
              if (ch === '\u0003') {
                shellCtrlC += 1;
                lineBuffer = '';
                stream.write('^C\r\nmock-shell$ ');
                continue;
              }
              if (ch === '\r' || ch === '\n') {
                if (!lineBuffer) continue;
                const line = lineBuffer;
                lineBuffer = '';
                shellLines.push(line);
                const tokenMatch = line.match(/__LUMINA_AGENT_START_([0-9a-f]+)__/);
                if (!tokenMatch) {
                  stream.write(`${line}\r\nmock-shell$ `);
                  continue;
                }
                if (!line.includes('noecho-test')) stream.write(`${line}\r\n`);
                const token = tokenMatch[1];
                const payloadMatch = line.match(/printf '%b' ('(?:[^']|'\\'')*')\)/);
                const command = payloadMatch
                  ? execFileSync('/bin/sh', ['-c', `printf '%b' ${payloadMatch[1]}`], { encoding: 'utf8' }).replace(/\n+$/, '')
                  : '';
                if (command.includes('hang')) {
                  // Wait for Ctrl+C from timeout/cancel path.
                  continue;
                }
                let output = '';
                if (command.includes('HOSTNAME=')) {
                  output = [
                    'HOSTNAME=mock-console-host',
                    'OS=Mock Console Linux',
                    'KERNEL=6.1.0-console',
                    'UPTIME=up 3 hours',
                    'LOAD=0.15 0.30 0.45',
                    'MEM=3000 1500',
                    'DISK=5000 1000',
                    'NPROC=8',
                  ].join('\n');
                } else if (command.includes('ps -eo')) {
                  output = 'PID PPID USER %CPU %MEM STAT COMM AND ARGS\n' + '330 1 root 9.5 1.2 S nginx nginx: master\n';
                } else {
                  output = `mock-console-output:${command}`;
                }
                const startSeq = `\x1b]777;__LUMINA_AGENT_START_${token}__\x07`;
                const endSeq = `\x1b]777;__LUMINA_AGENT_END_${token}__:0\x07`;
                stream.write(`${startSeq}${output.replace(/\n/g, '\r\n')}\r\n${endSeq}mock-shell$ `);
                continue;
              }
              lineBuffer += ch;
            }
          });
          stream.on('close', () => {});
        });
        session.on('exec', (acceptExec, _reject, info) => {
          const stream = acceptExec();
          const command = String((info && info.command) || '');
          commands.push(command);
          if (command.includes('HOSTNAME=')) {
            stream.write(
              [
                'HOSTNAME=mock-linux',
                'OS=Mock Linux 1.0',
                'KERNEL=6.1.0-mock',
                'UPTIME=up 2 hours',
                'LOAD=0.10 0.25 0.50',
                'MEM=2000 1000',
                'DISK=4000 1000',
                'NPROC=4',
              ].join('\n') + '\n'
            );
            stream.exit(0);
            stream.end();
            return;
          }
          if (command.includes('ps -eo')) {
            stream.write(
              'PID PPID USER %CPU %MEM STAT COMM AND ARGS\n' +
                '100 1 root 12.5 3.2 S node node /opt/app.js\n' +
                '220 1 app 4.0 8.1 S postgres postgres -D /var/lib/pg\n'
            );
            stream.exit(0);
            stream.end();
            return;
          }
          if (command.includes('hang')) {
            // Keep stream open so timeout/cancel paths can be exercised.
            return;
          }
          if (command.includes('fail')) {
            stream.stderr.write('mock command failed\n');
            stream.exit(2);
            stream.end();
            return;
          }
          stream.write(`mock-output:${command}\n`);
          stream.exit(0);
          stream.end();
        });
      });
    });
    client.on('error', () => {});
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const client = new Client();
  await new Promise((resolve, reject) => {
    client.once('ready', resolve);
    client.once('error', reject);
    client.connect({ host: '127.0.0.1', port, username: 'tester', password: 'secret-pass' });
  });
  const adapter = new SshAgentAdapter(
    { host: '127.0.0.1', port, user: 'tester', authMode: 'password', password: 'secret-pass' },
    { client }
  );
  await adapter.connect();
  check('SSH agent adapter reuses existing ssh2 client without owning it', adapter.client === client && adapter.ownsClient === false, JSON.stringify({ owns: adapter.ownsClient }));

  const okRes = await adapter.exec('echo hello');
  check('SSH exec returns structured exit code, stdout and duration', okRes.success === true && okRes.exitCode === 0 && okRes.stdout.includes('mock-output:echo hello') && okRes.stderr === '' && typeof okRes.durationMs === 'number', JSON.stringify({ exit: okRes.exitCode, stdout: okRes.stdout.trim() }));

  const failRes = await adapter.exec('fail-now');
  check('SSH exec reports non-zero exit code and stderr as failure', failRes.success === false && failRes.exitCode === 2 && failRes.stderr.includes('mock command failed') && failRes.error.includes('2'), JSON.stringify({ exit: failRes.exitCode, error: failRes.error }));

  const status = await adapter.systemStatus();
  check('SSH system status returns structured host, load, memory and disk metrics', status.success && status.hostname === 'mock-linux' && status.load && status.load.load1 === 0.1 && status.memory && status.memory.total === 2000 * 1024 && status.memory.percent === 50 && status.disk && status.disk.percent === 25 && status.cpuCount === 4, JSON.stringify({ host: status.hostname, mem: status.memory, disk: status.disk, load: status.load }));

  const procs = await adapter.listProcesses({ limit: 10 });
  check('SSH process diagnostics return parsed process rows', procs.success && procs.processes.length === 2 && procs.processes[0].pid === 100 && procs.processes[0].name === 'node' && procs.processes[1].user === 'app', JSON.stringify(procs.processes && procs.processes.map((p) => `${p.pid}:${p.name}`)));

  const started = Date.now();
  const timeoutRes = await adapter.exec('hang-command', { timeoutMs: 150 });
  check('SSH command timeout aborts execution and returns clear error', timeoutRes.success === false && timeoutRes.timedOut === true && timeoutRes.error.includes('超时') && Date.now() - started < 2000, JSON.stringify({ error: timeoutRes.error, ms: Date.now() - started, timedOut: timeoutRes.timedOut }));

  const controller = new AbortController();
  const cancelPromise = adapter.exec('hang-again', { timeoutMs: 5000, signal: controller.signal });
  setTimeout(() => controller.abort(), 50);
  const cancelRes = await cancelPromise;
  check('SSH command cancellation via AbortSignal resolves as cancelled', cancelRes.success === false && cancelRes.error.includes('取消'), JSON.stringify({ error: cancelRes.error }));

  adapter.close();
  try {
    client.end();
  } catch {}

  /* ---------------- Visible interactive console execution ---------------- */
  const known = new Map();
  const testStore = {
    getKnownHost(host, p) {
      return known.get(`${host}:${p}`) || null;
    },
    setKnownHost(host, p, info) {
      const rec = { host, port: p, ...info };
      known.set(`${host}:${p}`, rec);
      return rec;
    },
  };
  const terminalData = [];
  const termManager = new SshTerminalManager((channel, payload) => {
    if (channel === 'sshterm:data') terminalData.push(payload.data);
  }, testStore);
  const termConfig = {
    connectionId: 'conn-console',
    host: '127.0.0.1',
    port,
    username: 'tester',
    password: 'secret-pass',
    authMode: 'password',
    term: 'xterm-256color',
    jump: null,
  };
  const firstOpen = await termManager.open(termConfig, { cols: 80, rows: 24 });
  if (!firstOpen.ok && firstOpen.hostKey) {
    testStore.setKnownHost('127.0.0.1', port, firstOpen.hostKey);
  } else if (!firstOpen.ok) {
    throw new Error(`terminal mock open failed: ${firstOpen.message || firstOpen.code}`);
  }
  const opened = await termManager.open(termConfig, { cols: 80, rows: 24 });
  check('SSH terminal manager opens interactive shell for Agent console execution', opened.ok && Boolean(opened.termId), JSON.stringify({ ok: opened.ok, code: opened.code }));

  const termId = opened.termId;
  const consoleRes = await termManager.execInTerminal(termId, 'df -h', { timeoutMs: 3000 });
  const consoleVisible = terminalData.join('');
  check('Agent command executes in the visible interactive console and returns structured output', consoleRes.success && consoleRes.exitCode === 0 && consoleRes.stdout.includes('mock-console-output:df -h') && consoleRes.executedIn === 'terminal', JSON.stringify({ exit: consoleRes.exitCode, out: consoleRes.stdout }));
  check(
    'console stream shows the plain command instead of the internal wrapper',
    consoleVisible.includes('mock-shell$ df -h\r\n') && consoleVisible.includes('mock-console-output:df -h') && !consoleVisible.includes('__LUMINA_AGENT_START_') && !consoleVisible.includes('printf'),
    JSON.stringify(consoleVisible.slice(0, 200))
  );

  const multilineStart = terminalData.length;
  const multilineRes = await termManager.execInTerminal(termId, 'echo first\necho second', { timeoutMs: 3000 });
  const multilineVisible = terminalData.slice(multilineStart).join('');
  check(
    'multi-line Agent command is displayed as plain multi-line shell without continuation prompts',
    multilineRes.success && multilineRes.stdout.includes('echo first\necho second') && multilineVisible.includes('echo first\r\necho second\r\n') && !multilineVisible.includes('> ') && !multilineVisible.includes('printf'),
    JSON.stringify({ out: multilineRes.stdout, visible: multilineVisible.slice(0, 200) })
  );

  const noEchoStart = terminalData.length;
  const noEchoRes = await termManager.execInTerminal(termId, 'echo noecho-test', { timeoutMs: 3000 });
  const noEchoVisible = terminalData.slice(noEchoStart).join('');
  check(
    'Agent command still renders the plain command when the remote shell does not echo input',
    noEchoRes.success && noEchoVisible.includes('echo noecho-test\r\n') && noEchoVisible.includes('mock-console-output:echo noecho-test') && !noEchoVisible.includes('__LUMINA_AGENT_START_'),
    JSON.stringify(noEchoVisible.slice(0, 200))
  );

  const shellExec = new TerminalShellExecutor(termManager, { termId, connectionId: 'conn-console' });
  check('terminal shell executor reports active console session', shellExec.hasSession() === true, 'session');
  const statusViaConsole = await shellExec.systemStatus();
  const procsViaConsole = await shellExec.listProcesses({ limit: 5 });
  check('SSH system status and process diagnostics run through the visible console', statusViaConsole.success && statusViaConsole.hostname === 'mock-console-host' && statusViaConsole.memory && statusViaConsole.memory.percent === 50 && statusViaConsole.executedIn === 'terminal' && procsViaConsole.success && procsViaConsole.processes.length === 1 && procsViaConsole.processes[0].name === 'nginx' && procsViaConsole.executedIn === 'terminal', JSON.stringify({ host: statusViaConsole.hostname, procs: procsViaConsole.processes && procsViaConsole.processes.length }));

  const beforeCtrlC = shellCtrlC;
  const terminalTimeout = await termManager.execInTerminal(termId, 'hang-command', { timeoutMs: 150 });
  await new Promise((resolve) => setTimeout(resolve, 80));
  check('console command timeout interrupts the terminal command and reports clear error', terminalTimeout.success === false && terminalTimeout.timedOut === true && terminalTimeout.error.includes('超时') && shellCtrlC > beforeCtrlC, JSON.stringify({ ok: terminalTimeout.success, timedOut: terminalTimeout.timedOut, ctrlC: shellCtrlC - beforeCtrlC }));

  const { ToolRouter } = require('../electron/agent/tools.cjs');
  const router = new ToolRouter({
    shellProvider: async () => shellExec,
    sshProvider: async () => {
      throw new Error('should not fall back to hidden exec when console session is available');
    },
    localRoots: [process.cwd()],
  });
  const execViaRouter = await router.execute('ssh_exec', { command: 'echo from-console' });
  check('ToolRouter prefers the visible SSH console over hidden exec channel', execViaRouter.success && execViaRouter.executedIn === 'terminal' && String(execViaRouter.stdout).includes('mock-console-output:echo from-console'), JSON.stringify({ ok: execViaRouter.success, executedIn: execViaRouter.executedIn }));

  termManager.closeAll();
  await new Promise((resolve) => server.close(resolve));
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) process.exit(1);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
