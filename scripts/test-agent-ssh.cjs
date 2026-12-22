const crypto = require('crypto');
const { Server, Client } = require('ssh2');
const { SshAgentAdapter } = require('../electron/agent/ssh-adapter.cjs');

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
  const server = new Server({ hostKeys: [privateKey] }, (client) => {
    client.on('authentication', (ctx) => {
      if (ctx.method === 'password' && ctx.username === 'tester' && ctx.password === 'secret-pass') ctx.accept();
      else ctx.reject(['password']);
    });
    client.on('ready', () => {
      client.on('session', (accept) => {
        const session = accept();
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
  check('SSH command timeout aborts execution and returns clear error', timeoutRes.success === false && timeoutRes.error.includes('超时') && Date.now() - started < 2000, JSON.stringify({ error: timeoutRes.error, ms: Date.now() - started }));

  const controller = new AbortController();
  const cancelPromise = adapter.exec('hang-again', { timeoutMs: 5000, signal: controller.signal });
  setTimeout(() => controller.abort(), 50);
  const cancelRes = await cancelPromise;
  check('SSH command cancellation via AbortSignal resolves as cancelled', cancelRes.success === false && cancelRes.error.includes('取消'), JSON.stringify({ error: cancelRes.error }));

  adapter.close();
  try {
    client.end();
  } catch {}
  await new Promise((resolve) => server.close(resolve));
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) process.exit(1);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
