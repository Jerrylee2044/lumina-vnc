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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SSH_HOST = process.env.PROVISION_HOST || '127.0.0.1';
const SSH_PORT = process.env.PROVISION_PORT || '2222';
const SSH_USER = process.env.PROVISION_USER || 'testuser';
const SSH_PASS = process.env.PROVISION_PASS || 'TestSshPass123!';
const DESKTOP = process.env.PROVISION_DESKTOP || 'auto';
const EXPECT_DESKTOP = process.env.PROVISION_EXPECT_DESKTOP || 'XFCE';

(async () => {
  const userData = process.env.PROVISION_USER_DATA || '/tmp/lumina-e2e-provision';
  if (!process.env.PROVISION_KEEP_DATA) fs.rmSync(userData, { recursive: true, force: true });
  const app = await electron.launch({
    args: ['.', '--no-sandbox'],
    cwd: root,
    env: { ...process.env, LUMINA_E2E: '1', LUMINA_E2E_SHOW: '1', LUMINA_USER_DATA: userData },
    timeout: 30000,
  });
  const page = await app.firstWindow({ timeout: 20000 });
  const errors = [];
  page.on('console', (msg) => { if (msg.type() === 'error') { errors.push(msg.text()); } });
  page.on('pageerror', (err) => { errors.push(err.message); });
  await page.waitForTimeout(1000);

  // Wrong SSH password should fail with a clear message (IPC level)
  const wrong = await page.evaluate(async ({ host, port, username }) => {
    try {
      await window.lumina.provision.run({ jobId: 'wrong-pass-test', host, port, username, password: 'definitely-wrong' });
      return 'NO_ERROR';
    } catch (e) {
      return String(e.message || e);
    }
  }, { host: SSH_HOST, port: Number(SSH_PORT), username: SSH_USER });
  check('wrong SSH password rejected with clear message', /SSH 认证失败|用户名或密码错误/.test(wrong), wrong.replace(/^Error invoking remote method '[^']+': Error:\s*/, '').slice(0, 90));

  await page.locator('.provision-btn').click();
  await page.waitForSelector('.provision-modal', { timeout: 3000 });
  await page.waitForTimeout(350);
  const field = (label) => page.locator('.provision-modal .field', { hasText: label }).locator('input, textarea').first();
  await field('SSH 主机地址').fill(SSH_HOST);
  await field('SSH 端口').fill(String(SSH_PORT));
  await field('SSH 用户名').fill(SSH_USER);
  await page.locator('.provision-modal .field', { hasText: 'SSH 密码' }).locator('input[type="password"]').fill(SSH_PASS);
  await field('连接名称').fill('容器自动部署桌面');
  await field('分组').fill('自动部署');
  const desktopSelect = page.locator('.provision-modal .field', { hasText: '桌面环境' }).locator('select');
  await desktopSelect.selectOption(DESKTOP);
  await page.locator('.provision-modal .field', { hasText: '桌面分辨率' }).locator('select').selectOption('1280x720');
  await field('VNC 显示号').fill('2');
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(art, 'provision-form-filled.png') });

  await page.locator('.provision-modal .modal-foot .btn-primary').click();
  await page.waitForSelector('.provision-progress-head', { timeout: 8000 });
  await sleep(2500);
  await page.screenshot({ path: path.join(art, 'provision-running.png') });

  const outcome = await Promise.race([
    page.waitForSelector('.provision-success-hero', { timeout: 600000 }).then(() => 'success'),
    page.waitForSelector('.provision-error-card', { timeout: 600000 }).then(() => 'error'),
  ]).catch(() => 'timeout');

  if (outcome !== 'success') {
    const errorText = await page.locator('.provision-error-card').innerText().catch(() => '');
    const logs = await page.locator('.provision-log-line').allInnerTexts().catch(() => []);
    console.log('PROVISION FAILED, error:', errorText.replace(/\n/g, ' | '));
    console.log('LAST LOGS:\n' + logs.slice(-25).join('\n'));
    await page.screenshot({ path: path.join(art, 'provision-failed.png') });
    throw new Error(`provision did not succeed: ${outcome} ${errorText}`);
  }
  await page.waitForTimeout(500);
  const summary = await page.evaluate(() => ({
    hero: document.querySelector('.provision-success-hero')?.innerText.replace(/\n+/g, ' | '),
    summary: document.querySelector('.provision-summary-grid')?.innerText.replace(/\n+/g, ' | '),
    passwordMasked: document.querySelector('.provision-password-row code')?.textContent,
  }));
  console.log('success summary:', JSON.stringify(summary));
  check('provisioning completes and shows success summary', summary.hero.includes('远程桌面已就绪') && summary.hero.includes(EXPECT_DESKTOP), summary.hero);
  check('SSH tunnel verified and resolution shown', summary.summary.includes('已验证可用') && summary.hero.includes('1280 × 720'), summary.summary.slice(0, 140));

  // Reveal generated VNC password
  await page.locator('.provision-password-row .icon-btn').click();
  await page.waitForTimeout(200);
  const vncPassword = await page.locator('.provision-password-row code').innerText();
  check('generated 8-char VNC password shown', /^[A-Za-z0-9]{8}$/.test(vncPassword), `${vncPassword.length} chars`);
  await page.screenshot({ path: path.join(art, 'provision-success.png') });

  // Verify local persistence
  const conns = JSON.parse(fs.readFileSync(path.join(userData, 'connections.json'), 'utf8'));
  const conn = conns.find((c) => c.name === '容器自动部署桌面');
  const raw = JSON.stringify(conns);
  check('connection saved with SSH password tunnel + VNC credentials', Boolean(conn) && conn.ssh.enabled && conn.ssh.authMode === 'password' && Boolean(conn.ssh.passwordEnc) && Boolean(conn.passwordEnc) && conn.host === '127.0.0.1' && conn.port === 5902, JSON.stringify({ host: conn?.host, port: conn?.port, sshMode: conn?.ssh?.authMode, sshEnc: Boolean(conn?.ssh?.passwordEnc), vncEnc: Boolean(conn?.passwordEnc) }));
  check('no plaintext passwords persisted', !raw.includes(SSH_PASS) && !raw.includes(`"${vncPassword}"`), 'encrypted at rest');
  check('local settings metadata saved', conn?.group === '自动部署' && conn?.ssh?.host === SSH_HOST && conn?.ssh?.user === SSH_USER, `${conn?.group} · ${conn?.ssh?.user}@${conn?.ssh?.host}`);

  // Connect immediately using the saved connection
  await page.locator('.provision-modal .modal-foot .btn-primary', { hasText: '立即连接' }).click();
  await page.waitForFunction(() => {
    const w = document.querySelector('.session-workspace.active');
    const c = w?.querySelector('.vnc-target canvas');
    return c && c.width === 1280 && c.height === 720 && c.getBoundingClientRect().width > 100 && w.querySelector('.session-live')?.textContent.includes('已连接');
  }, null, { timeout: 25000 });
  await page.waitForTimeout(1500);
  const sessionInfo = await page.evaluate(() => {
    const w = document.querySelector('.session-workspace.active');
    const c = w.querySelector('.vnc-target canvas');
    const ctx = c.getContext('2d');
    const data = ctx.getImageData(0, 0, c.width, c.height).data;
    let lit = 0, total = 0; const colors = new Set();
    const step = Math.max(4, Math.floor(data.length / 4 / 5000) * 4);
    for (let i = 0; i < data.length; i += step) {
      total++;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      if (r + g + b > 30) lit++;
      colors.add((r >> 4) + ',' + (g >> 4) + ',' + (b >> 4));
    }
    return {
      live: w.querySelector('.session-live')?.textContent.trim(),
      sub: w.querySelector('.session-sub')?.innerText.replace(/\n/g, ' '),
      badges: [...w.querySelectorAll('.session-title-row .badge')].map((b) => b.textContent.trim()),
      panel: w.querySelector('.session-panel')?.innerText || '',
      canvas: c.width + 'x' + c.height,
      lit, total, colors: colors.size,
    };
  });
  console.log('session:', JSON.stringify({ live: sessionInfo.live, sub: sessionInfo.sub, badges: sessionInfo.badges, canvas: sessionInfo.canvas, lit: sessionInfo.lit, total: sessionInfo.total, colors: sessionInfo.colors }));
  check('immediately connects through saved SSH password tunnel', sessionInfo.live === '已连接' && sessionInfo.canvas === '1280x720', sessionInfo.sub);
  check('connection details show SSH tunnel and auto-deployed desktop', sessionInfo.panel.includes('SSH 隧道') && sessionInfo.panel.includes(`@${SSH_HOST}`) && sessionInfo.badges.some((b) => b.includes('SSH')), sessionInfo.panel.match(/SSH 隧道\s*\n?[^\n]*/)?.[0] || '');
  check('remote desktop framebuffer rendered', sessionInfo.lit > sessionInfo.total * 0.02 && sessionInfo.colors > 8, `lit ${sessionInfo.lit}/${sessionInfo.total}, colors ${sessionInfo.colors}`);
  await page.screenshot({ path: path.join(art, 'provision-session.png') });

  const unexpected = errors.filter((e) => !e.includes('Failed when connecting'));
  check('no unexpected console/page errors', unexpected.length === 0, unexpected.slice(0, 2).join(' | '));

  await app.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) { console.log('FAILED:', failed.map((f) => f.name).join(', ')); process.exit(1); }
})().catch((err) => { console.error('PROVISION E2E FAILED:', err); process.exit(1); });
