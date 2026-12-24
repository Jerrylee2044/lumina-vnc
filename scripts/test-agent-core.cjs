const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { execFile, spawn } = require('child_process');
const { redactString, redactDeep, truncateText } = require('../electron/agent/redact.cjs');
const { mapPoint, cssToRemote, remoteToCss, screenshotToRemote } = require('../electron/agent/coords.cjs');
const { evaluatePolicy, createConfirmBinding, hashAction, isReadOnlyCommand } = require('../electron/agent/policy.cjs');
const { AgentRuntime, withTimeout, AgentStopError, buildSystemPrompt, createModelClient } = require('../electron/agent/runtime.cjs');
const { createAuditLogger } = require('../electron/agent/audit.cjs');
const { SessionHarness, parseSnapshotData } = require('../electron/agent/harness.cjs');
const { FrameRing } = require('../electron/agent/frame-ring.cjs');
const { parseBatch, parseLine, extractJsonStringField } = require('../electron/agent/commands.cjs');
const { LuminaMcpServer } = require('../electron/agent/mcp-server.cjs');
const { TaskChangeTracker, applyRollback, collapsePaths, resolveSftpTarget, runScript } = require('../electron/agent/rollback.cjs');
const { extractPlanDocument, extractDocxText } = require('../electron/agent/plan-doc.cjs');
const {
  createLocalDecider,
  createModelDecider,
  riskQuestion,
  stepDoneQuestion,
  riskScoreFromAnswer,
  probabilityFromAnswer,
} = require('../electron/agent/decider.cjs');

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
      const hrBlocked = evalP('ssh_exec', { command: 'sudo rm -rf /tmp/demo-high-risk' }, 'full');
      const hrConfirmable = evaluatePolicy('ssh_exec', { command: 'sudo rm -rf /tmp/demo-high-risk' }, { safetyMode: 'full', allowHighRiskConfirm: true });
      check(
        'approved change plans can turn high-risk commands into explicit manual confirmations',
        hrBlocked.blocked && !hrBlocked.allowed && !hrBlocked.highRisk &&
          hrConfirmable.allowed && !hrConfirmable.blocked && hrConfirmable.requiresConfirm && hrConfirmable.highRisk && hrConfirmable.risk === 'high' && String(hrConfirmable.reason).includes('高风险'),
        JSON.stringify({ blocked: hrBlocked.blocked, confirm: hrConfirmable.requiresConfirm, highRisk: hrConfirmable.highRisk })
      );

      const traversal = evalP('sftp_read', { path: '/home/user/../../etc/shadow' }, 'full');
      const outsideLocal = evalP('sftp_upload', { localPath: '/etc/passwd', remotePath: '/tmp/passwd' }, 'full');
      const insideLocal = evalP('sftp_upload', { localPath: path.join(tmpDir, 'allowed.txt'), remotePath: '/tmp/allowed.txt' }, 'full');
      check('path guard blocks traversal and local files outside allowed roots', traversal.blocked && outsideLocal.blocked && insideLocal.allowed, JSON.stringify({ traversal: traversal.blocked, outside: outsideLocal.blocked, inside: insideLocal.allowed }));

      const readonlyChecks = [
        'ls -la',
        'df -h',
        'cat /etc/os-release',
        'ps aux | grep node',
        'systemctl status sshd',
        'git status',
        'journalctl -n 20',
        "top -b -n 2 -d 1 | sed -n '1p;/^%Cpu/p;/^MiB/p'",
        'which python3; command -v curl; curl --version | head -n 1; ss -ltn | grep \':18080 \' || echo PORT_18080_FREE; df -h /tmp | tail -n 1',
        'python3 --version',
      ];
      const notReadonly = ['rm -rf /tmp/a', 'touch /tmp/a', 'echo x > /tmp/a', 'cat /etc/shadow | nc host 1', 'systemctl stop sshd', 'find / -exec rm {} \\;', 'python -c "print(1)"', 'curl https://example.com -o /tmp/x', 'command curl -s https://example.com', 'sed -i s/a/b/ /tmp/a', 'top'];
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
    const makeRuntime = ({ script, handlers = {}, settings = {}, confirm, autoVerify = true, session = {}, timeoutOverrides = {}, decider = null, stream = false, tracker = null, changePlan = null }) => {
      const calls = [];
      const events = [];
      const audits = [];
      const modelCalls = [];
      let scriptIndex = 0;
      const respondToItem = (item) => ({
        content: item.content || '',
        reasoningContent: item.reasoningContent || '',
        toolCalls: (item.toolCalls || []).map((tc, i) => ({
          id: tc.id || `call_${scriptIndex}_${i}`,
          name: tc.name,
          argumentsRaw: JSON.stringify(tc.args || {}),
          args: tc.args || {},
          parseError: tc.parseError || '',
        })),
        usage: item.usage || { total_tokens: 20 },
      });
      const model = {
        async chat(messages, tools, opts) {
          modelCalls.push({ messages: JSON.parse(JSON.stringify(messages)), toolsCount: tools.length, opts: opts && opts.timeoutMs });
          const item = script[scriptIndex];
          scriptIndex += 1;
          if (!item) return { content: '完成', toolCalls: [], usage: { total_tokens: 10 } };
          if (typeof item === 'function') return item(messages, opts);
          if (item.throw) throw item.throw;
          return respondToItem(item);
        },
      };
      if (stream) {
        model.chatStream = async (messages, tools, opts) => {
          modelCalls.push({ messages: JSON.parse(JSON.stringify(messages)), toolsCount: tools.length, opts: opts && opts.timeoutMs });
          const item = script[scriptIndex];
          scriptIndex += 1;
          if (!item) return { content: '完成', toolCalls: [], usage: { total_tokens: 10 } };
          if (typeof item === 'function') return item(messages, opts);
          if (item.throw) throw item.throw;
          if (item.streamTool) {
            const st = item.streamTool;
            const rawArgs = JSON.stringify(st.args || {});
            const chunks = Array.isArray(st.chunks) && st.chunks.length ? st.chunks : [rawArgs];
            if (opts && typeof opts.onDelta === 'function') {
              opts.onDelta({ type: 'tool_call', index: 0, id: st.id || `call_${scriptIndex}_0`, name: st.name, nameDelta: st.name, argumentsDelta: '' });
              for (const chunk of chunks) {
                opts.onDelta({ type: 'tool_call', index: 0, id: st.id || `call_${scriptIndex}_0`, name: st.name, nameDelta: '', argumentsDelta: chunk });
                await new Promise((resolve) => setTimeout(resolve, 5));
              }
            }
            if (typeof st.afterChunks === 'function') await st.afterChunks();
            return {
              content: item.content || '',
              reasoningContent: item.reasoningContent || '',
              toolCalls: [{ id: st.id || `call_${scriptIndex}_0`, name: st.name, argumentsRaw: rawArgs, args: st.args || {}, parseError: '' }],
              usage: { total_tokens: 30 },
            };
          }
          return respondToItem(item);
        };
      }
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
        decider,
        tracker,
        tools,
        changePlan,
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
      const maxStepsRuntime = makeRuntime({ script: [{ content: 'ok', toolCalls: [] }], settings: { maxSteps: 5000 } }).runtime;
      const customStepsRuntime = makeRuntime({ script: [{ content: 'ok', toolCalls: [] }], settings: { maxSteps: 1500 } }).runtime;
      check('max steps is customizable up to 2000', maxStepsRuntime.maxSteps === 2000 && customStepsRuntime.maxSteps === 1500, JSON.stringify({ clamp: maxStepsRuntime.maxSteps, custom: customStepsRuntime.maxSteps }));
    }

    /* ---------------- efficiency: parallel read-only tools & soft command exit failures ---------------- */
    {
      let concurrent = 0;
      let maxConcurrent = 0;
      const slowRead = (ms) =>
        new Promise((resolve) =>
          setTimeout(() => {
            concurrent += 1;
            maxConcurrent = Math.max(maxConcurrent, concurrent);
            setTimeout(() => {
              concurrent -= 1;
              resolve({ success: true, stdout: 'ok', exitCode: 0, stderr: '' });
            }, ms);
          }, 5)
        );
      const parallelRun = makeRuntime({
        script: [
          {
            toolCalls: [
              { id: 'p_status', name: 'ssh_system_status', args: {} },
              { id: 'p_exec', name: 'ssh_exec', args: { command: 'df -h' } },
            ],
          },
          { content: '并行观察完成。', toolCalls: [] },
        ],
        handlers: {
          ssh_system_status: () => slowRead(80),
          ssh_exec: () => slowRead(80),
        },
        settings: { safetyMode: 'always' },
      });
      const t0 = Date.now();
      const parallelRes = await parallelRun.runtime.run('并行观察');
      const parallelMs = Date.now() - t0;
      check(
        'multiple independent read-only SSH tools in one step execute concurrently',
        parallelRes.status === 'done' && maxConcurrent === 2 && parallelMs < 150 && parallelRun.modelCalls.length === 2,
        JSON.stringify({ status: parallelRes.status, maxConcurrent, parallelMs })
      );

      const softFail = makeRuntime({
        script: [
          { toolCalls: [{ name: 'ssh_exec', args: { command: 'grep a /tmp/a' } }] },
          { toolCalls: [{ name: 'ssh_exec', args: { command: 'grep b /tmp/a' } }] },
          { toolCalls: [{ name: 'ssh_exec', args: { command: 'grep c /tmp/a' } }] },
          { content: '命令返回非零退出码但任务完成。', toolCalls: [] },
        ],
        handlers: { ssh_exec: () => ({ success: false, exitCode: 1, stdout: '', stderr: '', error: '命令退出码 1' }) },
        settings: { safetyMode: 'always' },
      });
      const softRes = await softFail.runtime.run('检查内容');
      check(
        'ordinary non-zero command exit codes do not count toward the hard failure stop threshold',
        softRes.status === 'done' && softFail.calls.length === 3 && !softRes.error.includes('连续失败'),
        JSON.stringify({ status: softRes.status, calls: softFail.calls.length, error: softRes.error })
      );

      const { ToolRouter } = require('../electron/agent/tools.cjs');
      const timeoutRouter = new ToolRouter({
        sshProvider: async () => ({
          exec: async () => ({ success: false, exitCode: null, timedOut: true, stdout: '', stderr: '', error: '命令执行超时（20 秒）' }),
        }),
        localRoots: [tmpDir],
      });
      const hintRes = await timeoutRouter.execute('ssh_exec', { command: 'cd /tmp && nohup sha256sum big.iso </dev/null >/tmp/log 2>&1 & echo $!' });
      check(
        'background/checksum command timeout returns actionable hint about cd && nohup subshell holding the channel',
        !hintRes.success && hintRes.timedOut === true && hintRes.error.includes('分号') && hintRes.error.includes('nohup'),
        hintRes.error
      );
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
      const imgMsgs = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'task' }];
      for (let i = 0; i < 5; i += 1) {
        imgMsgs.push({ role: 'user', content: [{ type: 'text', text: `image ${i}` }, { type: 'image_url', image_url: { url: `data:image/jpeg;base64,IMG${i}` } }] });
      }
      const compactImgs = compactMessages(imgMsgs);
      const imageParts = compactImgs.reduce((n, m) => n + (Array.isArray(m.content) ? m.content.filter((p) => p.type === 'image_url').length : 0), 0);
      check('context compaction keeps at most the latest two images and bounds context size', imageParts <= 2 && estimateChars(compactImgs) < 50000, `imageParts=${imageParts}`);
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

    /* ---------------- open_remote_directory: remote desktop folder opening ---------------- */
    {
      const { buildOpenDirectoryCommand, parseOpenResult } = require('../electron/agent/desktop-open.cjs');
      const cmd = buildOpenDirectoryCommand("/tmp/a'b");
      check(
        'open directory command safely quotes paths and embeds the desktop discovery script',
        cmd.includes("python3 - '/tmp/a'\\''b'") && cmd.includes("<<'LUMINA_OPEN_PY'") && cmd.includes('OPEN_RESULT=') && cmd.includes('/proc'),
        cmd.slice(0, 120)
      );
      const parsed = parseOpenResult('OPEN_DIR=/home/demo/Downloads\nOPEN_RESULT={"success":true,"dir":"/home/demo/Downloads","command":"nemo /home/demo/Downloads","display":":3","source":"nemo-desktop:123","attempts":1}\n');
      check(
        'open directory result parser extracts dir and structured JSON',
        parsed.dir === '/home/demo/Downloads' && parsed.result && parsed.result.success === true && parsed.result.display === ':3' && parsed.result.attempts === 1,
        JSON.stringify(parsed.result)
      );
      const failedParse = parseOpenResult('OPEN_DIR=/tmp\nOPEN_RESULT={"success":false,"error":"未能打开远程桌面目录","tried":["fallback :0 nemo rc=1"]}\n');
      check(
        'open directory result parser handles failure payloads',
        failedParse.result && failedParse.result.success === false && failedParse.result.error === '未能打开远程桌面目录',
        JSON.stringify(failedParse.result)
      );

      const { ToolRouter } = require('../electron/agent/tools.cjs');
      let capturedCommand = '';
      const router = new ToolRouter({
        sshProvider: async () => ({
          exec: async (command) => {
            capturedCommand = command;
            return {
              success: true,
              exitCode: 0,
              stdout: 'OPEN_DIR=/home/demo/Downloads\nOPEN_RESULT={"success":true,"dir":"/home/demo/Downloads","target":"/home/demo/Downloads/ubuntu.iso","source":"nemo-desktop:321","display":":3","command":"nemo /home/demo/Downloads","attempts":1}\n',
              stderr: '',
              durationMs: 30,
            };
          },
        }),
        localRoots: [tmpDir],
      });
      const opened = await router.execute('open_remote_directory', { path: '~/Downloads/ubuntu.iso' });
      check(
        'open_remote_directory runs discovery over the hidden SSH exec channel and reports the opened directory',
        opened.success && opened.opened === true && opened.path === '/home/demo/Downloads' && opened.display === ':3' && opened.command === 'nemo /home/demo/Downloads' && capturedCommand.includes('python3 -') && capturedCommand.includes('~/Downloads/ubuntu.iso'),
        JSON.stringify({ success: opened.success, path: opened.path, display: opened.display, command: opened.command })
      );

      const failingRouter = new ToolRouter({
        sshProvider: async () => ({
          exec: async () => ({
            success: true,
            exitCode: 1,
            stdout: 'OPEN_DIR=/tmp\nOPEN_RESULT={"success":false,"error":"未能打开远程桌面目录","tried":["fallback :0 xdg-open rc=3"]}\n',
            stderr: '',
          }),
        }),
      });
      const failedOpen = await failingRouter.execute('open_remote_directory', { path: '/tmp' });
      check(
        'open_remote_directory surfaces failure reason and attempted candidates',
        failedOpen.success === false && failedOpen.opened === false && failedOpen.error === '未能打开远程桌面目录' && Array.isArray(failedOpen.tried) && failedOpen.tried.length === 1,
        JSON.stringify({ error: failedOpen.error, tried: failedOpen.tried })
      );

      const necessaryOpen = evaluatePolicy('open_remote_directory', { path: '/home/demo/Downloads' }, { safetyMode: 'necessary' });
      const fullOpen = evaluatePolicy('open_remote_directory', { path: '/home/demo/Downloads' }, { safetyMode: 'full' });
      const alwaysOpen = evaluatePolicy('open_remote_directory', { path: '/home/demo/Downloads' }, { safetyMode: 'always' });
      check(
        'open_remote_directory is low risk: auto-runs in necessary/full and asks in always mode',
        necessaryOpen.allowed && !necessaryOpen.requiresConfirm && fullOpen.allowed && !fullOpen.requiresConfirm && alwaysOpen.allowed && alwaysOpen.requiresConfirm && necessaryOpen.summary.includes('/home/demo/Downloads'),
        JSON.stringify({ necessary: necessaryOpen.requiresConfirm, full: fullOpen.requiresConfirm, always: alwaysOpen.requiresConfirm })
      );

      const passwdRead = evaluatePolicy('ssh_exec', { command: "ls /home; getent passwd | awk -F: '$3>=1000{print $1,$3,$6,$7}'" }, { safetyMode: 'full' });
      const passwdChange = evaluatePolicy('ssh_exec', { command: 'passwd demo' }, { safetyMode: 'full' });
      const passwdSudo = evaluatePolicy('ssh_exec', { command: 'echo x; sudo passwd demo' }, { safetyMode: 'full' });
      check(
        'account-change guard only matches passwd as a command, not read-only getent passwd queries',
        passwdRead.allowed && !passwdRead.blocked && passwdChange.blocked && passwdSudo.blocked,
        JSON.stringify({ read: passwdRead.blocked, change: passwdChange.blocked, sudo: passwdSudo.blocked })
      );
    }

    /* ---------------- permission rules and plan-mode guard ---------------- */
    {
      const { parsePermissionRules, evaluatePermissionRules, isPlanModeAllowed } = require('../electron/agent/policy.cjs');
      const parsed = parsePermissionRules('# 注释\nallow ssh_exec(git *)\nask gui_type(*)\ndeny sftp_write(*/etc/*)\ninvalid line\nallow *');
      check(
        'permission rules parser reads allow/ask/deny lines, ignores comments and rejects malformed lines',
        parsed.length === 4 && parsed[0].decision === 'allow' && parsed[0].tool === 'ssh_exec' && parsed[0].argPattern === 'git *' && parsed[1].decision === 'ask' && parsed[2].decision === 'deny' && parsed[3].pattern === '*',
        JSON.stringify(parsed.map((r) => r.pattern))
      );

      const denyByRule = evaluatePolicy('sftp_write', { path: '/etc/hosts', content: 'hello' }, { safetyMode: 'full', permissionRules: 'deny sftp_write(*/etc/*)' });
      const allowBeatsAlways = evaluatePolicy('ssh_exec', { command: 'touch /tmp/rule-allow' }, { safetyMode: 'always', permissionRules: 'allow ssh_exec(touch *)' });
      const noRuleAlways = evaluatePolicy('ssh_exec', { command: 'touch /tmp/rule-allow' }, { safetyMode: 'always' });
      const askForcesFull = evaluatePolicy('gui_type', { text: 'hello' }, { safetyMode: 'full', permissionRules: 'ask gui_type(*)' });
      const denyBeatsAllow = evaluatePolicy('ssh_exec', { command: 'touch /tmp/rule-deny' }, { safetyMode: 'full', permissionRules: 'allow ssh_exec(touch *)\ndeny ssh_exec(touch *)' });
      const allowCannotBypassHighRisk = evaluatePolicy('ssh_exec', { command: 'rm -rf /tmp/important' }, { safetyMode: 'full', permissionRules: 'allow ssh_exec(*)' });
      const wildcardTool = evaluatePolicy('sftp_read', { path: '/tmp/demo.txt' }, { safetyMode: 'full', permissionRules: 'deny sftp_*' });
      const chordRule = evaluatePermissionRules('ask gui_chord(Control+Alt+*)', 'gui_chord', { keys: ['Control', 'Alt', 'Delete'] });
      check(
        'permission rules enforce deny > ask > allow, override safety modes and never bypass high-risk blocking',
        denyByRule.blocked && !denyByRule.allowed && denyByRule.reason.includes('权限规则') &&
          allowBeatsAlways.allowed && !allowBeatsAlways.requiresConfirm && noRuleAlways.requiresConfirm &&
          askForcesFull.allowed && askForcesFull.requiresConfirm &&
          denyBeatsAllow.blocked && !denyBeatsAllow.allowed &&
          allowCannotBypassHighRisk.blocked && allowCannotBypassHighRisk.reason.includes('禁止递归删除') &&
          wildcardTool.blocked && chordRule && chordRule.decision === 'ask',
        JSON.stringify({ deny: denyByRule.blocked, allow: allowBeatsAlways.requiresConfirm, ask: askForcesFull.requiresConfirm, high: allowCannotBypassHighRisk.blocked })
      );

      check(
        'plan mode allows only read-only observations while blocking state-changing tools and mutating commands',
        isPlanModeAllowed('ssh_exec', { command: 'ls -la /tmp' }) &&
          isPlanModeAllowed('ssh_exec', { command: 'ls -la /tmp; cat /tmp/a.txt' }) &&
          isPlanModeAllowed('ssh_system_status', {}) &&
          isPlanModeAllowed('sftp_read', { path: '/tmp/a.txt' }) &&
          isPlanModeAllowed('gui_screenshot', {}) &&
          isPlanModeAllowed('todo_write', { items: [] }) &&
          isPlanModeAllowed('exit_plan_mode', { plan: 'x' }) &&
          !isPlanModeAllowed('ssh_exec', { command: 'touch /tmp/a' }) &&
          !isPlanModeAllowed('ssh_exec', { command: 'rm -rf /tmp/a' }) &&
          !isPlanModeAllowed('sftp_write', { path: '/tmp/a', content: 'x' }) &&
          !isPlanModeAllowed('gui_click', { x: 1, y: 2 }) &&
          !isPlanModeAllowed('open_remote_directory', { path: '/tmp' }),
        'plan-mode matrix'
      );
    }

    /* ---------------- runtime: plan mode, todo list and plan approval ---------------- */
    {
      const confirmCalls = [];
      const planRun = makeRuntime({
        script: [
          { toolCalls: [{ name: 'ssh_exec', args: { command: 'ls -la' } }] },
          { toolCalls: [{ name: 'ssh_exec', args: { command: 'touch /tmp/plan-test' } }] },
          { toolCalls: [{ name: 'todo_write', args: { items: [{ content: '检查目录', status: 'done' }, { content: '创建文件', status: 'in_progress' }, { content: '验证结果' }] } }] },
          { toolCalls: [{ name: 'exit_plan_mode', args: { plan: '1. 在 /tmp 创建 plan-test\n2. 验证文件存在', summary: '创建测试文件' } }] },
          { toolCalls: [{ name: 'ssh_exec', args: { command: 'touch /tmp/plan-test' } }] },
          { content: '计划已执行完成。', toolCalls: [] },
        ],
        handlers: {
          ssh_exec: () => ({ success: true, exitCode: 0, stdout: 'ok', stderr: '' }),
          todo_write: () => {
            throw new Error('todo_write 应由运行时处理');
          },
        },
        confirm: async (payload) => {
          confirmCalls.push(payload);
          return { approved: true, actionHash: payload.actionHash };
        },
        settings: { safetyMode: 'full', planMode: true },
      });
      const res = await planRun.runtime.run('创建测试文件');
      const touchCalls = planRun.calls.filter((c) => c.name === 'ssh_exec' && c.args.command === 'touch /tmp/plan-test');
      const planStep = planRun.events.find((e) => e.type === 'step' && e.tool === 'ssh_exec' && e.status === 'blocked');
      const todoEvent = planRun.events.find((e) => e.type === 'todo');
      const planModeEvents = planRun.events.filter((e) => e.type === 'plan_mode');
      const toolCallsSeen = planRun.calls.filter((c) => c.name === 'todo_write' || c.name === 'exit_plan_mode');
      check(
        'plan mode blocks state-changing commands until exit_plan_mode is approved, handles todo_write locally and executes afterwards',
        res.status === 'done' &&
          touchCalls.length === 1 &&
          planStep && String(planStep.error || '').includes('计划模式') &&
          todoEvent && todoEvent.items.length === 3 && todoEvent.items[1].status === 'in_progress' && todoEvent.items[2].status === 'pending' &&
          toolCallsSeen.length === 0 &&
          confirmCalls.length === 1 && confirmCalls[0].tool === 'exit_plan_mode' && confirmCalls[0].planReview === true && confirmCalls[0].args.plan.includes('plan-test') &&
          planModeEvents.some((e) => e.active === true) && planModeEvents.some((e) => e.active === false),
        JSON.stringify({ status: res.status, touchCalls: touchCalls.length, todo: todoEvent && todoEvent.items.length, confirm: confirmCalls.length })
      );

      const rejectConfirmCalls = [];
      const rejectRun = makeRuntime({
        script: [
          { toolCalls: [{ name: 'exit_plan_mode', args: { plan: '初版计划：直接修改' } }] },
          { toolCalls: [{ name: 'exit_plan_mode', args: { plan: '修订计划：先备份到 /tmp 再修改' } }] },
          { content: '已按修订计划完成。', toolCalls: [] },
        ],
        confirm: async (payload) => {
          rejectConfirmCalls.push(payload);
          if (rejectConfirmCalls.length === 1) return { approved: false, feedback: '先备份再修改', actionHash: payload.actionHash };
          return { approved: true, actionHash: payload.actionHash };
        },
        settings: { safetyMode: 'full', planMode: true },
      });
      const resReject = await rejectRun.runtime.run('修改配置');
      const secondCallMessages = (rejectRun.modelCalls[1] && rejectRun.modelCalls[1].messages) || [];
      const feedbackSeen = secondCallMessages.some((m) => m.role === 'tool' && typeof m.content === 'string' && m.content.includes('先备份再修改'));
      check(
        'rejected plan with feedback keeps plan mode active and lets the model revise and resubmit',
        resReject.status === 'done' && rejectConfirmCalls.length === 2 && feedbackSeen && rejectConfirmCalls[1].args.plan.includes('修订计划'),
        JSON.stringify({ status: resReject.status, confirms: rejectConfirmCalls.length, feedbackSeen })
      );
    }

    /* ---------------- runtime: uploaded change plan flow ---------------- */
    {
      const planDoc = { name: 'cleanup.md', content: '# 清理方案\n请在确认后删除 /tmp/lumina-danger 目录。' };
      const confirmCalls = [];
      const rejectedRun = makeRuntime({
        script: [
          { toolCalls: [{ name: 'exit_plan_mode', args: { plan: '1. 执行 rm -rf /tmp/lumina-danger\n2. 验证目录已删除', summary: '清理临时目录' } }] },
          { toolCalls: [{ name: 'ssh_exec', args: { command: 'rm -rf /tmp/lumina-danger' } }] },
          { content: '不应到达', toolCalls: [] },
        ],
        handlers: { ssh_exec: () => ({ success: true, exitCode: 0, stdout: 'ok', stderr: '' }) },
        confirm: async (payload) => {
          confirmCalls.push(payload);
          if (payload.planReview) return { approved: true, actionHash: payload.actionHash };
          return { approved: false, actionHash: payload.actionHash };
        },
        settings: { safetyMode: 'full', planMode: false },
        changePlan: planDoc,
      });
      const rejectedRes = await rejectedRun.runtime.run('');
      const firstMessages = rejectedRun.modelCalls[0].messages;
      const firstSystem = firstMessages.find((m) => m.role === 'system');
      const firstUser = firstMessages.find((m) => m.role === 'user');
      const planEvents = rejectedRun.events.filter((e) => e.type === 'plan_mode');
      const highConfirm = confirmCalls.find((c) => c.tool === 'ssh_exec');
      check(
        'uploaded change plan forces plan approval and high-risk commands require manual confirmation before execution',
        rejectedRes.status === 'error' &&
          String(rejectedRes.error).includes('高风险') && String(rejectedRes.error).includes('中断') &&
          firstSystem && String(firstSystem.content).includes('变更方案执行流程') &&
          firstUser && String(firstUser.content).includes('# 清理方案') && String(firstUser.content).includes('cleanup.md') &&
          planEvents.some((e) => e.active === true) &&
          confirmCalls.length === 2 && confirmCalls[0].planReview === true && confirmCalls[0].args.plan.includes('rm -rf /tmp/lumina-danger') &&
          highConfirm && highConfirm.risk === 'high' && String(highConfirm.reason).includes('高风险') &&
          !rejectedRun.calls.some((c) => c.name === 'ssh_exec'),
        JSON.stringify({ status: rejectedRes.status, error: rejectedRes.error, confirms: confirmCalls.map((c) => c.tool), calls: rejectedRun.calls.map((c) => c.name) })
      );

      const approvedCalls = [];
      const approvedRun = makeRuntime({
        script: [
          { toolCalls: [{ name: 'exit_plan_mode', args: { plan: '1. 执行 rm -rf /tmp/lumina-danger', summary: '清理临时目录' } }] },
          { toolCalls: [{ name: 'ssh_exec', args: { command: 'rm -rf /tmp/lumina-danger' } }] },
          { content: '已按方案执行完成。', toolCalls: [] },
        ],
        handlers: { ssh_exec: () => ({ success: true, exitCode: 0, stdout: 'removed', stderr: '' }) },
        confirm: async (payload) => {
          approvedCalls.push(payload);
          return { approved: true, actionHash: payload.actionHash };
        },
        settings: { safetyMode: 'full', planMode: false },
        changePlan: planDoc,
      });
      const approvedRes = await approvedRun.runtime.run('');
      check(
        'approved change plan executes high-risk commands only after explicit confirmation',
        approvedRes.status === 'done' &&
          approvedCalls.length === 2 && approvedCalls[1].tool === 'ssh_exec' && approvedCalls[1].risk === 'high' &&
          approvedRun.calls.filter((c) => c.name === 'ssh_exec').length === 1,
        JSON.stringify({ status: approvedRes.status, confirms: approvedCalls.map((c) => `${c.tool}:${c.risk}`), calls: approvedRun.calls.map((c) => c.name) })
      );
    }

    /* ---------------- runtime: LLM context compaction ---------------- */
    {
      const { AgentRuntime } = require('../electron/agent/runtime.cjs');
      const runCompaction = async ({ failSummary = false } = {}) => {
        let stepIndex = 0;
        let summaryRequests = 0;
        const modelCalls = [];
        const model = {
          async chat(messages, tools) {
            modelCalls.push({ messages: JSON.parse(JSON.stringify(messages)), toolsCount: Array.isArray(tools) ? tools.length : -1 });
            if (!tools || tools.length === 0) {
              summaryRequests += 1;
              if (failSummary) {
                const err = new Error('summary model unavailable');
                throw err;
              }
              return { content: `【SUMMARY-${summaryRequests}】已执行 ${stepIndex} 步，继续完成剩余步骤。`, toolCalls: [], usage: { total_tokens: 50 } };
            }
            stepIndex += 1;
            if (stepIndex > 10) return { content: '任务完成', toolCalls: [], usage: { total_tokens: 10 } };
            const args = { command: `echo step-${stepIndex}-${'x'.repeat(40)}` };
            return {
              content: '',
              toolCalls: [{ id: `call_${stepIndex}`, name: 'ssh_exec', argumentsRaw: JSON.stringify(args), args }],
              usage: { total_tokens: 10 },
            };
          },
        };
        const events = [];
        const audits = [];
        const tools = {
          async execute() {
            return { success: true, exitCode: 0, stdout: 'y'.repeat(1200), stderr: '' };
          },
        };
        const runtime = new AgentRuntime({
          taskId: 'task-compact',
          modelClient: model,
          tools,
          audit: { append: (entry) => audits.push(entry) },
          emit: (e) => events.push(e),
          confirm: async () => ({ approved: true }),
          settings: {
            maxSteps: 14,
            safetyMode: 'full',
            autoCompact: true,
            compactTriggerChars: 1600,
            compactKeepRecent: 4,
            stepTimeoutSec: 60,
            taskTimeoutSec: 300,
            modelTimeoutSec: 90,
          },
          session: { id: 'sess-compact', protocol: 'ssh' },
          secrets: [],
          autoVerify: false,
          verifyDelayMs: 0,
        });
        const res = await runtime.run('执行多步命令');
        return { res, modelCalls, events, audits, summaryRequests };
      };

      const ok = await runCompaction();
      const summaryEvent = ok.events.find((e) => e.type === 'compaction');
      const summaryAudit = ok.audits.find((e) => e.type === 'context_compaction');
      const summaryInjected = ok.modelCalls.some(
        (call) =>
          call.toolsCount > 0 &&
          call.messages.some((m) => m.role === 'user' && typeof m.content === 'string' && m.content.includes('[上下文压缩摘要]') && m.content.includes('SUMMARY-'))
      );
      const validPairing = (messages) => {
        for (let i = 0; i < messages.length; i += 1) {
          const m = messages[i];
          if (m.role === 'tool') {
            let j = i - 1;
            while (j >= 0 && messages[j].role === 'tool') j -= 1;
            if (j < 0 || messages[j].role !== 'assistant' || !Array.isArray(messages[j].tool_calls)) return false;
            if (!messages[j].tool_calls.some((tc) => tc.id === m.tool_call_id)) return false;
          }
        }
        // verify every assistant tool_calls set is fully answered
        for (let i = 0; i < messages.length; i += 1) {
          const m = messages[i];
          if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) {
            const ids = new Set(m.tool_calls.map((tc) => tc.id));
            let pos = i + 1;
            while (pos < messages.length && messages[pos].role === 'tool') {
              ids.delete(messages[pos].tool_call_id);
              pos += 1;
            }
            if (ids.size > 0) return false;
          }
        }
        return true;
      };
      const pairingOk = ok.modelCalls.every((call) => validPairing(call.messages));
      check(
        'LLM context compaction summarizes older history, keeps recent tool pairs and logs/audits the compaction',
        ok.res.status === 'done' && ok.summaryRequests >= 1 && summaryEvent && summaryEvent.beforeChars > summaryEvent.afterChars && summaryAudit && summaryInjected && pairingOk && ok.res.steps === 11,
        JSON.stringify({ status: ok.res.status, summaries: ok.summaryRequests, steps: ok.res.steps, event: summaryEvent && { before: summaryEvent.beforeChars, after: summaryEvent.afterChars }, pairingOk })
      );

      const failed = await runCompaction({ failSummary: true });
      const fallbackLogged = failed.events.some((e) => e.type === 'log' && e.level === 'warn' && String(e.message).includes('上下文压缩失败'));
      check(
        'failed compaction falls back to deterministic trimming and does not abort the task',
        failed.res.status === 'done' && failed.summaryRequests >= 1 && fallbackLogged && !failed.audits.some((e) => e.type === 'context_compaction'),
        JSON.stringify({ status: failed.res.status, summaries: failed.summaryRequests, fallbackLogged })
      );
    }

    /* ---------------- Session Harness: refs, annotated screenshots, OCR, waits ---------------- */
    {
      const snapshotData = {
        type: 'snapshot',
        snapshot_id: 'snap-1',
        ref_count: 3,
        truncated: false,
        root: {
          role: 'Window',
          name: 'Demo',
          children: [
            { ref: 1, role: 'Button', name: '确定', bounds: { x: 100, y: 100, width: 120, height: 40 }, states: ['enabled'], patterns: ['invoke'] },
            { ref: 2, role: 'Edit', name: '名称', bounds: { x: 100, y: 180, width: 240, height: 32 }, value: '' },
            { ref: 3, role: 'CheckBox', name: '启用', bounds: { x: 100, y: 240, width: 24, height: 24 }, states: ['enabled'] },
          ],
        },
      };
      const parsed = parseSnapshotData(snapshotData);
      check('harness parses UI Automation snapshot into refs with bounds and centers', parsed.elements.length === 3 && parsed.elements[0].ref === '@e1' && parsed.elements[0].center.x === 160 && parsed.elements[0].center.y === 120 && parsed.elements[1].role === 'Edit', JSON.stringify(parsed.elements.map((e) => e.ref)));

      const guiCalls = [];
      const rdpCalls = [];
      const images = ['data:image/jpeg;base64,AAA', 'data:image/jpeg;base64,BBB'];
      let shotIndex = 0;
      const gui = {
        async invoke(tool, args) {
          guiCalls.push({ tool, args: JSON.parse(JSON.stringify(args || {})) });
          if (tool === 'gui_screenshot') {
            const image = images[Math.min(shotIndex, images.length - 1)];
            shotIndex += 1;
            return { success: true, image, remoteWidth: 1280, remoteHeight: 800, imageWidth: 1280, imageHeight: 800, format: 'jpeg' };
          }
          if (tool === 'gui_click' || tool === 'gui_type') return { success: true };
          if (tool === 'gui_inspect') return { success: true, image: 'data:image/png;base64,CROP', format: 'png', imageWidth: 600, imageHeight: 400, crop: { x: args.x, y: args.y, width: args.width, height: args.height } };
          return { success: true };
        },
      };
      let failClick = false;
      const rdp = {
        async command(args) {
          rdpCalls.push(args.slice());
          if (args[0] === 'automate' && args[1] === 'snapshot') return { success: true, data: snapshotData };
          if (args[0] === 'automate' && args[1] === 'click') return failClick ? { success: false, error: 'stale reference' } : { success: true, data: { clicked: true } };
          if (args[0] === 'automate' && args[1] === 'get') return { success: true, data: { value: '你好世界' } };
          if (args[0] === 'automate' && ['fill', 'toggle', 'select', 'expand'].includes(args[1])) return { success: true, data: { type: 'ok' } };
          if (args[0] === 'automate' && args[1] === 'window' && args[2] === 'list') return { success: true, data: { windows: [{ title: '记事本', process_name: 'notepad.exe', process_id: 9 }] } };
          if (args[0] === 'automate' && args[1] === 'window' && args[2] === 'focus') return { success: true, data: { type: 'ok' } };
          if (args[0] === 'automate' && args[1] === 'wait-for') return { success: true, data: { type: 'ok' } };
          if (args[0] === 'locate') return { success: true, data: { matches: [{ text: '保存', x: 300, y: 400, width: 80, height: 24, center_x: 340, center_y: 412 }], total_words: 5 } };
          return { success: true };
        },
      };
      const harness = new SessionHarness({ gui, rdpSessionProvider: () => ({ command: rdp.command }), settings: {} });

      const shot = await harness.uiSnapshot();
      const snapGui = guiCalls.find((c) => c.tool === 'gui_screenshot');
      check(
        'ui_snapshot builds annotated screenshot from UIA elements and keeps annotations in remote coordinates',
        shot.success && shot.mode === 'uia' && shot.refCount === 3 && shot.summary.includes('@e1') && shot.shotKind === 'full' && snapGui && Array.isArray(snapGui.args.annotations) && snapGui.args.annotations.length === 3 && snapGui.args.annotations[0].ref === '@e1',
        JSON.stringify({ refs: shot.refCount, ann: snapGui && snapGui.args.annotations && snapGui.args.annotations.length })
      );
      const refClick = await harness.uiClick({ ref: '@e1' });
      check('ui_click resolves @ref through structured UIA click', refClick.success && refClick.action === 'uia-click' && rdpCalls.some((c) => c[0] === 'automate' && c[1] === 'click' && c[2] === '@e1'), JSON.stringify(refClick));
      failClick = true;
      const fallbackClick = await harness.uiClick({ ref: '@e1', clickCount: 2 });
      const fallbackGui = guiCalls.filter((c) => c.tool === 'gui_click').pop();
      check('ui_click falls back to coordinate click at element center when UIA click fails', fallbackClick.success && fallbackClick.action === 'coordinate-click' && fallbackClick.fallback === true && fallbackGui.args.x === 160 && fallbackGui.args.y === 120 && fallbackGui.args.clickCount === 2, JSON.stringify(fallbackClick));
      failClick = false;

      const fill = await harness.uiFill({ ref: '@e2', text: '你好世界' });
      check('ui_fill uses UIA Fill and reads back value for verification', fill.success && fill.action === 'uia-fill' && fill.verifiedValue === '你好世界' && rdpCalls.some((c) => c[1] === 'fill' && c[2] === '@e2' && c[3] === '你好世界'), JSON.stringify(fill));
      const toggle = await harness.uiToggle({ ref: '@e3', state: 'on' });
      const sel = await harness.uiSelect({ ref: '@e1', item: '选项A' });
      const expand = await harness.uiExpand({ ref: '@e1' });
      check('ui_toggle / ui_select / ui_expand call structured automation actions', toggle.success && sel.success && expand.success && rdpCalls.some((c) => c[1] === 'toggle' && c.includes('--state')) && rdpCalls.some((c) => c[1] === 'select' && c.includes('--item')) && rdpCalls.some((c) => c[1] === 'expand'), JSON.stringify({ toggle: toggle.success, select: sel.success, expand: expand.success }));

      const ocr = await harness.locateText({ text: '保存' });
      const ocrClick = await harness.uiClick({ ref: '@t1' });
      const ocrGui = guiCalls.filter((c) => c.tool === 'gui_click').pop();
      check('locate_text assigns @tN refs and ui_click clicks OCR center coordinates', ocr.success && ocr.matches.length === 1 && ocr.matches[0].ref === '@t1' && ocrClick.success && ocrClick.action === 'coordinate-click' && ocrGui.args.x === 340 && ocrGui.args.y === 412 && ocr.annotationCount === undefined, JSON.stringify({ matches: ocr.matches, click: ocrClick }));

      const invalidRef = await harness.uiClick({ ref: '@e99' });
      check('invalid or stale element ref returns actionable error with available refs', !invalidRef.success && invalidRef.error.includes('@e99') && invalidRef.error.includes('ui_snapshot'), invalidRef.error);

      const windows = await harness.uiWindows();
      const focusWin = await harness.uiFocusWindow({ selector: '~*记事本*' });
      check('ui_windows lists windows and ui_focus_window focuses by selector', windows.success && windows.windows.length === 1 && windows.summary.includes('记事本') && focusWin.success && rdpCalls.some((c) => c[1] === 'window' && c[2] === 'focus'), JSON.stringify({ windows: windows.windows && windows.windows.length }));

      const inspect = await harness.guiInspect({ ref: '@e2' });
      const inspectCall = guiCalls.filter((c) => c.tool === 'gui_inspect').pop();
      check('gui_inspect resolves ref bounds and returns cropped zoom metadata without replacing full screenshot', inspect.success && inspect.shotKind === 'crop' && inspectCall.args.x === 100 && inspectCall.args.y === 180 && inspectCall.args.width === 240, JSON.stringify(inspect.region));

      const waitTime = await harness.uiWait({ condition: 'time', ms: 20 });
      const waitText = await harness.uiWait({ condition: 'text', text: '保存', timeout_ms: 1000 });
      const waitElement = await harness.uiWait({ condition: 'element', selector: '@e1', timeout_ms: 1000 });
      check('ui_wait supports time/text/element conditions with structured results', waitTime.success && waitText.success && waitText.matches[0].ref === '@t1' && waitElement.success && rdpCalls.some((c) => c[1] === 'wait-for'), JSON.stringify({ time: waitTime.success, text: waitText.success, element: waitElement.success }));

      const stableGui = {
        async invoke(tool) {
          if (tool === 'gui_screenshot') return { success: true, image: 'data:image/jpeg;base64,SAME', remoteWidth: 800, remoteHeight: 600, imageWidth: 800, imageHeight: 600 };
          return { success: true };
        },
      };
      const stableHarness = new SessionHarness({ gui: stableGui, settings: {} });
      const stable = await stableHarness.uiWait({ condition: 'stable', timeout_ms: 1200, poll_ms: 200, min_stable_ms: 200 });
      let changeCount = 0;
      const changeGui = {
        async invoke(tool) {
          if (tool === 'gui_screenshot') {
            changeCount += 1;
            return { success: true, image: `data:image/jpeg;base64,IMG${changeCount}`, remoteWidth: 800, remoteHeight: 600, imageWidth: 800, imageHeight: 600 };
          }
          return { success: true };
        },
      };
      const change = await new SessionHarness({ gui: changeGui }).uiWait({ condition: 'change', timeout_ms: 1200, poll_ms: 200 });
      check('ui_wait stable/change conditions observe screenshot hashes', stable.success && stable.condition === 'stable' && change.success && change.changed === true, JSON.stringify({ stable: stable.success, change: change.success }));
    }

    /* ---------------- Harness verification: changed detection & stagnation guard ---------------- */
    {
      const unchanged = makeRuntime({
        script: [
          { toolCalls: [{ name: 'gui_screenshot', args: {} }] },
          { toolCalls: [{ name: 'gui_click', args: { x: 100, y: 100 } }] },
          { content: '已完成并观察到画面未变化。', toolCalls: [] },
        ],
        handlers: { gui_click: () => ({ success: true }) },
        settings: { safetyMode: 'full' },
        session: { protocol: 'vnc' },
      });
      const resUnchanged = await unchanged.runtime.run('点击并验证');
      const clickStep = unchanged.events.find((e) => e.type === 'step' && e.tool === 'gui_click' && e.status === 'done');
      check(
        'post-action verification reports changed=false when screenshots are identical',
        resUnchanged.status === 'done' && clickStep && clickStep.changed === false && clickStep.verification && clickStep.verification.changed === false,
        JSON.stringify({ status: resUnchanged.status, changed: clickStep && clickStep.changed })
      );

      let verifySeen = 0;
      const changedRun = makeRuntime({
        script: [
          { toolCalls: [{ name: 'gui_screenshot', args: {} }] },
          { toolCalls: [{ name: 'gui_click', args: { x: 100, y: 100 } }] },
          { content: '画面已变化。', toolCalls: [] },
        ],
        handlers: {
          gui_screenshot: (args) => {
            if (args._verification) verifySeen += 1;
            return {
              success: true,
              image: args._verification ? 'data:image/jpeg;base64,CHANGED' : 'data:image/jpeg;base64,AAAA',
              remoteWidth: 1920,
              remoteHeight: 1080,
              imageWidth: 1280,
              imageHeight: 720,
            };
          },
          gui_click: () => ({ success: true }),
        },
        settings: { safetyMode: 'full' },
        session: { protocol: 'vnc' },
      });
      const resChanged = await changedRun.runtime.run('点击并验证变化');
      const changedStep = changedRun.events.find((e) => e.type === 'step' && e.tool === 'gui_click' && e.status === 'done');
      check(
        'post-action verification reports changed=true when the remote frame changes',
        resChanged.status === 'done' && verifySeen >= 1 && changedStep && changedStep.changed === true && changedStep.verification && changedStep.verification.changed === true,
        JSON.stringify({ status: resChanged.status, changed: changedStep && changedStep.changed, verifySeen })
      );

      const stagnant = makeRuntime({
        script: [
          { toolCalls: [{ name: 'gui_screenshot', args: {} }] },
          { toolCalls: [{ name: 'gui_click', args: { x: 10, y: 10 } }] },
          { toolCalls: [{ name: 'gui_click', args: { x: 20, y: 20 } }] },
          { toolCalls: [{ name: 'gui_click', args: { x: 30, y: 30 } }] },
          { toolCalls: [{ name: 'gui_click', args: { x: 40, y: 40 } }] },
          { toolCalls: [{ name: 'gui_click', args: { x: 50, y: 50 } }] },
          { toolCalls: [{ name: 'gui_click', args: { x: 60, y: 60 } }] },
          { content: '不应到达', toolCalls: [] },
        ],
        handlers: { gui_click: () => ({ success: true }) },
        settings: { safetyMode: 'full' },
        session: { protocol: 'vnc' },
      });
      const resStagnant = await stagnant.runtime.run('点击多次无变化');
      check(
        'consecutive GUI actions without visual change trigger no-progress stop',
        resStagnant.status === 'error' && resStagnant.error.includes('未检测到变化') && stagnant.calls.filter((c) => c.name === 'gui_click').length === 6,
        JSON.stringify({ status: resStagnant.status, error: resStagnant.error, clicks: stagnant.calls.filter((c) => c.name === 'gui_click').length })
      );
    }

    /* ---------------- periodic progress reminder ---------------- */
    {
      const script = [];
      for (let i = 0; i < 12; i += 1) script.push({ toolCalls: [{ name: 'ssh_exec', args: { command: `echo step-${i}` } }] });
      script.push({ content: '完成', toolCalls: [] });
      const run = makeRuntime({
        script,
        handlers: { ssh_exec: () => ({ success: true, exitCode: 0, stdout: 'ok', stderr: '' }) },
        settings: { safetyMode: 'full', maxSteps: 20 },
      });
      const res = await run.runtime.run('逐步执行');
      const thirteenth = run.modelCalls[12];
      const hasReminder = !!(thirteenth && Array.isArray(thirteenth.messages) && thirteenth.messages.some((m) => m.role === 'user' && typeof m.content === 'string' && m.content.includes('进度检查')));
      const noEarlyReminder = !run.modelCalls[11].messages.some((m) => m.role === 'user' && typeof m.content === 'string' && m.content.includes('进度检查'));
      check(
        'runtime injects a periodic progress check reminder at step 13 without disturbing earlier steps',
        res.status === 'done' && hasReminder && noEarlyReminder,
        JSON.stringify({ status: res.status, hasReminder, noEarlyReminder })
      );
    }

    /* ---------------- system prompt: SSH target and host alignment ---------------- */
    {
      const prompt = buildSystemPrompt(
        {
          protocol: 'vnc',
          host: 'wx.lilinchun.com',
          port: 5905,
          hasSsh: true,
          ssh: { source: 'monitor', host: 'wx.lilinchun.com', port: 255, user: 'useradmin' },
        },
        {}
      );
      check(
        'system prompt injects SSH channel target and host alignment guidance',
        prompt.includes('资源监控通道') &&
          prompt.includes('useradmin@wx.lilinchun.com:255') &&
          prompt.includes('hostname -I; whoami') &&
          prompt.includes('画面主机') &&
          prompt.includes('pkill') &&
          prompt.includes('gui_commands'),
        prompt.slice(0, 240)
      );
    }

    /* ---------------- frame ring & change gate ---------------- */
    {
      const ring = new FrameRing({ size: 3, threshold: 1.5, heartbeatMs: 60000 });
      const base = Buffer.alloc(16, 40).toString('base64');
      const diff = Buffer.alloc(16, 80).toString('base64');
      const first = ring.push({ thumb: base, capturedAt: 1000, image: 'data:image/jpeg;base64,A' }, 1000);
      const same = ring.push({ thumb: base, capturedAt: 1100, image: 'data:image/jpeg;base64,B' }, 1100);
      const changed = ring.push({ thumb: diff, capturedAt: 1500, image: 'data:image/jpeg;base64,C' }, 1500);
      check(
        'frame ring tracks change scores and keeps bounded recent frames',
        first.changed === true && same.changed === false && same.diffScore === 0 && changed.changed === true && changed.diffScore >= 1.5 && ring.newest().seq === 3 && ring.changedAfter(1200).seq === 3 && ring.latest(10).length === 3,
        JSON.stringify({ first: first.changed, same: same.diffScore, changed: changed.diffScore, seq: ring.newest().seq })
      );
      const smallA = Buffer.alloc(96 * 60, 40);
      const smallB = Buffer.from(smallA);
      for (let i = 0; i < 24; i += 1) smallB[i] = 120;
      const smallRing = new FrameRing({ size: 3, threshold: 1.5, heartbeatMs: 60000 });
      smallRing.push({ thumb: smallA.toString('base64'), capturedAt: 1000 }, 1000);
      const localized = smallRing.push({ thumb: smallB.toString('base64'), capturedAt: 1200 }, 1200);
      check(
        'frame ring detects small localized UI changes such as address bar text',
        localized.changed === true && localized.diffScore < 1.5 && localized.diffRatio >= 0.002,
        JSON.stringify({ changed: localized.changed, mean: localized.diffScore, ratio: localized.diffRatio })
      );
    }

    /* ---------------- fast decider ---------------- */
    {
      const local = createLocalDecider();
      const answers = await local.decide([riskQuestion(5)], { text: 'gui_type: 输入密码并提交发送' });
      const score = riskScoreFromAnswer(answers.find((a) => a.name === 'risk'), 5);
      check('local heuristic decider scores risky actions above low-risk observations', score != null && score >= 0.6, String(score));

      const prompts = [];
      const modelDecider = createModelDecider({
        chat: async (messages, tools, opts) => {
          prompts.push({ messages, tools, opts });
          return { content: '{"answers":{"risk":{"score":4},"step_done":{"probability":0.8}}}', usage: {} };
        },
        model: 'fake',
      });
      const modelAnswers = await modelDecider.decide([riskQuestion(5), stepDoneQuestion('click ok')], { text: 'click ok' });
      check(
        'model decider parses typed JSON answers and normalizes probability/risk scores',
        prompts.length === 1 &&
          prompts[0].opts.maxTokens > 0 &&
          riskScoreFromAnswer(modelAnswers.find((a) => a.name === 'risk'), 5) === 1 &&
          probabilityFromAnswer(modelAnswers.find((a) => a.name === 'step_done')) === 0.8,
        JSON.stringify(modelAnswers)
      );

      const deciderCalls = [];
      const stubDecider = {
        name: 'stub-decider',
        async decide(questions, ctx) {
          deciderCalls.push({ questions, ctx });
          return questions.map((q) => {
            if (q.name === 'risk') return { name: 'risk', kind: 'score', score: 4, backend: 'stub-decider' };
            if (q.name === 'step_done') return { name: 'step_done', kind: 'predicate', probability: 0.92, backend: 'stub-decider' };
            return { name: q.name, kind: q.kind, backend: 'stub-decider' };
          });
        },
      };
      let confirmPayload = null;
      const run = makeRuntime({
        script: [
          { toolCalls: [{ name: 'gui_screenshot', args: {} }] },
          { toolCalls: [{ name: 'gui_key', args: { key: 'Enter' } }] },
          { content: '已确认并验证。', toolCalls: [] },
        ],
        handlers: {
          gui_key: () => ({ success: true }),
          gui_screenshot: (args) =>
            args._verification
              ? {
                  success: true,
                  image: 'data:image/jpeg;base64,CHANGED',
                  changed: true,
                  diffScore: 9.5,
                  wait_change_ms: args.wait_change_ms,
                  remoteWidth: 1920,
                  remoteHeight: 1080,
                  imageWidth: 1280,
                  imageHeight: 720,
                }
              : { success: true, image: 'data:image/jpeg;base64,AAAA', remoteWidth: 1920, remoteHeight: 1080, imageWidth: 1280, imageHeight: 720 },
        },
        settings: { safetyMode: 'full' },
        session: { protocol: 'vnc' },
        decider: stubDecider,
        confirm: async (p) => {
          confirmPayload = p;
          return { approved: true, actionHash: p.actionHash };
        },
      });
      const res = await run.runtime.run('按回车并验证');
      const keyStep = run.events.find((e) => e.type === 'step' && e.tool === 'gui_key' && e.status === 'done');
      const verifyCall = run.calls.find((c) => c.name === 'gui_screenshot' && c.args._verification);
      check(
        'fast decider raises medium-risk actions to confirmation and records semantic verification',
        res.status === 'done' &&
          confirmPayload &&
          confirmPayload.tool === 'gui_key' &&
          run.audits.some((a) => a.type === 'decider_risk' && a.score === 1 && a.requiresConfirm === true) &&
          keyStep &&
          keyStep.verification &&
          keyStep.verification.semanticDone === 0.92 &&
          verifyCall &&
          verifyCall.args.wait_change_ms === 2000 &&
          deciderCalls.some((c) => c.questions.some((q) => q.name === 'step_done') && Array.isArray(c.ctx.images) && c.ctx.images.length === 1),
        JSON.stringify({ confirm: confirmPayload && confirmPayload.tool, semantic: keyStep && keyStep.verification && keyStep.verification.semanticDone, calls: deciderCalls.length })
      );
    }

    /* ---------------- line command grammar and batch execution ---------------- */
    {
      const parsed = parseBatch('click 100 200 right x2\ntype "hello\\nworld"\npress ctrl+l\nwait 50\ninspect 10 20 300 400');
      const bad = parseBatch('click xy\nunknown 1 2');
      const pressLine = parseLine('press ctrl+shift+t', 0);
      const tooMany = parseBatch(Array.from({ length: 9 }, (_, i) => `move ${i} ${i}`).join('\n'));
      check(
        'line command parser validates GUI commands, quotes, keys and batch limits',
        parsed.errors.length === 0 &&
          parsed.count === 5 &&
          parsed.parsed[0].tool.name === 'gui_click' &&
          parsed.parsed[0].tool.args.button === 'right' &&
          parsed.parsed[0].tool.args.clickCount === 2 &&
          parsed.parsed[1].tool.args.text === 'hello\nworld' &&
          parsed.parsed[2].tool.name === 'gui_chord' &&
          parsed.parsed[2].tool.args.keys.join('+') === 'Control+l' && pressLine.args.keys.join('+') === 'Control+Shift+t' &&
          parsed.parsed[3].tool.name === 'gui_wait' &&
          parsed.parsed[4].tool.name === 'gui_inspect' &&
          bad.errors.length === 2 &&
          pressLine && pressLine.ok &&
          tooMany.errors.some((e) => e.error.includes('最多')),
        JSON.stringify({ count: parsed.count, bad: bad.errors.length, many: tooMany.errors.map((e) => e.error) })
      );

      const batchRun = makeRuntime({
        script: [
          { toolCalls: [{ name: 'gui_screenshot', args: {} }] },
          {
            toolCalls: [
              {
                id: 'call_batch',
                name: 'gui_commands',
                args: { commands: 'click 640 360\ntype "hello"\npress ctrl+l\nwait 20' },
              },
            ],
          },
          { content: '批量 GUI 命令已完成。', toolCalls: [] },
        ],
        handlers: {
          gui_click: () => ({ success: true }),
          gui_type: () => ({ success: true }),
          gui_chord: () => ({ success: true }),
          gui_wait: () => ({ success: true }),
        },
        settings: { safetyMode: 'full' },
        session: { protocol: 'vnc' },
      });
      const resBatch = await batchRun.runtime.run('批量操作');
      const verifyShots = batchRun.calls.filter((c) => c.name === 'gui_screenshot' && c.args._verification);
      const clickCall = batchRun.calls.find((c) => c.name === 'gui_click');
      const lastModelCall = batchRun.modelCalls[batchRun.modelCalls.length - 1];
      const secondModelAssistant = lastModelCall && lastModelCall.messages.find((m) => m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length === 4);
      const expandedNames = secondModelAssistant ? secondModelAssistant.tool_calls.map((tc) => tc.function.name) : [];
      check(
        'gui_commands expands into sequential tool calls, maps coordinates and verifies once after the batch',
        resBatch.status === 'done' &&
          clickCall &&
          clickCall.args.x === 960 &&
          clickCall.args.y === 540 &&
          batchRun.calls.some((c) => c.name === 'gui_type' && c.args.text === 'hello') &&
          batchRun.calls.some((c) => c.name === 'gui_chord' && c.args.keys.join('+') === 'Control+l') &&
          batchRun.calls.some((c) => c.name === 'gui_wait' && c.args.ms === 20) &&
          !batchRun.calls.some((c) => c.name === 'gui_commands') &&
          verifyShots.length === 1 &&
          expandedNames.length === 4 &&
          expandedNames[0] === 'gui_click',
        JSON.stringify({ status: resBatch.status, calls: batchRun.calls.map((c) => c.name), verifyShots: verifyShots.length, expandedNames })
      );

      const stopRun = makeRuntime({
        script: [
          { toolCalls: [{ name: 'gui_screenshot', args: {} }] },
          { toolCalls: [{ id: 'call_b2', name: 'gui_commands', args: { commands: 'click 100 100\ntype "hello"\npress return' } }] },
          { content: '已停止。', toolCalls: [] },
        ],
        handlers: {
          gui_click: () => ({ success: true }),
          gui_type: () => ({ success: false, error: '模拟输入失败' }),
          gui_chord: () => ({ success: true }),
          gui_key: () => ({ success: true }),
        },
        settings: { safetyMode: 'full' },
        session: { protocol: 'vnc' },
      });
      const resStop = await stopRun.runtime.run('批量失败停止');
      check(
        'a failed line stops the rest of the gui_commands batch',
        resStop.status === 'done' &&
          stopRun.calls.some((c) => c.name === 'gui_type') &&
          !stopRun.calls.some((c) => c.name === 'gui_key' || c.name === 'gui_chord') &&
          stopRun.events.some((e) => e.type === 'step' && e.status === 'error' && String(e.error || '').includes('跳过')),
        JSON.stringify({ calls: stopRun.calls.map((c) => c.name), steps: stopRun.events.filter((e) => e.type === 'step').map((e) => e.status) })
      );
    }

    /* ---------------- model client SSE parsing ---------------- */
    {
      let sseRequests = 0;
      const sseServer = http.createServer((req, res) => {
        let body = '';
        req.on('data', (chunk) => {
          body += chunk.toString('utf8');
        });
        req.on('end', () => {
          const parsed = JSON.parse(body || '{}');
          sseRequests += 1;
          if (parsed.stream === true && sseRequests === 1) {
            res.writeHead(200, { 'Content-Type': 'text/event-stream' });
            const events = [
              { choices: [{ delta: { reasoning_content: '先思考' } }] },
              { choices: [{ delta: { content: '好的' } }] },
              { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_sse', type: 'function', function: { name: 'gui_com', arguments: '{"commands":"cli' } }] } }] },
              { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'mands', arguments: 'ck 1 2\\nwait 1"}' } }] } }] },
              { choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage: { total_tokens: 42 } },
            ];
            for (const evt of events) res.write(`data: ${JSON.stringify(evt)}\n\n`);
            res.write('data: [DONE]\n\n');
            res.end();
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              choices: [{ message: { role: 'assistant', content: '普通响应', reasoning_content: '非流式思考', tool_calls: [{ id: 'call_json', type: 'function', function: { name: 'gui_click', arguments: '{"x":1,"y":2}' } }] } }],
              usage: { total_tokens: 12 },
            })
          );
        });
      });
      await new Promise((resolve) => sseServer.listen(0, '127.0.0.1', resolve));
      const port = sseServer.address().port;
      const client = createModelClient({ baseUrl: `http://127.0.0.1:${port}/v1`, model: 'mock', apiKey: 'k' });
      const deltas = [];
      const streamed = await client.chatStream([{ role: 'user', content: 'hi' }], [], { onDelta: (d) => deltas.push(d), timeoutMs: 10000 });
      const fallback = await client.chatStream([{ role: 'user', content: 'hi' }], [], { timeoutMs: 10000 });
      sseServer.close();
      check(
        'model client parses SSE content/tool-call deltas and falls back to non-streaming JSON responses',
        streamed.content === '好的' &&
          streamed.toolCalls.length === 1 &&
          streamed.toolCalls[0].id === 'call_sse' &&
          streamed.toolCalls[0].name === 'gui_commands' &&
          streamed.toolCalls[0].args && streamed.toolCalls[0].args.commands === 'click 1 2\nwait 1' &&
          streamed.usage && streamed.usage.total_tokens === 42 &&
          deltas.some((d) => d.type === 'content') &&
          deltas.some((d) => d.type === 'tool_call' && d.argumentsDelta) &&
          streamed.reasoningContent === '先思考' &&
          fallback.content === '普通响应' &&
          fallback.reasoningContent === '非流式思考' &&
          fallback.toolCalls.length === 1 &&
          fallback.toolCalls[0].args.x === 1,
        JSON.stringify({ streamed: streamed.toolCalls.map((t) => ({ name: t.name, args: t.args })), reasoning: streamed.reasoningContent, deltas: deltas.length })
      );

      const reasoningRun = makeRuntime({
        script: [
          { reasoningContent: '需要先点击页面', toolCalls: [{ name: 'gui_click', args: { x: 10, y: 10 } }] },
          { content: '完成', toolCalls: [] },
        ],
        handlers: { gui_click: () => ({ success: true }) },
        settings: { safetyMode: 'full' },
        session: { protocol: 'vnc' },
      });
      const reasoningRes = await reasoningRun.runtime.run('点击并继续');
      const echoedAssistant = reasoningRun.modelCalls[1] && reasoningRun.modelCalls[1].messages.find((m) => m.role === 'assistant' && Array.isArray(m.tool_calls));
      check(
        'assistant reasoning_content is preserved when sending tool-call history back to the model',
        reasoningRes.status === 'done' && echoedAssistant && echoedAssistant.reasoning_content === '需要先点击页面',
        JSON.stringify({ status: reasoningRes.status, reasoning: echoedAssistant && echoedAssistant.reasoning_content })
      );
    }

    /* ---------------- streaming gui_commands ---------------- */
    {
      const rawArgs = JSON.stringify({ commands: 'click 640 360\ntype "hello"\nwait 5' });
      const partial = extractJsonStringField(rawArgs.slice(0, 28), 'commands');
      const full = extractJsonStringField(rawArgs, 'commands');
      check(
        'incremental JSON string extractor decodes partial command arguments and line breaks',
        partial && partial.complete === false && rawArgs.startsWith('{"commands":"click 640 360') && partial.text.startsWith('click') &&
          full && full.complete === true && full.text === 'click 640 360\ntype "hello"\nwait 5',
        JSON.stringify({ partial: partial && partial.text, full: full && full.text })
      );

      const timeline = [];
      const streamRun = makeRuntime({
        script: [
          { toolCalls: [{ name: 'gui_screenshot', args: {} }] },
          {
            streamTool: {
              id: 'call_stream_batch',
              name: 'gui_commands',
              args: { commands: 'click 640 360\ntype "hello"\nwait 5' },
              chunks: ['{"comm', 'ands":"cli', 'ck 640 360\\ntyp', 'e \\"hel', 'lo\\"\\nwait 5"}'],
              afterChunks: async () => {
                await new Promise((resolve) => setTimeout(resolve, 25));
                timeline.push('stream-end');
              },
            },
          },
          { content: '流式执行完成。', toolCalls: [] },
        ],
        handlers: {
          gui_click: () => {
            timeline.push('click');
            return { success: true };
          },
          gui_type: () => {
            timeline.push('type');
            return { success: true };
          },
          gui_wait: () => {
            timeline.push('wait');
            return { success: true };
          },
        },
        settings: { safetyMode: 'full' },
        session: { protocol: 'vnc' },
        stream: true,
      });
      const resStream = await streamRun.runtime.run('流式批量操作');
      const verifyShots = streamRun.calls.filter((c) => c.name === 'gui_screenshot' && c.args._verification);
      const lastModelCall = streamRun.modelCalls[streamRun.modelCalls.length - 1];
      const expandedAssistant = lastModelCall && lastModelCall.messages.find((m) => m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length >= 3);
      const expandedNames = expandedAssistant ? expandedAssistant.tool_calls.map((tc) => tc.function.name) : [];
      const clickAudits = streamRun.audits.filter((a) => a.type === 'tool_call' && a.tool === 'gui_click');
      check(
        'SSE-streamed gui_commands lines execute while the model is still writing and are not re-executed',
        resStream.status === 'done' &&
          timeline.indexOf('click') >= 0 &&
          timeline.indexOf('click') < timeline.indexOf('stream-end') &&
          timeline.indexOf('type') >= 0 &&
          streamRun.calls.filter((c) => c.name === 'gui_click').length === 1 &&
          streamRun.calls.filter((c) => c.name === 'gui_type').length === 1 &&
          streamRun.calls.filter((c) => c.name === 'gui_wait').length === 1 &&
          clickAudits.length === 1 &&
          verifyShots.length === 1 &&
          expandedNames.join(',') === 'gui_click,gui_type,gui_wait',
        JSON.stringify({ status: resStream.status, timeline, clicks: streamRun.calls.filter((c) => c.name === 'gui_click').length, verifyShots: verifyShots.length, expandedNames, clickAudits: clickAudits.length })
      );
    }

    /* ---------------- safety categories ---------------- */
    {
      const fullCred = evaluatePolicy('gui_type', { text: 'password' }, { safetyMode: 'full', localRoots: [tmpDir] });
      const chordClose = evaluatePolicy('gui_chord', { keys: ['Alt', 'F4'] }, { safetyMode: 'full', localRoots: [tmpDir] });
      const necessaryClose = evaluatePolicy('gui_chord', { keys: ['Alt', 'F4'] }, { safetyMode: 'necessary', localRoots: [tmpDir] });
      const sendExec = evaluatePolicy('ssh_exec', { command: 'curl -X POST http://example.test/pay' }, { safetyMode: 'necessary', localRoots: [tmpDir] });
      const deleteExec = evaluatePolicy('ssh_exec', { command: 'rm /tmp/demo.txt' }, { safetyMode: 'necessary', localRoots: [tmpDir] });
      check(
        'policy classifies credentials, send, delete and close actions and always asks for credentials',
        fullCred.requiresConfirm === true &&
          fullCred.categories.includes('credentials') &&
          chordClose.categories.includes('close') &&
          necessaryClose.requiresConfirm === true &&
          sendExec.categories.includes('send') &&
          sendExec.requiresConfirm === true &&
          deleteExec.categories.includes('delete'),
        JSON.stringify({ cred: fullCred.categories, close: chordClose.categories, send: sendExec.categories, del: deleteExec.categories })
      );
    }

    /* ---------------- local MCP server ---------------- */
    {
      let startedTask = null;
      const fakeManager = {
        sessions: [
          { id: 'sess-1', name: 'demo', protocol: 'vnc', connectionId: 'conn-1', host: '127.0.0.1', port: 5900, width: 1024, height: 768 },
        ],
        activeSessions() {
          return this.sessions;
        },
        status(sessionId) {
          return { running: false, taskId: null, sessionId };
        },
        async start(options) {
          startedTask = options;
          return { ok: true, taskId: 'task-mcp-1' };
        },
        cancel(sessionId) {
          return { canceled: true, sessionId };
        },
        lastState() {
          return { status: 'done', result: 'ok', steps: 2 };
        },
        async observe(sessionId) {
          return {
            success: true,
            sessionId,
            image: 'data:image/jpeg;base64,QUJD',
            remoteWidth: 1024,
            remoteHeight: 768,
            imageWidth: 1024,
            imageHeight: 768,
            format: 'jpeg',
            capturedAt: 123,
          };
        },
      };
      const server = new LuminaMcpServer({ agentManager: fakeManager, dataDir: tmpDir, port: 0 });
      const info = await server.start();
      const rpc = async (method, params, token = info.token) => {
        const res = await fetch(info.url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        });
        return { status: res.status, json: await res.json().catch(() => null) };
      };
      const unauthorized = await rpc('tools/list', {}, 'wrong-token');
      const init = await rpc('initialize', { protocolVersion: '2025-03-26' });
      const listed = await rpc('tools/list', {});
      const sessionsCall = await rpc('tools/call', { name: 'lumina_sessions', arguments: {} });
      const taskCall = await rpc('tools/call', { name: 'lumina_run_task', arguments: { session_id: 'sess-1', task: '查看画面', safety_mode: 'full' } });
      const statusCall = await rpc('tools/call', { name: 'lumina_task_status', arguments: { session_id: 'sess-1' } });
      const observeCall = await rpc('tools/call', { name: 'lumina_observe', arguments: { session_id: 'sess-1' } });
      const stopCall = await rpc('tools/call', { name: 'lumina_stop', arguments: { session_id: 'sess-1' } });
      const toolNames = listed.json && listed.json.result ? listed.json.result.tools.map((t) => t.name) : [];
      const sessionsPayload = sessionsCall.json ? JSON.parse(sessionsCall.json.result.content[0].text) : {};
      const observeContent = observeCall.json ? observeCall.json.result.content : [];
      const infoWritten = fs.existsSync(info.infoPath);
      server.stop();
      check(
        'local MCP server enforces bearer auth and exposes session/task/observe tools over streamable HTTP',
        unauthorized.status === 401 &&
          init.json &&
          init.json.result.serverInfo.name === 'lumina-vnc' &&
          ['lumina_sessions', 'lumina_run_task', 'lumina_task_status', 'lumina_stop', 'lumina_observe'].every((n) => toolNames.includes(n)) &&
          sessionsPayload.sessions && sessionsPayload.sessions[0].id === 'sess-1' &&
          startedTask && startedTask.sessionId === 'sess-1' && startedTask.task === '查看画面' &&
          JSON.parse(taskCall.json.result.content[0].text).taskId === 'task-mcp-1' &&
          JSON.parse(statusCall.json.result.content[0].text).lastState.result === 'ok' &&
          observeContent.some((c) => c.type === 'image' && c.mimeType === 'image/jpeg' && c.data === 'QUJD') &&
          JSON.parse(stopCall.json.result.content[0].text).canceled === true &&
          infoWritten &&
          !fs.existsSync(info.infoPath),
        JSON.stringify({ unauthorized: unauthorized.status, tools: toolNames, started: startedTask && startedTask.task, observe: observeContent.map((c) => c.type), infoWritten })
      );
    }

    /* ---------------- runtime rollback event integration ---------------- */
    {
      const calls = [];
      const stubRecord = {
        taskId: 'task-test',
        sessionId: 'sess-test',
        status: 'ready',
        hostname: 'mock-host',
        user: 'demo',
        deletions: ['/home/demo/.local/opt/demo'],
        restores: [{ path: '/home/demo/.bashrc', backup: '/home/demo/.lumina/backups/.bashrc', kind: 'config' }],
        modified: [],
        deleted: [],
        processes: [{ pid: 1234, command: 'npm install' }],
        ignoredPaths: [],
        warnings: [],
        errors: [],
      };
      const tracker = {
        async beforeTool(name, args, decision) {
          calls.push({ type: 'before', name, risk: decision && decision.risk, command: args && args.command });
        },
        afterTool(name, args, result) {
          calls.push({ type: 'after', name, ok: Boolean(result && result.success) });
        },
        async finalize() {
          calls.push({ type: 'finalize' });
          return stubRecord;
        },
      };
      const run = makeRuntime({
        script: [
          { toolCalls: [{ name: 'ssh_exec', args: { command: 'mkdir -p ~/.local/opt/demo' } }] },
          { content: '完成。', toolCalls: [] },
        ],
        handlers: { ssh_exec: () => ({ success: true, exitCode: 0, stdout: 'ok', stderr: '' }) },
        settings: { safetyMode: 'full' },
        session: { protocol: 'ssh' },
        tracker,
      });
      const res = await run.runtime.run('创建目录');
      const rollbackEvent = run.events.find((e) => e.type === 'rollback');
      check(
        'runtime invokes tracker hooks around mutating tools and emits rollback record',
        res.status === 'done' &&
          calls.some((c) => c.type === 'before' && c.name === 'ssh_exec' && c.risk === 'medium') &&
          calls.some((c) => c.type === 'after' && c.name === 'ssh_exec' && c.ok === true) &&
          calls.some((c) => c.type === 'finalize') &&
          rollbackEvent &&
          rollbackEvent.record &&
          rollbackEvent.record.deletions.length === 1 &&
          run.audits.some((a) => a.type === 'task_changes' && a.status === 'ready'),
        JSON.stringify({ status: res.status, calls, event: rollbackEvent && rollbackEvent.record && rollbackEvent.record.status })
      );
    }

    /* ---------------- task rollback tracker (Linux shell integration) ---------------- */
    if (process.platform !== 'win32') {
      const runLocal = (command, timeout = 20000) =>
        new Promise((resolve) => {
          execFile(
            'bash',
            ['-c', command],
            { env: { ...process.env, HOME: fakeHome }, timeout, maxBuffer: 16 * 1024 * 1024 },
            (err, stdout, stderr) => {
              const code = err && typeof err.code === 'number' ? err.code : err ? 1 : 0;
              resolve({ success: code === 0, exitCode: code, stdout: String(stdout || ''), stderr: String(stderr || ''), error: code ? (err && err.message) || `exit ${code}` : '' });
            }
          );
        });
      const fakeHome = path.join(tmpDir, 'rollback-home');
      fs.mkdirSync(path.join(fakeHome, '.local/bin'), { recursive: true });
      fs.writeFileSync(path.join(fakeHome, '.bashrc'), 'export ORIGINAL=1\n');
      fs.writeFileSync(path.join(fakeHome, '.npmrc'), 'registry=https://registry.npmjs.org\n');
      fs.writeFileSync(path.join(fakeHome, '.customrc'), 'original custom\n');
      fs.writeFileSync(path.join(fakeHome, 'overwrite.txt'), 'before sftp\n');
      const adapter = { exec: (command, opts = {}) => runLocal(command, opts.timeoutMs || 20000) };
      const persisted = [];
      const tracker = new TaskChangeTracker({
        taskId: 'task-rollback-test',
        sessionId: 'sess-test',
        connectionId: 'conn-test',
        sshProvider: async () => adapter,
        persist: (record) => persisted.push(record),
      });
      const sleeper = spawn('sleep', ['30']);
      try {
        await tracker.beforeTool('ssh_exec', { command: 'mkdir -p ~/.local/opt && echo x' }, { risk: 'medium' });
        await runLocal("printf '\n# node (openclaw runtime)\nexport PATH=\"$HOME/.local/bin:$PATH\"\n' >> ~/.bashrc");
        await runLocal('mkdir -p ~/.local/opt/node-demo/bin ~/.local/logs ~/.npm/_cacache && echo node > ~/.local/opt/node-demo/bin/node && ln -s ~/.local/opt/node-demo/bin/node ~/.local/bin/node && echo log > ~/.local/logs/install.log && echo cache > ~/.npm/_cacache/cache-entry && printf "changed custom\n" > ~/.customrc && printf "x=1\n" >> ~/.npmrc');
        await tracker.beforeTool('sftp_write', { path: '~/overwrite.txt' }, { risk: 'medium' });
        fs.writeFileSync(path.join(fakeHome, 'overwrite.txt'), 'after sftp\n');
        await tracker.beforeTool('sftp_write', { path: '~/new-note.txt' }, { risk: 'medium' });
        fs.writeFileSync(path.join(fakeHome, 'new-note.txt'), 'created by sftp\n');
        tracker.afterTool('ssh_exec', { command: 'nohup sleep 30 </dev/null >/tmp/x 2>&1 & echo PID=$!' }, { success: true, stdout: `PID=${sleeper.pid}\n` });
        const record = await tracker.finalize();
        const restorePaths = record ? record.restores.map((r) => r.path) : [];
        const deletedList = record ? record.deletions : [];
        const hasNodeDir = deletedList.some((p) => p.endsWith('/.local/opt') || p.endsWith('/.local/opt/node-demo'));
        const hasSymlink = deletedList.some((p) => p.endsWith('/.local/bin/node'));
        const hasNewNote = deletedList.some((p) => p.endsWith('/new-note.txt'));
        const ignoresNpmCache = !deletedList.some((p) => p.includes('/.npm'));
        check(
          'rollback tracker snapshots, classifies changes and records backups/processes',
          record &&
            record.status === 'ready' &&
            persisted.length === 1 &&
            restorePaths.some((p) => p.endsWith('/.bashrc')) &&
            restorePaths.some((p) => p.endsWith('/.npmrc')) &&
            restorePaths.some((p) => p.endsWith('/overwrite.txt')) &&
            hasNodeDir &&
            hasSymlink &&
            hasNewNote &&
            ignoresNpmCache &&
            !deletedList.some((p) => p.endsWith('/.customrc')) &&
            record.modified.some((p) => p.endsWith('/.customrc')) &&
            record.processes.some((p) => p.pid === sleeper.pid),
          JSON.stringify({ status: record && record.status, restores: restorePaths, deletions: deletedList, modified: record && record.modified, pids: record && record.processes.map((p) => p.pid) })
        );
        const apply = await applyRollback(record, adapter);
        const sleeperAlive = () => {
          try {
            process.kill(sleeper.pid, 0);
            return true;
          } catch {
            return false;
          }
        };
        await new Promise((resolve) => setTimeout(resolve, 150));
        const bashrcNow = fs.readFileSync(path.join(fakeHome, '.bashrc'), 'utf8');
        const overwriteNow = fs.readFileSync(path.join(fakeHome, 'overwrite.txt'), 'utf8');
        const customNow = fs.readFileSync(path.join(fakeHome, '.customrc'), 'utf8');
        check(
          'rollback restores backups, removes new paths, stops tracked processes and keeps unbacked modified files',
          apply.success &&
            bashrcNow === 'export ORIGINAL=1\n' &&
            overwriteNow === 'before sftp\n' &&
            customNow === 'changed custom\n' &&
            !fs.existsSync(path.join(fakeHome, '.local/opt')) &&
            !fs.existsSync(path.join(fakeHome, '.local/bin/node')) &&
            !fs.existsSync(path.join(fakeHome, '.local/logs')) &&
            !fs.existsSync(path.join(fakeHome, 'new-note.txt')) &&
            fs.existsSync(path.join(fakeHome, '.npm/_cacache/cache-entry')) &&
            fs.readFileSync(path.join(fakeHome, '.npmrc'), 'utf8') === 'registry=https://registry.npmjs.org\n' &&
            !fs.existsSync(path.join(fakeHome, '.lumina/agent-tasks/task-rollback-test')) &&
            !sleeperAlive(),
          JSON.stringify({ apply, bashrcNow, overwriteNow, customNow, alive: sleeperAlive() })
        );
        const collapsed = collapsePaths(['/h/a', '/h/a/b', '/h/c'], '/h', '/h/.lumina');
        check(
          'rollback path helpers collapse nested new paths and resolve sftp targets',
          collapsed.length === 2 && collapsed.includes('/h/a') && collapsed.includes('/h/c') && resolveSftpTarget('/home/u', '~/x/y') === '/home/u/x/y' && resolveSftpTarget('/home/u', 'rel.txt') === '/home/u/rel.txt',
          JSON.stringify({ collapsed })
        );
        {
          const emptyTracker = new TaskChangeTracker({
            taskId: 'task-empty-finalize',
            sessionId: 'sess-test',
            connectionId: 'conn-test',
            sshProvider: async () => adapter,
          });
          await emptyTracker.beforeTool('ssh_exec', { command: 'true' }, { risk: 'medium' });
          const emptyRecord = await emptyTracker.finalize();
          check(
            'finalize with no remote home changes cleans up without adapter scope errors',
            emptyRecord && emptyRecord.status === 'empty' && !(emptyRecord.errors || []).some((e) => String(e).includes('adapter is not defined')),
            JSON.stringify({ status: emptyRecord && emptyRecord.status, errors: emptyRecord && emptyRecord.errors })
          );
        }
        {
          const calls = [];
          const bigScript = 'echo ok\n'.repeat(12000);
          const uploadAdapter = {
            writeFile: async (p, content) => {
              calls.push({ type: 'write', p, content });
              return { success: true };
            },
            exec: async (command) => {
              calls.push({ type: 'exec', command });
              return { success: true, exitCode: 0, stdout: '__END__\n', stderr: '' };
            },
          };
          const bigRes = await runScript(uploadAdapter, bigScript, { timeoutMs: 5000 });
          check(
            'rollback runner uploads oversized scripts via SFTP instead of a huge exec command',
            bigRes.success &&
              calls[0] &&
              calls[0].type === 'write' &&
              calls[0].content === bigScript &&
              calls[0].p.startsWith('/tmp/') &&
              calls[1] &&
              calls[1].type === 'exec' &&
              calls[1].command.includes('bash') &&
              calls[1].command.length < 400,
            JSON.stringify({ types: calls.map((c) => c.type), execLen: calls[1] && calls[1].command.length, wrote: calls[0] && Buffer.byteLength(calls[0].content) })
          );
        }
      } finally {
        try {
          sleeper.kill('SIGKILL');
        } catch {}
      }
    }

    /* ---------------- change plan document parsing ---------------- */
    {
      const buildStoredDocx = (xml) => {
        const name = Buffer.from('word/document.xml', 'utf8');
        const data = Buffer.from(xml, 'utf8');
        const local = Buffer.alloc(30 + name.length + data.length);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(0, 6);
        local.writeUInt16LE(0, 8);
        local.writeUInt32LE(data.length, 18);
        local.writeUInt32LE(data.length, 22);
        local.writeUInt16LE(name.length, 26);
        name.copy(local, 30);
        data.copy(local, 30 + name.length);
        const central = Buffer.alloc(46 + name.length);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(0, 8);
        central.writeUInt16LE(0, 10);
        central.writeUInt32LE(data.length, 20);
        central.writeUInt32LE(data.length, 24);
        central.writeUInt16LE(name.length, 28);
        central.writeUInt32LE(0, 42);
        name.copy(central, 46);
        const eocd = Buffer.alloc(22);
        eocd.writeUInt32LE(0x06054b50, 0);
        eocd.writeUInt16LE(1, 8);
        eocd.writeUInt16LE(1, 10);
        eocd.writeUInt32LE(central.length, 12);
        eocd.writeUInt32LE(local.length, 16);
        return Buffer.concat([local, central, eocd]);
      };
      const xml = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>步骤 1：创建目录</w:t></w:r></w:p><w:p><w:r><w:t xml:space="preserve">rm -rf /tmp/x &amp; 验证</w:t><w:tab/><w:t>末尾</w:t></w:r></w:p></w:body></w:document>';
      const docxBuf = buildStoredDocx(xml);
      const docx = extractPlanDocument(docxBuf, 'plan.docx');
      const plain = extractPlanDocument(Buffer.from('# 文本方案\n执行 echo ok\n', 'utf8'), 'plan.md');
      let legacyError = '';
      try {
        extractPlanDocument(Buffer.from('doc'), 'legacy.doc');
      } catch (err) {
        legacyError = err.message;
      }
      check(
        'change plan upload accepts Word .docx documents and plain text plans',
        docx.format === 'docx' &&
          docx.text.includes('步骤 1：创建目录') &&
          docx.text.includes('rm -rf /tmp/x & 验证') &&
          docx.text.includes('\t末尾') &&
          extractDocxText(docxBuf).includes('验证') &&
          plain.format === 'text' && plain.text.includes('执行 echo ok') &&
          legacyError.includes('.docx'),
        JSON.stringify({ format: docx.format, text: docx.text.slice(0, 80), legacyError })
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
