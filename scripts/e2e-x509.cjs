const { _electron: electron } = require('playwright-core');
const path = require('path');
const fs = require('fs');
const { makeCert, MockX509Server } = require('./mock-x509-server.cjs');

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
  const certDir = '/tmp/lumina-x509-test';
  fs.rmSync(certDir, { recursive: true, force: true });
  const serverCert = makeCert(certDir, 'server');
  const otherCert = makeCert(certDir, 'other');
  const server = new MockX509Server({ key: serverCert.key, cert: serverCert.cert, username: 'testuser', password: 'testpass', requireSni: 'localhost' });
  const info = await server.start();
  console.log(`mock X509Plain server on 127.0.0.1:${info.port} (require SNI=localhost)`);

  const userData = '/tmp/lumina-e2e-x509';
  fs.rmSync(userData, { recursive: true, force: true });
  const app = await electron.launch({
    args: ['.', '--no-sandbox'],
    cwd: root,
    env: { ...process.env, LUMINA_E2E: '1', LUMINA_E2E_SHOW: '1', LUMINA_USER_DATA: userData },
    timeout: 30000,
  });
  const mainProc = app.process();
  if (mainProc && mainProc.stderr) mainProc.stderr.on('data', (d) => { const t = d.toString(); if (t.includes('vencrypt') || t.includes('TLS')) console.log('[main-stderr]', t.trim()); });
  const page = await app.firstWindow({ timeout: 20000 });
  const errors = [];
  page.on('console', (msg) => { if (msg.type() === 'error') { errors.push(msg.text()); } });
  page.on('pageerror', (err) => { errors.push(err.message); });
  await page.waitForTimeout(1000);

  const field = (label) => page.locator('.connection-modal .field', { hasText: label }).locator('input, textarea').first();
  await page.locator('.sidebar .new-conn-btn').click();
  await page.waitForSelector('.connection-modal', { timeout: 3000 });
  await page.waitForTimeout(350);
  await field('连接名称').fill('x509-mock');
  await field('分组').fill('X509 测试');
  await field('主机地址').fill('localhost');
  await field('端口').fill(String(info.port));
  await field('用户名').fill('testuser');
  await page.locator('.security-option', { hasText: 'X509Plain' }).click();
  await page.waitForTimeout(200);
  await page.locator('.x509-fields input').fill(serverCert.cert);
  await page.waitForTimeout(300);
  await page.locator('.connection-modal .modal-foot .btn-primary').click();
  await page.waitForSelector('.conn-card', { timeout: 4000 });
  await page.waitForTimeout(400);
  await page.locator('.conn-card .conn-connect-btn').click();

  try {
    await page.waitForSelector('.session-workspace.active .auth-card', { timeout: 12000 });
  } catch (err) {
    const st = await page.evaluate(() => {
      const w = document.querySelector('.session-workspace.active');
      return {
        live: w?.querySelector('.session-live')?.textContent,
        overlay: (w?.querySelector('.stage-overlay')?.innerText || '').replace(/\n+/g, ' | ').slice(0, 300),
        auth: (w?.querySelector('.auth-card')?.innerText || '').replace(/\n+/g, ' | ').slice(0, 200),
        sub: (w?.querySelector('.session-sub')?.innerText || '').replace(/\n+/g, ' '),
      };
    });
    console.log('DEBUG STATE:', JSON.stringify(st));
    console.log('DEBUG SERVER:', JSON.stringify(server.stats));
    console.log('DEBUG ERRORS:', errors.slice(0, 5));
    await page.screenshot({ path: path.join(art, 'x509-debug.png') });
    throw err;
  }
  await page.waitForTimeout(450);
  const authInfo = await page.evaluate(() => {
    const card = document.querySelector('.session-workspace.active .auth-card');
    return {
      text: card?.innerText.replace(/\n+/g, ' | ') || '',
      fields: card?.querySelectorAll('.auth-field').length || 0,
      username: card?.querySelector('.auth-field input')?.value || '',
      tlsBadge: !!card?.querySelector('.auth-tls-badge'),
    };
  });
  check('SNI reaches TLS server during X509Plain bridge', server.stats.sni === 'localhost' && server.stats.sniMismatch === 0, `sni=${server.stats.sni}`);
  check('auth prompt for X509Plain shows username + password + TLS badge', authInfo.fields === 2 && authInfo.username === 'testuser' && authInfo.tlsBadge, JSON.stringify(authInfo));
  await page.screenshot({ path: path.join(art, 'x509-auth.png') });

  await page.locator('.auth-card .auth-field input').nth(1).fill('wrongpass');
  await page.locator('.auth-card .auth-actions .btn-primary').click();
  await page.waitForSelector('.auth-card .auth-error', { timeout: 8000 });
  await page.waitForTimeout(350);
  const authErr = (await page.locator('.auth-card .auth-error').innerText()).replace(/\n/g, ' ');
  check('wrong X509Plain password shows failure and re-prompts', authErr.includes('身份验证失败'), authErr);
  check('server counted failed X509Plain auth', server.stats.authAttempts === 1 && server.stats.authFailures === 1 && server.stats.authSuccesses === 0, JSON.stringify({ a: server.stats.authAttempts, f: server.stats.authFailures, s: server.stats.authSuccesses }));
  await page.screenshot({ path: path.join(art, 'x509-auth-failed.png') });

  await page.locator('.auth-card .auth-field input').nth(1).fill('testpass');
  await page.locator('.auth-card .auth-actions .btn-primary').click();
  await page.waitForFunction(() => {
    const w = document.querySelector('.session-workspace.active');
    const c = w?.querySelector('.vnc-target canvas');
    return c && c.width === 800 && c.getBoundingClientRect().width > 100 && w.querySelector('.session-live')?.textContent.includes('已连接');
  }, null, { timeout: 12000 });
  await page.waitForTimeout(800);
  const info2 = await page.evaluate(() => {
    const w = document.querySelector('.session-workspace.active');
    const c = w.querySelector('.vnc-target canvas');
    const ctx = c.getContext('2d');
    let lit = 0, total = 0; const colors = new Set();
    const data = ctx.getImageData(0, 0, c.width, c.height).data;
    const step = Math.max(4, Math.floor(data.length / 4 / 4000) * 4);
    for (let i = 0; i < data.length; i += step) {
      total++;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      if (r + g + b > 40) lit++;
      colors.add((r >> 4) + ',' + (g >> 4) + ',' + (b >> 4));
    }
    return {
      live: w.querySelector('.session-live')?.textContent.trim(),
      sub: w.querySelector('.session-sub')?.innerText.replace(/\n/g, ' '),
      badges: [...w.querySelectorAll('.session-title-row .badge')].map((b) => b.textContent.trim()),
      panel: w.querySelector('.session-panel')?.innerText || '',
      lit, total, colors: colors.size, canvas: c.width + 'x' + c.height,
    };
  });
  console.log('session:', JSON.stringify({ live: info2.live, sub: info2.sub, badges: info2.badges, canvas: info2.canvas, lit: info2.lit, total: info2.total, colors: info2.colors }));
  check('X509Plain bridge authenticates and connects', info2.live === '已连接' && server.stats.authSuccesses === 1 && server.stats.authAttempts === 2, JSON.stringify({ s: server.stats.authSuccesses, a: server.stats.authAttempts }));
  check('desktop name + X509Plain/TLS info displayed', info2.panel.includes('Mock X509Plain 桌面') && info2.panel.includes('X509Plain（TLS）') && /TLS\s*1\.[23]/.test(info2.panel), info2.panel.match(/TLS[^\n]*/)?.[0] || '');
  check('X509Plain session badge shown', info2.badges.some((b) => b.includes('X509Plain')), JSON.stringify(info2.badges));
  check('remote framebuffer rendered through TLS bridge', info2.canvas === '800x600' && info2.lit > info2.total * 0.2 && info2.colors > 30, `lit ${info2.lit}/${info2.total}, colors ${info2.colors}`);
  await page.screenshot({ path: path.join(art, 'x509-session.png') });
  const x509Stats = await page.evaluate(() => new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 5000);
    const off = window.lumina.vnc.onStats((s) => { clearTimeout(timer); off(); resolve(s); });
  }));
  check('X509Plain live traffic stats reach the renderer', Boolean(x509Stats && (x509Stats.totalRx > 0 || x509Stats.totalTx > 0)), JSON.stringify(x509Stats && { rxRate: x509Stats.rxRate, txRate: x509Stats.txRate, totalRx: x509Stats.totalRx, totalTx: x509Stats.totalTx }));

  const saved = JSON.parse(fs.readFileSync(path.join(userData, 'connections.json'), 'utf8'))[0];
  const encPass = saved.passwordEnc || '';
  check('X509Plain password saved encrypted after success', encPass.length > 0 && !encPass.includes('testpass') && !encPass.includes('wrongpass'), encPass.slice(0, 10) + '…');

  // Probe (TLS handshake only) via IPC
  const probeOk = await page.evaluate(async ({ port, cert }) => window.lumina.diagnostics.probe({ host: 'localhost', port, securityMode: 'x509plain', caCertPath: cert }), { port: info.port, cert: serverCert.cert });
  check('X509Plain probe verifies TLS with CA', probeOk.ok === true && Boolean(probeOk.tls && probeOk.tls.protocol) && (probeOk.message || '').includes('TLS'), JSON.stringify({ ok: probeOk.ok, tls: probeOk.tls, msg: probeOk.message }));
  const probeBad = await page.evaluate(async ({ port, cert }) => window.lumina.diagnostics.probe({ host: 'localhost', port, securityMode: 'x509plain', caCertPath: cert }), { port: info.port, cert: otherCert.cert });
  check('probe rejects server certificate signed by a different CA', probeBad.ok === false && (probeBad.message || '').includes('证书'), (probeBad.message || '').slice(0, 80));
  const probeMissing = await page.evaluate(async ({ port }) => window.lumina.diagnostics.probe({ host: 'localhost', port, securityMode: 'x509plain', caCertPath: '/nonexistent/ca.pem' }), { port: info.port });
  check('probe reports missing CA cert path clearly', probeMissing.ok === false && (probeMissing.message || '').includes('CA 证书'), (probeMissing.message || '').slice(0, 80));

  // Close & reconnect with saved credentials: no auth prompt
  await page.locator('.session-workspace.active .session-actions .icon-btn.danger').click();
  await page.waitForSelector('.confirm-modal', { timeout: 3000 });
  await page.locator('.confirm-modal .btn-danger').click();
  await page.waitForTimeout(500);
  await page.locator('.conn-card .conn-connect-btn').click();
  await page.waitForFunction(() => {
    const w = document.querySelector('.session-workspace.active');
    const c = w?.querySelector('.vnc-target canvas');
    return c && c.width === 800 && w.querySelector('.session-live')?.textContent.includes('已连接');
  }, null, { timeout: 12000 });
  const promptAgain = await page.locator('.session-workspace.active .auth-card').count();
  check('saved X509Plain credentials reconnect automatically', promptAgain === 0 && server.stats.authSuccesses === 2 && server.stats.sni === 'localhost', `authSuccesses=${server.stats.authSuccesses}`);

  const unexpected = errors.filter((e) => !e.includes('Failed when connecting') && !e.includes('Tried changing state of a disconnected RFB object') && !e.includes('TLS handshake error'));
  check('no unexpected console/page errors', unexpected.length === 0, unexpected.slice(0, 2).join(' | '));

  await app.close();
  await server.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) { console.log('FAILED:', failed.map((f) => f.name).join(', ')); process.exit(1); }
})().catch((err) => { console.error('X509 E2E FAILED:', err); process.exit(1); });
