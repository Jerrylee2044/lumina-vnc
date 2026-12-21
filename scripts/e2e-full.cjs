const { _electron: electron } = require('playwright-core');
const path = require('path');
const fs = require('fs');
const { DemoVncServer } = require('../electron/demo-server.cjs');

const root = path.resolve(__dirname, '..');
const art = path.join(root, 'test-artifacts');
fs.mkdirSync(art, { recursive: true });
const results = [];
const check = (name, cond, extra = '') => {
  results.push({ name, ok: !!cond, extra });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const server = new DemoVncServer({ port: 0, auth: 'vnc', failFirstAuth: true, name: 'Mock 测试桌面' });
  const info = await server.start();
  const userData = '/tmp/lumina-e2e-full';
  fs.rmSync(userData, { recursive: true, force: true });
  for (const f of ['/tmp/lumina-export.json', '/tmp/lumina-full-shot.png']) { try { fs.unlinkSync(f); } catch {} }

  const app = await electron.launch({
    args: ['.', '--no-sandbox'],
    cwd: root,
    env: { ...process.env, LUMINA_E2E: '1', LUMINA_E2E_SHOW: '1', LUMINA_USER_DATA: userData },
    timeout: 30000,
  });
  const page = await app.firstWindow({ timeout: 20000 });
  const errors = [];
  page.on('console', (msg) => { if (msg.type() === 'error') { errors.push(msg.text()); console.log('[console.error]', msg.text()); } });
  page.on('pageerror', (err) => { errors.push(err.message); console.log('[pageerror]', err.message); });
  await page.waitForTimeout(1000);

  /* ---------- 1. save a new connection using modal + probe ---------- */
  await page.locator('.sidebar .new-conn-btn').click();
  await page.waitForSelector('.connection-modal', { timeout: 3000 });
  await page.waitForTimeout(450);
  const field = (label) => page.locator('.connection-modal .field', { hasText: label }).locator('input, textarea').first();
  await field('连接名称').fill('e2e-mock');
  await field('分组').fill('测试环境');
  await field('主机地址').fill('127.0.0.1');
  await field('端口').fill(String(info.port));
  await field('标签').fill('mock, 测试');
  await page.locator('.connection-modal .modal-foot .btn').first().click();
  await page.waitForSelector('.probe-result.probe-ok', { timeout: 8000 });
  const probeText = (await page.locator('.probe-result').innerText()).replace(/\n/g, ' ');
  check('probe detects VNC auth + RFB version', probeText.includes('RFB 3.008') && probeText.includes('VNC 密码认证'), probeText);
  await page.screenshot({ path: path.join(art, 'full-probe.png') });
  await page.locator('.connection-modal .modal-foot .btn-primary').click();
  await page.waitForSelector('.conn-card', { timeout: 4000 });
  await page.waitForTimeout(500);
  check('connection saved and shown as card', (await page.locator('.conn-card').count()) === 1 && (await page.locator('.conn-card h3').innerText()) === 'e2e-mock');
  const savedFile = JSON.parse(fs.readFileSync(path.join(userData, 'connections.json'), 'utf8'));
  check('connection persisted to disk', savedFile.length === 1 && savedFile[0].host === '127.0.0.1' && savedFile[0].port === info.port);
  await page.screenshot({ path: path.join(art, 'full-home-one-card.png') });

  /* ---------- 2. connect, auth prompt, failure retry, saved password ---------- */
  await page.locator('.conn-card .conn-connect-btn').click();
  await page.waitForSelector('.session-workspace.active .auth-card', { timeout: 10000 });
  await page.waitForTimeout(450);
  const authFields = await page.locator('.auth-card .auth-field').count();
  check('password-only auth prompt shown for VNC auth', authFields === 1, `${authFields} fields`);
  await page.screenshot({ path: path.join(art, 'full-auth.png') });
  await page.locator('.auth-card .auth-field input').fill('wrong-password');
  await page.locator('.auth-card .auth-actions .btn-primary').click();
  await page.waitForSelector('.auth-card .auth-error', { timeout: 8000 });
  const authErr = (await page.locator('.auth-card .auth-error').innerText()).replace(/\n/g, ' ');
  check('wrong password shows auth-failed error and prompt again', authErr.includes('身份验证失败'), authErr);
  await page.screenshot({ path: path.join(art, 'full-auth-failed.png') });
  await page.locator('.auth-card .auth-field input').fill('right-password');
  await page.locator('.auth-card .auth-actions .btn-primary').click();
  await page.waitForFunction(() => {
    const c = document.querySelector('.session-workspace.active .vnc-target canvas');
    return c && c.width > 100 && c.getBoundingClientRect().width > 100;
  }, null, { timeout: 12000 });
  await page.waitForTimeout(700);
  const connected1 = await page.evaluate(() => ({
    live: document.querySelector('.session-workspace.active .session-live')?.textContent || '',
    panel: document.querySelector('.session-workspace.active .session-panel')?.innerText || '',
    sub: document.querySelector('.session-workspace.active .session-sub')?.innerText || '',
  }));
  check('second auth attempt connects', connected1.live.includes('已连接'), connected1.sub.replace(/\n/g, ' '));
  check('desktop name from server displayed', connected1.panel.includes('Mock 测试桌面'));
  const savedAfterAuth = JSON.parse(fs.readFileSync(path.join(userData, 'connections.json'), 'utf8'));
  const encPass = savedAfterAuth[0].passwordEnc || '';
  check('password saved encrypted (not plaintext)', encPass.length > 0 && !encPass.includes('right-password') && !encPass.includes('wrong-password'), encPass.slice(0, 10) + '…');
  check('server saw one failed and one successful auth', server.stats.authAttempts === 2 && server.stats.authFailures === 1 && server.stats.authSuccesses === 1, JSON.stringify({ a: server.stats.authAttempts, f: server.stats.authFailures, s: server.stats.authSuccesses }));

  // close and reconnect: stored password should log in automatically
  await page.locator('.session-workspace.active .session-actions .icon-btn.danger').click();
  await page.waitForSelector('.confirm-modal', { timeout: 3000 });
  await page.locator('.confirm-modal .btn-danger').click();
  await page.waitForTimeout(500);
  await page.locator('.conn-card .conn-connect-btn').click();
  await page.waitForFunction(() => {
    const c = document.querySelector('.session-workspace.active .vnc-target canvas');
    return c && c.width > 100 && c.getBoundingClientRect().width > 100 && [...document.querySelectorAll('.session-workspace.active .session-live')].some((e) => e.textContent.includes('已连接'));
  }, null, { timeout: 12000 });
  const authAgain = await page.locator('.session-workspace.active .auth-card').count();
  check('saved password reconnects without auth prompt', authAgain === 0 && server.stats.authSuccesses === 2, `authSuccesses=${server.stats.authSuccesses}`);
  await page.waitForTimeout(500);
  await page.waitForSelector('.sftp-error-state', { timeout: 6000 }).catch(() => {});
  const sftpAuto = await page.evaluate(() => ({
    activeTab: document.querySelector('.sidebar-mode-tab.active')?.textContent?.trim() || '',
    errorText: document.querySelector('.sftp-error-state')?.innerText.replace(/\n/g, ' ') || '',
    hasConfigure: [...document.querySelectorAll('.sftp-error-state button')].some((b) => b.textContent.includes('配置连接')),
  }));
  check('sidebar auto-switches to SFTP and explains missing SSH config', sftpAuto.activeTab === 'SFTP' && sftpAuto.errorText.includes('SFTP') && sftpAuto.hasConfigure, JSON.stringify(sftpAuto));
  await page.locator('.sidebar-mode-tab', { hasText: '连接' }).click();
  await page.waitForTimeout(250);
  const liveStats = await page.evaluate(() => new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 5000);
    const off = window.lumina.vnc.onStats((s) => { clearTimeout(timer); off(); resolve(s); });
  }));
  check('live traffic stats reach the renderer', Boolean(liveStats && (liveStats.totalRx > 0 || liveStats.totalTx > 0)), JSON.stringify(liveStats && { rxRate: liveStats.rxRate, txRate: liveStats.txRate, totalRx: liveStats.totalRx, totalTx: liveStats.totalTx }));

  /* ---------- 3. pointer + keyboard input mapping ---------- */
  const canvas = page.locator('.session-workspace.active .vnc-target canvas');
  const box = await canvas.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForTimeout(450);
  const ptr = { ...(server.stats.lastPointer || {}) };
  const ptrCount = server.stats.pointerEvents;
  check('mouse click reaches server at center of 1440x900 framebuffer', Boolean(ptr) && ptrCount > 0 && Math.abs(ptr.x - 720) < 12 && Math.abs(ptr.y - 450) < 12, JSON.stringify(ptr));
  await page.mouse.move(box.x + box.width / 2 + 20, box.y + box.height / 2 + 10);
  await page.waitForTimeout(450);
  check('mouse move maps proportionally through viewport scaling', server.stats.pointerEvents > ptrCount && server.stats.lastPointer.x > ptr.x && server.stats.lastPointer.y > ptr.y, JSON.stringify(server.stats.lastPointer));

  const keyBefore = server.stats.keyEvents;
  await page.keyboard.press('Control+Alt+Delete');
  await page.waitForTimeout(450);
  const keyAfterCAD = server.stats.keyEvents;
  check('Ctrl+Alt+Del sends key sequence to server', keyAfterCAD - keyBefore === 6, `events +${keyAfterCAD - keyBefore}`);

  const keysSection = page.locator('.session-workspace.active .sp-section', { hasText: '发送特殊按键' }).first();
  if (await keysSection.evaluate((el) => el.classList.contains('collapsed'))) {
    await keysSection.locator('.sp-collapse-btn').click();
    await page.waitForTimeout(200);
  }
  await page.locator('.special-key', { hasText: 'Alt + Tab' }).click();
  await page.waitForTimeout(350);
  check('special-key panel sends Alt+Tab chord', server.stats.keyEvents - keyAfterCAD === 4, `events +${server.stats.keyEvents - keyAfterCAD}`);

  /* ---------- 4. view-only blocks input ---------- */
  await page.locator('.session-workspace.active .session-actions .icon-btn').filter({ has: page.locator('svg.lucide-mouse-pointer-2') }).click();
  await page.waitForTimeout(300);
  const beforeVO = { key: server.stats.keyEvents, ptr: server.stats.pointerEvents };
  await page.mouse.click(box.x + 40, box.y + 40);
  await page.keyboard.press('a');
  await page.waitForTimeout(400);
  check('view-only mode blocks keyboard and mouse input', server.stats.keyEvents === beforeVO.key && server.stats.pointerEvents === beforeVO.ptr, JSON.stringify({ beforeVO, now: { key: server.stats.keyEvents, ptr: server.stats.pointerEvents } }));
  await page.locator('.session-workspace.active .session-actions .icon-btn.active').filter({ has: page.locator('svg.lucide-lock') }).click();
  await page.waitForTimeout(250);

  /* ---------- 5. clipboard round-trip to server ---------- */
  const clipText = 'Lumina clipboard E2E OK 12345';
  await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), clipText);
  await page.locator('.session-workspace.active .session-actions .icon-btn').filter({ has: page.locator('svg.lucide-clipboard-paste') }).click();
  await page.waitForFunction(() => true, null, { timeout: 1000 }).catch(() => {});
  for (let i = 0; i < 20 && server.stats.clipboard !== clipText; i++) await sleep(100);
  check('client clipboard reaches VNC server (ClientCutText)', server.stats.clipboard === clipText, server.stats.clipboard.slice(0, 40));

  /* ---------- 6. screenshot ---------- */
  await app.evaluate(({ dialog }) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: '/tmp/lumina-full-shot.png' }); });
  await page.locator('.session-workspace.active .session-actions .icon-btn').filter({ has: page.locator('svg.lucide-camera') }).click();
  for (let i = 0; i < 30 && !fs.existsSync('/tmp/lumina-full-shot.png'); i++) await sleep(100);
  check('screenshot from live VNC session saved', fs.existsSync('/tmp/lumina-full-shot.png') && fs.statSync('/tmp/lumina-full-shot.png').size > 10000, fs.existsSync('/tmp/lumina-full-shot.png') ? fs.statSync('/tmp/lumina-full-shot.png').size + ' bytes' : 'missing');
  if (fs.existsSync('/tmp/lumina-full-shot.png')) fs.copyFileSync('/tmp/lumina-full-shot.png', path.join(art, 'full-session-screenshot.png'));

  /* ---------- 7. multi-tab + fullscreen ---------- */
  await page.locator('.sidebar-demo-card').click();
  await page.waitForSelector('.session-workspace.active .session-title-row .badge', { timeout: 6000 }).catch(() => {});
  await page.waitForFunction(() => {
    const ws = [...document.querySelectorAll('.session-workspace')];
    return ws.length === 2 && ws.some((w) => w.classList.contains('active') && w.querySelector('.badge')?.textContent.includes('演示'));
  }, null, { timeout: 10000 });
  await page.waitForTimeout(800);
  const tabs = await page.locator('.tab').count();
  check('demo opens as second tab; both sessions stay mounted', tabs === 2 && (await page.locator('.session-workspace').count()) === 2, `${tabs} tabs`);

  await page.keyboard.press('F11');
  await page.waitForTimeout(900);
  const fsState = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFullScreen());
  check('F11 enters fullscreen', fsState === true);
  const hiddenChrome = await page.evaluate(() => ({
    titlebar: getComputedStyle(document.querySelector('.titlebar')).display,
    sidebar: getComputedStyle(document.querySelector('.sidebar')).display,
    tabbar: document.querySelector('.tabbar') ? getComputedStyle(document.querySelector('.tabbar')).display : 'none',
  }));
  check('fullscreen hides titlebar, sidebar and tabbar', hiddenChrome.titlebar === 'none' && hiddenChrome.sidebar === 'none' && hiddenChrome.tabbar === 'none', JSON.stringify(hiddenChrome));
  await page.screenshot({ path: path.join(art, 'full-fullscreen-demo.png') });
  await page.keyboard.press('F11');
  await page.waitForTimeout(900);
  const fsState2 = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFullScreen());
  check('F11 exits fullscreen', fsState2 === false);

  // switch back to mock tab and check both still connected
  await page.locator('.tab', { hasText: 'e2e-mock' }).click();
  await page.waitForTimeout(400);
  const bothConnected = await page.evaluate(() => [...document.querySelectorAll('.session-workspace')].map((w) => ({ live: w.querySelector('.session-live')?.textContent.trim(), canvas: w.querySelector('.vnc-target canvas')?.width })));
  check('background demo tab stays connected while hidden', bothConnected.length === 2 && bothConnected.every((b) => b.live === '已连接' && b.canvas > 100), JSON.stringify(bothConnected));

  // command palette switches to demo session (blur remote canvas first so Ctrl+K is an app shortcut)
  await page.locator('.session-workspace.active .session-header .session-title-row h2').click();
  await page.waitForTimeout(150);
  await page.keyboard.press('Control+K');
  await page.waitForSelector('.palette', { timeout: 3000 });
  await page.locator('.palette-search input').fill('演示桌面');
  await page.waitForTimeout(250);
  await page.locator('.palette-item', { hasText: '切换会话' }).count().catch(() => {});
  await page.keyboard.press('Enter');
  await page.waitForTimeout(600);
  const activeAfterPalette = await page.evaluate(() => document.querySelector('.session-workspace.active .session-title-row h2')?.textContent);
  check('command palette Enter switches session, closes palette', activeAfterPalette === 'Lumina 演示桌面' && (await page.locator('.palette').count()) === 0, activeAfterPalette || '');

  // close demo tab (confirm modal)
  await page.locator('.tab', { hasText: '演示' }).locator('.tab-close').click();
  await page.waitForSelector('.confirm-modal', { timeout: 3000 });
  await page.locator('.confirm-modal .btn-danger').click();
  await page.waitForTimeout(500);
  check('closing demo tab leaves mock tab active', (await page.locator('.tab').count()) === 1);

  /* ---------- 8. settings: export/import/delete ---------- */
  await page.locator('.tabbar-home').click();
  await page.waitForTimeout(400);
  await page.locator('.home-topbar-right .icon-btn').click(); // settings
  await page.waitForSelector('.settings-modal', { timeout: 3000 });
  await page.locator('.settings-nav-item', { hasText: '数据与安全' }).click();
  await page.waitForTimeout(350);
  await app.evaluate(({ dialog }) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: '/tmp/lumina-export.json' }); });
  await page.locator('.data-action-card', { hasText: '导出配置' }).click();
  for (let i = 0; i < 30 && !fs.existsSync('/tmp/lumina-export.json'); i++) await sleep(100);
  let exportData = null;
  if (fs.existsSync('/tmp/lumina-export.json')) exportData = JSON.parse(fs.readFileSync('/tmp/lumina-export.json', 'utf8'));
  const exportText = exportData ? JSON.stringify(exportData) : '';
  const hasSecretMaterial = /passwordEnc|passphraseEnc|right-password|wrong-password|"b64:|"safe:/i.test(exportText);
  check('export JSON contains connection without any password material', Boolean(exportData) && exportData.connections.length === 1 && !hasSecretMaterial, exportData ? `${exportData.connections.length} connections` : 'missing');

  await app.evaluate(({ dialog }) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: ['/tmp/lumina-export.json'] }); });
  await page.locator('.data-action-card', { hasText: '导入配置' }).click();
  for (let i = 0; i < 30; i++) { await sleep(100); const t = await page.locator('.toast-message').allInnerTexts(); if (t.some((x) => x.includes('没有导入新连接'))) break; }
  const dupToast = (await page.locator('.toast-message').allInnerTexts()).join(' | ');
  check('import skips duplicate connection', dupToast.includes('跳过 1 个重复或无效项'), dupToast);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);

  // delete connection from home card
  await page.locator('.conn-card .conn-action.danger').click();
  await page.waitForSelector('.confirm-modal', { timeout: 3000 });
  await page.locator('.confirm-modal .btn-danger').click();
  await page.waitForTimeout(500);
  check('connection deleted from library', (await page.locator('.conn-card').count()) === 0 && (await page.locator('.empty-state').count()) === 1);

  // import again via settings restores it
  await page.locator('.home-topbar-right .icon-btn').click();
  await page.waitForSelector('.settings-modal', { timeout: 3000 });
  await page.locator('.settings-nav-item', { hasText: '数据与安全' }).click();
  await page.waitForTimeout(250);
  await page.locator('.data-action-card', { hasText: '导入配置' }).click();
  for (let i = 0; i < 30; i++) { await sleep(100); const t = await page.locator('.toast-message').allInnerTexts(); if (t.some((x) => x.includes('已导入'))) break; }
  const impToast = (await page.locator('.toast-message').allInnerTexts()).join(' | ');
  check('import restores connection', impToast.includes('已导入 1 个连接'), impToast);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  check('restored card visible', (await page.locator('.conn-card').count()) === 1);

  const unexpectedErrors = errors.filter((e) => !e.includes('Failed when connecting') && !e.includes('Tried changing state of a disconnected RFB object'));
  check('no unexpected console/page errors across flow', unexpectedErrors.length === 0, unexpectedErrors.slice(0, 2).join(' | '));

  await app.close();
  await server.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) { console.log('FAILED:', failed.map((f) => f.name).join(', ')); process.exit(1); }
})().catch(async (err) => { console.error('FULL E2E FAILED:', err); process.exit(1); });
