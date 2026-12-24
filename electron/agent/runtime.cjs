const crypto = require('crypto');
const { redactString, redactDeep, truncateText } = require('./redact.cjs');
const { evaluatePolicy, createConfirmBinding, summarizeAction, normalizeSafetyMode, isPlanModeAllowed } = require('./policy.cjs');
const { screenshotToRemote } = require('./coords.cjs');
const { openAiTools, toolNames } = require('./tools.cjs');
const { FrameRing } = require('./frame-ring.cjs');
const { riskQuestion, stepDoneQuestion, riskScoreFromAnswer, probabilityFromAnswer } = require('./decider.cjs');
const { parseBatch, parseLine, toToolCommand, extractJsonStringField } = require('./commands.cjs');

class AgentStopError extends Error {
  constructor(message, code = 'stopped') {
    super(message);
    this.name = 'AgentStopError';
    this.code = code;
  }
}

class AgentCancelledError extends Error {
  constructor(message = '任务已取消') {
    super(message);
    this.name = 'AgentCancelledError';
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function withAbort(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new AgentCancelledError());
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new AgentCancelledError());
    signal.addEventListener('abort', onAbort, { once: true });
    Promise.resolve(promise).then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

function withTimeout(promise, timeoutMs, signal, message, onTimeout) {
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      try {
        if (typeof onTimeout === 'function') onTimeout();
      } catch {}
      reject(new AgentStopError(message || `操作超时（${Math.max(1, Math.round(timeoutMs / 1000))} 秒）`, 'timeout'));
    }, timeoutMs);
  });
  return withAbort(Promise.race([promise, timeoutPromise]), signal).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function buildSystemPrompt(session, settings = {}) {
  const protocol = String(session.protocol || 'vnc').toUpperCase();
  const resolution =
    session.width && session.height ? `${session.width}x${session.height}` : '未知（请先观察）';
  const ssh = session.ssh && session.ssh.host ? session.ssh : null;
  const sshLabel = ssh
    ? `${ssh.source === 'monitor' ? '资源监控通道' : 'SSH 访问通道'}，目标 ${ssh.user || '?'}@${ssh.host}${ssh.port ? `:${ssh.port}` : ''}`
    : '';
  return [
    '你是 Lumina 远程会话 Agent，负责在用户的远程主机/桌面上完成明确的任务。',
    '工作方式：先观察，再计划，执行后必须基于真实的新观察验证结果，绝不能假定操作成功。',
    '效率原则：优先使用结构化通道（SSH 命令、SFTP、UI Automation、本地 OCR），GUI 点击仅作兜底与验证；只读观察可以合并、并行，但不要重复相同的观察或动作。',
    '远程桌面 GUI 操作优先使用 gui_commands 工具：在 commands 中写 2–6 行命令（一行一条、按顺序立即执行，坐标使用最近截图的图像像素坐标），可用命令：move X Y；click X Y [left|right|middle] [xN]；double X Y；scroll X Y DX DY；type "text"；press KEY[+KEY]（如 press ctrl+l、press return）；inspect X Y W H；screenshot；wait MS。执行后系统会自动截图验证；坐标操作前仍须先截图。ssh/sftp 命令不要放进 gui_commands，继续使用 ssh_exec / sftp_*。',
    `当前会话协议：${protocol}；目标：${session.host || ''}${session.port ? `:${session.port}` : ''}；初始分辨率：${resolution}。`,
    protocol === 'SSH'
      ? 'SSH 命令会在用户面前可见的交互式控制台（终端）中输入并执行，请直接用终端工具操作并观察结果，保持命令清晰可读。'
      : `GUI 操作会直接发送到用户正在观看的远程桌面（${session.host || ''}${session.port ? `:${session.port}` : ''}），请等待截图验证后再继续。${session.hasSsh ? `本会话的 SSH 通道来自${sshLabel || '独立配置'}，ssh_exec / sftp_* / open_remote_directory 都在该 SSH 主机上执行；不保证它与画面主机是同一台机器，也不要默认它与截图里的登录用户一致。图形界面操作优先使用 ui_snapshot 的引用或网格截图，避免盲猜坐标。` : ''}`,
    'GUI 坐标规则：调用 gui_screenshot 获取画面后，gui_click / gui_move / gui_scroll 的 x、y 使用最近一张截图的图像像素坐标（0..imageWidth, 0..imageHeight），系统会自动换算为远程分辨率。执行坐标动作前必须先截图。',
    'Harness 识别与控制流程：Windows RDP 优先调用 ui_snapshot 获取 UI Automation 元素引用（@eN）与带标注截图，再用 ui_click / ui_fill / ui_toggle / ui_select / ui_expand 按引用操作；查找文字用 locate_text（@tN）；等待加载、弹窗或文本出现用 ui_wait（text/stable/change/element/time）；看不清细节用 gui_inspect（可传 ref 或区域）放大查看。其他协议先 ui_snapshot 获取带坐标网格的截图，再用 gui_click 坐标操作。每次动作后系统会自动截图验证并给出 changed=true/false；若 changed=false 不要假定成功，应重新观察或调整策略。',
    '安全原则：不尝试提权，不修改系统安全配置，不读取或泄露凭据、私钥、令牌；删除、格式化、关机等高风险动作会被拦截。需要确认时等待用户决定，被拒绝后应重新规划或结束。',
    '上下文压缩：长任务中较早的对话可能被替换为“[上下文压缩摘要]”；摘要中的任务目标、已确认事实、路径/命令、验证证据与未完成事项是可信历史，请沿用并避免重复已完成步骤；如摘要与最新观察冲突，以最新观察为准。',
    '任务清单：包含多个阶段的复杂任务可用 todo_write 维护步骤清单并及时更新状态（pending / in_progress / done）；单步简单任务无需使用。',
    '权限规则：用户配置的 allow / ask / deny 规则优先于权限模式；deny 规则会拦截匹配的动作，ask 规则会要求用户确认，allow 规则可免去常规确认，但高风险操作仍会被硬性拦截；请遵守规则，不要尝试绕过。',
    settings.planMode
      ? '计划模式已开启（Plan Mode）：当前只允许只读观察（截图、系统/进程状态、只读命令、列目录/读取文件、读取剪贴板等），禁止任何会改变远程状态的操作。请先完成必要观察，然后调用 exit_plan_mode 提交清晰可执行的计划（目标、步骤、涉及路径或命令、风险与验证方式）。在用户批准前不得执行修改；若用户拒绝或提出反馈，请根据反馈调整后重新调用 exit_plan_mode 提交。可使用 todo_write 维护步骤清单。'
      : '',
    '处理大段文本或大文件写入（例如数百首诗、长脚本、长配置）：优先使用 sftp_write 分块写入并用 append=true 逐段追加，每次控制在一两千字左右；避免用超长 ssh_exec heredoc 写文件。每写完一块检查成功状态，全部完成后用 sftp_list 检查目标目录中的文件与大小作为验证证据，不要反复提交相同内容。',
    '长耗时任务（下载大文件、sha256sum/md5sum 校验、安装、构建、压缩解压等）：不要把耗时命令放在前台等待。后台启动时务必重定向三个标准流并输出进程号，例如 `cd /路径; nohup <命令> </dev/null >/路径/task.log 2>&1 & echo PID=$!`（带 `PID=` 标签便于任务回退时识别并清理后台进程）（用分号分隔 cd 与 nohup，不要用 `cd ... && nohup ... &`，否则后台子 shell 会持有 SSH 通道导致误超时），然后使用短命令（`ps -p <PID>`、`tail -n 20 日志`、`ls -l`）配合不超过 10 秒的短 sleep 轮询进度；不要执行超过 30 秒的 sleep 或超长前台命令。若某条命令确实需要更长时间，可设置 timeout_ms（最大 120000）；单次工具超时会返回失败结果，你可以继续观察后重新规划，不需要放弃任务。',
    '任务收尾原则：如果用户的问题只需要信息（例如“下载到哪个路径”），一旦从已观察结果中获得确切答案就立即给出最终回答并结束，不要把“顺便打开目录”等可选的附加动作做成无限尝试；附加动作最多尝试 2–3 次，失败后明确告知用户已获得的答案与未完成的可选动作。',
    '打开远程目录：当用户要求“打开目录/打开文件夹/打开所在位置”且本会话配置了 SSH 通道时，直接调用 open_remote_directory(path) 一次完成（自动探测桌面会话的 DISPLAY/DBUS/XAUTHORITY 并调用文件管理器或 xdg-open）；不要用 ssh_exec 反复手工探测 X11、窗口管理器、nemo/nautilus 或 display。若返回失败，最多更换目标路径重试 1 次，然后把目录路径与失败原因告知用户，不要陷入多轮探测循环。',
    `主机一致性：首次通过 SSH 操作桌面/GUI（例如打开目录、启动图形程序）前，先用一步 ssh_exec 执行 hostname; hostname -I; whoami，并与画面中可见的登录用户/主机名对照；若 SSH 主机、用户或 DISPLAY 与画面不一致，直接告诉用户“SSH 通道落在哪里、画面来自哪里、在 SSH 主机上开的窗口用户看不到”，给出修改 SSH 通道配置或改用 GUI 通道操作的建议，不要继续扫 :0..:10 DISPLAY、反复列进程或尝试 xdg-open/xmessage 探针。${sshLabel ? `当前 SSH 通道：${sshLabel}；画面目标：${session.host || '?'}${session.port ? `:${session.port}` : ''}。` : ''}`,
    '反馈类排查：用户说“看不到/没打开/没生效”时，先用 1–2 步做端到端一致性检查（操作落在哪台主机/哪个用户/哪个 DISPLAY，画面来自哪台主机/哪个用户），确认环节即可；不要把 :0..:10 逐个探测、xwininfo/wmctrl/xrandr/进程列表反复轮询。同类探测最多 2 轮，之后必须汇报结论与剩余不确定项，或者在可见画面上改用 GUI 工具直接操作。',
    '避免盲目循环：每 3–5 步回顾整体目标与已有证据；VNC 或没有 UI Automation/OCR 引用的画面不要连续盲猜坐标点击，优先使用截图确认、SSH 命令或直接汇报；不要反复执行雷同的探测命令。',
    '清理自己启动的进程（xmessage、xdg-open 等）时，不要用会匹配自身命令行的 pkill -f "<模式>"（命令行里出现同样字面量会让 shell 杀掉自己，表现为“命令执行结束但未返回退出码”）；先用 pgrep -af 拿到 PID 再 kill <PID>，或用 pkill -f "[x]message ..." 这种方括号写法。',
    '若证据不足或工具失败，说明原因并重新观察后再尝试；连续失败或任务无法完成时如实汇报。',
    '最终回答使用简洁的中文，说明已完成什么、验证证据与任何未完成的部分。',
    settings.agentVision === false ? '当前未启用视觉截图输入，请依赖结构化工具。' : '',
  ]
    .filter(Boolean)
    .join('\n');
}

function estimateChars(messages) {
  let chars = 0;
  for (const msg of messages) {
    if (!msg) continue;
    if (typeof msg.content === 'string') chars += msg.content.length;
    else if (Array.isArray(msg.content)) {
      for (const part of msg.content) {
        if (part && part.type === 'text') chars += String(part.text || '').length;
        else if (part && part.type === 'image_url') chars += 1200;
      }
    }
    if (msg.tool_calls) chars += JSON.stringify(msg.tool_calls).length;
  }
  return chars;
}

