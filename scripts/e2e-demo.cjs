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
  const userData = '/tmp/lumina-e2e-flow';
  fs.rmSync(userData, { recursive: true, force: true });
  for (const f of ['shot.png', 'rec.webm']) { try { fs.unlinkSync('/tmp/lumina-' + f); } catch {} }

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

  // Open demo
  await page.locator('.hero-links button', { hasText: '体验演示桌面' }).click();
  await page.waitForSelector('.session-workspace.active .vnc-target canvas', { timeout: 8000 });
  await page.waitForFunction(() => {
    const c = document.querySelector('.session-workspace.active .vnc-target canvas');
    return c && c.width > 100 && c.getBoundingClientRect().width > 100;
  }, null, { timeout: 12000 });
  await page.waitForTimeout(900);
  check('demo connects and renders', (await page.locator('.session-live').first().innerText()).includes('已连接'));

  // Collapsible side panel sections (only top-level sections collapse)
  const collapseBtnCount = await page.locator('.session-workspace.active .session-panel .sp-collapse-btn').count();
  check('all top-level side panel sections have collapse buttons', collapseBtnCount === 5, `${collapseBtnCount} buttons`);
  const defaultLayout = await page.evaluate(() => {
    const sections = [...document.querySelectorAll('.session-workspace.active .sp-section')];
    return Object.fromEntries(sections.map((el) => [el.querySelector('.sp-section-toggle')?.textContent.trim(), el.classList.contains('collapsed')]));
  });
  check('default panel opens 连接信息 and 远程资源, collapses the rest', defaultLayout['连接信息'] === false && defaultLayout['远程资源'] === false && defaultLayout['发送特殊按键'] === true && defaultLayout['剪贴板'] === true && defaultLayout['操作提示'] === true, JSON.stringify(defaultLayout));
  const infoSection = page.locator('.session-workspace.active .sp-section', { hasText: '连接信息' }).first();
  await infoSection.locator('.sp-collapse-btn').click();
  await page.waitForTimeout(200);
  const infoCollapsed = await infoSection.evaluate((el) => ({ cls: el.classList.contains('collapsed'), kv: el.querySelectorAll('.sp-kv').length, expanded: el.querySelector('.sp-section-toggle')?.getAttribute('aria-expanded') }));
  check('side panel section collapses via button', infoCollapsed.cls && infoCollapsed.kv === 0 && infoCollapsed.expanded === 'false', JSON.stringify(infoCollapsed));
  const resourcesSection = page.locator('.session-workspace.active .sp-section', { hasText: '远程资源' }).first();
  await resourcesSection.locator('.sp-collapse-btn').click();
  await page.waitForTimeout(200);
  const resourcesCollapsed = await resourcesSection.evaluate((el) => ({ cls: el.classList.contains('collapsed'), tree: el.querySelectorAll('.sp-tree').length, sub: el.querySelectorAll('.sp-subsection').length }));
  check('remote resources top-level section collapses all children', resourcesCollapsed.cls && resourcesCollapsed.tree === 0 && resourcesCollapsed.sub === 0, JSON.stringify(resourcesCollapsed));
  await resourcesSection.locator('.sp-collapse-btn').click();
  await page.waitForTimeout(200);
  const nested = await resourcesSection.evaluate((el) => ({
    count: el.querySelectorAll('.sp-subsection').length,
    titles: [...el.querySelectorAll('.sp-sub-title')].map((n) => n.textContent.trim()),
    buttons: el.querySelectorAll('.sp-subsection button').length,
    traffic: el.querySelectorAll('.sp-traffic').length,
  }));
  check('live traffic is nested under remote resources without its own collapse button', nested.count === 1 && nested.titles.includes('实时流量') && nested.buttons === 0 && nested.traffic === 1, JSON.stringify(nested));
  await infoSection.locator('.sp-collapse-btn').click();
  await page.waitForTimeout(200);
  const panelRestored = await page.evaluate(() => {
    const sections = [...document.querySelectorAll('.session-workspace.active .sp-section')];
    const stored = JSON.parse(localStorage.getItem('lumina.panel.collapsedSections.v2') || '{}');
    return { collapsed: sections.filter((el) => el.classList.contains('collapsed')).length, traffic: document.querySelectorAll('.session-workspace.active .sp-traffic').length, stored };
  });
  check('side panel sections expand again and remember state', panelRestored.collapsed === 3 && panelRestored.traffic === 1 && panelRestored.stored?.info === false && panelRestored.stored?.resources === false && panelRestored.stored?.keys === true && panelRestored.stored?.clipboard === true && panelRestored.stored?.tips === true, JSON.stringify(panelRestored));

  // Scale 1:1
  await page.locator('.session-workspace.active .session-scale button').nth(1).click();
  await page.waitForTimeout(450);
  const oneToOne = await page.evaluate(() => {
    const c = document.querySelector('.session-workspace.active .vnc-target canvas');
    const screen = c.parentElement;
    return { cssW: Math.round(c.getBoundingClientRect().width), scrollW: screen.scrollWidth, clientW: screen.clientWidth, zoom: document.querySelector('.zoom-value')?.textContent };
  });
  check('1:1 scale shows native 1440px canvas with scroll', oneToOne.cssW === 1440 && oneToOne.scrollW > oneToOne.clientW, JSON.stringify(oneToOne));

  // Zoom out to custom
  await page.locator('.zoom-btn').first().click();
  await page.waitForTimeout(300);
  const customZoom = await page.evaluate(() => ({ zoom: document.querySelector('.zoom-value')?.textContent }));
  check('custom zoom adjusts from 1:1', customZoom.zoom === '90%', JSON.stringify(customZoom));

  // Fit again
  await page.locator('.session-workspace.active .session-scale button').nth(0).click();
  await page.waitForTimeout(400);
  const fitZoom = await page.evaluate(() => {
    const c = document.querySelector('.session-workspace.active .vnc-target canvas');
    const stage = document.querySelector('.session-workspace.active .session-stage-wrap');
    return { cssW: Math.round(c.getBoundingClientRect().width), stageW: Math.round(stage.getBoundingClientRect().width) };
  });
  check('fit mode scales canvas to stage width', fitZoom.cssW <= fitZoom.stageW && fitZoom.cssW > fitZoom.stageW - 4, JSON.stringify(fitZoom));

  // Remote adaptive unsupported fallback
  await page.locator('.session-workspace.active .session-scale button').nth(2).click();
  await page.waitForTimeout(500);
  const remoteFallback = await page.evaluate(() => ({
    activeIdx: [...document.querySelectorAll('.session-workspace.active .session-scale button')].findIndex((b) => b.classList.contains('active')),
    toast: [...document.querySelectorAll('.toast-message')].map((t) => t.textContent).join(' | '),
  }));
  check('remote resize unsupported falls back to fit with toast', remoteFallback.activeIdx === 0 && remoteFallback.toast.includes('自适应分辨率'), JSON.stringify(remoteFallback));

  // Quality popover
  await page.locator('.quality-wrap .header-pill-btn').click();
  await page.waitForSelector('.quality-popover', { timeout: 3000 });
  await page.locator('.quality-preset', { hasText: '流畅' }).click();
  await page.waitForTimeout(250);
  const q = await page.evaluate(() => ({
    label: document.querySelector('.quality-wrap .header-pill-btn span')?.textContent,
    head: document.querySelector('.quality-popover-head span')?.textContent,
  }));
  check('quality preset updates label and sliders', q.label === '流畅' && q.head.includes('画质 2') && q.head.includes('压缩 8'), JSON.stringify(q));
  await page.screenshot({ path: path.join(art, 'demo-quality.png') });
  await page.keyboard.press('Escape');
  await page.mouse.click(500, 400);
  await page.waitForTimeout(200);

  // View only toggle
  await page.locator('.session-workspace.active .session-actions .icon-btn').filter({ has: page.locator('svg.lucide-mouse-pointer-2') }).click();
  await page.waitForTimeout(250);
  const vo = await page.evaluate(() => ({
    badge: [...document.querySelectorAll('.session-workspace.active .session-title-row .badge')].map((b) => b.textContent.trim()),
    lockActive: !!document.querySelector('.session-workspace.active .session-actions .icon-btn.active svg.lucide-lock'),
  }));
  check('view-only mode shows badge and active lock button', vo.badge.some((b) => b.includes('仅查看')) && vo.lockActive, JSON.stringify(vo));
  // toggle back
  await page.locator('.session-workspace.active .session-actions .icon-btn.active').filter({ has: page.locator('svg.lucide-lock') }).click();
  await page.waitForTimeout(200);

  // Clipboard send
  await app.evaluate(({ clipboard }) => clipboard.writeText('Lumina clipboard e2e test 你好'));
  await page.locator('.session-workspace.active .session-actions .icon-btn').filter({ has: page.locator('svg.lucide-clipboard-paste') }).click();
  await page.waitForTimeout(500);
  const clipboardSection = page.locator('.session-workspace.active .sp-section', { hasText: '剪贴板' }).first();
  if (await clipboardSection.evaluate((el) => el.classList.contains('collapsed'))) {
    await clipboardSection.locator('.sp-collapse-btn').click();
    await page.waitForTimeout(200);
  }
  const clip = await page.evaluate(() => ({
    items: [...document.querySelectorAll('.clip-text')].map((e) => e.textContent),
    toast: [...document.querySelectorAll('.toast-message')].map((t) => t.textContent).join(' | '),
  }));
  check('send clipboard appears in history and toast', clip.items.some((t) => t.includes('Lumina clipboard')) && clip.toast.includes('发送到远程'), JSON.stringify(clip));

  // Screenshot with stubbed save dialog
  await app.evaluate(({ dialog }) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: '/tmp/lumina-shot.png' }); });
  await page.locator('.session-workspace.active .session-actions .icon-btn').filter({ has: page.locator('svg.lucide-camera') }).click();
  await page.waitForFunction(() => [...document.querySelectorAll('.toast-message')].some((t) => t.textContent.includes('截图已保存')), null, { timeout: 5000 }).catch(() => {});
  const shotOk = fs.existsSync('/tmp/lumina-shot.png') && fs.statSync('/tmp/lumina-shot.png').size > 10000;
  check('screenshot saved as PNG file', shotOk, shotOk ? `${fs.statSync('/tmp/lumina-shot.png').size} bytes` : 'missing');
  if (shotOk) fs.copyFileSync('/tmp/lumina-shot.png', path.join(art, 'demo-screenshot.png'));

  // Recording
  await app.evaluate(({ dialog }) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: '/tmp/lumina-rec.webm' }); });
  await page.locator('.session-workspace.active .session-actions .icon-btn').filter({ has: page.locator('svg.lucide-video') }).click();
  await page.waitForSelector('.stage-rec', { timeout: 4000 }).catch(() => {});
  await page.waitForTimeout(1600);
  const recActive = await page.locator('.stage-rec').count();
  await page.locator('.session-workspace.active .session-actions .icon-btn.recording').click();
  await page.waitForFunction(() => [...document.querySelectorAll('.toast-message')].some((t) => t.textContent.includes('录像已保存')), null, { timeout: 6000 }).catch(() => {});
  const recOk = fs.existsSync('/tmp/lumina-rec.webm') && fs.statSync('/tmp/lumina-rec.webm').size > 1000;
  check('recording indicator + WebM saved', recActive > 0 && recOk, recOk ? `${fs.statSync('/tmp/lumina-rec.webm').size} bytes` : 'missing');

  // Close tab -> confirm -> history
  await page.locator('.session-workspace.active .session-actions .icon-btn.danger').click();
  await page.waitForSelector('.confirm-modal', { timeout: 3000 });
  await page.screenshot({ path: path.join(art, 'demo-confirm-close.png') });
  await page.locator('.confirm-modal .btn-danger').click();
  await page.waitForTimeout(700);
  check('closing connected tab returns to home', (await page.locator('.home-view').count()) === 1 && (await page.locator('.tab').count()) === 0);
  const recent = await page.locator('.history-row').count();
  check('history recorded after closing', recent >= 1, `${recent} rows`);

  // Unreachable quick connect with autoReconnect disabled via UI settings first
  await page.locator('.sidebar-footer-btn', { hasText: '设置' }).click();
  await page.waitForSelector('.settings-modal', { timeout: 3000 });
  await page.screenshot({ path: path.join(art, 'settings-modal.png') });
  await page.locator('.settings-nav-item', { hasText: '默认会话' }).click();
  await page.waitForTimeout(250);
  const autoSwitch = page.locator('.settings-content .switch-row', { hasText: '断线自动重连' }).locator('.switch');
  // ensure off
  const isOn = await autoSwitch.evaluate((el) => el.classList.contains('on'));
  if (isOn) await autoSwitch.click();
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(art, 'settings-session.png') });
  await page.locator('.settings-nav-item', { hasText: '外观与主题' }).click();
  await page.waitForTimeout(200);
  await page.locator('.theme-card', { hasText: '晨光白昼' }).click();
  await page.waitForTimeout(400);
  const lightTheme = await page.evaluate(() => document.documentElement.dataset.theme);
  check('light theme applies instantly', lightTheme === 'light');
  await page.screenshot({ path: path.join(art, 'settings-light.png') });
  await page.locator('.settings-modal .modal-foot .btn-primary').click();
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(art, 'home-light.png') });

  // New connection modal + test probe against closed port + validation
  await page.locator('.sidebar .new-conn-btn').click();
  await page.waitForSelector('.connection-modal', { timeout: 3000 });
  await page.screenshot({ path: path.join(art, 'connection-modal.png') });
  await page.locator('.connection-modal .modal-foot .btn').first().click(); // test empty
  await page.waitForSelector('.probe-result.probe-error', { timeout: 3000 }).catch(() => {});
  const validation = await page.locator('.probe-result.probe-error').innerText().catch(() => '');
  check('connection test validates empty host', validation.includes('主机'), validation.replace(/\n/g, ' '));
  await page.locator('.connection-modal .modal-head .icon-btn').nth(1).click();
  await page.waitForTimeout(300);

  // Command palette
  await page.keyboard.press('Control+K');
  await page.waitForSelector('.palette', { timeout: 3000 });
  await page.locator('.palette-search input').fill('演示');
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(art, 'command-palette.png') });
  check('command palette filters commands', (await page.locator('.palette-item').count()) >= 1);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);

  // Shortcuts modal
  await page.keyboard.press('Control+/');
  await page.waitForSelector('.shortcuts-modal', { timeout: 3000 });
  await page.screenshot({ path: path.join(art, 'shortcuts-modal.png') });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);

  // Back to dark theme for error overlay screenshot
  await app.evaluate(({ nativeTheme }) => {});
  await page.evaluate(() => window.lumina.settings.save({ theme: 'dark', autoReconnect: false }));
  await page.reload();
  await page.waitForTimeout(1000);

  // Unreachable quick connect
  await page.locator('.quick-input-wrap input').fill('127.0.0.1:5999');
  await page.locator('.quick-submit').click();
  await page.waitForSelector('.stage-overlay-error', { timeout: 8000 });
  await page.waitForTimeout(500);
  const errText = await page.locator('.stage-overlay-error').innerText();
  check('unreachable host shows error overlay', errText.includes('无法连接') || errText.includes('拒绝'), errText.slice(0, 80).replace(/\n/g, ' '));
  await page.screenshot({ path: path.join(art, 'error-overlay.png') });

  // Dismiss sidebar demo card, then reopen from settings
  await page.locator('.sidebar-demo-dismiss').click();
  await page.waitForTimeout(300);
  const hiddenByDismiss = await page.locator('.sidebar-demo-card').count();
  const savedSettings = await page.evaluate(() => window.lumina.settings.get());
  check('sidebar demo card dismisses and persists', hiddenByDismiss === 0 && savedSettings.showDemoCard === false, `cards=${hiddenByDismiss} showDemoCard=${savedSettings.showDemoCard}`);
  await page.locator('.sidebar-footer-btn', { hasText: '设置' }).click();
  await page.waitForSelector('.settings-modal', { timeout: 3000 });
  await page.locator('.settings-nav-item', { hasText: '交互体验' }).click();
  await page.locator('.settings-content .switch-row', { hasText: '在侧栏显示演示桌面入口' }).locator('.switch').click();
  await page.waitForTimeout(250);
  const restoredCard = await page.locator('.sidebar-demo-card').count();
  check('demo card can be re-enabled in settings', restoredCard === 1, `cards=${restoredCard}`);
  await page.locator('.settings-content .data-action-card', { hasText: '打开演示桌面' }).click();
  await page.waitForFunction(() => {
    const tab = document.querySelector('.tab.active');
    return tab && tab.textContent.includes('演示');
  }, null, { timeout: 5000 });
  check('demo desktop can be opened from settings', true);

  check('no console/page errors', errors.length === 0, errors.slice(0, 2).join(' | '));

  await app.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) { console.log('FAILED:', failed.map((f) => f.name).join(', ')); process.exit(1); }
})().catch((err) => { console.error('E2E FAILED:', err); process.exit(1); });
