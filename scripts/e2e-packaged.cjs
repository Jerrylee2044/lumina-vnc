const { _electron: electron } = require('playwright-core');
const path = require('path');
const fs = require('fs');
const os = require('os');
const root = path.resolve(__dirname, '..');
const pkg = require('../package.json');
fs.mkdirSync(path.join(root, 'test-artifacts'), { recursive: true });
const exe = path.join(os.homedir(), '.local/opt/lumina-vnc/lumina-vnc');
const results = [];
const check = (name, cond, extra = '') => { results.push({ name, ok: !!cond }); console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`); };

(async () => {
  const userData = '/tmp/lumina-e2e-packaged';
  fs.rmSync(userData, { recursive: true, force: true });
  const app = await electron.launch({
    executablePath: exe,
    args: ['--no-sandbox'],
    env: { ...process.env, LUMINA_E2E: '1', LUMINA_E2E_SHOW: '1', LUMINA_USER_DATA: userData },
    timeout: 30000,
  });
  const page = await app.firstWindow({ timeout: 20000 });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.waitForTimeout(1200);
  const info = await page.evaluate(() => window.lumina.app.info());
  check('packaged app boots and exposes IPC', Boolean(info && info.version === pkg.version), `version ${info?.version} · electron ${info?.electron}`);
  await page.screenshot({ path: path.join(root, 'test-artifacts', 'packaged-home.png') });
  await page.locator('.hero-links button', { hasText: '体验演示桌面' }).click();
  await page.waitForFunction(() => {
    const c = document.querySelector('.session-workspace.active .vnc-target canvas');
    return c && c.width > 100 && c.getBoundingClientRect().width > 100;
  }, null, { timeout: 12000 });
  await page.waitForTimeout(900);
  const demo = await page.evaluate(() => {
    const w = document.querySelector('.session-workspace.active');
    return { live: w.querySelector('.session-live')?.textContent.trim(), canvas: w.querySelector('.vnc-target canvas')?.width, sub: w.querySelector('.session-sub')?.innerText.replace(/\n/g, ' ') };
  });
  check('packaged app renders built-in demo desktop (asar assets work)', demo.live === '已连接' && demo.canvas === 1440, JSON.stringify(demo));
  await page.screenshot({ path: path.join(root, 'test-artifacts', 'packaged-demo.png') });
  check('no console/page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
  await app.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) process.exit(1);
})().catch((e) => { console.error('PACKAGED E2E FAILED:', e); process.exit(1); });