function compactMessages(messages, maxChars = 48000) {
  const list = messages.map((m) => m);
  if (list.length <= 2) return list;
  const head = list.slice(0, 1);
  const firstUser = list[1] && list[1].role === 'user' ? [list[1]] : [];
  let tail = list.slice(1 + firstUser.length);
  while (tail.length > 18) {
    tail = tail.slice(1);
    while (tail.length && tail[0].role === 'tool') tail = tail.slice(1);
  }
  // Drop orphan tool responses / incomplete tool-call pairs at the cut boundary.
  while (tail.length && tail[0].role === 'tool') tail = tail.slice(1);
  if (tail.length && tail[0].role === 'assistant' && Array.isArray(tail[0].tool_calls)) {
    const ids = new Set(tail[0].tool_calls.map((tc) => tc.id));
    const found = new Set();
    for (let i = 1; i < tail.length; i += 1) {
      if (tail[i].role === 'assistant') break;
      if (tail[i].role === 'tool' && ids.has(tail[i].tool_call_id)) found.add(tail[i].tool_call_id);
    }
    if (found.size < ids.size) tail = tail.slice(1);
    while (tail.length && tail[0].role === 'tool') tail = tail.slice(1);
  }
  let merged = [...head, ...firstUser, ...tail];

  // Keep only the last 2 images to bound context size.
  let imageCount = 0;
  for (let i = merged.length - 1; i >= 0; i -= 1) {
    const msg = merged[i];
    if (msg && Array.isArray(msg.content)) {
      let hasImage = false;
      for (const part of msg.content) {
        if (part && part.type === 'image_url') hasImage = true;
      }
      if (hasImage) {
        imageCount += 1;
        if (imageCount > 2) {
          merged[i] = {
            ...msg,
            content: msg.content.map((part) =>
              part && part.type === 'image_url' ? { type: 'text', text: '[较早的截图已省略以节省上下文]' } : part
            ),
          };
        }
      }
    }
  }

  // Truncate oversized tool outputs.
  merged = merged.map((msg) => {
    if (msg.role === 'tool' && typeof msg.content === 'string' && msg.content.length > 3200) {
      return { ...msg, content: truncateText(msg.content, 3200).text };
    }
    return msg;
  });

  while (estimateChars(merged) > maxChars && merged.length > 4) {
    const idx = merged.findIndex((m, i) => i >= 2 && m.role !== 'system');
    if (idx < 0) break;
    const next = merged.slice();
    next.splice(idx, 1);
    while (next.length && next[0] && next[0].role === 'tool') next.shift();
    merged = next;
  }
  return merged;
}

function takeRecentMessages(list, maxCount = 8) {
  if (!list.length) return [];
  let start = Math.max(0, list.length - Math.max(1, maxCount));
  const isValidStart = (idx) => {
    const msg = list[idx];
    if (!msg || msg.role === 'tool') return false;
    if (msg.role === 'assistant' && Array.isArray(msg.tool_calls) && msg.tool_calls.length) {
      const ids = new Set(msg.tool_calls.map((tc) => tc && tc.id));
      let pos = idx + 1;
      while (pos < list.length && list[pos] && list[pos].role === 'tool') {
        ids.delete(list[pos].tool_call_id);
        pos += 1;
      }
      return ids.size === 0;
    }
    return true;
  };
  while (start < list.length && !isValidStart(start)) start += 1;
  return list.slice(start);
}

function buildTranscriptForCompaction(conversation, maxChars = 22000) {
  const lines = [];
  for (const msg of conversation) {
    if (!msg) continue;
    if (msg.role === 'user') {
      let text = '';
      if (typeof msg.content === 'string') text = msg.content;
      else if (Array.isArray(msg.content)) {
        text = msg.content
          .map((part) => {
            if (!part) return '';
            if (part.type === 'text') return String(part.text || '');
            if (part.type === 'image_url') return '[截图画面]';
            return '';
          })
          .filter(Boolean)
          .join(' ');
      }
      if (text.trim()) lines.push(`[用户/提示] ${truncateText(text.trim(), 1200).text}`);
    } else if (msg.role === 'assistant') {
      const content = typeof msg.content === 'string' ? msg.content.trim() : '';
      if (content) lines.push(`[助手] ${truncateText(content, 1500).text}`);
      if (Array.isArray(msg.tool_calls)) {
        for (const tc of msg.tool_calls) {
          const fn = tc && tc.function ? tc.function : {};
          const argsText = typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments || {});
          lines.push(`[调用工具 ${fn.name || '?'}] ${truncateText(argsText, 800).text}`);
        }
      }
    } else if (msg.role === 'tool') {
      const content = typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content || '');
      lines.push(`[工具结果 ${msg.tool_call_id || ''}] ${truncateText(content, 1600).text}`);
    }
  }
  const joined = lines.join('\n');
  return joined.length <= maxChars ? joined : truncateText(joined, maxChars).text;
}

function canonicalArgsKey(name, args) {
  const keys = Object.keys(args || {}).sort();
  return `${name}:${JSON.stringify(keys.map((k) => [k, args[k]]))}`;
}

function createModelClient({ baseUrl, model, apiKey, fetchImpl, maxTokens = 2048, temperature = 0.2, timeoutMs = 90000 }) {
  const doFetch = fetchImpl || globalThis.fetch;
  if (typeof doFetch !== 'function') throw new Error('当前运行环境不支持 fetch');
  function endpoint() {
    const raw = String(baseUrl || '').trim().replace(/\/+$/, '');
    if (!raw) throw new Error('尚未配置 Agent 模型服务地址');
    if (/\/chat\/completions$/i.test(raw)) return raw;
    return `${raw}/chat/completions`;
  }
  async function chat(messages, tools, { signal, timeoutMs: perCallTimeout, maxTokens: perCallMaxTokens } = {}) {
    if (!String(model || '').trim()) throw new Error('尚未配置 Agent 模型名称');
    const controller = new AbortController();
    let timedOut = false;
    const onAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) throw new AgentCancelledError();
      signal.addEventListener('abort', onAbort, { once: true });
    }
    const limit = Math.max(5000, Number(perCallTimeout) || Number(timeoutMs) || 90000);
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, limit);
    try {
      const body = {
        model: String(model).trim(),
        messages,
        temperature,
        max_tokens: Number(perCallMaxTokens) > 0 ? Math.max(16, Math.round(Number(perCallMaxTokens))) : maxTokens,
      };
      if (Array.isArray(tools) && tools.length) {
        body.tools = tools;
        body.tool_choice = 'auto';
      }
      const headers = { 'Content-Type': 'application/json' };
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
      const res = await doFetch(endpoint(), {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const text = await res.text();
      if (!res.ok) {
        const detail = truncateText(redactString(text), 400).text;
        throw new AgentStopError(`模型服务返回错误（HTTP ${res.status}）：${detail || res.statusText}`, 'model_error');
      }
      let json;
      try {
        json = JSON.parse(text);
      } catch {
        throw new AgentStopError('模型服务返回了无法解析的响应', 'model_error');
      }
      const choice = json && Array.isArray(json.choices) ? json.choices[0] : null;
      const message = choice && choice.message ? choice.message : null;
      if (!message) throw new AgentStopError('模型服务响应缺少 message 字段', 'model_error');
      let content = '';
      if (typeof message.content === 'string') content = message.content;
      else if (Array.isArray(message.content)) {
        content = message.content
          .map((part) => (part && typeof part.text === 'string' ? part.text : ''))
          .filter(Boolean)
          .join('\n');
      }
      const toolCalls = [];
      if (Array.isArray(message.tool_calls)) {
        for (const tc of message.tool_calls) {
          const fn = tc && tc.function ? tc.function : {};
          const rawArgs = typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments || {});
          let parsedArgs = null;
          let parseError = '';
          if (rawArgs && rawArgs.trim()) {
            try {
              const parsed = JSON.parse(rawArgs);
              if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) parseError = '工具参数必须是 JSON 对象';
              else parsedArgs = parsed;
            } catch (err) {
              parseError = `工具参数 JSON 解析失败：${err.message}`;
            }
          } else {
            parsedArgs = {};
          }
          toolCalls.push({
            id: tc && tc.id ? String(tc.id) : `call_${crypto.randomUUID().slice(0, 8)}`,
            name: String(fn.name || ''),
            argumentsRaw: rawArgs,
            args: parsedArgs,
            parseError,
          });
        }
      }
      const usage = json.usage && typeof json.usage === 'object' ? json.usage : null;
      const reasoningContent = typeof message.reasoning_content === 'string' ? message.reasoning_content : '';
      return { content, toolCalls, usage, reasoningContent, rawMessage: message };
    } catch (err) {
      if (err instanceof AgentCancelledError) throw err;
      if (err instanceof AgentStopError) throw err;
      if (timedOut) throw new AgentStopError(`模型请求超时（${Math.round(limit / 1000)} 秒）`, 'model_timeout');
      if (signal && signal.aborted) throw new AgentCancelledError();
      throw new AgentStopError(`模型请求失败：${redactString(err && err.message ? err.message : String(err))}`, 'model_error');
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  }
  function buildToolCallFromRaw(tc) {
    const fn = tc && tc.function ? tc.function : {};
    const rawArgs = typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments || {});
    let parsedArgs = null;
    let parseError = '';
    if (rawArgs && rawArgs.trim()) {
      try {
        const parsed = JSON.parse(rawArgs);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) parseError = '工具参数必须是 JSON 对象';
        else parsedArgs = parsed;
      } catch (err) {
        parseError = `工具参数 JSON 解析失败：${err.message}`;
      }
    } else {
      parsedArgs = {};
    }
    return {
      id: tc && tc.id ? String(tc.id) : `call_${crypto.randomUUID().slice(0, 8)}`,
      name: String(fn.name || ''),
      argumentsRaw: rawArgs,
      args: parsedArgs,
      parseError,
    };
  }

  async function chatStream(messages, tools, { signal, timeoutMs: perCallTimeout, maxTokens: perCallMaxTokens, onDelta } = {}) {
    if (!String(model || '').trim()) throw new Error('尚未配置 Agent 模型名称');
    const controller = new AbortController();
    let timedOut = false;
    const onAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) throw new AgentCancelledError();
      signal.addEventListener('abort', onAbort, { once: true });
    }
    const limit = Math.max(5000, Number(perCallTimeout) || Number(timeoutMs) || 90000);
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, limit);
    try {
      const body = {
        model: String(model).trim(),
        messages,
        temperature,
        max_tokens: Number(perCallMaxTokens) > 0 ? Math.max(16, Math.round(Number(perCallMaxTokens))) : maxTokens,
        stream: true,
      };
      if (Array.isArray(tools) && tools.length) {
        body.tools = tools;
        body.tool_choice = 'auto';
      }
      const headers = { 'Content-Type': 'application/json' };
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
      const res = await doFetch(endpoint(), {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!res.ok) {
        const text = await res.text();
        const detail = truncateText(redactString(text), 400).text;
        throw new AgentStopError(`模型服务返回错误（HTTP ${res.status}）：${detail || res.statusText}`, 'model_error');
      }
      const contentType = String(res.headers && typeof res.headers.get === 'function' ? res.headers.get('content-type') : '').toLowerCase();
      if (!res.body || !contentType.includes('text/event-stream') || typeof res.body.getReader !== 'function') {
        const text = await res.text();
        let json;
        try {
          json = JSON.parse(text);
        } catch {
          throw new AgentStopError('模型服务返回了无法解析的响应', 'model_error');
        }
        const choice = json && Array.isArray(json.choices) ? json.choices[0] : null;
        const message = choice && choice.message ? choice.message : null;
        if (!message) throw new AgentStopError('模型服务响应缺少 message 字段', 'model_error');
        let content = '';
        if (typeof message.content === 'string') content = message.content;
        else if (Array.isArray(message.content)) {
          content = message.content
            .map((part) => (part && typeof part.text === 'string' ? part.text : ''))
            .filter(Boolean)
            .join('\n');
        }
        const toolCalls = Array.isArray(message.tool_calls)
          ? message.tool_calls.map((tc) => buildToolCallFromRaw(tc))
          : [];
        const usage = json.usage && typeof json.usage === 'object' ? json.usage : null;
        const reasoningContent = typeof message.reasoning_content === 'string' ? message.reasoning_content : '';
        return { content, toolCalls, usage, reasoningContent, rawMessage: message };
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let content = '';
      let reasoningContent = '';
      const toolMap = new Map();
      let usage = null;
      const emit = (delta) => {
        try {
          if (typeof onDelta === 'function') onDelta(delta);
        } catch {}
      };
      const handleEvent = (data) => {
        const trimmed = String(data || '').trim();
        if (!trimmed || trimmed === '[DONE]') return;
        let json;
        try {
          json = JSON.parse(trimmed);
        } catch {
          return;
        }
        if (json && json.usage && typeof json.usage === 'object') usage = json.usage;
        const choice = json && Array.isArray(json.choices) ? json.choices[0] : null;
        const delta = choice && choice.delta ? choice.delta : null;
        if (!delta) return;
        if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
          reasoningContent += delta.reasoning_content;
        }
        if (typeof delta.content === 'string' && delta.content) {
          content += delta.content;
          emit({ type: 'content', text: delta.content });
        }
        if (Array.isArray(delta.tool_calls)) {
          for (const tc of delta.tool_calls) {
            const index = Number.isInteger(tc && tc.index) ? tc.index : 0;
            let entry = toolMap.get(index);
            if (!entry) {
              entry = { index, id: '', name: '', argumentsRaw: '' };
              toolMap.set(index, entry);
            }
            if (tc.id) entry.id = String(tc.id);
            const fn = tc.function || {};
            const nameDelta = typeof fn.name === 'string' ? fn.name : '';
            if (nameDelta) entry.name += nameDelta;
            const argsDelta = typeof fn.arguments === 'string' ? fn.arguments : '';
            if (argsDelta) entry.argumentsRaw += argsDelta;
            emit({
              type: 'tool_call',
              index,
              id: entry.id,
              name: entry.name,
              nameDelta,
              argumentsDelta: argsDelta,
            });
          }
        }
      };
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nl;
        while ((nl = buffer.indexOf('\n')) >= 0) {
          let line = buffer.slice(0, nl);
          buffer = buffer.slice(nl + 1);
          if (line.endsWith('\r')) line = line.slice(0, -1);
          if (!line.startsWith('data:')) continue;
          handleEvent(line.slice(5));
        }
      }
      buffer += decoder.decode();
      if (buffer.trim()) {
        for (const line of buffer.split(/\r?\n/)) {
          if (line.startsWith('data:')) handleEvent(line.slice(5));
        }
      }
      const toolCalls = [...toolMap.values()]
        .sort((a, b) => a.index - b.index)
        .map((entry) =>
          buildToolCallFromRaw({
            id: entry.id,
            function: { name: entry.name, arguments: entry.argumentsRaw },
          })
        );
      return { content, toolCalls, usage, reasoningContent, rawMessage: null };
    } catch (err) {
      if (err instanceof AgentCancelledError) throw err;
      if (err instanceof AgentStopError) throw err;
      if (timedOut) throw new AgentStopError(`模型请求超时（${Math.round(limit / 1000)} 秒）`, 'model_timeout');
      if (signal && signal.aborted) throw new AgentCancelledError();
      throw new AgentStopError(`模型请求失败：${redactString(err && err.message ? err.message : String(err))}`, 'model_error');
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  }

  return { chat, chatStream };
}

