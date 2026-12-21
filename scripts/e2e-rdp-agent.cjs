const { _electron: electron } = require('playwright-core');
const path = require('path');
const fs = require('fs');

const root = path.resolve(__dirname, '..');
const art = path.join(root, 'test-artifacts');
fs.mkdirSync(art, { recursive: true });
const results = [];
const check = (name, cond, extra = '') => {
  results.push({ name, ok: !!cond, extra });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function readLog(file) {
  try {
    return fs
      .readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

(async () => {
  const userData = '/tmp/lumina-e2e-rdp-agent';
  const logFile = '/tmp/lumina-mock-agent.log';
  const pidFile = '/tmp/lumina-mock-agent.pid';
  fs.rmSync(userData, { recursive: true, force: true });
  fs.rmSync(logFile, { force: true });
  fs.rmSync(pidFile, { force: true });
  const app = await electron.launch({
    args: ['.', '--no-sandbox'],
    cwd: root,
    env: {
      ...process.env,
      LUMINA_E2E: '1',
      LUMINA_E2E_SHOW: '1',
      LUMINA_USER_DATA: userData,
      LUMINA_RDP_ENGINE: 'agent',
      LUMINA_AGENT_RDP_BIN: path.join(root, 'scripts', 'mock-agent-rdp.cjs'),
      LUMINA_MOCK_AGENT_LOG: logFile,
      LUMINA_MOCK_AGENT_PID: pidFile,
    },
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

  const createRdp = async (name, port, password) => {
    await page.locator('.sidebar .new-conn-btn').click();
    await page.waitForSelector('.connection-modal', { timeout: 3000 });
    await page.locator('.protocol-switch button', { hasText: 'RDP' }).click();
    const field = (label) => page.locator('.connection-modal .field', { hasText: label }).locator('input, textarea').first();
    await field('连接名称').fill(name);
    await field('主机地址').fill('127.0.0.1');
    await page.locator('.connection-modal .field', { hasText: '端口' }).locator('input').first().fill(String(port));
    await field('Windows 用户名').fill('tester');
    await page.locator('.connection-modal .field', { hasText: 'Windows 密码' }).locator('input').fill(password);
    await page.locator('.connection-modal .modal-foot .btn-primary').click();
    await page.waitForTimeout(500);
  };

  await createRdp('Agent RDP', 13389, 'secret-pass');
  await page.locator('.conn-card', { hasText: 'Agent RDP' }).locator('.conn-connect-btn').click();
  await page.waitForFunction(() => document.querySelector('.session-workspace.active .session-live')?.textContent.includes('已连接'), null, { timeout: 15000 });
  await page.waitForSelector('.rdp-agent-canvas', { timeout: 6000 });
  await page.waitForTimeout(900);

  const canvasInfo = await page.evaluate(() => {
    const w = document.querySelector('.session-workspace.active');
    const c = w.querySelector('.rdp-agent-canvas');
    const ctx = c.getContext('2d');
    const data = ctx.getImageData(0, 0, Math.min(32, c.width), Math.min(32, c.height)).data;
    let colored = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i] > 20 && data[i + 2] > 100) colored += 1;
    const scaleButtons = [...w.querySelectorAll('.session-scale button')].map((b) => b.textContent.trim());
    return {
      width: c.width,
      height: c.height,
      colored,
      scaleButtons,
      sub: w.querySelector('.session-sub')?.innerText.replace(/\n/g, ' '),
      badges: [...w.querySelectorAll('.session-title-row .badge')].map((b) => b.textContent.trim()),
    };
  });
  check('agent RDP renders remote JPEG frame into canvas', canvasInfo.width > 100 && canvasInfo.height > 100 && canvasInfo.colored > 100, JSON.stringify(canvasInfo));
  check('agent RDP session shows RDP badge and local-only scaling controls', canvasInfo.badges.some((b) => b.includes('RDP')) && canvasInfo.scaleButtons.includes('适应') && !canvasInfo.scaleButtons.includes('自适应'), JSON.stringify({ badges: canvasInfo.badges, scaleButtons: canvasInfo.scaleButtons }));

  const box = await page.locator('.rdp-agent-canvas').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.type('a');
  await page.waitForTimeout(700);
  let log = readLog(logFile);
  const connEntry = log.find((entry) => entry.cli === 'connect');
  const mouseMoved = log.some((entry) => entry.type === 'input_mouse' && entry.eventType === 'mouseMoved');
  const mousePressed = log.some((entry) => entry.type === 'input_mouse' && entry.eventType === 'mousePressed' && entry.button === 'left');
  const keyboardChar = log.some((entry) => entry.type === 'input_keyboard' && entry.eventType === 'char' && entry.text === 'a');
  check('agent RDP forwards mouse and keyboard input over WebSocket', Boolean(connEntry && connEntry.hasPassword) && mouseMoved && mousePressed && keyboardChar, JSON.stringify({ mouseMoved, mousePressed, keyboardChar }));

  let remoteClip = '';
  for (let i = 0; i < 20; i += 1) {
    remoteClip = await page.evaluate(() => window.lumina.clipboard.readText());
    if (remoteClip === 'from-remote-clip') break;
    await sleep(100);
  }
  check('remote clipboard change is fetched and written to local clipboard', remoteClip === 'from-remote-clip', remoteClip);

  await page.evaluate(() => window.lumina.clipboard.writeText('from-local-clip'));
  await page.locator('.session-workspace.active button[data-tooltip="发送本机剪贴板 (Ctrl+Shift+V)"]').click();
  await page.waitForTimeout(500);
  log = readLog(logFile);
  check('local clipboard can be sent to remote session', log.some((entry) => entry.type === 'clipboard_set' && entry.text === 'from-local-clip'));

  await page.locator('.session-workspace.active .sp-section', { hasText: '发送特殊按键' }).locator('.sp-section-head, button').first().click().catch(() => {});
  await page.waitForTimeout(300);
  const altTab = page.locator('.session-workspace.active .special-key', { hasText: 'Alt + Tab' });
  if (await altTab.count()) {
    await altTab.first().click();
    await page.waitForTimeout(400);
  }
  log = readLog(logFile);
  const specialSent = log.some((entry) => entry.type === 'input_keyboard' && entry.eventType === 'keyDown' && entry.code === 'AltLeft') && log.some((entry) => entry.type === 'input_keyboard' && entry.eventType === 'keyDown' && entry.code === 'Tab');
  check('special key chords are translated to agent keyboard events', specialSent);

  // connection failure path via mock target port 1
  await page.locator('.tabbar-home').click();
  await page.waitForTimeout(300);
  await createRdp('Agent RDP Bad', 1, 'secret-pass');
  await page.locator('.conn-card', { hasText: 'Agent RDP Bad' }).locator('.conn-connect-btn').click();
  await page.waitForSelector('.stage-overlay-error', { timeout: 20000 });
  const errText = (await page.locator('.stage-overlay-error').innerText()).replace(/\n+/g, ' | ');
  check('agent RDP connection failure shows friendly error overlay', errText.includes('无法连接 RDP 服务'), errText.slice(0, 140));

  check('no unexpected console/page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
  await page.screenshot({ path: path.join(art, 'rdp-agent.png') });
  await app.close();
  try {
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    if (pid) process.kill(pid);
  } catch {}
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) {
    console.log('FAILED:', failed.map((f) => f.name).join(', '));
    process.exit(1);
  }
})().catch((err) => {
  console.error('RDP AGENT E2E FAILED:', err);
  process.exit(1);
});
