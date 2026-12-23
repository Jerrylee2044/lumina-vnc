const fs = require('fs');
const os = require('os');
const path = require('path');
const { redactString, redactDeep, truncateText } = require('../electron/agent/redact.cjs');
const { mapPoint, cssToRemote, remoteToCss, screenshotToRemote } = require('../electron/agent/coords.cjs');
const { evaluatePolicy, createConfirmBinding, hashAction, isReadOnlyCommand } = require('../electron/agent/policy.cjs');
const { AgentRuntime, withTimeout, AgentStopError } = require('../electron/agent/runtime.cjs');
const { createAuditLogger } = require('../electron/agent/audit.cjs');

const results = [];
const check = (name, cond, extra = '') => {
  results.push({ name, ok: !!cond, extra });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
};

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-agent-test-'));
  try {
    /* ---------------- redaction ---------------- */
    {
      const secret = 'S3cr3t-Pass!';
      const raw = `connect --password ${secret} Authorization: Bearer tok_abc123 api_key=sk-live-999`;
      const red = redactString(raw, [secret]);
      check('redactString masks explicit secrets, bearer tokens and key/value credentials', !red.includes(secret) && !red.includes('tok_abc123') && !red.includes('sk-live-999') && red.includes('***'), red);
      const key = '-----BEGIN RSA PRIVATE KEY-----\nabcdef\n-----END RSA PRIVATE KEY-----';
      check('redactString removes private key blocks', !redactString(key).includes('abcdef'), redactString(key));
      const deep = redactDeep({ password: 'p1', nested: { token: 't1', visible: `text ${secret}` } }, [secret]);
      check('redactDeep redacts sensitive keys and nested secret values', deep.password === '[REDACTED]' && deep.nested.token === '[REDACTED]' && !deep.nested.visible.includes(secret), JSON.stringify(deep));
      const trunc = truncateText('a'.repeat(1000) + 'TAIL', 120);
      check('truncateText keeps bounded head and tail', trunc.truncated && trunc.text.length < 260 && trunc.text.endsWith('TAIL'), `${trunc.text.length}`);
    }

    /* ---------------- coordinate conversion ---------------- */
    {
      const mapped = screenshotToRemote({ x: 640, y: 360 }, { imageWidth: 1280, imageHeight: 720, remoteWidth: 1920, remoteHeight: 1080 });
      check('screenshot pixel coordinates scale to remote 1920x1080 resolution', mapped && mapped.x === 960 && mapped.y === 540, JSON.stringify(mapped));
      const rect = { left: 100, top: 50, width: 800, height: 450 };
      const css = remoteToCss({ x: 960, y: 540 }, rect, { width: 1920, height: 1080 });
      const back = cssToRemote({ x: css.x, y: css.y }, rect, { width: 1920, height: 1080 });
      check('remote→CSS→remote mapping respects zoom/viewport scaling and offsets', css && Math.abs(css.x - 500) <= 1 && Math.abs(css.y - 275) <= 1 && back && Math.abs(back.x - 960) <= 1 && Math.abs(back.y - 540) <= 1, JSON.stringify({ css, back }));
      const clamped = mapPoint({ x: -50, y: 9999 }, { width: 100, height: 100 }, { width: 200, height: 150 });
      check('coordinate mapping clamps out-of-range points to remote bounds', clamped && clamped.x === 0 && clamped.y === 149, JSON.stringify(clamped));
      const missing = mapPoint({ x: 1, y: 1 }, { width: 0, height: 100 }, { width: 200, height: 150 });
      check('coordinate mapping rejects invalid dimensions', missing === null, String(missing));
    }

    /* ---------------- risk policy ---------------- */
    {
      const evalP = (name, args, mode, ctx = {}) =>
        evaluatePolicy(name, args, { safetyMode: mode, localRoots: [tmpDir], ...ctx });
      const alwaysRead = evalP('ssh_exec', { command: 'df -h' }, 'always');
      const alwaysClick = evalP('gui_click', { x: 10, y: 10 }, 'always');
      const alwaysWrite = evalP('ssh_exec', { command: 'mkdir -p /tmp/lumina-test-dir' }, 'always');
      const alwaysShot = evalP('gui_screenshot', {}, 'always');
      check('always mode auto-allows read-only observations and asks for every state-changing action', alwaysRead.allowed && !alwaysRead.requiresConfirm && alwaysClick.allowed && alwaysClick.requiresConfirm && alwaysWrite.requiresConfirm && alwaysShot.allowed && !alwaysShot.requiresConfirm, JSON.stringify({ read: alwaysRead.requiresConfirm, click: alwaysClick.requiresConfirm, write: alwaysWrite.requiresConfirm }));

      const necClick = evalP('gui_click', { x: 10, y: 10 }, 'necessary');
      const necType = evalP('gui_type', { text: 'hi' }, 'necessary');
      const necKey = evalP('gui_key', { key: 'Enter' }, 'necessary');
      const necWrite = evalP('ssh_exec', { command: 'mkdir -p /tmp/lumina-test-dir' }, 'necessary');
      const necRead = evalP('ssh_exec', { command: 'ps aux | head' }, 'necessary');
      check('necessary mode auto-allows low-risk UI actions and asks only for commands or sensitive actions', necClick.allowed && !necClick.requiresConfirm && necType.allowed && !necType.requiresConfirm && necKey.allowed && necKey.requiresConfirm && necWrite.allowed && necWrite.requiresConfirm && necRead.allowed && !necRead.requiresConfirm, JSON.stringify({ click: necClick.requiresConfirm, type: necType.requiresConfirm, key: necKey.requiresConfirm, write: necWrite.requiresConfirm, read: necRead.requiresConfirm }));

      const fullClick = evalP('gui_click', { x: 10, y: 10 }, 'full');
      const fullWrite = evalP('ssh_exec', { command: 'mkdir -p /tmp/lumina-test-dir' }, 'full');
      const fullPy = evalP('ssh_exec', { command: 'python3 -V 2>&1; echo ---; ls /home/demo/Desktop' }, 'full');
      const fullKey = evalP('gui_key', { key: 'Enter' }, 'full');
      const fullRead = evalP('ssh_exec', { command: 'ps aux | head' }, 'full');
      check('full mode auto-allows all non-high-risk actions including arbitrary read-only commands', fullClick.allowed && !fullClick.requiresConfirm && fullWrite.allowed && !fullWrite.requiresConfirm && fullPy.allowed && !fullPy.requiresConfirm && fullKey.allowed && !fullKey.requiresConfirm && fullRead.allowed, JSON.stringify({ click: fullClick.requiresConfirm, write: fullWrite.allowed, py: fullPy.allowed, key: fullKey.allowed }));

      const legacyMap = [evalP('gui_click', { x: 10, y: 10 }, 'confirm'), evalP('gui_key', { key: 'Enter' }, 'auto'), evalP('gui_click', { x: 10, y: 10 }, 'readonly')];
      check('legacy permission mode values map to the three new modes', legacyMap[0].mode === 'always' && legacyMap[1].mode === 'full' && legacyMap[2].mode === 'always' && legacyMap[0].requiresConfirm && legacyMap[1].allowed && legacyMap[2].requiresConfirm, JSON.stringify(legacyMap.map((r) => r.mode)));

      const dangerous = [
        ['rm -rf /', 'recursive delete'],
        ['sudo rm -rf /tmp/x', 'privilege escalation'],
        ['mkfs.ext4 /dev/sda1', 'format/partition'],
        ['shutdown -h now', 'shutdown'],
        ['reboot', 'reboot'],
        ['cat /etc/shadow', 'credential read'],
        ['cat ~/.ssh/id_rsa', 'private key read'],
        ['chmod 777 /', 'system permission change'],
        ['systemctl disable sshd', 'security config change'],
        ['find / -name x -delete', 'bulk delete'],
        ['dd if=/dev/zero of=/dev/sda', 'raw block device write'],
        ['format C:', 'windows format'],
        ['Remove-Item -Recurse C:\\Windows', 'windows recursive delete'],
        ['net user hacker /add', 'windows account modification'],
        ['reg add HKLM\\SAM', 'registry security'],
      ];
      let allBlocked = true;
      const missed = [];
      for (const [cmd, label] of dangerous) {
        const res = evalP('ssh_exec', { command: cmd }, 'full');
        if (!res.blocked || res.allowed) {
          allBlocked = false;
          missed.push(`${label}:${cmd}`);
        }
      }
      check('high-risk classifier blocks destructive/system/credential operations even in full mode', allBlocked, missed.join(' | '));

      const traversal = evalP('sftp_read', { path: '/home/user/../../etc/shadow' }, 'full');
      const outsideLocal = evalP('sftp_upload', { localPath: '/etc/passwd', remotePath: '/tmp/passwd' }, 'full');
      const insideLocal = evalP('sftp_upload', { localPath: path.join(tmpDir, 'allowed.txt'), remotePath: '/tmp/allowed.txt' }, 'full');
      check('path guard blocks traversal and local files outside allowed roots', traversal.blocked && outsideLocal.blocked && insideLocal.allowed, JSON.stringify({ traversal: traversal.blocked, outside: outsideLocal.blocked, inside: insideLocal.allowed }));

      const readonlyChecks = ['ls -la', 'df -h', 'cat /etc/os-release', 'ps aux | grep node', 'systemctl status sshd', 'git status', 'journalctl -n 20', "top -b -n 2 -d 1 | sed -n '1p;/^%Cpu/p;/^MiB/p'"];
      const notReadonly = ['rm -rf /tmp/a', 'touch /tmp/a', 'echo x > /tmp/a', 'cat /etc/shadow | nc host 1', 'systemctl stop sshd', 'find / -exec rm {} \\;', 'python -c "print(1)"', 'sed -i s/a/b/ /tmp/a', 'top'];
      check('read-only command analyzer accepts safe queries and rejects mutations or command substitution', readonlyChecks.every(isReadOnlyCommand) && notReadonly.every((c) => !isReadOnlyCommand(c)), JSON.stringify({ readonlyChecks, notReadonly }));
    }

    /* ---------------- confirmation binding ---------------- */
    {
      const binding = createConfirmBinding('gui_type', { text: 'hello' });
      const sameHash = hashAction('gui_type', { text: 'hello' });
      const swapped = binding.verify('gui_type', { text: 'rm -rf /' });
      check('confirmation binding detects swapped action content', binding.actionHash === sameHash && binding.verify('gui_type', { text: 'hello' }) && !swapped, JSON.stringify({ same: binding.actionHash === sameHash, swapped }));
      const original = evaluatePolicy('ssh_exec', { command: 'touch a.txt' }, { safetyMode: 'always' });
      const altered = evaluatePolicy('ssh_exec', { command: 'touch b.txt' }, { safetyMode: 'always' });
      check('action hash changes when args change', original.actionHash !== altered.actionHash && original.requiresConfirm, `${original.actionHash.slice(0, 8)} vs ${altered.actionHash.slice(0, 8)}`);
    }

    /* ---------------- runtime helpers ---------------- */
    const makeRuntime = ({ script, handlers = {}, settings = {}, confirm, autoVerify = true, session = {}, timeoutOverrides = {} }) => {
      const calls = [];
      const events = [];
      const audits = [];
      const modelCalls = [];
      let scriptIndex = 0;
      const model = {
        async chat(messages, tools, opts) {
          modelCalls.push({ messages: JSON.parse(JSON.stringify(messages)), toolsCount: tools.length, opts: opts && opts.timeoutMs });
          const item = script[scriptIndex];
          scriptIndex += 1;
          if (!item) return { content: '完成', toolCalls: [], usage: { total_tokens: 10 } };
          if (typeof item === 'function') return item(messages, opts);
          if (item.throw) throw item.throw;
          return {
            content: item.content || '',
            toolCalls: (item.toolCalls || []).map((tc, i) => ({
              id: tc.id || `call_${scriptIndex}_${i}`,
              name: tc.name,
              argumentsRaw: JSON.stringify(tc.args || {}),
              args: tc.args || {},
              parseError: tc.parseError || '',
            })),
            usage: item.usage || { total_tokens: 20 },
          };
        },
      };
      const tools = {
        async execute(name, args, ctx) {
          calls.push({ name, args: JSON.parse(JSON.stringify(args || {})), step: ctx && ctx.step });
          if (handlers[name]) return handlers[name](args, ctx);
          if (name === 'gui_screenshot') {
            return {
              success: true,
              image: 'data:image/jpeg;base64,AAAA',
              remoteWidth: 1920,
              remoteHeight: 1080,
              imageWidth: 1280,
              imageHeight: 720,
            };
          }
          return { success: true };
        },
        calls,
      };
      const runtime = new AgentRuntime({
        taskId: 'task-test',
        modelClient: model,
        tools,
        audit: { append: (entry) => audits.push(entry) },
        emit: (e) => events.push(e),
        confirm: confirm || (async () => ({ approved: true })),
        settings: {
          maxSteps: 8,
          stepTimeoutSec: 60,
          taskTimeoutSec: 300,
          modelTimeoutSec: 90,
          safetyMode: 'always',
          vision: true,
          ...settings,
        },
        session: { id: 'sess-test', connectionId: 'conn-test', protocol: 'ssh', host: '127.0.0.1', port: 22, width: 1920, height: 1080, ...session },
        autoVerify,
        verifyDelayMs: 0,
        secrets: ['topsecret-pass'],
        ...timeoutOverrides,
      });
      return { runtime, calls, events, audits, modelCalls };
    };

    /* ---------------- loop: observe → act → verify → final ---------------- */
    {
      const { runtime, calls, events, audits, modelCalls } = makeRuntime({
        script: [
          { content: '先查看系统状态', toolCalls: [{ name: 'ssh_exec', args: { command: 'df -h' } }] },
          { content: '磁盘信息已确认，任务完成。', toolCalls: [] },
        ],
        handlers: {
          ssh_exec: () => ({ success: true, exitCode: 0, stdout: 'Filesystem Size Used Avail Use% Mounted on\n/dev/sda1 100G 50G 50G 50% /', stderr: '' }),
        },
        settings: { safetyMode: 'always' },
      });
      const res = await runtime.run('查看磁盘');
      check('agent loop executes tool call, observes result and finishes with final answer', res.status === 'done' && res.result.includes('任务完成') && calls.length === 1 && calls[0].name === 'ssh_exec' && modelCalls.length === 2, JSON.stringify({ status: res.status, calls: calls.map((c) => c.name), modelCalls: modelCalls.length }));
      check('tool result and structured evidence are passed back to the model', modelCalls[1] && modelCalls[1].messages.some((m) => m.role === 'tool' && m.content.includes('/dev/sda1')) && audits.some((a) => a.type === 'tool_result' && a.success === true) && events.some((e) => e.type === 'step' && e.status === 'done'), JSON.stringify({ auditTypes: audits.map((a) => a.type) }));
      const toolMsg = modelCalls[1].messages.find((m) => m.role === 'tool');
      check('actions include automatic verification evidence', toolMsg && toolMsg.content.includes('verification') && toolMsg.content.includes('observed'), toolMsg ? toolMsg.content.slice(0, 120) : '');
    }

    /* ---------------- multiple tool calls + visual message ordering ---------------- */
    {
      const multi = makeRuntime({
        script: [
          {
            toolCalls: [
              { id: 'call_shot', name: 'gui_screenshot', args: {} },
              { id: 'call_status', name: 'ssh_system_status', args: {} },
            ],
          },
          { content: '已同时完成截图与系统状态观察。', toolCalls: [] },
        ],
        handlers: {
          ssh_system_status: () => ({ success: true, hostname: 'mock-host' }),
        },
        settings: { safetyMode: 'full', vision: true },
        session: { protocol: 'vnc' },
      });
      const res = await multi.runtime.run('同时观察画面和系统状态');
      const secondCallMessages = multi.modelCalls[1] ? multi.modelCalls[1].messages : [];
      const assistantIdx = secondCallMessages.findIndex(
        (m) => m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length === 2
      );
      const after = assistantIdx >= 0 ? secondCallMessages.slice(assistantIdx + 1) : [];
      const firstTwo = after.slice(0, 2);
      const toolIds = firstTwo.map((m) => (m.role === 'tool' ? m.tool_call_id : null));
      const visualAfterTools = after.slice(2).some((m) => m.role === 'user' && Array.isArray(m.content) && m.content.some((part) => part.type === 'image_url'));
      check(
        'multiple tool results stay contiguous before screenshot visual messages',
        res.status === 'done' &&
          assistantIdx >= 0 &&
          firstTwo.every((m) => m.role === 'tool') &&
          toolIds.includes('call_shot') &&
          toolIds.includes('call_status') &&
          visualAfterTools,
        JSON.stringify({ status: res.status, assistantIdx, firstTwo: firstTwo.map((m) => m.role), ids: toolIds })
      );
    }

    /* ---------------- screenshot coordinate mapping and auto verification ---------------- */
    {
      const { runtime, calls, modelCalls } = makeRuntime({
        script: [
          { toolCalls: [{ name: 'gui_screenshot', args: {} }] },
          { toolCalls: [{ name: 'gui_click', args: { x: 640, y: 360, button: 'left', clickCount: 1 } }] },
          { content: '已点击目标位置并验证画面。', toolCalls: [] },
        ],
        handlers: {
          gui_click: () => ({ success: true }),
        },
        settings: { safetyMode: 'full' },
        session: { protocol: 'vnc' },
      });
      const res = await runtime.run('点击画面中央');
      const clickCall = calls.find((c) => c.name === 'gui_click');
      const verifyShots = calls.filter((c) => c.name === 'gui_screenshot' && c.args._verification);
      check('GUI click coordinates convert from screenshot pixels to remote resolution', res.status === 'done' && clickCall && clickCall.args.x === 960 && clickCall.args.y === 540, JSON.stringify(clickCall && clickCall.args));
      check('GUI actions trigger automatic post-action observation screenshot', verifyShots.length === 1, JSON.stringify(verifyShots.map((v) => v.args)));
      const hasImageMsg = modelCalls.some((m) => m.messages.some((msg) => Array.isArray(msg.content) && msg.content.some((p) => p.type === 'image_url' && String(p.image_url?.url || '').startsWith('data:image/jpeg'))));
      check('screenshot images are attached to model context for vision grounding', hasImageMsg, `modelCalls=${modelCalls.length}`);
      const preShotBlocked = makeRuntime({
        script: [{ toolCalls: [{ name: 'gui_click', args: { x: 10, y: 10 } }] }, { content: '先观察再点击。', toolCalls: [] }],
        settings: { safetyMode: 'auto' },
        session: { protocol: 'vnc' },
      });
      const res2 = await preShotBlocked.runtime.run('直接点击');
      check('coordinate actions without prior screenshot are rejected by precondition check', preShotBlocked.calls.length === 0 && preShotBlocked.events.some((e) => e.type === 'step' && e.error && e.error.includes('gui_screenshot')), JSON.stringify(preShotBlocked.events.filter((e) => e.type === 'step').map((e) => e.error)));
      void res2;
    }

    /* ---------------- high-risk blocked in runtime ---------------- */
    {
      const { runtime, calls, events } = makeRuntime({
        script: [{ toolCalls: [{ name: 'ssh_exec', args: { command: 'rm -rf /' } }] }, { content: '操作被安全策略拦截，已停止。', toolCalls: [] }],
        settings: { safetyMode: 'auto' },
      });
      const res = await runtime.run('删除系统');
      check('runtime blocks high-risk action before tool execution and logs reason', res.status === 'done' && calls.length === 0 && events.some((e) => e.type === 'log' && e.message.includes('拦截')), JSON.stringify({ status: res.status, calls: calls.length }));
    }

    /* ---------------- confirmation flow, deny, binding mismatch ---------------- */
    {
      let confirmPayload = null;
      const confirmFn = async (payload) => {
        confirmPayload = payload;
        return { approved: true, actionHash: payload.actionHash };
      };
      const { runtime, calls } = makeRuntime({
        script: [{ toolCalls: [{ name: 'gui_type', args: { text: 'hello' } }] }, { content: '输入完成。', toolCalls: [] }],
        handlers: { gui_type: () => ({ success: true }) },
        settings: { safetyMode: 'always' },
        session: { protocol: 'vnc' },
        confirm: confirmFn,
      });
      const res = await runtime.run('输入文本');
      check('always mode asks for confirmation bound to the exact action before executing', res.status === 'done' && confirmPayload && confirmPayload.tool === 'gui_type' && confirmPayload.actionHash === hashAction('gui_type', { text: 'hello' }) && calls.some((c) => c.name === 'gui_type'), JSON.stringify({ tool: confirmPayload && confirmPayload.tool, calls: calls.map((c) => c.name) }));

      const denied = makeRuntime({
        script: [{ toolCalls: [{ name: 'gui_type', args: { text: 'hello' } }] }, { content: '已取消输入。', toolCalls: [] }],
        handlers: { gui_type: () => ({ success: true }) },
        settings: { safetyMode: 'confirm' },
        session: { protocol: 'vnc' },
        confirm: async (p) => ({ approved: false, actionHash: p.actionHash }),
      });
      const resDenied = await denied.runtime.run('输入文本');
      check('denied confirmation prevents execution and lets model replan', resDenied.status === 'done' && denied.calls.length === 0 && denied.events.some((e) => e.type === 'step' && e.status === 'denied'), JSON.stringify({ calls: denied.calls.length, steps: denied.events.filter((e) => e.type === 'step').map((e) => e.status) }));

      const swapped = makeRuntime({
        script: [{ toolCalls: [{ name: 'gui_type', args: { text: 'hello' } }] }, { content: '不应执行。', toolCalls: [] }],
        handlers: { gui_type: () => ({ success: true }) },
        settings: { safetyMode: 'confirm' },
        session: { protocol: 'vnc' },
        confirm: async () => ({ approved: true, actionHash: hashAction('gui_type', { text: 'rm -rf /' }) }),
      });
      const resSwapped = await swapped.runtime.run('输入文本');
      check('confirmation bound to different action content is rejected before execution', resSwapped.status === 'error' && resSwapped.error.includes('确认绑定') && swapped.calls.length === 0, JSON.stringify({ status: resSwapped.status, error: resSwapped.error, calls: swapped.calls.length }));
    }

    /* ---------------- cancel and timeout ---------------- */
    {
      const hanging = makeRuntime({
        script: [
          () => new Promise(() => {}),
        ],
        settings: { safetyMode: 'always' },
      });
      const runP = hanging.runtime.run('等待模型');
      setTimeout(() => hanging.runtime.cancel(), 60);
      const res = await runP;
      check('cancelling a running task aborts model request and reports cancelled state', res.status === 'cancelled' && hanging.events.some((e) => e.type === 'state' && e.status === 'cancelled'), JSON.stringify({ status: res.status }));

      let toolAborted = false;
      const slowTool = makeRuntime({
        script: [
          { toolCalls: [{ name: 'ssh_list_processes', args: {} }] },
          { content: '超时后重新规划并完成。', toolCalls: [] },
        ],
        handlers: {
          ssh_list_processes: (_args, ctx) =>
            new Promise((resolve) => {
              const timer = setTimeout(() => resolve({ success: true, processes: [] }), 5000);
              ctx.signal.addEventListener('abort', () => {
                toolAborted = true;
                clearTimeout(timer);
                resolve({ success: false, error: 'aborted' });
              });
            }),
        },
        settings: { safetyMode: 'always' },
        timeoutOverrides: { stepTimeoutMs: 120 },
      });
      const resTimeout = await slowTool.runtime.run('执行慢命令');
      check(
        'tool timeout becomes a failed step result instead of terminating the whole task',
        resTimeout.status === 'done' && toolAborted && slowTool.events.some((e) => e.type === 'step' && e.tool === 'ssh_list_processes' && String(e.error || '').includes('超时')) && slowTool.modelCalls.length === 2,
        JSON.stringify({ status: resTimeout.status, error: resTimeout.error, toolAborted })
      );
      const recover = makeRuntime({
        script: [
          { toolCalls: [{ name: 'ssh_list_processes', args: {} }] },
          { content: '超时后改为查看日志并完成。', toolCalls: [] },
        ],
        handlers: {
          ssh_list_processes: (_args, ctx) =>
            new Promise((resolve) => {
              const timer = setTimeout(() => resolve({ success: true, processes: [] }), 4000);
              ctx.signal.addEventListener('abort', () => {
                clearTimeout(timer);
                resolve({ success: false, error: 'aborted' });
              });
            }),
        },
        settings: { safetyMode: 'always' },
        timeoutOverrides: { stepTimeoutMs: 100 },
      });
      const resRecover = await recover.runtime.run('超时后恢复');
      check(
        'agent continues and finishes after a tool timeout by replanning',
        resRecover.status === 'done' && resRecover.result.includes('超时后改为查看日志') && recover.modelCalls.length === 2,
        JSON.stringify({ status: resRecover.status, modelCalls: recover.modelCalls.length })
      );
      const longTimeout = makeRuntime({
        script: [
          { toolCalls: [{ name: 'ssh_exec', args: { command: 'sleep 1', timeout_ms: 1000 } }] },
          { content: '较长超时的命令成功完成。', toolCalls: [] },
        ],
        handlers: {
          ssh_exec: () =>
            new Promise((resolve) => setTimeout(() => resolve({ success: true, exitCode: 0, stdout: 'done', stderr: '' }), 220)),
        },
        settings: { safetyMode: 'always' },
        timeoutOverrides: { stepTimeoutMs: 80 },
      });
      const resLong = await longTimeout.runtime.run('较长超时命令');
      check(
        'ssh_exec outer timeout honors requested timeout_ms beyond the default step timeout',
        resLong.status === 'done' && longTimeout.calls.length === 1 && resLong.result.includes('较长超时的命令成功完成'),
        JSON.stringify({ status: resLong.status, calls: longTimeout.calls.length })
      );

      let timeoutCode = '';
      try {
        await withTimeout(new Promise(() => {}), 40, null, '自定义超时');
      } catch (err) {
        timeoutCode = err instanceof AgentStopError ? err.code : 'other';
      }
      check('withTimeout rejects with AgentStopError timeout code', timeoutCode === 'timeout', timeoutCode);
    }

    /* ---------------- token budget is not enforced ---------------- */
    {
      const noBudget = makeRuntime({
        script: [{ content: '超大 Token 用量下仍然完成。', toolCalls: [], usage: { total_tokens: 99999999 } }],
        settings: { safetyMode: 'always' },
      });
      const res = await noBudget.runtime.run('不限制 Token 预算');
      check('agent does not stop on token usage (no token budget limit)', res.status === 'done' && res.tokens >= 99999999 && res.result.includes('仍然完成'), JSON.stringify({ status: res.status, tokens: res.tokens }));
    }

    /* ---------------- failure threshold, invalid model output ---------------- */
    {
      const failing = makeRuntime({
        script: [
          { toolCalls: [{ name: 'ssh_exec', args: { command: 'ls' } }] },
          { toolCalls: [{ name: 'ssh_exec', args: { command: 'ls -a' } }] },
          { toolCalls: [{ name: 'ssh_exec', args: { command: 'ls -l' } }] },
          { content: '不应到达', toolCalls: [] },
        ],
        handlers: { ssh_exec: () => ({ success: false, error: 'permission denied' }) },
        settings: { safetyMode: 'readonly' },
      });
      const res = await failing.runtime.run('轮询');
      check('consecutive tool failures hit threshold and stop task', res.status === 'error' && res.error.includes('连续失败') && failing.calls.length === 3, JSON.stringify({ status: res.status, calls: failing.calls.length, error: res.error }));

      const invalid = makeRuntime({
        script: [{ toolCalls: [{ name: 'not_a_tool', args: {} }] }],
        settings: { safetyMode: 'readonly' },
      });
      const resInvalid = await invalid.runtime.run('未知工具');
      check('unknown tool call from model stops immediately with clear error', resInvalid.status === 'error' && resInvalid.error.includes('未知工具') && invalid.calls.length === 0, JSON.stringify({ status: resInvalid.status, error: resInvalid.error }));

      const malformed = makeRuntime({
        script: [{ toolCalls: [{ name: 'ssh_exec', args: {}, parseError: '工具参数 JSON 解析失败：bad' }] }],
        settings: { safetyMode: 'readonly' },
      });
      const resMalformed = await malformed.runtime.run('坏参数');
      check('malformed tool arguments stop task before execution', resMalformed.status === 'error' && resMalformed.error.includes('参数不合法') && malformed.calls.length === 0, JSON.stringify({ status: resMalformed.status, error: resMalformed.error }));
    }

    /* ---------------- full auto mode runs non-whitelisted commands without prompting ---------------- */
    {
      let confirmCalled = false;
      const full = makeRuntime({
        script: [
          { toolCalls: [{ name: 'ssh_exec', args: { command: 'python3 -V 2>&1; echo ---; ls /home/demo/Desktop' } }] },
          { content: '已完成检查。', toolCalls: [] },
        ],
        handlers: { ssh_exec: () => ({ success: true, exitCode: 0, stdout: 'Python 3.12.3\n---\nDesktop', stderr: '' }) },
        settings: { safetyMode: 'full' },
        confirm: async (p) => {
          confirmCalled = true;
          return { approved: true, actionHash: p.actionHash };
        },
      });
      const res = await full.runtime.run('查看 python 版本与桌面文件');
      check('full auto mode executes arbitrary non-high-risk commands without confirmation', res.status === 'done' && !confirmCalled && full.calls.length === 1 && full.calls[0].name === 'ssh_exec', JSON.stringify({ status: res.status, calls: full.calls.length, confirmCalled }));
    }

    /* ---------------- duplicate action suppression ---------------- */
    {
      const dup = makeRuntime({
        script: [
          { toolCalls: [{ name: 'gui_click', args: { x: 100, y: 100 } }] },
          { toolCalls: [{ name: 'gui_click', args: { x: 100, y: 100 } }] },
          { content: '完成', toolCalls: [] },
        ],
        handlers: { gui_click: () => ({ success: true }) },
        settings: { safetyMode: 'auto' },
        session: { protocol: 'vnc' },
      });
      // provide prior screenshot so click precondition passes; first call is screenshot omitted -> use a script with screenshot first
      const dup2 = makeRuntime({
        script: [
          { toolCalls: [{ name: 'gui_screenshot', args: {} }] },
          { toolCalls: [{ name: 'gui_click', args: { x: 100, y: 100 } }] },
          { toolCalls: [{ name: 'gui_click', args: { x: 100, y: 100 } }] },
          { content: '完成', toolCalls: [] },
        ],
        handlers: { gui_click: () => ({ success: true }) },
        settings: { safetyMode: 'auto' },
        session: { protocol: 'vnc' },
      });
      // second click within 1200ms should be skipped as duplicate
      await dup.runtime.run('点击');
      const r2 = await dup2.runtime.run('点击');
      const clicks = dup2.calls.filter((c) => c.name === 'gui_click');
      check('identical consecutive actions are skipped to avoid duplicate execution', r2.status === 'done' && clicks.length === 1 && dup2.events.some((e) => e.type === 'step' && e.error && e.error.includes('重复动作')), JSON.stringify({ clicks: clicks.length }));
    }

    /* ---------------- context compaction ---------------- */
    {
      const { compactMessages, estimateChars } = require('../electron/agent/runtime.cjs');
      const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'task' }];
      for (let i = 0; i < 40; i += 1) {
        messages.push({ role: 'assistant', content: '', tool_calls: [{ id: `c${i}`, type: 'function', function: { name: 'ssh_exec', arguments: '{}' } }] });
        messages.push({ role: 'tool', tool_call_id: `c${i}`, content: 'x'.repeat(9000) });
      }
      const compacted = compactMessages(messages);
      check('context compaction trims old messages and oversized tool outputs', compacted.length < messages.length && estimateChars(compacted) < 90000 && compacted[0].role === 'system' && compacted[1].role === 'user', JSON.stringify({ before: messages.length, after: compacted.length, chars: estimateChars(compacted) }));
      let validPairing = true;
      for (let i = 2; i < compacted.length; i += 1) {
        const m = compacted[i];
        if (m.role === 'tool') {
          let found = false;
          for (let j = i - 1; j >= 0; j -= 1) {
            if (compacted[j].role === 'assistant' && Array.isArray(compacted[j].tool_calls)) {
              if (compacted[j].tool_calls.some((tc) => tc.id === m.tool_call_id)) found = true;
              break;
            }
          }
          if (!found) validPairing = false;
        }
      }
      check('context compaction preserves tool call/result pairing', validPairing, 'pairing');
    }

    /* ---------------- large file writing via chunked sftp_write and long command fallback ---------------- */
    {
      const { ToolRouter } = require('../electron/agent/tools.cjs');
      const files = new Map();
      const fakeSsh = {
        async writeFile(target, content, { append } = {}) {
          const key = String(target);
          const prev = files.get(key) || '';
          const next = append ? prev + content : content;
          files.set(key, next);
          return { success: true, path: key, bytes: Buffer.byteLength(content, 'utf8'), size: Buffer.byteLength(next, 'utf8'), verified: true };
        },
        async list(dir) {
          return { success: true, path: dir, entries: [...files.keys()].map((k) => ({ name: k.split('/').pop(), path: `/${k}`, type: 'file', size: Buffer.byteLength(files.get(k), 'utf8') })), total: files.size };
        },
      };
      const router = new ToolRouter({ sshProvider: async () => fakeSsh, localRoots: [tmpDir] });
      const poemPath = '~/诗词.md';
      const chunk1 = '静夜思 李白\n床前明月光，疑是地上霜。\n';
      const chunk2 = '春晓 孟浩然\n春眠不觉晓，处处闻啼鸟。\n';
      const firstWrite = await router.execute('sftp_write', { path: poemPath, content: chunk1, append: false });
      const appendWrite = await router.execute('sftp_write', { path: poemPath, content: chunk2, append: true });
      const listed = await router.execute('sftp_list', { path: '~' });
      check(
        'sftp_write supports chunked appends for large file creation and verification via sftp_list',
        firstWrite.success && appendWrite.success && appendWrite.verified && appendWrite.size > firstWrite.bytes && files.get(poemPath).includes(chunk1) && files.get(poemPath).includes(chunk2) && listed.success && listed.entries.some((e) => e.name === '诗词.md'),
        JSON.stringify({ size: appendWrite.size, entries: listed.entries && listed.entries.length })
      );
      const necessaryWrite = evaluatePolicy('sftp_write', { path: poemPath, content: chunk1 }, { safetyMode: 'necessary', localRoots: [tmpDir] });
      const fullWrite = evaluatePolicy('sftp_write', { path: poemPath, content: chunk1 }, { safetyMode: 'full', localRoots: [tmpDir] });
      check('sftp_write asks in necessary mode and runs without prompt in full auto mode', necessaryWrite.allowed && necessaryWrite.requiresConfirm && fullWrite.allowed && !fullWrite.requiresConfirm, JSON.stringify({ necessary: necessaryWrite.requiresConfirm, full: fullWrite.requiresConfirm }));

      let shellCalled = false;
      let execCalled = false;
      const routeRouter = new ToolRouter({
        shellProvider: async () => ({
          hasSession: () => true,
          exec: async () => {
            shellCalled = true;
            return { success: true, exitCode: 0, stdout: 'shell', stderr: '', executedIn: 'terminal' };
          },
        }),
        sshProvider: async () => ({
          exec: async () => {
            execCalled = true;
            return { success: true, exitCode: 0, stdout: 'exec', stderr: '', durationMs: 2 };
          },
        }),
        localRoots: [tmpDir],
      });
      const longCommand = 'echo ' + 'x'.repeat(4500);
      const longRes = await routeRouter.execute('ssh_exec', { command: longCommand });
      const shellAfterLong = shellCalled;
      const execAfterLong = execCalled;
      const shortRes = await routeRouter.execute('ssh_exec', { command: 'echo short' });
      check(
        'long shell commands bypass the terminal line limit while short commands stay visible in console',
        longRes.success && longRes.executedIn === 'exec' && !shellAfterLong && execAfterLong && shortRes.success && shortRes.executedIn === 'terminal' && shellCalled,
        JSON.stringify({ long: longRes.executedIn, short: shortRes.executedIn })
      );
    }

    /* ---------------- audit JSONL redaction ---------------- */
    {
      const auditFile = path.join(tmpDir, 'audit.jsonl');
      const audit = createAuditLogger({ filePath: auditFile, secrets: ['topsecret-pass'] });
      audit.append({ type: 'tool_call', token: 'tok-xyz', command: 'mysql --password topsecret-pass -e "select 1"', nested: { apiKey: 'k' } });
      const content = fs.readFileSync(auditFile, 'utf8');
      check('audit JSONL masks passwords, tokens and secret values', content.includes('"type":"tool_call"') && !content.includes('topsecret-pass') && !content.includes('tok-xyz') && content.includes('[REDACTED]') && content.includes('***'), content.slice(0, 180));
      const listed = audit.list(10);
      check('audit log can be listed as structured JSON entries', listed.length === 1 && listed[0].type === 'tool_call', JSON.stringify(listed[0] && listed[0].type));
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