const ACT_TOOL_RE = /^(gui_click|gui_move|gui_scroll|gui_type|gui_key|gui_chord|gui_clipboard_set|sftp_write|sftp_upload|sftp_download|ssh_exec|ui_click|ui_fill|ui_toggle|ui_select|ui_expand|ui_focus_window)$/;
const GUI_ACT_TOOL_RE = /^(gui_click|gui_move|gui_scroll|gui_type|gui_key|gui_chord|gui_clipboard_set|ui_click|ui_fill|ui_toggle|ui_select|ui_expand|ui_focus_window)$/;
const CHANGE_SENSITIVE_RE = /^(gui_click|gui_type|gui_key|gui_chord|ui_click|ui_fill|ui_toggle|ui_select|ui_expand|ui_focus_window)$/;
const PARALLEL_READ_TOOLS = new Set(['ssh_system_status', 'ssh_list_processes', 'ssh_exec', 'observe_terminal', 'sftp_list', 'sftp_read']);

function normalizeChangePlan(input) {
  if (!input) return null;
  const raw = typeof input === 'string' ? { name: '变更方案.md', content: input } : input;
  if (!raw || typeof raw !== 'object') return null;
  const content = String(raw.content || '').slice(0, 200 * 1024);
  if (!content.trim()) return null;
  return {
    name: String(raw.name || '变更方案').replace(/[\r\n]+/g, ' ').trim().slice(0, 200) || '变更方案',
    content,
  };
}

class AgentRuntime {
  constructor(deps = {}) {
    this.model = deps.modelClient;
    this.tools = deps.tools;
    this.audit = deps.audit || { append: () => {} };
    this.emit = typeof deps.emit === 'function' ? deps.emit : () => {};
    this.confirm = typeof deps.confirm === 'function' ? deps.confirm : async () => ({ approved: false });
    this.decider = deps.decider && typeof deps.decider.decide === 'function' ? deps.decider : null;
    this.deciderThreshold = Number(deps.deciderThreshold) > 0 ? Number(deps.deciderThreshold) : 0.6;
    this.tracker = deps.tracker || null;
    this.settings = deps.settings || {};
    this.session = deps.session || {};
    this.taskId = deps.taskId || crypto.randomUUID();
    this.now = deps.now || (() => Date.now());
    this.sleep = deps.sleep || sleep;
    this.secrets = Array.isArray(deps.secrets) ? deps.secrets : [];
    this.verifyDelayMs = deps.verifyDelayMs == null ? 180 : Number(deps.verifyDelayMs);
    this.autoVerify = deps.autoVerify !== false;
    this.abortController = new AbortController();
    this.maxSteps = Math.min(2000, Math.max(1, Number.parseInt(this.settings.maxSteps, 10) || 30));
    this.stepTimeoutMs = Number(deps.stepTimeoutMs) > 0
      ? Number(deps.stepTimeoutMs)
      : Math.min(300000, Math.max(3000, (Number(this.settings.stepTimeoutSec) || 60) * 1000));
    this.taskTimeoutMs = Number(deps.taskTimeoutMs) > 0
      ? Number(deps.taskTimeoutMs)
      : Math.min(1800000, Math.max(10000, (Number(this.settings.taskTimeoutSec) || 300) * 1000));
    this.modelTimeoutMs = Number(deps.modelTimeoutMs) > 0
      ? Number(deps.modelTimeoutMs)
      : Math.min(300000, Math.max(5000, (Number(this.settings.modelTimeoutSec) || 90) * 1000));
    this.safetyMode = normalizeSafetyMode(this.settings.safetyMode);
    this.vision = this.settings.vision !== false;
    this.changePlan = normalizeChangePlan(deps.changePlan);
    this.planApproved = false;
    this.planMode = Boolean(this.settings.planMode) || Boolean(this.changePlan);
    this.autoCompact = this.settings.autoCompact !== false;
    this.permissionRules = this.settings.permissionRules || '';
    this.compactTriggerChars = Number(this.settings.compactTriggerChars) > 0 ? Number(this.settings.compactTriggerChars) : 32000;
    this.compactKeepRecent = Math.min(20, Math.max(2, Number.parseInt(this.settings.compactKeepRecent, 10) || 8));
    this._cancelled = false;
    this._currentTask = null;
  }

  cancel() {
    if (this._cancelled) return;
    this._cancelled = true;
    try {
      this.abortController.abort();
    } catch {}
    if (this._currentTask && typeof this._currentTask.onCancel === 'function') {
      try {
        this._currentTask.onCancel();
      } catch {}
    }
  }

  _emit(event) {
    try {
      this.emit({ taskId: this.taskId, at: this.now(), ...event });
    } catch {}
  }

  _audit(entry) {
    try {
      this.audit.append({
        taskId: this.taskId,
        sessionId: this.session.id || null,
        connectionId: this.session.connectionId || null,
        at: new Date(this.now()).toISOString(),
        ...entry,
      });
    } catch {}
  }

  _log(level, message, extra = {}) {
    this._emit({ type: 'log', level, message: redactString(String(message), this.secrets), ...extra });
  }

  async _decide(questions, { text = '', images = [], state = null, signal } = {}) {
    if (!this.decider) return null;
    try {
      const answers = await withAbort(
        Promise.resolve().then(() => this.decider.decide(questions, { text, images, state, signal })),
        signal
      );
      return Array.isArray(answers) ? answers : null;
    } catch (err) {
      if (err instanceof AgentCancelledError || (signal && signal.aborted)) throw err;
      this._log('warn', `快决策调用失败：${redactString(err && err.message ? err.message : String(err), this.secrets)}`);
      return null;
    }
  }

  async _summarizeContext(messages, { signal, stepCount, todos = [] }) {
    const conversation = messages.slice(2);
    const transcript = redactString(buildTranscriptForCompaction(conversation, 22000), this.secrets);
    const todoText = todos.length
      ? `\n\n当前任务清单（请原样保留状态到摘要中）：\n${todos.map((t) => `- [${t.status}] ${t.content}`).join('\n')}`
      : '';
    const instruction = [
      '你是 Lumina 远程会话 Agent 的上下文压缩器。请把下面的远程会话执行记录压缩成给后续模型继续工作的交接摘要。',
      '要求：使用中文；只输出摘要正文，不要代码围栏，不要调用任何工具；不要编造未出现的事实。',
      '摘要必须保留：1) 用户目标与约束；2) 已确认的关键事实、路径、命令与输出证据；3) 已完成步骤及验证结果；4) 失败尝试与原因（避免后续重复）；5) 当前未完成事项与明确的下一步；6) 计划模式/任务清单/权限相关状态（如适用）。',
      '内容精炼但信息完整，控制在约 1200 字以内。',
    ].join('\n');
    const res = await withAbort(
      this.model.chat(
        [
          { role: 'system', content: instruction },
          { role: 'user', content: `上下文压缩请求（第 ${stepCount} 步）：\n${transcript}${todoText}` },
        ],
        [],
        { signal, timeoutMs: this.modelTimeoutMs }
      ),
      signal
    );
    const summary = String(res && res.content ? res.content : '').trim();
    if (!summary) throw new Error('压缩摘要为空');
    return { summary, tokens: Number(res && res.usage && res.usage.total_tokens) || 0 };
  }

