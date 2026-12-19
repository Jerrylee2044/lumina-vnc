const { _electron: electron } = require('playwright-core');
const path = require('path');
const fs = require('fs');

const root = path.resolve(__dirname, '..');
const art = path.join(root, 'test-artifacts');
fs.mkdirSync(art, { recursive: true });
const results = [];
const check = (name, cond, extra = '') => { results.push({ name, ok: !!cond, extra }); console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`); };

(async () => {
  const host = process.env.VNC_TEST_HOST;
  const port = process.env.VNC_TEST_PORT || '5905';
  const user = process.env.VNC_TEST_USER;
  const pass = process.env.VNC_TEST_PASS;
  const ca = process.env.VNC_TEST_CA;
  if (!host || !user || !pass || !ca) {
    console.error('Missing VNC_TEST_HOST / VNC_TEST_USER / VNC_TEST_PASS / VNC_TEST_CA env vars');
    process.exit(2);
  }

  const userData = '/tmp/lumina-e2e-real';
  fs.rmSync(userData, { recursive: true, force: true });
  const app = await electron.launch({
    args: ['.', '--no-sandbox'],
    cwd: root,
    env: { ...process.env, LUMINA_E2E: '1', LUMINA_E2E_SHOW: '1', LUMINA_USER_DATA: userData },
    timeout: 30000,
  });
  const mainProc = app.process();
  if (mainProc && mainProc.stderr) mainProc.stderr.on('data', (d) => { const t = d.toString(); if (t.includes('vencrypt') || t.includes('TLS handshake error')) console.log('[main-stderr]', t.trim()); });
  const page = await app.firstWindow({ timeout: 20000 });
  const errors = [];
  page.on('console', (msg) => { if (msg.type() === 'error') { errors.push(msg.text()); console.log('[console.error]', msg.text().slice(0, 240)); } });
  page.on('pageerror', (err) => { errors.push(err.message); console.log('[pageerror]', err.message); });
  await page.waitForTimeout(1000);

  await page.locator('.sidebar .new-conn-btn').click();
  await page.waitForSelector('.connection-modal', { timeout: 3000 });
  await page.waitForTimeout(400);
  const field = (label) => page.locator('.connection-modal .field', { hasText: label }).locator('input, textarea').first();
  await field('连接名称').fill('X509Plain 实际服务器');
  await field('主机地址').fill(host);
  await field('端口').fill(String(port));
  await field('用户名').fill(user);
  await page.locator('.connection-modal .field', { hasText: '密码' }).locator('input').fill(pass);
  await page.locator('.security-option', { hasText: 'X509Plain' }).click();
  await page.waitForTimeout(200);
  await page.locator('.x509-fields input').fill(ca);
  await page.waitForTimeout(250);
  await page.locator('.connection-modal .modal-foot .btn-primary').click();
  await page.waitForSelector('.conn-card', { timeout: 4000 });
  await page.waitForTimeout(400);
  await page.locator('.conn-card .conn-connect-btn').click();

  let connected = false;
  const deadline = Date.now() + 28000;
  let lastState = '';
  while (Date.now() < deadline) {
    await page.waitForTimeout(500);
    const state = await page.evaluate(() => {
      const w = document.querySelector('.session-workspace.active');
      if (!w) return { ws: false };
      const c = w.querySelector('.vnc-target canvas');
      return {
        ws: true,
        live: w.querySelector('.session-live')?.textContent.trim() || '',
        overlay: (w.querySelector('.stage-overlay')?.innerText || '').replace(/\n+/g, ' | ').slice(0, 260),
        auth: (w.querySelector('.auth-card')?.innerText || '').replace(/\n+/g, ' | ').slice(0, 200),
        canvasW: c ? c.width : 0,
        canvasCss: c ? Math.round(c.getBoundingClientRect().width) : 0,
        sub: (w.querySelector('.session-sub')?.innerText || '').replace(/\n+/g, ' '),
      };
    });
    lastState = JSON.stringify(state);
    if (state.live === '已连接') { connected = true; break; }
    if (state.overlay && (state.overlay.includes('无法连接') || state.overlay.includes('安全') || state.overlay.includes('拒绝') || state.overlay.includes('身份验证'))) {
      // keep waiting only if it is auth prompt state, otherwise stop early on hard errors
      if (!state.overlay.includes('正在')) break;
    }
    if (state.auth) break;
  }
  console.log('session state:', lastState);
  check('X509Plain connection established', connected);

  if (connected) {
    await page.waitForTimeout(1000);
    const info = await page.evaluate(() => {
      const w = document.querySelector('.session-workspace.active');
      const c = w.querySelector('.vnc-target canvas');
      const ctx = c.getContext('2d');
      let lit = 0, total = 0; const colors = new Set();
      try {
        const data = ctx.getImageData(0, 0, c.width, c.height).data;
        const step = Math.max(4, Math.floor(data.length / 4 / 6000) * 4);
        for (let i = 0; i < data.length; i += step) {
          total++;
          const r = data[i], g = data[i + 1], b = data[i + 2];
          if (r + g + b > 30) lit++;
          colors.add((r >> 4) + ',' + (g >> 4) + ',' + (b >> 4));
        }
      } catch (e) { return { error: String(e) }; }
      return {
        live: w.querySelector('.session-live')?.textContent.trim(),
        sub: w.querySelector('.session-sub')?.innerText.replace(/\n/g, ' '),
        badges: [...w.querySelectorAll('.session-title-row .badge')].map((b) => b.textContent.trim()),
        panel: w.querySelector('.session-panel')?.innerText || '',
        chips: [...w.querySelectorAll('.stage-chip')].map((e) => e.textContent.trim()),
        canvas: c.width + 'x' + c.height,
        lit, total, colorCount: colors.size,
      };
    });
    console.log('connected info:', JSON.stringify({ live: info.live, sub: info.sub, badges: info.badges, canvas: info.canvas, lit: info.lit, total: info.total, colorCount: info.colorCount }));
    check('remote desktop name received', Boolean(info.panel && !info.panel.includes('远程桌面\n—')));
    check('TLS info displayed in session panel', info.panel.includes('TLS') && info.panel.includes('X509Plain'), info.panel.match(/TLS[^\n]*/)?.[0] || '');
    check('framebuffer rendered with real pixels', info.lit > info.total * 0.05 && info.colorCount > 20, `lit ${info.lit}/${info.total}, colors ${info.colorCount}`);
    await page.screenshot({ path: path.join(art, 'real-session.png') });

    // Save full-resolution screenshot through the app's own screenshot pipeline
    await app.evaluate(({ dialog }) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: '/tmp/lumina-real-shot.png' }); });
    try { fs.unlinkSync('/tmp/lumina-real-shot.png'); } catch {}
    await page.locator('.session-workspace.active .session-actions .icon-btn').filter({ has: page.locator('svg.lucide-camera') }).click();
    for (let i = 0; i < 40 && !fs.existsSync('/tmp/lumina-real-shot.png'); i++) await page.waitForTimeout(100);
    const shotExists = fs.existsSync('/tmp/lumina-real-shot.png') && fs.statSync('/tmp/lumina-real-shot.png').size > 10000;
    check('full-resolution screenshot saved from real session', shotExists, shotExists ? fs.statSync('/tmp/lumina-real-shot.png').size + ' bytes' : 'missing');
    if (shotExists) {
      fs.copyFileSync('/tmp/lumina-real-shot.png', path.join(art, 'real-remote-screenshot.png'));
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(art, 'real-session-toast.png') });
    }
  } else {
    await page.screenshot({ path: path.join(art, 'real-failed.png') });
  }

  const plainLeak = JSON.stringify(JSON.parse(fs.readFileSync(path.join(userData, 'connections.json'), 'utf8'))).includes(pass);
  check('password not stored in plaintext', !plainLeak);

  await app.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) process.exit(1);
})().catch((err) => { console.error('REAL E2E FAILED:', err); process.exit(1); });
