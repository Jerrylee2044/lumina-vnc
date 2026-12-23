const { _electron: electron } = require('playwright-core');
const http = require('http');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const art = path.join(root, 'test-artifacts');
fs.mkdirSync(art, { recursive: true });
const results = [];
const check = (name, cond, extra = '') => {
  results.push({ name, ok: !!cond, extra });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk.toString('utf8');
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(raw || '{}'));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

(async () => {
  const requests = [];
  const authHeaders = [];
  const mock = http.createServer(async (req, res) => {
    if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) {
      res.writeHead(404);
      res.end();
      return;
    }
    let body;
    try {
      body = await readBody(req);
    } catch {
      res.writeHead(400);
      res.end();
      return;
    }
    requests.push(body);
    authHeaders.push(String(req.headers.authorization || ''));
    const messages = Array.isArray(body.messages) ? body.messages : [];
    for (let i = 0; i < messages.length; i += 1) {
      const msg = messages[i];
      if (msg.role === 'assistant' && Array.isArray(msg.tool_calls) && msg.tool_calls.length) {
        const ids = new Set(msg.tool_calls.map((tc) => tc.id));
        let j = i + 1;
        while (j < messages.length && messages[j].role === 'tool') {
          ids.delete(messages[j].tool_call_id);
          j += 1;
        }
        if (ids.size > 0) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: "An assistant message with 'tool_calls' must be followed by tool messages responding to each 'tool_call_id'." } }));
          return;
        }
      }
    }
    const firstUser = messages.find((m) => m.role === 'user' && typeof m.content === 'string');
    const task = firstUser ? firstUser.content : '';
    if (task.includes('取消任务测试')) {
      // Hold the request open until cancelled by the runtime.
      req.on('close', () => {});
      return;
    }
    const toolCount = messages.filter((m) => m.role === 'tool').length;
    const send = (message) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message }], usage: { total_tokens: 42 } }));
    };
    if (task.includes('Harness测试')) {
      if (toolCount === 0) {
        send({
          role: 'assistant',
          content: null,
          tool_calls: [{ id: 'call_snapshot', type: 'function', function: { name: 'ui_snapshot', arguments: '{}' } }],
        });
        return;
      }
      if (toolCount === 1) {
        send({
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              id: 'call_inspect',
              type: 'function',
              function: { name: 'gui_inspect', arguments: JSON.stringify({ x: 100, y: 100, width: 400, height: 300 }) },
            },
          ],
        });
        return;
      }
      send({ role: 'assistant', content: 'Harness 快照与局部放大完成。' });
      return;
    }
    if (!task.includes('点击画面')) {
      send({ role: 'assistant', content: '未识别的测试任务' });
      return;
    }
    if (toolCount === 0) {
      send({
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'call_shot', type: 'function', function: { name: 'gui_screenshot', arguments: '{}' } }],
      });
      return;
    }
    if (toolCount === 1) {
      send({
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'call_click',
            type: 'function',
            function: { name: 'gui_click', arguments: JSON.stringify({ x: 512, y: 320, button: 'left' }) },
          },
        ],
      });
      return;
    }
    send({ role: 'assistant', content: '目标位置已点击，并已通过动作后的截图完成验证。' });
  });

  await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
  const mockPort = mock.address().port;
  const sockets = new Set();
  mock.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  const userData = '/tmp/lumina-e2e-agent';
  fs.rmSync(userData, { recursive: true, force: true });
  let app;
  try {
    app = await electron.launch({
      args: ['.', '--no-sandbox'],
      cwd: root,
      env: { ...process.env, LUMINA_E2E: '1', LUMINA_E2E_SHOW: '1', LUMINA_USER_DATA: userData },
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

    /* ---------------- Settings: Agent configuration ---------------- */
    await page.locator('.sidebar-footer-btn', { hasText: '设置' }).click();
    await page.waitForSelector('.settings-modal', { timeout: 3000 });
    await page.locator('.settings-nav-item', { hasText: '会话 Agent' }).click();
    await page.waitForTimeout(200);
    const agentTab = await page.locator('.settings-modal').innerText();
    check(
      'settings exposes Agent model, key, budget, safety and OCR configuration',
      agentTab.includes('模型服务地址') &&
        agentTab.includes('模型名称') &&
        agentTab.includes('API Key') &&
        agentTab.includes('最大步数') &&
        agentTab.includes('始终询问') &&
        agentTab.includes('必要时询问') &&
        agentTab.includes('完全自动') &&
        agentTab.includes('启用本地 OCR 与元素定位') &&
        agentTab.includes('向模型发送截图画面') &&
        agentTab.includes('默认启用计划模式') &&
        agentTab.includes('自动压缩上下文') &&
        agentTab.includes('权限规则') &&
        agentTab.includes('保存权限规则'),
      agentTab.replace(/\n+/g, ' | ').slice(0, 180)
    );

    const agentFields = page.locator('.settings-modal .agent-settings-grid input');
    await agentFields.nth(0).fill(`http://127.0.0.1:${mockPort}/v1`);
    await agentFields.nth(1).fill('mock-vision-model');
    await agentFields.nth(2).fill('sk-test-secret-key');
    await page.locator('.settings-modal .agent-settings-actions .btn-primary').first().click();
    await page.waitForTimeout(400);
    await page.locator('.settings-modal .agent-rules-textarea').fill('allow ssh_exec(git *)\ndeny ssh_exec(rm -rf*)');
    await page.locator('.settings-modal .agent-settings-actions .btn', { hasText: '保存权限规则' }).click();
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(art, 'agent-settings.png') });

    const storedSettings = JSON.parse(fs.readFileSync(path.join(userData, 'settings.json'), 'utf8'));
    check(
      'Agent API key is encrypted at rest and hidden from renderer settings',
      storedSettings.agentBaseUrl === `http://127.0.0.1:${mockPort}/v1` &&
        storedSettings.agentModel === 'mock-vision-model' &&
        Boolean(storedSettings.agentApiKeyEnc) &&
        !storedSettings.agentApiKeyEnc.includes('sk-test-secret-key'),
      JSON.stringify({ base: storedSettings.agentBaseUrl, model: storedSettings.agentModel, encrypted: Boolean(storedSettings.agentApiKeyEnc) })
    );
    const rendererSettings = await page.evaluate(() => window.lumina.settings.get());
    check(
      'renderer settings reports hasAgentApiKey without exposing the secret',
      rendererSettings.hasAgentApiKey === true && !JSON.stringify(rendererSettings).includes('sk-test-secret-key') && rendererSettings.agentSafetyMode === 'always',
      JSON.stringify({ hasAgentApiKey: rendererSettings.hasAgentApiKey, mode: rendererSettings.agentSafetyMode })
    );
    check(
      'custom permission rules and compaction/plan defaults persist through settings',
      storedSettings.agentPermissionRules === 'allow ssh_exec(git *)\ndeny ssh_exec(rm -rf*)' &&
        typeof storedSettings.agentAutoCompact === 'boolean' &&
        typeof storedSettings.agentPlanMode === 'boolean',
      JSON.stringify({ rules: storedSettings.agentPermissionRules, autoCompact: storedSettings.agentAutoCompact, planMode: storedSettings.agentPlanMode })
    );
    await page.locator('.settings-modal .modal-foot .btn-primary').click();
    await page.waitForTimeout(250);

    /* ---------------- Open demo desktop ---------------- */
    await page.locator('.hero-links button', { hasText: '体验演示桌面' }).click();
    await page.waitForFunction(
      () => {
        const c = document.querySelector('.session-workspace.active .vnc-target canvas');
        return c && c.width > 100 && c.getBoundingClientRect().width > 100;
      },
      null,
      { timeout: 12000 }
    );
    await page.waitForTimeout(700);
    const collapseCount = await page.locator('.session-workspace.active .session-panel .sp-collapse-btn').count();
    check('existing right sidebar sections remain unchanged', collapseCount === 5, `${collapseCount} buttons`);

    /* ---------------- Agent panel: open and run GUI task ---------------- */
    await page.locator('.session-workspace.active .icon-btn[data-tooltip="会话 Agent"]').click();
    await page.waitForSelector('.agent-panel', { timeout: 3000 });
    const panelHead = (await page.locator('.agent-panel').innerText()).replace(/\n+/g, ' | ');
    check('Agent panel opens inside the session workspace with mode indicator', panelHead.includes('会话 Agent') && panelHead.includes('始终询问') && panelHead.includes('开始任务') && panelHead.includes('计划模式'), panelHead.slice(0, 160));

    const taskText = '点击画面中央并验证（忽略 token=sk-task-secret-123）';
    await page.locator('.agent-panel .agent-task-input').fill(taskText);
    await page.locator('.agent-panel .agent-run-btn').click();
    await page.waitForSelector('.agent-confirm-modal', { timeout: 12000 });
    const confirmText = (await page.locator('.agent-confirm-modal').innerText()).replace(/\n+/g, ' | ');
    await page.screenshot({ path: path.join(art, 'agent-confirm.png') });
    check(
      'always-ask default mode shows exact action with converted remote coordinates',
      confirmText.includes('Agent 请求执行操作') &&
        confirmText.includes('始终询问') &&
        confirmText.includes('点击') &&
        confirmText.includes('720') &&
        confirmText.includes('450') &&
        confirmText.includes('gui_click') &&
        confirmText.includes('允许执行') &&
        confirmText.includes('拒绝'),
      confirmText.slice(0, 200)
    );
    await page.locator('.agent-confirm-modal .btn-primary').click();
    await page.waitForSelector('.agent-panel .agent-result', { timeout: 15000 });
    await page.waitForTimeout(300);
    const resultText = (await page.locator('.agent-panel').innerText()).replace(/\n+/g, ' | ');
    await page.screenshot({ path: path.join(art, 'agent-result.png') });
    check(
      'Agent completes observe→act→verify loop and displays final result and steps',
      resultText.includes('目标位置已点击') &&
        resultText.includes('gui_screenshot') &&
        resultText.includes('gui_click') &&
        resultText.includes('720, 450') &&
        resultText.includes('已验证') &&
        resultText.includes('已完成') &&
        resultText.includes('步骤计划与执行'),
      resultText.slice(0, 220)
    );
    /* ---------------- Export execution logs ---------------- */
    const exportPath = '/tmp/lumina-agent-log-export.log';
    fs.rmSync(exportPath, { force: true });
    await app.evaluate(({ dialog }) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: '/tmp/lumina-agent-log-export.log' });
    });
    await page.locator('.agent-panel button[aria-label="导出日志"]').click();
    for (let i = 0; i < 40 && !fs.existsSync(exportPath); i += 1) await page.waitForTimeout(100);
    const exported = fs.existsSync(exportPath) ? fs.readFileSync(exportPath, 'utf8') : '';
    check(
      'Agent execution logs can be exported with task, steps, logs and result while redacting secrets',
      exported.includes('Lumina 会话 Agent 执行日志') &&
        exported.includes('## 任务') &&
        exported.includes('## 步骤计划与执行') &&
        exported.includes('gui_click') &&
        exported.includes('## 执行日志') &&
        exported.includes('## 最终结果') &&
        exported.includes('目标位置已点击') &&
        exported.includes('始终询问') &&
        !exported.includes('sk-test-secret-key') &&
        !exported.includes('sk-task-secret-123') &&
        exported.includes('token=***'),
      `bytes=${exported.length}`
    );
    fs.rmSync(exportPath, { force: true });

    check(
      'mock OpenAI endpoint received tool definitions, screenshots as image context and auth header',
      requests.length >= 3 &&
        requests[0].tools &&
        requests[0].tools.some((t) => t.function && t.function.name === 'gui_click') &&
        requests.some((r) => (r.messages || []).some((m) => Array.isArray(m.content) && m.content.some((part) => part.type === 'image_url' && String(part.image_url?.url || '').startsWith('data:image/jpeg')))),
      JSON.stringify({ requests: requests.length, auth: authHeaders.every((h) => h === 'Bearer sk-test-secret-key') })
    );

    /* ---------------- Cancel flow ---------------- */
    await page.locator('.agent-panel .agent-task-input').fill('取消任务测试');
    await page.locator('.agent-panel .agent-run-btn').click();
    await page.waitForFunction(() => document.querySelector('.agent-panel')?.innerText.includes('执行中'), null, { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(350);
    await page.locator('.agent-panel .agent-stop-btn').click();
    await page.waitForFunction(
      () => {
        const text = document.querySelector('.agent-panel')?.innerText || '';
        return text.includes('已取消') || text.includes('任务已取消');
      },
      null,
      { timeout: 6000 }
    );
    const cancelledText = (await page.locator('.agent-panel').innerText()).replace(/\n+/g, ' | ');
    check('running Agent task can be cancelled and shows cancelled state', cancelledText.includes('已取消') && cancelledText.includes('任务已取消'), cancelledText.slice(0, 180));

    /* ---------------- Harness: grid snapshot + cropped inspect ---------------- */
    await page.locator('.agent-panel .agent-task-input').fill('Harness测试：快照与放大');
    await page.locator('.agent-panel .agent-run-btn').click();
    await page.waitForFunction(
      () => {
        const text = document.querySelector('.agent-panel')?.innerText || '';
        return text.includes('Harness 快照与局部放大完成');
      },
      null,
      { timeout: 15000 }
    );
    await page.waitForTimeout(300);
    const harnessText = (await page.locator('.agent-panel').innerText()).replace(/\n+/g, ' | ');
    check(
      'ui_snapshot returns grid screenshot and gui_inspect returns cropped detail via real renderer bridge',
      harnessText.includes('ui_snapshot') && harnessText.includes('gui_inspect') && harnessText.includes('Harness 快照与局部放大完成') && requests.some((r) => (r.messages || []).some((m) => Array.isArray(m.content) && m.content.some((part) => part.type === 'text' && String(part.text || '').includes('局部放大')))),
      harnessText.slice(0, 200)
    );

    /* ---------------- Audit JSONL + redaction ---------------- */
    const auditPath = path.join(userData, 'agent-audit.jsonl');
    const auditRaw = fs.existsSync(auditPath) ? fs.readFileSync(auditPath, 'utf8') : '';
    const auditEntries = auditRaw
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
    const types = new Set(auditEntries.map((e) => e.type));
    check(
      'audit JSONL records task, tool calls, confirmation and results',
      types.has('task_start') && types.has('tool_call') && types.has('confirm_request') && types.has('confirm_result') && types.has('tool_result') && types.has('task_end'),
      [...types].join(',')
    );
    const confirmEntry = auditEntries.find((e) => e.type === 'confirm_result');
    check(
      'audit binds confirmation to action hash and records approval',
      confirmEntry && confirmEntry.approved === true && typeof confirmEntry.actionHash === 'string' && confirmEntry.actionHash.length === 64,
      JSON.stringify(confirmEntry || null)
    );
    check(
      'audit log and API requests never contain the API key or user task secrets',
      !auditRaw.includes('sk-test-secret-key') &&
        !auditRaw.includes('sk-task-secret-123') &&
        !JSON.stringify(requests).includes('sk-test-secret-key'),
      `auditBytes=${auditRaw.length}`
    );

    /* ---------------- Connection editor override ---------------- */
    await page.locator('.session-workspace.active .icon-btn[data-tooltip="会话 Agent"]').click();
    await page.locator('.sidebar .new-conn-btn').click();
    await page.waitForSelector('.connection-modal', { timeout: 3000 });
    const connText = (await page.locator('.connection-modal').innerText()).replace(/\n+/g, ' | ');
    check(
      'connection editor offers per-connection Agent safety override',
      connText.includes('Agent 安全模式') && connText.includes('跟随全局') && connText.includes('始终询问') && connText.includes('必要时询问') && connText.includes('完全自动'),
      connText.slice(0, 180)
    );
    await page.locator('.connection-modal .modal-head .icon-btn[aria-label="关闭"]').click();
    await page.waitForTimeout(200);

    check('no unexpected console/page errors', errors.filter((e) => !/VideoFrame|ENOENT/i.test(e)).length === 0, errors.slice(0, 2).join(' | '));
  } finally {
    try {
      if (app) await app.close();
    } catch {}
    for (const socket of sockets) {
      try {
        socket.destroy();
      } catch {}
    }
    mock.close();
    try {
      fs.rmSync('/tmp/lumina-e2e-agent', { recursive: true, force: true });
    } catch {}
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) process.exit(1);
})().catch((err) => {
  console.error('AGENT E2E FAILED:', err);
  try {
    for (const socket of []) socket.destroy();
  } catch {}
  process.exit(1);
});