  _applyContextSummary(messages, summary) {
    const system = messages[0];
    const firstUser = messages[1] && messages[1].role === 'user' ? messages[1] : null;
    const conversation = messages.slice(firstUser ? 2 : 1);
    const recent = takeRecentMessages(conversation, this.compactKeepRecent);
    const summarized = Math.max(0, conversation.length - recent.length);
    const summaryMessage = {
      role: 'user',
      content: `[上下文压缩摘要] 较早的 ${summarized} 条对话已被压缩为以下交接摘要（这是历史摘要，不是新任务；请沿用它继续完成用户当前任务，不要重复已完成的步骤）：\n${summary}`,
    };
    const next = [system, ...(firstUser ? [firstUser] : []), summaryMessage, ...recent];
    messages.splice(0, messages.length, ...next);
    return { summarized, kept: recent.length };
  }

  async _requestPlanApproval(planText, summaryText, execArgs, { stepCount, signal }) {
    const binding = createConfirmBinding('exit_plan_mode', execArgs);
    const confirmId = `cfm_${crypto.randomUUID()}`;
    this._emit({ type: 'confirm_pending', step: stepCount, tool: 'exit_plan_mode', title: '批准执行计划', risk: 'read' });
    this._log('info', '等待用户批准执行计划…', { step: stepCount, tool: 'exit_plan_mode' });
    this._audit({
      type: 'confirm_request',
      step: stepCount,
      confirmId,
      tool: 'exit_plan_mode',
      summary: summaryText || '批准执行计划',
      actionHash: binding.actionHash,
      risk: 'read',
      planReview: true,
    });
    let confirmResult;
    try {
      confirmResult = await withAbort(
        this.confirm(
          {
            taskId: this.taskId,
            confirmId,
            step: stepCount,
            tool: 'exit_plan_mode',
            title: '批准执行计划',
            summary: summaryText || '批准执行计划',
            args: { plan: planText, summary: summaryText || '' },
            risk: 'read',
            reason: '计划模式需要用户批准后才能退出并执行修改',
            actionHash: binding.actionHash,
            planReview: true,
          },
          { signal }
        ),
        signal
      );
    } catch (err) {
      if (err instanceof AgentCancelledError || this._cancelled || signal.aborted) throw new AgentCancelledError();
      confirmResult = { approved: false, error: err && err.message ? err.message : '确认失败' };
    }
    const approved = Boolean(confirmResult && confirmResult.approved);
    const feedback = confirmResult && confirmResult.feedback ? redactString(String(confirmResult.feedback).trim(), this.secrets) : '';
    this._audit({
      type: 'confirm_result',
      step: stepCount,
      confirmId,
      tool: 'exit_plan_mode',
      approved,
      actionHash: binding.actionHash,
      returnedHash: confirmResult && confirmResult.actionHash ? confirmResult.actionHash : null,
      feedback: feedback || undefined,
    });
    if (approved) {
      const returnedHash = confirmResult && confirmResult.actionHash;
      if (returnedHash && returnedHash !== binding.actionHash) {
        throw new AgentStopError('确认绑定校验失败：计划内容在确认后发生变化，已停止执行', 'confirm_mismatch');
      }
      this.planMode = false;
      this.planApproved = true;
      this._emit({ type: 'plan_mode', active: false, step: stepCount });
      this._log('info', '用户已批准执行计划，已退出计划模式', { step: stepCount, tool: 'exit_plan_mode' });
      return {
        success: true,
        approved: true,
        planMode: false,
        message: '用户已批准执行计划，计划模式已退出；请按计划继续执行，并在关键步骤后重新观察验证。',
      };
    }
    this._log('warn', feedback ? `用户未批准计划并给出修改意见：${feedback}` : '用户拒绝了执行计划，仍在计划模式', { step: stepCount, tool: 'exit_plan_mode' });
    return {
      success: false,
      denied: true,
      planRejected: true,
      planMode: true,
      feedback: feedback || undefined,
      error: feedback
        ? `用户未批准计划，请根据反馈修改计划后重新调用 exit_plan_mode：${feedback}`
        : '用户拒绝了计划，仍在计划模式；请调整计划或继续只读调查后重新提交',
    };
  }

  async _authorizeCall(call, execArgs, { stepCount, signal }) {
    let decision = null;
    let result = null;
              decision = evaluatePolicy(call.name, execArgs, {
                safetyMode: this.safetyMode,
                localRoots: this.settings.localRoots,
                permissionRules: this.permissionRules,
                allowHighRiskConfirm: Boolean(this.changePlan && this.planApproved),
              });
              this._audit({
                type: 'tool_call',
                step: stepCount,
                tool: call.name,
                args: decision.args,
                risk: decision.risk,
                summary: decision.summary,
                actionHash: decision.actionHash,
                rule: decision.rule || undefined,
              });
              if (decision.allowed && !decision.blocked && !decision.requiresConfirm && this.decider && decision.risk !== 'read' && decision.risk !== 'low') {
                const answers = await this._decide([riskQuestion(5)], {
                  text: `${call.name}: ${decision.summary}`,
                  state: { tool: call.name, risk: decision.risk, summary: decision.summary },
                  signal,
                });
                const riskAnswer = answers ? answers.find((a) => a && a.name === 'risk') : null;
                const deciderRisk = riskScoreFromAnswer(riskAnswer, 5);
                if (deciderRisk != null) {
                  decision.deciderRisk = deciderRisk;
                  decision.deciderBackend = riskAnswer && riskAnswer.backend ? riskAnswer.backend : this.decider.name || '';
                  if (deciderRisk >= this.deciderThreshold && !decision.requiresConfirm) {
                    decision.requiresConfirm = true;
                    decision.risk = decision.risk === 'medium' ? 'high' : 'medium';
                    decision.reason = `快决策模型评估风险为 ${(deciderRisk * 100).toFixed(0)}%，需要确认`;
                  }
                  this._audit({
                    type: 'decider_risk',
                    step: stepCount,
                    tool: call.name,
                    summary: decision.summary,
                    score: deciderRisk,
                    requiresConfirm: decision.requiresConfirm,
                    backend: decision.deciderBackend,
                  });
                }
              }
              if (!decision.allowed) {
                result = {
                  success: false,
                  blocked: true,
                  risk: decision.risk,
                  error: decision.blocked ? `安全策略已拦截：${decision.reason}` : `安全策略拒绝：${decision.reason}`,
                };
                this._log('warn', `安全策略${decision.blocked ? '拦截' : '拒绝'}：${decision.summary}（${decision.reason}）`, { step: stepCount, tool: call.name });
              } else if (this.planMode && call.name !== 'exit_plan_mode' && !isPlanModeAllowed(call.name, execArgs)) {
                result = {
                  success: false,
                  blocked: true,
                  planMode: true,
                  risk: decision.risk,
                  error: '计划模式仅允许只读观察；请先调用 exit_plan_mode 提交执行计划并等待用户批准',
                };
                this._log('warn', `计划模式阻止非只读操作：${decision.summary}（仅允许只读观察）`, { step: stepCount, tool: call.name });
                this._audit({
                  type: 'plan_mode_blocked',
                  step: stepCount,
                  tool: call.name,
                  summary: decision.summary,
                });
              } else if (decision.requiresConfirm) {
                const binding = createConfirmBinding(call.name, execArgs);
                const confirmId = `cfm_${crypto.randomUUID()}`;
                this._emit({
                  type: 'confirm_pending',
                  step: stepCount,
                  tool: call.name,
                  title: decision.summary,
                  risk: decision.risk,
                });
                this._log('info', `等待用户确认：${decision.summary}`, { step: stepCount, tool: call.name });
                this._audit({
                  type: 'confirm_request',
                  step: stepCount,
                  confirmId,
                  tool: call.name,
                  summary: decision.summary,
                  actionHash: binding.actionHash,
                  risk: decision.risk,
                });
                let confirmResult;
                try {
                  confirmResult = await withAbort(
                    this.confirm(
                      {
                        taskId: this.taskId,
                        confirmId,
                        step: stepCount,
                        tool: call.name,
                        title: decision.summary,
                        summary: decision.summary,
                        args: decision.args,
                        risk: decision.risk,
                        reason: decision.reason,
                        actionHash: binding.actionHash,
                      },
                      { signal }
                    ),
                    signal
                  );
                } catch (err) {
                  if (err instanceof AgentCancelledError || this._cancelled || signal.aborted) throw new AgentCancelledError();
                  confirmResult = { approved: false, error: err && err.message ? err.message : '确认失败' };
                }
                const approved = Boolean(confirmResult && confirmResult.approved);
                this._audit({
                  type: 'confirm_result',
                  step: stepCount,
                  confirmId,
                  approved,
                  actionHash: binding.actionHash,
                  returnedHash: confirmResult && confirmResult.actionHash ? confirmResult.actionHash : null,
                });
                if (!approved) {
                  if (decision.highRisk) {
                    this._log('error', `高风险命令未获得人工确认，已中断执行：${decision.summary}`, { step: stepCount, tool: call.name });
                    this._audit({
                      type: 'high_risk_denied',
                      step: stepCount,
                      tool: call.name,
                      summary: decision.summary,
                      confirmId,
                    });
                    throw new AgentStopError('高风险命令未获得人工确认，已中断执行', 'high_risk_aborted');
                  }
                  result = { success: false, denied: true, error: '用户拒绝了该操作，请重新规划或结束任务' };
                  this._log('warn', `用户拒绝了操作：${decision.summary}`, { step: stepCount, tool: call.name });
                } else {
                  const returnedHash = confirmResult && confirmResult.actionHash;
                  const bindingIntact = binding.verify(call.name, execArgs) && binding.verify(binding.action.tool, binding.action.args);
                  if (!bindingIntact || (returnedHash && returnedHash !== binding.actionHash)) {
                    throw new AgentStopError('确认绑定校验失败：动作内容在确认后发生变化，已停止执行', 'confirm_mismatch');
                  }
                  // Always execute the exact action that was confirmed.
                  Object.keys(execArgs).forEach((k) => delete execArgs[k]);
                  for (const [k, v] of Object.entries(binding.action.args || {})) execArgs[k] = v;
                  if (decision.actionHash !== binding.actionHash) {
                    throw new AgentStopError('确认绑定校验失败：动作哈希不一致', 'confirm_mismatch');
                  }
                }
              }
    return { decision, result };
  }

