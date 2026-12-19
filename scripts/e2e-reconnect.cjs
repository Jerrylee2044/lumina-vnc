const { _electron: electron } = require('playwright-core');
const path = require('path');
const fs = require('fs');
const { DemoVncServer } = require('../electron/demo-server.cjs');

const root = path.resolve(__dirname, '..');
fs.mkdirSync(path.join(root, 'test-artifacts'), { recursive: true });
const results = [];
const check = (name, cond, extra = '') => {
  results.push({ name, ok: !!cond, extra });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  let server = new DemoVncServer({ port: 0, name: '重连测试桌面' });
  const info = await server.start();
  const fixedPort = info.port;
  const userData = '/tmp/lumina-e2e-reconnect';
  fs.rmSync(userData, { recursive: true, force: true });

  const app = await electron.launch({
    args: ['.', '--no-sandbox'],
    cwd: root,
    env: { ...process.env, LUMINA_E2E: '1', LUMINA_E2E_SHOW: '1', LUMINA_USER_DATA: userData },
    timeout: 30000,
  });
  const page = await app.firstWindow({ timeout: 20000 });
  const errors = [];
  page.on('console', (msg) => { if (msg.type() === 'error' && !msg.text().includes('Failed when connecting')) errors.push(msg.text()); });
  page.on('pageerror', (err) => errors.push(err.message));
  await page.waitForTimeout(900);

  // Quick connect
  await page.locator('.quick-input-wrap input').fill('127.0.0.1:' + fixedPort);
  await page.locator('.quick-submit').click();
  await page.waitForFunction(() => {
    const w = document.querySelector('.session-workspace.active');
    return w && w.querySelector('.session-live')?.textContent.includes('已连接') && w.querySelector('.vnc-target canvas')?.width > 100;
  }, null, { timeout: 12000 });
  await page.waitForTimeout(700);
  check('quick connect reaches mock server', true, `port ${fixedPort}`);

  // Stop server -> auto reconnect attempts
  await server.close();
  await page.waitForFunction(() => {
    const w = document.querySelector('.session-workspace.active');
    const live = w?.querySelector('.session-live')?.textContent || '';
    const overlay = w?.querySelector('.stage-overlay')?.innerText || '';
    return live.includes('重连中') || overlay.includes('重新连接');
  }, null, { timeout: 6000 });
  const reconnectUi = await page.evaluate(() => {
    const w = document.querySelector('.session-workspace.active');
    return { live: w.querySelector('.session-live')?.textContent.trim(), overlay: (w.querySelector('.stage-overlay')?.innerText || '').replace(/\n+/g, ' | ').slice(0, 220) };
  });
  check('server loss shows reconnecting state', reconnectUi.live.includes('重连中') || reconnectUi.overlay.includes('重新连接'), JSON.stringify(reconnectUi));
  await page.screenshot({ path: path.join(root, 'test-artifacts', 'reconnecting.png') });

  // Restart server on same port before the next attempt succeeds
  await sleep(1100);
  server = new DemoVncServer({ port: fixedPort, name: '重连测试桌面' });
  await server.start();

  await page.waitForFunction(() => {
    const w = document.querySelector('.session-workspace.active');
    return w && w.querySelector('.session-live')?.textContent.includes('已连接') && w.querySelector('.vnc-target canvas')?.width > 100;
  }, null, { timeout: 12000 });
  await page.waitForTimeout(700);
  const afterReconnect = await page.evaluate(() => {
    const w = document.querySelector('.session-workspace.active');
    return { live: w.querySelector('.session-live')?.textContent.trim(), canvas: w.querySelector('.vnc-target canvas')?.width, overlay: !!w.querySelector('.stage-overlay') };
  });
  check('session auto-reconnects when server returns', afterReconnect.live.includes('已连接') && afterReconnect.canvas === 1440 && !afterReconnect.overlay, JSON.stringify(afterReconnect));
  await page.screenshot({ path: path.join(root, 'test-artifacts', 'reconnected.png') });

  // Close and verify single history entry with preserved start time/duration
  await page.locator('.session-workspace.active .session-actions .icon-btn.danger').click();
  await page.waitForSelector('.confirm-modal', { timeout: 3000 });
  await page.locator('.confirm-modal .btn-danger').click();
  await page.waitForTimeout(700);
  const historyFile = JSON.parse(fs.readFileSync(path.join(userData, 'history.json'), 'utf8'));
  check('history contains exactly one session record spanning the reconnect', historyFile.length === 1 && historyFile[0].durationMs >= 1500 && historyFile[0].status === 'disconnected', JSON.stringify(historyFile.map((h) => ({ d: h.durationMs, s: h.status }))));

  // SSH error surfacing
  const sshErr = await page.evaluate(async () => {
    try {
      await window.lumina.vnc.open({ host: '127.0.0.1', port: 5900, ssh: { enabled: true, host: '127.0.0.1', port: 22, user: 'nobody', keyPath: '/nonexistent/lumina-key' } });
      return 'NO_ERROR';
    } catch (e) { return String(e.message || e); }
  });
  check('SSH tunnel reports missing key file clearly', sshErr.includes('SSH 私钥文件不存在'), sshErr.slice(0, 90));
  const sshErr2 = await page.evaluate(async () => {
    try {
      await window.lumina.vnc.open({ host: '127.0.0.1', port: 5900, ssh: { enabled: true, host: '127.0.0.1', port: 1, user: 'nobody', keyPath: '' }, timeoutMs: 2000 });
      return 'NO_ERROR';
    } catch (e) { return String(e.message || e); }
  });
  check('SSH tunnel failure surfaces ssh error', sshErr2.includes('SSH 隧道建立失败'), sshErr2.slice(0, 120));

  check('no unexpected console/page errors', errors.length === 0, errors.slice(0, 2).join(' | '));

  await app.close();
  await server.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) { console.log('FAILED:', failed.map((f) => f.name).join(', ')); process.exit(1); }
})().catch(async (err) => { console.error('RECONNECT E2E FAILED:', err); process.exit(1); });
