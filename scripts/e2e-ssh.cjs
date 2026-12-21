const { _electron: electron } = require('playwright-core');
const { Server } = require('ssh2');
const net = require('net');
const crypto = require('crypto');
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

function waitForPort(server) {
  return new Promise((resolve) => {
    if (server.address()) return resolve(server.address().port);
    server.once('listening', () => resolve(server.address().port));
  });
}

(async () => {
  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  let activeClient = null;
  const received = [];
  const resizes = [];
  const shellLogs = [];
  let connections = 0;
  let shellConnections = 0;
  let sftpOpened = 0;
  let jumpForwards = 0;

  const server = new Server({ hostKeys: [privateKey] }, (client) => {
    connections += 1;
    client.on('authentication', (ctx) => {
      if (ctx.method === 'password' && ctx.username === 'tester' && ctx.password === 'secret-pass') ctx.accept();
      else ctx.reject(['password']);
    });
    client.on('ready', () => {
      client.on('session', (accept) => {
        const session = accept();
        session.on('pty', (accept) => accept && accept());
        session.on('window-change', (accept, _reject, info) => {
          resizes.push(info && { cols: info.cols, rows: info.rows });
          if (accept) accept();
        });
        session.on('shell', (accept) => {
          const stream = accept();
          shellConnections += 1;
          activeClient = client;
          let line = '';
          const log = [];
          shellLogs.push(log);
          stream.write('mock-shell$ ');
          stream.on('data', (chunk) => {
            const text = chunk.toString('utf8');
            received.push(text);
            log.push(text);
            for (const ch of text) {
              if (ch === '\u0003') {
                line = '';
                stream.write('^C\r\nmock-shell$ ');
              } else if (ch === '\r' || ch === '\n') {
                stream.write(`echo:${line}\r\nmock-shell$ `);
                line = '';
              } else {
                line += ch;
              }
            }
          });
        });
        session.on('exec', (accept) => {
          const stream = accept();
          stream.write('cpu  100 0 100 900 0 0 0 0 0 0\nMemTotal: 1000 kB\nMemAvailable: 500 kB\n');
          stream.exit(0);
          stream.end();
        });
        session.on('sftp', (accept) => {
          sftpOpened += 1;
          const stream = accept();
          stream.end();
        });
      });
    });
    client.on('error', () => {});
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = await waitForPort(server);

  const { privateKey: jumpKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const jumpServer = new Server({ hostKeys: [jumpKey] }, (client) => {
    client.on('authentication', (ctx) => {
      if (ctx.method === 'password' && ctx.username === 'tester' && ctx.password === 'secret-pass') ctx.accept();
      else ctx.reject(['password']);
    });
    client.on('ready', () => {
      client.on('tcpip', (accept, reject, info) => {
        jumpForwards += 1;
        const stream = accept();
        const socket = net.connect(info.destPort, info.destIP);
        socket.on('connect', () => {
          stream.pipe(socket);
          socket.pipe(stream);
        });
        socket.on('error', () => { try { stream.close(); } catch {} });
        stream.on('error', () => { try { socket.destroy(); } catch {} });
        stream.on('close', () => { try { socket.destroy(); } catch {} });
      });
      client.on('session', (accept) => accept());
    });
    client.on('error', () => {});
  });
  await new Promise((resolve) => jumpServer.listen(0, '127.0.0.1', resolve));
  const jumpPort = await waitForPort(jumpServer);

  const userData = '/tmp/lumina-e2e-ssh';
  fs.rmSync(userData, { recursive: true, force: true });
  const app = await electron.launch({
    args: ['.', '--no-sandbox'],
    cwd: root,
    env: { ...process.env, LUMINA_E2E: '1', LUMINA_E2E_SHOW: '1', LUMINA_USER_DATA: userData },
    timeout: 30000,
  });
  const page = await app.firstWindow({ timeout: 20000 });
  const errors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      errors.push(msg.text());
      console.log('[console.error]', msg.text());
    }
  });
  page.on('pageerror', (err) => {
    errors.push(err.message);
    console.log('[pageerror]', err.message);
  });
  await page.waitForTimeout(900);
  await page.evaluate(() => window.lumina.settings.save({ autoReconnect: true, autoReconnectAttempts: 3 }));

  await page.locator('.sidebar .new-conn-btn').click();
  await page.waitForSelector('.connection-modal', { timeout: 3000 });
  await page.locator('.protocol-switch button', { hasText: 'SSH' }).click();
  await page.waitForTimeout(200);
  const portDefault = await page.locator('.connection-modal .field', { hasText: '端口' }).locator('input').first().inputValue();
  const termSection = await page.locator('.connection-modal .form-section', { hasText: 'SSH 终端选项' }).count();
  const jumpSection = await page.locator('.connection-modal .switch-title', { hasText: '跳板机' }).count();
  check('SSH protocol shows terminal options and defaults port 22', portDefault === '22' && termSection === 1 && jumpSection === 1, JSON.stringify({ portDefault, termSection, jumpSection }));

  const field = (label) => page.locator('.connection-modal .field', { hasText: label }).locator('input, textarea').first();
  await field('连接名称').fill('Mock SSH');
  await field('主机地址').fill('127.0.0.1');
  await page.locator('.connection-modal .field', { hasText: '端口' }).locator('input').first().fill(String(port));
  await field('SSH 用户名').fill('tester');
  await page.locator('.connection-modal .field', { hasText: 'SSH 密码' }).locator('input').fill('secret-pass');
  await page.screenshot({ path: path.join(art, 'ssh-modal.png') });
  await page.locator('.connection-modal .modal-foot .btn-primary').click();
  await page.waitForSelector('.conn-card', { timeout: 4000 });
  await page.waitForTimeout(400);

  const saved = JSON.parse(fs.readFileSync(path.join(userData, 'connections.json'), 'utf8'))[0];
  check('SSH connection saved with protocol, encrypted password and terminal config', saved.protocol === 'ssh' && saved.port === port && Boolean(saved.passwordEnc) && !saved.passwordEnc.includes('secret-pass') && saved.terminal.authMode === 'password', JSON.stringify({ protocol: saved.protocol, port: saved.port, hasPassword: !!saved.passwordEnc }));
  const badges = await page.locator('.conn-card .conn-mini-badge').allInnerTexts();
  check('SSH connection card shows SSH badge', badges.some((b) => b.includes('SSH')), JSON.stringify(badges));

  await page.locator('.conn-card .conn-connect-btn').click();
  await page.waitForSelector('.hostkey-modal', { timeout: 8000 });
  const hostKeyText = (await page.locator('.hostkey-modal').innerText()).replace(/\n+/g, ' | ');
  check('first SSH connect asks to confirm host fingerprint', hostKeyText.includes('确认 SSH 主机指纹') && hostKeyText.includes('SHA256:'), hostKeyText.slice(0, 160));
  await page.screenshot({ path: path.join(art, 'ssh-hostkey.png') });
  await page.locator('.hostkey-modal .btn-primary').click();
  await page.waitForFunction(() => document.querySelector('.session-workspace.active .session-live')?.textContent.includes('已连接'), null, { timeout: 20000 });
  await page.waitForSelector('.ssh-terminal-host .xterm', { timeout: 6000 });
  await page.waitForTimeout(700);

  const known = JSON.parse(fs.readFileSync(path.join(userData, 'known_hosts.json'), 'utf8'));
  const knownEntry = Object.values(known).find((item) => item.host === '127.0.0.1' && item.port === port);
  check('trusted host fingerprint persisted to known_hosts', Boolean(knownEntry && knownEntry.fingerprint.startsWith('SHA256:')), JSON.stringify({ entries: Object.keys(known).length }));

  const terminalHeader = (await page.locator('.session-workspace.active .session-sub').innerText()).replace(/\n+/g, ' ');
  check('SSH session header shows user@host and terminal dimensions', terminalHeader.includes(`tester@127.0.0.1:${port}`) && /\d+ 列 × \d+ 行/.test(terminalHeader), terminalHeader);
  const toolbarTools = await page.locator('.ssh-terminal-toolbar .term-tool-btn').count();
  check('terminal toolbar exposes search/copy/paste/record/export/broadcast controls', toolbarTools >= 10, `${toolbarTools} buttons`);

  await page.locator('.ssh-terminal-host').click();
  await page.keyboard.type('hello ssh');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(900);
  const outputText = await page.locator('.ssh-terminal-host').innerText();
  check('interactive SSH input reaches server and output renders in terminal', received.join('').includes('hello ssh') && outputText.includes('echo:hello ssh'), JSON.stringify({ received: received.join('').slice(0, 80), output: outputText.replace(/\s+/g, ' ').slice(0, 120) }));
  await page.screenshot({ path: path.join(art, 'ssh-terminal.png') });

  // resize terminal by collapsing sidebar and ensure PTY window-change is sent
  await page.locator('.tabbar button[data-tooltip="收起侧栏"]').click();
  await page.waitForTimeout(900);
  check('terminal resize propagates window-change to remote PTY', resizes.length > 0, JSON.stringify(resizes.slice(-2)));
  await page.locator('.tabbar button[data-tooltip="展开侧栏"]').click();
  await page.waitForTimeout(600);

  // drop connection and verify auto reconnect without host key prompt again
  const shellsBefore = shellConnections;
  try {
    activeClient.end();
  } catch {}
  let sawReconnect = false;
  let reconnected = false;
  for (let i = 0; i < 24; i += 1) {
    await page.waitForTimeout(500);
    const live = await page.locator('.session-workspace.active .session-live').innerText().catch(() => '');
    if (live.includes('重连')) sawReconnect = true;
    if (live.includes('已连接') && shellConnections > shellsBefore) {
      reconnected = true;
      break;
    }
  }
  check('SSH session auto-reconnects after remote close', reconnected && shellConnections > shellsBefore, JSON.stringify({ connections, shellConnections, shellsBefore, sawReconnect }));
  await page.waitForTimeout(700);

  // SFTP auto-link uses the same SSH credentials
  const sftpTabDisabled = await page.locator('.sidebar-mode-tab', { hasText: 'SFTP' }).isDisabled();
  check('SSH session enables SFTP sidebar tab', !sftpTabDisabled);

  // multi-session broadcast input via a second connection
  await page.locator('.sidebar .new-conn-btn').click();
  await page.waitForSelector('.connection-modal', { timeout: 3000 });
  await page.locator('.protocol-switch button', { hasText: 'SSH' }).click();
  const field2 = (label) => page.locator('.connection-modal .field', { hasText: label }).locator('input, textarea').first();
  await field2('连接名称').fill('Mock SSH 2');
  await field2('主机地址').fill('127.0.0.1');
  await page.locator('.connection-modal .field', { hasText: '端口' }).locator('input').first().fill(String(port));
  await field2('SSH 用户名').fill('tester');
  await page.locator('.connection-modal .field', { hasText: 'SSH 密码' }).locator('input').fill('secret-pass');
  const templateCount = await page.locator('.template-switch button').count();
  await page.locator('.connection-modal .modal-foot .btn-primary').click();
  await page.waitForTimeout(400);
  await page.locator('.tabbar-home').click();
  await page.waitForSelector('.conn-card', { timeout: 4000 });
  await page.locator('.conn-card', { hasText: 'Mock SSH 2' }).locator('.conn-connect-btn').click();
  await page.waitForFunction(() => {
    const workspaces = [...document.querySelectorAll('.session-workspace')];
    const active = workspaces.find((w) => w.classList.contains('active'));
    return active && active.querySelector('.session-live')?.textContent.includes('已连接');
  }, null, { timeout: 20000 });
  await page.waitForTimeout(900);
  const logsBeforeBroadcast = shellLogs.map((l) => l.join(''));
  await page.locator('.session-workspace.active .term-tool-btn[data-tooltip="多会话同步输入（广播命令）"]').click();
  await page.waitForTimeout(200);
  const broadcastChip = await page.locator('.session-workspace.active .ssh-term-chip.warn').count();
  await page.locator('.session-workspace.active .ssh-terminal-host').click();
  await page.keyboard.type('bcast-cmd');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(900);
  const logsAfter = shellLogs.map((l) => l.join(''));
  const broadcastHits = logsAfter.filter((text, idx) => text !== (logsBeforeBroadcast[idx] || '') && text.includes('bcast-cmd')).length;
  check('connection templates and multi-session broadcast input work', templateCount === 4 && broadcastChip === 1 && broadcastHits >= 2, JSON.stringify({ templateCount, broadcastChip, broadcastHits, shells: shellLogs.length }));

  // jump host connection
  await page.locator('.sidebar .new-conn-btn').click();
  await page.waitForSelector('.connection-modal', { timeout: 3000 });
  await page.locator('.template-switch button', { hasText: 'SSH 跳板机' }).click();
  const field3 = (label) => page.locator('.connection-modal .field', { hasText: label }).locator('input, textarea').first();
  await field3('连接名称').fill('Mock SSH Jump');
  await field3('主机地址').fill('127.0.0.1');
  await page.locator('.connection-modal .field', { hasText: '端口' }).locator('input').first().fill(String(port));
  await field3('SSH 用户名').fill('tester');
  await page.locator('.connection-modal .field', { hasText: 'SSH 密码' }).locator('input').first().fill('secret-pass');
  await field3('跳板机主机').fill('127.0.0.1');
  await field3('跳板机端口').fill(String(jumpPort));
  await field3('跳板机用户名').fill('tester');
  await page.locator('.connection-modal .field', { hasText: '跳板机密码' }).locator('input').fill('secret-pass');
  await page.locator('.connection-modal .modal-foot .btn-primary').click();
  await page.waitForTimeout(400);
  await page.locator('.tabbar-home').click();
  await page.waitForSelector('.conn-card', { timeout: 4000 });
  await page.locator('.conn-card', { hasText: 'Mock SSH Jump' }).locator('.conn-connect-btn').click();
  await page.waitForSelector('.hostkey-modal', { timeout: 10000 });
  const jumpModalText = (await page.locator('.hostkey-modal').innerText()).replace(/\n+/g, ' | ');
  const jumpTitle = await page.locator('.hostkey-modal .modal-head-copy h2').innerText();
  await page.locator('.hostkey-modal .btn-primary').click();
  await page.waitForTimeout(600);
  let targetTitle = '';
  if (await page.locator('.hostkey-modal').count()) {
    targetTitle = await page.locator('.hostkey-modal .modal-head-copy h2').innerText();
    await page.locator('.hostkey-modal .btn-primary').click();
  }
  await page.waitForFunction(() => {
    const workspaces = [...document.querySelectorAll('.session-workspace')];
    const active = workspaces.find((w) => w.classList.contains('active'));
    return active && active.querySelector('.session-live')?.textContent.includes('已连接');
  }, null, { timeout: 20000 });
  await page.waitForTimeout(1000);
  const jumpChip = await page.locator('.session-workspace.active .ssh-term-chip', { hasText: '跳板机' }).count();
  check('jump host connection authenticates both hops and forwards target session', jumpForwards > 0 && jumpChip >= 1 && jumpTitle.includes('指纹') && jumpModalText.includes('跳板机 127.0.0.1'), JSON.stringify({ jumpForwards, jumpChip, jumpTitle, targetTitle, jumpModalText: jumpModalText.slice(0, 140) }));

  check('no unexpected console/page errors', errors.filter((e) => !/VideoFrame|ENOENT|sftp/i.test(e)).length === 0, errors.slice(0, 2).join(' | '));

  await app.close();
  server.close();
  jumpServer.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) {
    console.log('FAILED:', failed.map((f) => f.name).join(', '));
    process.exit(1);
  }
})().catch((err) => {
  console.error('SSH E2E FAILED:', err);
  process.exit(1);
});