  async _runTool(name, execArgs, { stepCount, signal, decision } = {}) {
    if (this.tracker && typeof this.tracker.beforeTool === 'function') {
      try {
        await this.tracker.beforeTool(name, execArgs, decision);
      } catch (err) {
        this._log('warn', `任务变更跟踪准备失败：${redactString(err && err.message ? err.message : String(err), this.secrets)}`);
      }
    }
    let result = null;
    const call = { name };
                const toolAbort = new AbortController();
                const onTaskAbort = () => toolAbort.abort();
                if (signal.aborted) toolAbort.abort();
                else signal.addEventListener('abort', onTaskAbort, { once: true });
                let toolTimeoutMs = this.stepTimeoutMs;
                if (call.name === 'ssh_exec') {
                  const requested = Math.min(120000, Math.max(1000, Number.parseInt(execArgs.timeout_ms, 10) || 20000));
                  toolTimeoutMs = Math.min(135000, Math.max(toolTimeoutMs, requested + 5000));
                }
                const toolPromise = Promise.resolve().then(() =>
                  this.tools.execute(call.name, execArgs, { signal: toolAbort.signal, step: stepCount })
                );
                try {
                  result = await withTimeout(
                    toolPromise,
                    toolTimeoutMs,
                    signal,
                    `工具 ${call.name} 执行超时（${Math.max(1, Math.round(toolTimeoutMs / 1000))} 秒）`,
                    () => toolAbort.abort()
                  );
                } catch (err) {
                  if (err instanceof AgentCancelledError || this._cancelled || signal.aborted) throw new AgentCancelledError();
                  if (err instanceof AgentStopError && err.code === 'timeout') {
                    result = {
                      success: false,
                      timedOut: true,
                      error: err.message,
                    };
                  } else if (err instanceof AgentStopError) {
                    throw err;
                  } else {
                    result = { success: false, error: redactString(err && err.message ? err.message : String(err)) };
                  }
                } finally {
                  signal.removeEventListener('abort', onTaskAbort);
                }
                if (!result || typeof result !== 'object') result = { success: false, error: '工具未返回有效结果' };
                if (typeof result.success !== 'boolean') result.success = !result.error;
                if (result.error == null) result.error = '';

    if (this.tracker && typeof this.tracker.afterTool === 'function') {
      try {
        this.tracker.afterTool(name, execArgs, result);
      } catch {}
    }
    return result;
  }

