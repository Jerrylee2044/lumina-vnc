const { _electron: electron } = require('playwright-core');
const { Server, utils } = require('ssh2');
const net = require('net');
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

const MOCK_METRICS = [
  'cpu  1000 0 1000 8000 0 0 0 0 0 0',
  'MemTotal:        8000000 kB',
  'MemAvailable:    2000000 kB',
  'Filesystem 1024-blocks Used Available Capacity Mounted on',
  '/dev/sda1 10000000 4000000 6000000 40% /',
  '0.50 0.40 0.30 1/100 1234',
].join('\n') + '\n';

(async () => {
  const vnc = new DemoVncServer({ port: 0, name: 'Mock 监控桌面' });
  const vncInfo = await vnc.start();

  const hostKey = utils.generateKeyPairSync('ed25519');
  const execCommands = [];
  const sshServer = new Server({ hostKeys: [Buffer.from(hostKey.private)] }, (client) => {
    client.on('authentication', (ctx) => {
      if (ctx.method === 'password' && ctx.username === 'monitor' && ctx.password === 'monitor-pass') ctx.accept();
      else ctx.reject();
    });
    client.on('ready', () => {
      client.on('session', (accept) => {
        const session = accept();
        session.on('exec', (acceptExec, _reject, info) => {
          execCommands.push(String(info?.command || ''));
          const stream = acceptExec();
          stream.write(MOCK_METRICS);
          stream.exit(0);
          stream.end();
        });
      });
    });
  });
  await new Promise((resolve) => sshServer.listen(0, '127.0.0.1', resolve));
  const sshPort = sshServer.address().port;

  const userData = '/tmp/lumina-e2e-monitor';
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
  await page.waitForTimeout(1000);

  await page.locator('.sidebar .new-conn-btn').click();
  await page.waitForSelector('.connection-modal', { timeout: 3000 });
  const field = (label) => page.locator('.connection-modal .field', { hasText: label }).locator('input, textarea').first();
  await field('连接名称').fill('监控测试');
  await field('主机地址').fill('127.0.0.1');
  await field('端口').fill(String(vncInfo.port));
  const monitorSection = page.locator('.connection-modal .form-section', { hasText: '远程资源监控' });
  await monitorSection.locator('.switch').click();
  await monitorSection.locator('.field', { hasText: '监控 SSH 主机' }).locator('input').fill('127.0.0.1');
  await monitorSection.locator('.field', { hasText: '监控 SSH 端口' }).locator('input').fill(String(sshPort));
  await monitorSection.locator('.field', { hasText: '监控 SSH 用户名' }).locator('input').fill('monitor');
  await monitorSection.locator('.segmented button', { hasText: '账号密码' }).click();
  await monitorSection.locator('.field', { hasText: '监控 SSH 密码' }).locator('input').fill('monitor-pass');
  await page.screenshot({ path: path.join(art, 'monitor-modal.png') });
  await page.locator('.connection-modal .modal-foot .btn-primary').click();
  await page.waitForSelector('.conn-card', { timeout: 4000 });
  await page.waitForTimeout(400);

  const saved = JSON.parse(fs.readFileSync(path.join(userData, 'connections.json'), 'utf8'))[0];
  check('monitor SSH password saved encrypted, not plaintext', Boolean(saved.monitorPasswordEnc) && !saved.monitorPasswordEnc.includes('monitor-pass') && saved.monitor?.enabled === true, String(saved.monitorPasswordEnc || '').slice(0, 8) + '…');

  await page.locator('.conn-card .conn-connect-btn').click();
  await page.waitForFunction(() => {
    const w = document.querySelector('.session-workspace.active');
    const c = w?.querySelector('.vnc-target canvas');
    return c && c.width > 100 && w.querySelector('.session-live')?.textContent.includes('已连接');
  }, null, { timeout: 15000 });
  await page.waitForFunction(() => document.querySelectorAll('.session-workspace.active .sp-res-item').length === 3 && document.querySelectorAll('.session-workspace.active .sp-sub-title').length === 4, null, { timeout: 12000 });
  await page.waitForTimeout(2300);

  const resource = await page.evaluate(() => {
    const w = document.querySelector('.session-workspace.active');
    return {
      head: w.querySelector('.sp-load')?.innerText.replace(/\n/g, ' ') || '',
      title: [...w.querySelectorAll('.sp-section-head .sp-section-toggle')].map((e) => e.textContent.trim()).find((t) => t === '远程资源') || '',
      subsections: [...w.querySelectorAll('.sp-sub-title')].map((e) => e.textContent.trim()),
      items: [...w.querySelectorAll('.sp-res-item')].map((e) => e.innerText.replace(/\n/g, ' | ')),
      bars: [...w.querySelectorAll('.sp-res-bar span')].map((e) => e.style.width),
    };
  });
  console.log('resource:', JSON.stringify(resource));
  check('remote resources is a top-level section', resource.title === '远程资源', resource.title);
  check('live traffic and CPU / memory / disk are nested subsections', resource.subsections.includes('实时流量') && resource.subsections.includes('CPU') && resource.subsections.includes('内存') && resource.subsections.includes('硬盘'), JSON.stringify(resource.subsections));
  check('remote resource section shows CPU / memory / disk', resource.items.length === 3 && resource.items.some((t) => t.includes('CPU') && t.includes('20%')) && resource.items.some((t) => t.includes('内存') && t.includes('75%')) && resource.items.some((t) => t.includes('硬盘') && t.includes('40%')), resource.items.join(' ; '));
  check('resource bars reflect percentages', resource.bars.length === 3 && resource.bars.some((w) => w.startsWith('20')) && resource.bars.some((w) => w.startsWith('75')) && resource.bars.some((w) => w.startsWith('40')), resource.bars.join(', '));
  check('remote load average displayed', resource.head.includes('负载 0.50 · 0.40 · 0.30'), resource.head);
  check(
    'remote poll samples df/load only on the slow cadence',
    execCommands.length >= 2 && execCommands[0].includes('df -Pk /') && execCommands[0].includes('/proc/loadavg') && !execCommands[1].includes('df -Pk /'),
    JSON.stringify(execCommands.slice(0, 3).map((c) => (c.includes('df -Pk /') ? 'slow' : 'fast')))
  );
  const nestedButtons = await page.locator('.session-workspace.active .sp-subsection button').count();
  check('resource sub-items have no separate collapse controls', nestedButtons === 0, `${nestedButtons} buttons`);
  await page.screenshot({ path: path.join(art, 'monitor-session.png') });

  check('no unexpected console/page errors', errors.length === 0, errors.slice(0, 2).join(' | '));

  await app.close();
  vnc.close();
  sshServer.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) { console.log('FAILED:', failed.map((f) => f.name).join(', ')); process.exit(1); }
})().catch((err) => { console.error('MONITOR E2E FAILED:', err); process.exit(1); });
