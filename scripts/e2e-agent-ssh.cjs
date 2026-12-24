const { _electron: electron } = require('playwright-core');
const { Server } = require('ssh2');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const art = path.join(root, 'test-artifacts');
fs.mkdirSync(art, { recursive: true });
const results = [];
const check = (name, cond, extra = '') => {
  results.push({ name, ok: !!cond, extra });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk.toString('utf8');
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(raw || '{}'));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

(async () => {
  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const shellLines = [];
  const sshServer = new Server({ hostKeys: [privateKey] }, (client) => {
    client.on('authentication', (ctx) => {
      if (ctx.method === 'password' && ctx.username === 'tester' && ctx.password === 'secret-pass') ctx.accept();
      else ctx.reject(['password']);
    });
    client.on('ready', () => {
      client.on('session', (accept) => {
        const session = accept();
        session.on('pty', (acceptPty) => acceptPty && acceptPty());
        session.on('window-change', (acceptWin) => acceptWin && acceptWin());
        session.on('shell', (acceptShell) => {
          const stream = acceptShell();
          let lineBuffer = '';
          stream.write('mock-shell$ ');
          stream.on('data', (chunk) => {
            const text = chunk.toString('utf8');
            for (const ch of text) {
              if (ch === '\u0003') {
                lineBuffer = '';
                stream.write('^C\r\nmock-shell$ ');
                continue;
              }
              if (ch === '\r' || ch === '\n') {
                if (!lineBuffer) continue;
                const line = lineBuffer;
                lineBuffer = '';
                shellLines.push(line);
                stream.write(`${line}\r\n`);
                const tokenMatch = line.match(/__LUMINA_AGENT_START_([0-9a-f]+)__/);
                if (!tokenMatch) {
                  stream.write('mock-shell$ ');
                  continue;
                }
                const token = tokenMatch[1];
                const payloadMatch = line.match(/printf '%b' ('(?:[^']|'\\'')*')\)/);
                const command = payloadMatch
                  ? execFileSync('/bin/sh', ['-c', `printf '%b' ${payloadMatch[1]}`], { encoding: 'utf8' }).replace(/\n+$/, '')
                  : '';
                const output = `console-visible-output:${command}`;
                stream.write(
                  `\x1b]777;__LUMINA_AGENT_START_${token}__\x07${output}\r\n\x1b]777;__LUMINA_AGENT_END_${token}__:0\x07mock-shell$ `
                );
                continue;
              }
              lineBuffer += ch;
            }
          });
          stream.on('close', () => {});
        });
      });
    });
    client.on('error', () => {});
  });
  await new Promise((resolve) => sshServer.listen(0, '127.0.0.1', resolve));
  const sshPort = sshServer.address().port;

  let requestCount = 0;
  const modelServer = http.createServer(async (req, res) => {
    if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) {
      res.writeHead(404);
      res.end();
      return;
    }
    let body;
    try {
      body = await readBody(req);
    } catch {
      res.writeHead(400);
      res.end();
      return;
    }
    requestCount += 1;
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const toolCount = messages.filter((m) => m.role === 'tool').length;
    const send = (message) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message }], usage: { total_tokens: 32 } }));
    };
    if (toolCount === 0) {
      send({
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'call_console',
            type: 'function',
            function: { name: 'ssh_exec', arguments: JSON.stringify({ command: 'echo console-visible-marker' }) },
          },
        ],
      });
      return;
    }
    send({ role: 'assistant', content: '已在控制台执行并确认输出。' });
  });
  await new Promise((resolve) => modelServer.listen(0, '127.0.0.1', resolve));
  const modelPort = modelServer.address().port;
  const sockets = new Set();
  modelServer.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  const userData = '/tmp/lumina-e2e-agent-ssh';
  fs.rmSync(userData, { recursive: true, force: true });
  let app;
  try {
    app = await electron.launch({
      args: ['.', '--no-sandbox'],
      cwd: root,
      env: { ...process.env, LUMINA_E2E: '1', LUMINA_E2E_SHOW: '1', LUMINA_USER_DATA: userData },
      timeout: 30000,
    });
    const page = await app.firstWindow({ timeout: 20000 });
    const errors = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });
    page.on('pageerror', (err) => errors.push(err.message));
    await page.waitForTimeout(900);

    await page.evaluate(
      ({ baseUrl }) =>
        window.lumina.settings.save({
          agentBaseUrl: baseUrl,
          agentModel: 'mock-console-model',
          agentApiKey: 'sk-test-secret-key',
          agentSafetyMode: 'full',
          autoReconnect: false,
        }),
      { baseUrl: `http://127.0.0.1:${modelPort}/v1` }
    );
    await page.reload();
    await page.waitForTimeout(1000);

    await page.locator('.sidebar .new-conn-btn').click();
    await page.waitForSelector('.connection-modal', { timeout: 3000 });
    await page.locator('.protocol-switch button', { hasText: 'SSH' }).click();
    await page.waitForTimeout(200);
    const field = (label) => page.locator('.connection-modal .field', { hasText: label }).locator('input, textarea').first();
    await field('连接名称').fill('Console SSH');
    await field('主机地址').fill('127.0.0.1');
    await page.locator('.connection-modal .field', { hasText: '端口' }).locator('input').first().fill(String(sshPort));
    await field('SSH 用户名').fill('tester');
    await page.locator('.connection-modal .field', { hasText: 'SSH 密码' }).locator('input').fill('secret-pass');
    await page.locator('.connection-modal .modal-foot .btn-primary').click();
    await page.waitForSelector('.conn-card', { timeout: 4000 });
    await page.waitForTimeout(300);
    await page.locator('.conn-card .conn-connect-btn').click();
    await page.waitForSelector('.hostkey-modal', { timeout: 8000 });
    await page.locator('.hostkey-modal .btn-primary').click();
    await page.waitForFunction(
      () => document.querySelector('.session-workspace.active .session-live')?.textContent.includes('已连接'),
      null,
      { timeout: 20000 }
    );
    await page.waitForSelector('.ssh-terminal-host .xterm', { timeout: 6000 });
    await page.waitForTimeout(700);

    await page.locator('.session-workspace.active .icon-btn[data-tooltip="会话 Agent"]').click();
    await page.waitForSelector('.agent-panel', { timeout: 3000 });
    await page.locator('.agent-panel .agent-task-input').fill('查看远程状态');
    await page.locator('.agent-panel .agent-run-btn').click();
    await page.waitForSelector('.agent-panel .agent-result', { timeout: 15000 });
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(art, 'agent-ssh-console.png') });

    const terminalText = await page.locator('.ssh-terminal-host').innerText();
    const panelText = (await page.locator('.agent-panel').innerText()).replace(/\n+/g, ' | ');
    check(
      'Agent SSH command executes visibly in the interactive console with live output',
      terminalText.includes('echo console-visible-marker') &&
        terminalText.includes('console-visible-output:echo console-visible-marker') &&
        !terminalText.includes('__LUMINA_AGENT_START_') &&
        shellLines.some((l) => l.includes('echo console-visible-marker')),
      JSON.stringify({ terminal: terminalText.replace(/\s+/g, ' ').slice(-160), lines: shellLines.length })
    );
    check(
      'Agent panel completes task and marks step as executed in console',
      panelText.includes('已在控制台执行并确认输出') && panelText.includes('控制台') && panelText.includes('ssh_exec') && panelText.includes('已完成') && panelText.includes('完全自动'),
      panelText.slice(0, 220)
    );
    check('full auto mode runs console command without confirmation modal', (await page.locator('.agent-confirm-modal').count()) === 0 && requestCount >= 2, `modelRequests=${requestCount}`);
    check('no unexpected console/page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
  } finally {
    try {
      if (app) await app.close();
    } catch {}
    for (const socket of sockets) {
      try {
        socket.destroy();
      } catch {}
    }
    modelServer.close();
    sshServer.close();
    try {
      fs.rmSync('/tmp/lumina-e2e-agent-ssh', { recursive: true, force: true });
    } catch {}
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) process.exit(1);
})().catch((err) => {
  console.error('AGENT SSH CONSOLE E2E FAILED:', err);
  process.exit(1);
});