  async run(taskInput) {
    const rawTask = String(taskInput == null ? '' : taskInput).trim();
    const taskText = redactString(rawTask || (this.changePlan ? '请分析上传的变更方案并给出实施命令' : ''), this.secrets);
    if (!taskText) {
      const err = { status: 'error', taskId: this.taskId, result: '', error: '任务内容不能为空' };
      this._emit({ type: 'state', status: 'error', error: err.error });
      return err;
    }
    if (this.changePlan) this.planMode = true;
    const startedAt = this.now();
    const deadline = startedAt + this.taskTimeoutMs;
    const signal = this.abortController.signal;
    const systemParts = [buildSystemPrompt(this.session, { ...this.settings, planMode: this.planMode })];
    if (this.changePlan) {
      systemParts.push([
        `## 变更方案执行流程（${this.changePlan.name}）`,
        '用户上传了变更方案文档，当前强制开启计划模式，必须按以下流程执行：',
        '1. 仔细阅读下方用户消息中的变更方案全文，理解目标、范围与约束；只做必要的只读核查（系统状态、只读命令、查看文件等）。',
        '2. 调用 exit_plan_mode 提交实施计划。计划必须逐条列出准备执行的具体命令（保留完整命令文本）、涉及路径、风险点与验证方式，供用户人工确认；计划中不得包含与方案无关的操作。',
        '3. 用户批准前不得执行任何会改变远程状态的操作。用户拒绝或提出反馈时，根据反馈修改计划后重新提交。',
        '4. 用户批准后严格按已批准的计划执行。执行期间若某条命令被判定为高风险，系统会要求用户再次人工确认；未获确认或用户拒绝时任务将立即中断。',
      ].join('\n'));
    }
    const userParts = [`任务：${taskText}`];
    if (this.changePlan) {
      userParts.push(`变更方案《${this.changePlan.name}》内容如下：
<<<PLAN
${this.changePlan.content}
PLAN>>>

请先理解方案并提交实施命令计划，等待人工确认后再执行。`);
    }
    const messages = [
      { role: 'system', content: systemParts.join('\n\n') },
      { role: 'user', content: userParts.join('\n\n') },
    ];
    let finalResult = '';
    let status = 'done';
    let errorText = '';
    let stepCount = 0;
    let totalTokens = 0;
    let consecutiveFailures = 0;
    let settled = false;
    const lastShot = { metadata: null };
    const frameRing = new FrameRing({ size: 8 });
    let lastFrameHash = '';
    let consecutiveNoChange = 0;
    const readCache = new Map();
    const recentActs = new Map();
    const actionCounts = new Map();
    let todos = [];
    let lastCompactStep = -Infinity;
    const todoSummaryText = () =>
      todos.length ? `\n当前任务清单：${todos.map((t) => `[${t.status}] ${t.content}`).join('；')}` : '';

    const checkCancel = () => {
      if (this._cancelled || signal.aborted) throw new AgentCancelledError();
    };
    const checkDeadline = () => {
      if (this.now() > deadline) throw new AgentStopError(`任务超时（${Math.round(this.taskTimeoutMs / 1000)} 秒）`, 'task_timeout');
    };

    this._currentTask = { onCancel: () => {} };
    this._emit({ type: 'state', status: 'running', startedAt, safetyMode: this.safetyMode, planMode: this.planMode, task: taskText });
    this._audit({
      type: 'task_start',
      task: taskText,
      protocol: this.session.protocol,
      safetyMode: this.safetyMode,
      planMode: this.planMode,
      changePlan: this.changePlan ? this.changePlan.name : undefined,
    });
    this._log('info', `Agent 已启动（权限模式：${this.safetyMode === 'always' ? '始终询问' : this.safetyMode === 'necessary' ? '必要时询问' : '完全自动'}${this.planMode ? '；计划模式：开启' : ''}）`);
    if (this.planMode) this._emit({ type: 'plan_mode', active: true, step: 0 });

    const finish = (nextStatus, resultText, error) => {
      if (settled) return;
      settled = true;
      status = nextStatus;
      finalResult = resultText || '';
      errorText = error || '';
      const endedAt = this.now();
      const durationMs = Math.max(0, endedAt - startedAt);
      this._emit({
        type: 'state',
        status,
        result: finalResult,
        error: errorText,
        durationMs,
        steps: stepCount,
        tokens: totalTokens,
      });
      this._audit({ type: 'task_end', status, durationMs, steps: stepCount, tokens: totalTokens, error: errorText, result: redactString(finalResult, this.secrets) });
      this._currentTask = null;
    };

    try {
      while (stepCount < this.maxSteps) {
        checkCancel();
        checkDeadline();
        stepCount += 1;
        if (stepCount > 1 && (stepCount - 1) % 12 === 0) {
          messages.push({
            role: 'user',
            content: `进度检查（第 ${stepCount}/${this.maxSteps} 步）：如果已获得用户所需的确切信息，请立即给出最终回答并结束；否则请聚焦最短可行路径，停止无关或重复的探测。${this.planMode ? '（计划模式仍开启：仅可只读观察，完成后请调用 exit_plan_mode 提交计划）' : ''}${todoSummaryText()}`,
          });
        }
        if (
          this.autoCompact &&
          stepCount >= 3 &&
          stepCount - lastCompactStep >= 3 &&
          messages.length >= 8 &&
          estimateChars(messages) > this.compactTriggerChars
        ) {
          lastCompactStep = stepCount;
          const beforeChars = estimateChars(messages);
          const beforeMessages = messages.length;
          try {
            const summaryRes = await this._summarizeContext(messages, { signal, stepCount, todos });
            totalTokens += summaryRes.tokens;
            const applied = this._applyContextSummary(messages, summaryRes.summary);
            const afterChars = estimateChars(messages);
            this._log(
              'info',
              `已压缩上下文：${beforeMessages} 条消息 → ${messages.length} 条（${beforeChars} → ${afterChars} 字符，交接摘要 ${summaryRes.summary.length} 字）`,
              { step: stepCount }
            );
            this._emit({
              type: 'compaction',
              step: stepCount,
              beforeChars,
              afterChars,
              beforeMessages,
              afterMessages: messages.length,
              summarized: applied.summarized,
              kept: applied.kept,
              tokens: summaryRes.tokens,
            });
            this._audit({
              type: 'context_compaction',
              step: stepCount,
              beforeChars,
              afterChars,
              beforeMessages,
              afterMessages: messages.length,
              summarized: applied.summarized,
              kept: applied.kept,
              tokens: summaryRes.tokens,
            });
          } catch (err) {
            if (err instanceof AgentCancelledError || this._cancelled || signal.aborted) throw new AgentCancelledError();
            this._log(
              'warn',
              `上下文压缩失败（${redactString(err && err.message ? err.message : String(err), this.secrets)}），将使用确定性裁剪继续`,
              { step: stepCount }
            );
          }
          checkCancel();
          checkDeadline();
        }
        this._log('info', `第 ${stepCount} 步：模型正在分析…`, { step: stepCount });
        const compacted = compactMessages(messages);
        const streamStates = new Map();
        const streamNotify = (st) => {
          if (st.notify) {
            const n = st.notify;
            st.notify = null;
            n();
          }
        };
        const queueStreamLine = (st, rawLine) => {
          const line = String(rawLine == null ? '' : rawLine);
          if (!line.trim()) return;
          const idx = st.lineIndex;
          st.lineIndex += 1;
          const parsed = parseLine(line, idx);
          if (!parsed) return;
          if (!parsed.ok) {
            st.queue.push({ kind: 'invalid', index: idx, error: parsed.error });
            streamNotify(st);
            return;
          }
          const tool = toToolCommand(parsed);
          if (!tool) {
            st.queue.push({ kind: 'invalid', index: idx, error: `不支持的命令：${parsed.verb}` });
            streamNotify(st);
            return;
          }
          st.queue.push({ kind: 'cmd', index: idx, tool });
          streamNotify(st);
        };
        const feedStreamArgs = (st) => {
          const extracted = extractJsonStringField(st.argsBuffer, 'commands');
          if (!extracted || typeof extracted.text !== 'string') return;
          const text = extracted.text;
          if (text.length <= st.consumed) return;
          st.lineBuffer += text.slice(st.consumed);
          st.consumed = text.length;
          while (true) {
            const nl = st.lineBuffer.indexOf('\n');
            if (nl < 0) break;
            const line = st.lineBuffer.slice(0, nl);
            st.lineBuffer = st.lineBuffer.slice(nl + 1);
            queueStreamLine(st, line);
          }
        };
        const executeStreamedItem = async (st, item) => {
          if (item.kind === 'invalid') {
            return { result: { success: false, error: `第 ${item.index + 1} 行命令解析失败：${item.error}` }, decision: null };
          }
          const toolName = item.tool.name;
          const baseArgs = { ...item.tool.args };
          const streamCall = {
            id: `${st.id || 'call'}_l${item.index + 1}`,
            name: toolName,
            args: baseArgs,
            rawArgs: JSON.stringify(baseArgs),
          };
          const execArgs = { ...baseArgs };
          let result = null;
          let decision = null;
          if (this._cancelled) throw new AgentCancelledError();
          if (['gui_click', 'gui_move', 'gui_scroll'].includes(toolName)) {
            if (!lastShot.metadata) {
              return { result: { success: false, error: '请先调用 gui_screenshot 观察远程画面，再执行坐标操作' }, decision: null };
            }
            const mapped = screenshotToRemote({ x: execArgs.x, y: execArgs.y }, lastShot.metadata);
            if (!mapped) return { result: { success: false, error: '坐标无效，需要提供 x 与 y' }, decision: null };
            execArgs.x = mapped.x;
            execArgs.y = mapped.y;
          }
          if (toolName === 'gui_click') {
            if (!['left', 'right', 'middle'].includes(String(execArgs.button || 'left'))) execArgs.button = 'left';
            execArgs.clickCount = Number(execArgs.clickCount) === 2 ? 2 : 1;
          }
          if (toolName === 'gui_scroll') {
            execArgs.deltaX = Math.max(-320, Math.min(320, Math.round(Number(execArgs.deltaX) || 0)));
            execArgs.deltaY = Math.max(-320, Math.min(320, Math.round(Number(execArgs.deltaY) || 0)));
          }
          try {
            const auth = await this._authorizeCall(streamCall, execArgs, { stepCount, signal });
            decision = auth.decision;
            if (auth.result) result = auth.result;
          } catch (err) {
            if (err instanceof AgentCancelledError || (signal.aborted && !(err instanceof AgentStopError))) throw err;
            if (err instanceof AgentStopError) throw err;
            return { result: { success: false, error: redactString(err && err.message ? err.message : String(err)) }, decision };
          }
          if (!result) {
            result = await this._runTool(toolName, execArgs, { stepCount, signal, decision });
            if (result && result.success && typeof result.image === 'string' && result.image.startsWith('data:')) {
              const rw = Number(result.remoteWidth) || Number(result.width) || 0;
              const rh = Number(result.remoteHeight) || Number(result.height) || 0;
              const iw = Number(result.imageWidth) || Number(result.width) || rw;
              const ih = Number(result.imageHeight) || Number(result.height) || rh;
              if (toolName === 'gui_screenshot' && result.shotKind !== 'crop' && rw > 0 && rh > 0) {
                lastShot.metadata = { remoteWidth: rw, remoteHeight: rh, imageWidth: iw || rw, imageHeight: ih || rh };
                lastFrameHash = crypto.createHash('sha256').update(result.image).digest('hex');
              }
            }
          }
          return { result, decision };
        };
        const runStreamState = async (st) => {
          while (true) {
            while (st.queue.length) {
              const item = st.queue.shift();
              if (st.aborted) {
                st.results.push({ result: { success: false, skipped: true, error: '批次中前一条命令失败或被拦截，后续命令已跳过' }, decision: null });
                continue;
              }
              const res = await executeStreamedItem(st, item);
              st.results.push(res);
              if (!res.result || !res.result.success) st.aborted = true;
            }
            if (st.streamEnded) break;
            await new Promise((resolve) => {
              st.notify = resolve;
            });
          }
        };
        const handleStreamDelta = (delta) => {
          if (!delta || delta.type !== 'tool_call') return;
          const idx = Number.isInteger(delta.index) ? delta.index : 0;
          let st = streamStates.get(idx);
          if (!st) {
            st = {
              index: idx,
              id: '',
              name: '',
              argsBuffer: '',
              started: false,
              ignored: false,
              consumed: 0,
              lineBuffer: '',
              lineIndex: 0,
              queue: [],
              notify: null,
              aborted: false,
              streamEnded: false,
              results: [],
              executor: null,
            };
            streamStates.set(idx, st);
          }
          if (delta.id) st.id = delta.id;
          if (typeof delta.name === 'string' && delta.name) st.name = delta.name;
          else if (delta.nameDelta) st.name += delta.nameDelta;
          if (delta.argumentsDelta) st.argsBuffer += delta.argumentsDelta;
          if (!st.ignored && !st.started) {
            if (st.name === 'gui_commands') {
              st.started = true;
              st.executor = runStreamState(st).catch((err) => {
                st.error = err;
                st.streamEnded = true;
                streamNotify(st);
              });
            } else if (st.name && !'gui_commands'.startsWith(st.name)) {
              st.ignored = true;
            }
          }
          if (st.started && !st.ignored) feedStreamArgs(st);
        };
        let response;
        if (typeof this.model.chatStream === 'function') {
          try {
            response = await withAbort(
              this.model.chatStream(compacted, openAiTools(), {
                signal,
                timeoutMs: this.modelTimeoutMs,
                onDelta: handleStreamDelta,
              }),
              signal
            );
          } catch (err) {
            for (const st of streamStates.values()) {
              st.streamEnded = true;
              st.aborted = true;
              streamNotify(st);
            }
            await Promise.all([...streamStates.values()].map((st) => st.executor).filter(Boolean));
            throw err;
          }
          for (const st of streamStates.values()) {
            if (st.started && !st.ignored) {
              feedStreamArgs(st);
              if (st.lineBuffer.trim()) {
                const tail = st.lineBuffer;
                st.lineBuffer = '';
                queueStreamLine(st, tail);
              }
            }
            st.streamEnded = true;
            streamNotify(st);
          }
          await Promise.all([...streamStates.values()].map((st) => st.executor).filter(Boolean));
          const failedStream = [...streamStates.values()].find((st) => st.error);
          if (failedStream) throw failedStream.error;
        } else {
          response = await withAbort(
            this.model.chat(compacted, openAiTools(), { signal, timeoutMs: this.modelTimeoutMs }),
            signal
          );
        }
        checkCancel();
        const content = String(response && response.content ? response.content : '');
        const toolCalls = Array.isArray(response && response.toolCalls) ? response.toolCalls : [];
        totalTokens += Number(response && response.usage && response.usage.total_tokens) || Math.ceil(estimateChars(messages) / 4);

        const validNames = toolNames();
        const rawCalls = [];
        for (let idx = 0; idx < toolCalls.length; idx += 1) {
          const tc = toolCalls[idx];
          const name = String(tc.name || '').trim();
          if (!name || !validNames.has(name)) {
            throw new AgentStopError(`模型返回了未知工具调用：${name || '(空)'}`, 'invalid_model_output');
          }
          if (tc.parseError || !tc.args || typeof tc.args !== 'object' || Array.isArray(tc.args)) {
            throw new AgentStopError(`模型返回的工具调用参数不合法：${tc.parseError || '必须是 JSON 对象'}`, 'invalid_model_output');
          }
          rawCalls.push({
            id: tc.id || `call_${stepCount}_${idx}`,
            name,
            args: tc.args,
            rawArgs: tc.argumentsRaw,
            batchKey: null,
            index: idx,
          });
        }

        const calls = [];
        const deferVerifyIds = new Set();
        const batchStopped = new Set();
        let batchSeq = 0;
        for (const rawCall of rawCalls) {
          if (rawCall.name === 'gui_commands') {
            const commandsInput = Array.isArray(rawCall.args.commands)
              ? rawCall.args.commands.join('\n')
              : typeof rawCall.args.commands === 'string'
                ? rawCall.args.commands
                : '';
            const parsed = parseBatch(commandsInput);
            if (!parsed.errors.length && parsed.count > 0) {
              const batchKey = `batch_${stepCount}_${batchSeq}`;
              batchSeq += 1;
              let streamState = streamStates.get(rawCall.index);
              if (streamState && streamState.id && rawCall.id && streamState.id !== rawCall.id) {
                streamState = [...streamStates.values()].find((st) => st.id === rawCall.id) || streamState;
              }
              const usableStream = streamState && streamState.started && !streamState.ignored ? streamState : null;
              const expanded = parsed.parsed.map((item, i) => {
                const pre = usableStream && usableStream.results ? usableStream.results[i] : null;
                return {
                  id: `${rawCall.id}_l${i + 1}`,
                  name: item.tool.name,
                  args: item.tool.args,
                  rawArgs: JSON.stringify(item.tool.args),
                  batchKey,
                  ...(pre ? { preExecutedResult: pre.result, preExecutedDecision: pre.decision || null } : {}),
                };
              });
              const changeIdx = expanded
                .map((c, i) => (CHANGE_SENSITIVE_RE.test(c.name) ? i : -1))
                .filter((i) => i >= 0);
              const lastChange = changeIdx.length ? changeIdx[changeIdx.length - 1] : -1;
              const lastExpanded = expanded[expanded.length - 1];
              const trailingWait = Boolean(lastExpanded && lastExpanded.name === 'gui_wait' && lastChange >= 0);
              if (trailingWait) {
                expanded.forEach((c) => {
                  if (CHANGE_SENSITIVE_RE.test(c.name)) deferVerifyIds.add(c.id);
                });
                lastExpanded.batchVerifyAfter = true;
              } else {
                expanded.forEach((c, i) => {
                  if (i !== lastChange && CHANGE_SENSITIVE_RE.test(c.name)) deferVerifyIds.add(c.id);
                });
              }
              calls.push(...expanded);
              continue;
            }
          }
          calls.push(rawCall);
        }

        const assistantMessage = { role: 'assistant', content: content || null };
        const reasoningContent = String(response && response.reasoningContent ? response.reasoningContent : '');
        if (reasoningContent) assistantMessage.reasoning_content = reasoningContent;
        if (calls.length) {
          assistantMessage.tool_calls = calls.map((call) => ({
            id: call.id,
            type: 'function',
            function: {
              name: call.name,
              arguments: typeof call.rawArgs === 'string' && call.rawArgs.trim()
                ? call.rawArgs
                : JSON.stringify(call.args || {}),
            },
          }));
        }
        messages.push(assistantMessage);
        if (content.trim()) this._log('info', content.trim().slice(0, 1200));

        if (!calls.length) {
          finalResult = content.trim() || '任务已完成';
          finish('done', finalResult, '');
          break;
        }

        this._emit({
          type: 'plan',
          step: stepCount,
          steps: calls.map((c) => ({
            tool: c.name,
            title: summarizeAction(c.name, redactDeep(c.args)),
          })),
        });

        const precomputedResults = new Map();
        if (calls.length > 1) {
          let canParallel = true;
          const argsByCall = new Map();
          for (const c of calls) {
            const probeArgs = { ...c.args };
            let decision;
            try {
              decision = evaluatePolicy(c.name, { ...probeArgs }, {
                safetyMode: this.safetyMode,
                localRoots: this.settings.localRoots,
                permissionRules: this.permissionRules,
              });
            } catch {
              canParallel = false;
              break;
            }
            if (
              !PARALLEL_READ_TOOLS.has(c.name) ||
              !decision.allowed ||
              decision.requiresConfirm ||
              decision.risk !== 'read' ||
              (this.planMode && !isPlanModeAllowed(c.name, probeArgs))
            ) {
              canParallel = false;
              break;
            }
            argsByCall.set(c.id, probeArgs);
          }
          if (canParallel) {
            await Promise.all(
              calls.map(async (c) => {
                const pArgs = argsByCall.get(c.id);
                const toolAbort = new AbortController();
                const onTaskAbort = () => toolAbort.abort();
                if (signal.aborted) toolAbort.abort();
                else signal.addEventListener('abort', onTaskAbort, { once: true });
                try {
                  const res = await withTimeout(
                    Promise.resolve().then(() => this.tools.execute(c.name, pArgs, { signal: toolAbort.signal, step: stepCount, parallel: true })),
                    this.stepTimeoutMs,
                    signal,
                    `工具 ${c.name} 执行超时（${Math.max(1, Math.round(this.stepTimeoutMs / 1000))} 秒）`,
                    () => toolAbort.abort()
                  );
                  let normalized = res && typeof res === 'object' ? { ...res } : { success: false, error: '工具未返回有效结果' };
                  if (typeof normalized.success !== 'boolean') normalized.success = !normalized.error;
                  if (normalized.error == null) normalized.error = '';
                  precomputedResults.set(c.id, normalized);
                } catch (err) {
                  if (err instanceof AgentStopError && err.code === 'timeout') {
                    precomputedResults.set(c.id, { success: false, timedOut: true, error: err.message });
                  } else if (err instanceof AgentCancelledError || signal.aborted) {
                    precomputedResults.set(c.id, { success: false, error: '任务已取消' });
                  } else {
                    precomputedResults.set(c.id, { success: false, error: redactString(err && err.message ? err.message : String(err)) });
                  }
                } finally {
                  signal.removeEventListener('abort', onTaskAbort);
                }
              })
            );
            checkCancel();
          }
        }

        const pendingToolMessages = [];
        const pendingVisualMessages = [];

        for (let callIndex = 0; callIndex < calls.length; callIndex += 1) {
          const call = calls[callIndex];
          checkCancel();
          checkDeadline();
          const stepStarted = this.now();
          const summary = summarizeAction(call.name, redactDeep(call.args));
          this._emit({
            type: 'step',
            step: stepCount,
            index: callIndex + 1,
            tool: call.name,
            title: summary,
            status: 'running',
          });
          const execArgs = { ...call.args };
          let result = null;
          let image = '';
          let verifyImage = '';
          const beforeFrameHash = lastFrameHash;
          let shotKind = 'full';
          let decision = null;
          const skipBatchCall = Boolean(call.batchKey && batchStopped.has(call.batchKey));
          const preExecuted = Boolean(call.preExecutedResult);

          try {
            if (this._cancelled) throw new AgentCancelledError();
            if (skipBatchCall) {
              result = { success: false, skipped: true, error: '批次中前一条命令失败或被拦截，后续命令已跳过' };
            } else if (preExecuted) {
              result = call.preExecutedResult;
              decision = call.preExecutedDecision || null;
            }
            // GUI coordinate preconditions and conversion from last screenshot image pixels to remote pixels.
            if (!skipBatchCall && !preExecuted && ['gui_click', 'gui_move', 'gui_scroll'].includes(call.name)) {
              if (!lastShot.metadata) {
                result = { success: false, error: '请先调用 gui_screenshot 观察远程画面，再执行坐标操作' };
              } else {
                const mapped = screenshotToRemote({ x: execArgs.x, y: execArgs.y }, lastShot.metadata);
                if (!mapped) result = { success: false, error: '坐标无效，需要提供 x 与 y' };
                else {
                  execArgs.x = mapped.x;
                  execArgs.y = mapped.y;
                }
              }
            }
            if (!skipBatchCall && !preExecuted && call.name === 'gui_click') {
              if (!['left', 'right', 'middle'].includes(String(execArgs.button || 'left'))) execArgs.button = 'left';
              execArgs.clickCount = Number(execArgs.clickCount) === 2 ? 2 : 1;
            }
            if (!skipBatchCall && !preExecuted && call.name === 'gui_scroll') {
              execArgs.deltaX = Math.max(-320, Math.min(320, Math.round(Number(execArgs.deltaX) || 0)));
              execArgs.deltaY = Math.max(-320, Math.min(320, Math.round(Number(execArgs.deltaY) || 0)));
            }

            if (!skipBatchCall && !preExecuted && !result) {
              const auth = await this._authorizeCall(call, execArgs, { stepCount, signal });
              decision = auth.decision;
              if (auth.result) result = auth.result;
            }

            if (!skipBatchCall && !result && call.name === 'todo_write') {
              const rawItems = Array.isArray(execArgs.items) ? execArgs.items : [];
              const items = rawItems
                .slice(0, 30)
                .map((item) => {
                  const content = String(item && item.content != null ? item.content : '').trim();
                  const statusRaw = String(item && item.status != null ? item.status : 'pending').toLowerCase();
                  const status = ['pending', 'in_progress', 'done'].includes(statusRaw) ? statusRaw : 'pending';
                  return content ? { content: content.slice(0, 300), status } : null;
                })
                .filter(Boolean);
              if (!items.length) {
                result = { success: false, error: 'items 不能为空：请提供至少一项 { content, status }' };
              } else {
                todos = items;
                this._emit({ type: 'todo', step: stepCount, items: todos });
                this._log(
                  'info',
                  `任务清单已更新（${todos.filter((t) => t.status === 'done').length}/${todos.length} 完成）：${todos.map((t) => `${t.status === 'done' ? '✓' : t.status === 'in_progress' ? '◐' : '○'} ${t.content}`).join('；')}`,
                  { step: stepCount, tool: 'todo_write' }
                );
                result = { success: true, count: todos.length, items: todos };
              }
            }
            if (!skipBatchCall && !result && call.name === 'exit_plan_mode') {
              const planText = String(execArgs.plan || '').trim();
              if (!this.planMode) {
                result = { success: false, error: '当前未处于计划模式，无需提交执行计划' };
              } else if (!planText) {
                result = { success: false, error: '计划内容 plan 不能为空，请提供清晰的执行计划' };
              } else {
                result = await this._requestPlanApproval(planText, String(execArgs.summary || '').trim(), execArgs, { stepCount, signal });
              }
            }
            if (!skipBatchCall && !result && precomputedResults.has(call.id)) {
              result = precomputedResults.get(call.id);
            }
            if (!skipBatchCall && !result) {
              const argsKey = canonicalArgsKey(call.name, execArgs);
              const isReadTool = decision && decision.risk === 'read';
              const nowMs = this.now();
              if (isReadTool && call.name === 'gui_screenshot' && !execArgs.fresh) {
                const cached = readCache.get(argsKey);
                if (cached && nowMs - cached.at < 1200) {
                  result = { ...cached.result, cached: true };
                }
              } else if (isReadTool) {
                const cached = readCache.get(argsKey);
                const ttl = call.name === 'gui_screenshot' ? 1200 : call.name === 'ssh_system_status' ? 3000 : 1000;
                if (cached && nowMs - cached.at < ttl) result = { ...cached.result, cached: true };
              }
              if (!result && decision && (decision.risk === 'low' || decision.risk === 'medium') && ACT_TOOL_RE.test(call.name)) {
                const lastAct = recentActs.get(argsKey);
                if (lastAct && nowMs - lastAct < 1200) {
                  result = { success: false, duplicate: true, error: '检测到重复动作，已跳过；请先重新观察再决定下一步' };
                  this._log('warn', `已跳过重复动作：${decision.summary}`, { step: stepCount, tool: call.name });
                } else if ((actionCounts.get(argsKey) || 0) >= 3) {
                  result = { success: false, duplicate: true, error: '同一动作已重复执行多次，已跳过；请重新观察或直接给出最终结论，不要继续重复尝试' };
                  this._log('warn', `已拦截跨步骤重复动作：${decision.summary}`, { step: stepCount, tool: call.name });
                }
              }
              if (!result) {
                result = await this._runTool(call.name, execArgs, { stepCount, signal, decision });
                if (decision && (decision.risk === 'low' || decision.risk === 'medium') && ACT_TOOL_RE.test(call.name)) {
                  recentActs.set(argsKey, this.now());
                  actionCounts.set(argsKey, (actionCounts.get(argsKey) || 0) + 1);
                }
                if (isReadTool) {
                  const forCache = { ...result };
                  if (call.name === 'gui_screenshot') {
                    // cache includes image for repeat observations
                  } else if (forCache.content && String(forCache.content).length > 4000) {
                    forCache.content = truncateText(String(forCache.content), 4000).text;
                  }
                  readCache.set(argsKey, { at: this.now(), result: forCache });
                  if (readCache.size > 20) {
                    const oldest = [...readCache.keys()][0];
                    readCache.delete(oldest);
                  }
                }
              }
            }

            if (result && result.success && typeof result.image === 'string' && result.image.startsWith('data:')) {
              shotKind = result.shotKind === 'crop' ? 'crop' : 'full';
              const remoteWidth = Number(result.remoteWidth) || Number(result.width) || 0;
              const remoteHeight = Number(result.remoteHeight) || Number(result.height) || 0;
              const imageWidth = Number(result.imageWidth) || Number(result.width) || remoteWidth;
              const imageHeight = Number(result.imageHeight) || Number(result.height) || remoteHeight;
              if (shotKind === 'full' && remoteWidth > 0 && remoteHeight > 0) {
                lastShot.metadata = { remoteWidth, remoteHeight, imageWidth: imageWidth || remoteWidth, imageHeight: imageHeight || remoteHeight };
                lastFrameHash = crypto.createHash('sha256').update(result.image).digest('hex');
              }
              if (shotKind === 'full') {
                frameRing.push({
                  image: result.image,
                  thumb: result.thumb,
                  hash: lastFrameHash,
                  capturedAt: Number(result.capturedAt) || this.now(),
                  remoteWidth,
                  remoteHeight,
                  imageWidth,
                  imageHeight,
                  source: call.name,
                });
              }
              if (this.vision) image = result.image;
            }

            // Automatic verification observation after every state-changing action.
            if (result && result.success && this.autoVerify && (ACT_TOOL_RE.test(call.name) || call.batchVerifyAfter) && !deferVerifyIds.has(call.id)) {
              if (GUI_ACT_TOOL_RE.test(call.name) || call.batchVerifyAfter) {
                if (this.verifyDelayMs > 0) await this.sleep(this.verifyDelayMs);
                if (this._cancelled) throw new AgentCancelledError();
                let verifyShot = null;
                try {
                  verifyShot = await withTimeout(
                    Promise.resolve().then(() =>
                      this.tools.execute(
                        'gui_screenshot',
                        { fresh: true, _verification: true, wait_change_ms: 2000 },
                        { signal, step: stepCount }
                      )
                    ),
                    Math.min(this.stepTimeoutMs, 15000),
                    signal,
                    '动作后验证截图超时'
                  );
                } catch (verifyErr) {
                  if (verifyErr instanceof AgentCancelledError || this._cancelled || signal.aborted) throw new AgentCancelledError();
                  verifyShot = { success: false, error: verifyErr && verifyErr.message ? verifyErr.message : '验证截图失败' };
                }
                if (verifyShot && verifyShot.success) {
                  const remoteWidth = Number(verifyShot.remoteWidth) || Number(verifyShot.width) || 0;
                  const remoteHeight = Number(verifyShot.remoteHeight) || Number(verifyShot.height) || 0;
                  const imageWidth = Number(verifyShot.imageWidth) || Number(verifyShot.width) || remoteWidth;
                  const imageHeight = Number(verifyShot.imageHeight) || Number(verifyShot.height) || remoteHeight;
                  if (remoteWidth > 0 && remoteHeight > 0) {
                    lastShot.metadata = { remoteWidth, remoteHeight, imageWidth: imageWidth || remoteWidth, imageHeight: imageHeight || remoteHeight };
                  }
                  const afterHash = typeof verifyShot.image === 'string' && verifyShot.image.startsWith('data:')
                    ? crypto.createHash('sha256').update(verifyShot.image).digest('hex')
                    : '';
                  const backgroundSession = verifyShot.sessionActive === false;
                  const rendererChanged = typeof verifyShot.changed === 'boolean' && !backgroundSession ? verifyShot.changed : null;
                  let changed = rendererChanged;
                  if (changed == null && beforeFrameHash && afterHash && !backgroundSession) changed = beforeFrameHash !== afterHash;
                  if (afterHash) lastFrameHash = afterHash;
                  let ringEntry = null;
                  if (typeof verifyShot.image === 'string' && verifyShot.image.startsWith('data:')) {
                    ringEntry = frameRing.push({
                      image: verifyShot.image,
                      thumb: verifyShot.thumb,
                      hash: afterHash,
                      capturedAt: Number(verifyShot.capturedAt) || this.now(),
                      remoteWidth,
                      remoteHeight,
                      imageWidth,
                      imageHeight,
                      source: 'verification',
                    });
                    if (changed == null && ringEntry && !ringEntry.changed) changed = false;
                  }
                  result.verification = {
                    observed: true,
                    type: 'screenshot',
                    changed,
                    diffScore: typeof verifyShot.diffScore === 'number' ? verifyShot.diffScore : ringEntry ? ringEntry.diffScore : null,
                    frameSeq: ringEntry ? ringEntry.seq : null,
                    remoteWidth,
                    remoteHeight,
                    imageWidth,
                    imageHeight,
                    note:
                      changed === false
                        ? '动作后画面未检测到明显变化，请重新观察确认操作是否生效'
                        : changed === true
                          ? '动作后画面已发生变化，已重新截图作为验证证据'
                          : '动作后已重新截取真实画面作为验证证据',
                  };
                  if (this.decider && typeof verifyShot.image === 'string' && verifyShot.image.startsWith('data:')) {
                    const actionSummary = summarizeAction(call.name, redactDeep(execArgs));
                    const answers = await this._decide([stepDoneQuestion(actionSummary)], {
                      text: actionSummary,
                      images: [verifyShot.image],
                      state: { tool: call.name, changed },
                      signal,
                    });
                    const doneAnswer = answers ? answers.find((a) => a && a.name === 'step_done') : null;
                    const prob = probabilityFromAnswer(doneAnswer);
                    if (prob != null) {
                      result.verification.semanticDone = prob;
                      result.verification.deciderBackend = doneAnswer && doneAnswer.backend ? doneAnswer.backend : this.decider.name || '';
                      this._audit({
                        type: 'decider_verification',
                        step: stepCount,
                        tool: call.name,
                        changed,
                        probability: prob,
                        backend: result.verification.deciderBackend,
                      });
                    }
                  }
                  if ((CHANGE_SENSITIVE_RE.test(call.name) || call.batchVerifyAfter) && changed === false) {
                    consecutiveNoChange += 1;
                    this._log('warn', `动作后画面未检测到明显变化：${summarizeAction(call.name, redactDeep(execArgs))}`, { step: stepCount, tool: call.name });
                  } else if (changed === true) {
                    consecutiveNoChange = 0;
                  }
                  if (this.vision && typeof verifyShot.image === 'string' && verifyShot.image.startsWith('data:')) {
                    verifyImage = verifyShot.image;
                  }
                  if (backgroundSession) consecutiveNoChange = 0;
                  if (consecutiveNoChange >= 6) {
                    throw new AgentStopError('连续 6 次操作后画面未检测到变化，已停止任务；请重新观察界面或调整策略', 'no_progress');
                  }
                } else {
                  result.verification = { observed: false, type: 'screenshot', error: (verifyShot && verifyShot.error) || '无法在动作后观察画面' };
                  result.success = false;
                  if (!result.error) result.error = '动作后未能重新观察验证，按未成功处理';
                }
              } else {
                result.verification = {
                  observed: true,
                  type: call.name === 'ssh_exec' ? 'exit_code' : 'stat',
                  success: result.success,
                  summary: result.success ? '执行结果已由命令退出码/文件状态验证' : result.error || '操作未成功',
                };
              }
            }
          } catch (err) {
            if (err instanceof AgentCancelledError || (signal.aborted && !(err instanceof AgentStopError))) {
              this._emit({ type: 'step', step: stepCount, index: callIndex + 1, tool: call.name, title: summary, status: 'cancelled' });
              throw err;
            }
            if (err instanceof AgentStopError) {
              this._audit({ type: 'tool_result', step: stepCount, tool: call.name, success: false, error: err.message });
              throw err;
            }
            result = { success: false, error: redactString(err && err.message ? err.message : String(err)) };
          }

          const executedSummary = summarizeAction(call.name, redactDeep(execArgs));
          const safeResult = redactDeep(result && typeof result === 'object' ? result : { success: false, error: '工具未返回结果' }, this.secrets);
          const modelResult = { ...safeResult };
          if (typeof modelResult.image === 'string') delete modelResult.image;
          if (typeof modelResult.screenshot === 'string') delete modelResult.screenshot;
          if (typeof modelResult.thumb === 'string') delete modelResult.thumb;
          const toolText = truncateText(JSON.stringify(modelResult), 4000).text;
          pendingToolMessages.push({ role: 'tool', tool_call_id: call.id, content: toolText });
          if (image && this.vision) {
            const meta = lastShot.metadata || {};
            const cropText =
              shotKind === 'crop'
                ? `（局部放大图，区域：x=${safeResult.region ? safeResult.region.x : '?'}, y=${safeResult.region ? safeResult.region.y : '?'}, w=${safeResult.region ? safeResult.region.width : '?'}, h=${safeResult.region ? safeResult.region.height : '?'}；不改变整体截图坐标映射）`
                : '';
            const caption =
              shotKind === 'crop'
                ? `以下是 ${call.name} 返回的局部放大截图${cropText}，请据此识别细节。`
                : `以下是 ${call.name} 返回的截图：remoteWidth=${meta.remoteWidth}，remoteHeight=${meta.remoteHeight}，imageWidth=${meta.imageWidth}，imageHeight=${meta.imageHeight}。${call.name === 'gui_screenshot' ? '后续坐标请使用这张截图的图像像素坐标。' : '请结合工具返回的结构化元素引用或坐标进行后续操作。'}`;
            pendingVisualMessages.push({
              role: 'user',
              content: [
                { type: 'text', text: caption },
                { type: 'image_url', image_url: { url: image } },
              ],
            });
          }
          if (verifyImage && this.vision) {
            pendingVisualMessages.push({
              role: 'user',
              content: [
                { type: 'text', text: '动作后已自动重新观察并截取以下真实画面作为验证证据，请据此判断操作是否达成预期。' },
                { type: 'image_url', image_url: { url: verifyImage } },
              ],
            });
          }

          const ok = Boolean(safeResult.success);
          if (!ok && call.batchKey) batchStopped.add(call.batchKey);
          const softCommandFailure =
            !ok &&
            typeof safeResult.exitCode === 'number' &&
            !safeResult.timedOut;
          const planModeBlocked = !ok && Boolean(safeResult.planMode);
          if (ok) consecutiveFailures = 0;
          else if (!softCommandFailure && !planModeBlocked) consecutiveFailures += 1;
          this._emit({
            type: 'step',
            step: stepCount,
            index: callIndex + 1,
            tool: call.name,
            title: safeResult.verification && safeResult.verification.observed ? `${executedSummary} · 已验证` : executedSummary,
            status: ok ? 'done' : safeResult.blocked ? 'blocked' : safeResult.denied ? 'denied' : 'error',
            risk: decision ? decision.risk : safeResult.risk || 'read',
            success: ok,
            error: safeResult.error || '',
            durationMs: this.now() - stepStarted,
            verification: safeResult.verification || null,
            changed:
              safeResult.verification && typeof safeResult.verification.changed === 'boolean'
                ? safeResult.verification.changed
                : undefined,
            executedIn: safeResult.executedIn || '',
          });
          this._audit({
            type: 'tool_result',
            step: stepCount,
            tool: call.name,
            success: ok,
            risk: decision ? decision.risk : safeResult.risk || 'read',
            durationMs: this.now() - stepStarted,
            error: safeResult.error || '',
            summary: safeResult.summary || undefined,
          });
          this._log(
            ok ? 'info' : 'warn',
            `${executedSummary} → ${ok ? '成功' : `失败：${safeResult.error || '未知原因'}`}`,
            { step: stepCount, tool: call.name }
          );

          if (consecutiveFailures >= 3) {
            throw new AgentStopError('连续失败达到阈值（3 次），已停止任务以避免继续无效或危险操作', 'failure_threshold');
          }
        }
        // OpenAI-compatible APIs require every tool message for an assistant
        // tool_calls turn to appear contiguously before any user/image message.
        if (pendingToolMessages.length) messages.push(...pendingToolMessages);
        if (pendingVisualMessages.length) messages.push(...pendingVisualMessages);
        checkDeadline();
      }
      if (!settled) {
        throw new AgentStopError(`已达到最大步数（${this.maxSteps}），任务已停止`, 'max_steps');
      }
    } catch (err) {
      if (err instanceof AgentCancelledError || this._cancelled || signal.aborted) {
        this._log('warn', '任务已取消');
        finish('cancelled', '', '任务已取消');
      } else if (err instanceof AgentStopError) {
        this._log('error', err.message);
        finish('error', '', err.message);
      } else {
        const message = redactString(err && err.message ? err.message : String(err), this.secrets);
        this._log('error', `执行出错：${message}`);
        finish('error', '', message);
      }
    }

    if (this.tracker && typeof this.tracker.finalize === 'function') {
      try {
        const record = await this.tracker.finalize();
        if (record) {
          this._audit({
            type: 'task_changes',
            taskId: this.taskId,
            status: record.status,
            deletions: Array.isArray(record.deletions) ? record.deletions.length : 0,
            restores: Array.isArray(record.restores) ? record.restores.length : 0,
            processes: Array.isArray(record.processes) ? record.processes.length : 0,
            modified: Array.isArray(record.modified) ? record.modified.length : 0,
            deleted: Array.isArray(record.deleted) ? record.deleted.length : 0,
            hostname: record.hostname || '',
          });
          this._emit({ type: 'rollback', taskId: this.taskId, record });
        }
      } catch (err) {
        this._log('warn', `任务变更记录生成失败：${redactString(err && err.message ? err.message : String(err), this.secrets)}`);
      }
    }
    return { status, taskId: this.taskId, result: finalResult, error: errorText, steps: stepCount, tokens: totalTokens };
  }
}

module.exports = {
  AgentRuntime,
  AgentStopError,
  AgentCancelledError,
  createModelClient,
  buildSystemPrompt,
  compactMessages,
  withTimeout,
  withAbort,
  estimateChars,
  takeRecentMessages,
  buildTranscriptForCompaction,
};
