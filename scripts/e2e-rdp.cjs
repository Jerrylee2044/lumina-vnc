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

(async () => {
  const userData = '/tmp/lumina-e2e-rdp';
  fs.rmSync(userData, { recursive: true, force: true });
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
  await page.waitForTimeout(900);
  await page.evaluate(() => window.lumina.settings.save({ autoReconnect: false }));

  await page.locator('.sidebar .new-conn-btn').click();
  await page.waitForSelector('.connection-modal', { timeout: 3000 });
  await page.locator('.protocol-switch button', { hasText: 'RDP' }).click();
  await page.waitForTimeout(200);
  const port = await page.locator('.connection-modal .field', { hasText: '端口' }).locator('input').first().inputValue();
  const rdpOptions = await page.locator('.connection-modal .form-section', { hasText: 'RDP 选项' }).count();
  const sshSections = await page.locator('.connection-modal .form-section', { hasText: 'SSH 隧道' }).count();
  const remoteOption = await page.locator('.connection-modal .field', { hasText: '默认画面适配' }).locator('button', { hasText: '远程自适应' }).count();
  check('RDP protocol switch shows RDP options and defaults port 3389', port === '3389' && rdpOptions === 1 && sshSections === 0 && remoteOption === 1, JSON.stringify({ port, rdpOptions, sshSections, remoteOption }));

  const field = (label) => page.locator('.connection-modal .field', { hasText: label }).locator('input, textarea').first();
  await field('连接名称').fill('Windows RDP 测试');
  await field('主机地址').fill('127.0.0.1');
  await page.locator('.connection-modal .field', { hasText: '端口' }).locator('input').first().fill('1');
  await field('Windows 用户名').fill('tester');
  await page.locator('.connection-modal .field', { hasText: 'Windows 密码' }).locator('input').fill('secret-pass');
  await page.screenshot({ path: path.join(art, 'rdp-modal.png') });
  await page.locator('.connection-modal .modal-foot .btn-primary').click();
  await page.waitForSelector('.conn-card', { timeout: 4000 });
  await page.waitForTimeout(400);

  const saved = JSON.parse(fs.readFileSync(path.join(userData, 'connections.json'), 'utf8'))[0];
  check('RDP connection saved with protocol and encrypted password', saved.protocol === 'rdp' && saved.username === 'tester' && Boolean(saved.passwordEnc) && !saved.passwordEnc.includes('secret-pass'), JSON.stringify({ protocol: saved.protocol, port: saved.port, hasPassword: !!saved.passwordEnc }));
  const badges = await page.locator('.conn-card .conn-mini-badge').allInnerTexts();
  check('RDP connection card shows RDP badge', badges.some((b) => b.includes('RDP')), JSON.stringify(badges));

  await page.locator('.conn-card .conn-connect-btn').click();
  await page.waitForSelector('.stage-overlay-error', { timeout: 15000 });
  await page.waitForTimeout(400);
  const errText = (await page.locator('.stage-overlay-error').innerText()).replace(/\n+/g, ' | ');
  check('RDP connection failure shows friendly error overlay', errText.includes('无法连接 RDP 服务'), errText.slice(0, 140));
  const headerBadge = await page.locator('.session-workspace.active .session-title-row .badge').allInnerTexts();
  const scaleButtons = await page.locator('.session-workspace.active .session-scale button').allInnerTexts();
  check('RDP session header shows RDP badge and adaptive scaling control', headerBadge.some((b) => b.includes('RDP')) && scaleButtons.some((t) => t.includes('自适应')), JSON.stringify({ headerBadge, scaleButtons }));
  await page.screenshot({ path: path.join(art, 'rdp-error.png') });

  check('no unexpected console/page errors', errors.length === 0, errors.slice(0, 2).join(' | '));

  await app.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) { console.log('FAILED:', failed.map((f) => f.name).join(', ')); process.exit(1); }
})().catch((err) => { console.error('RDP E2E FAILED:', err); process.exit(1); });
