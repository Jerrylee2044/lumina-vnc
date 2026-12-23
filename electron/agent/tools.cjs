const path = require('path');
const os = require('os');
const { truncateText, redactDeep, redactString } = require('./redact.cjs');
const { resolveLocalPath } = require('./policy.cjs');
const { buildOpenDirectoryCommand, parseOpenResult } = require('./desktop-open.cjs');
const { parseBatch } = require('./commands.cjs');

const TOOL_DEFINITIONS = [
  {
    name: 'ssh_exec',
    description: '在远程主机执行一条 shell 命令并返回退出码、stdout、stderr，默认超时 20 秒（可传 timeout_ms 最大 120000）。下载/校验/压缩等耗时命令请后台运行：用分号分隔 `cd 目录; nohup 命令 </dev/null >日志 2>&1 & echo $!`，避免 `cd ... && nohup ... &` 让后台子 shell 持有 SSH 通道导致超时；之后用短 sleep 轮询日志。',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: '要执行的完整命令' },
        timeout_ms: { type: 'integer', description: '命令超时毫秒数，默认 20000，最大 120000' },
      },
      required: ['command'],
    },
  },
  {
    name: 'ssh_system_status',
    description: '获取远程 Linux 主机的系统状态（主机名、系统、内核、运行时间、负载、内存、磁盘、CPU 核数）。',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'ssh_list_processes',
    description: '列出远程主机占用 CPU 较高的进程。',
    parameters: {
      type: 'object',
      properties: { limit: { type: 'integer', description: '返回进程数量，默认 30' } },
      required: [],
    },
  },
  {
    name: 'observe_terminal',
    description: '读取当前 SSH 交互式终端最近的输出，用于观察用户或命令在终端中的结果。',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'sftp_list',
    description: '列出远程目录中的文件与子目录。',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: '远程目录路径，省略则为当前目录' } },
      required: [],
    },
  },
  {
    name: 'sftp_read',
    description: '读取远程文本文件内容（有大小上限）。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '远程文件路径' },
        max_bytes: { type: 'integer', description: '最大读取字节数，默认 64000，最大 512000' },
      },
      required: ['path'],
    },
  },
  {
    name: 'sftp_write',
    description: '写入或追加远程 UTF-8 文本文件。支持大文件分块写入：首块覆盖（append=false），后续块 append=true 追加；远程路径支持 ~/ 开头。写大量内容时请分块，避免超长 shell 命令。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '远程文件路径' },
        content: { type: 'string', description: '要写入的文本内容' },
        append: { type: 'boolean', description: 'true 表示追加，默认覆盖' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'sftp_upload',
    description: '将本机允许目录内的文件上传到远程主机。localPath 必须位于下载/文档/桌面/临时目录内。',
    parameters: {
      type: 'object',
      properties: {
        localPath: { type: 'string', description: '本机文件路径' },
        remotePath: { type: 'string', description: '远程目标文件路径' },
      },
      required: ['localPath', 'remotePath'],
    },
  },
  {
    name: 'sftp_download',
    description: '从远程主机下载文件到本机允许目录（默认下载目录）。',
    parameters: {
      type: 'object',
      properties: {
        remotePath: { type: 'string', description: '远程文件路径' },
        localPath: { type: 'string', description: '本机保存路径，可省略' },
      },
      required: ['remotePath'],
    },
  },
  {
    name: 'open_remote_directory',
    description: '在远程 Linux 图形桌面（VNC/RDP/SSH 会话且配置了 SSH 通道）中打开指定目录或文件所在目录：自动探测桌面会话的 DISPLAY / DBUS / XAUTHORITY 并调用文件管理器或 xdg-open。用户说“打开目录/打开文件夹/打开所在位置”时直接调用一次即可，无需用 ssh_exec 手工探测 X11、窗口管理器或文件管理器。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '远程目录或文件路径（支持 ~ 开头；传入文件时会打开其所在目录）' },
      },
      required: ['path'],
    },
  },
  {
    name: 'todo_write',
    description: '更新当前任务的步骤清单（仅本地记录，不会修改远程状态）。适合多步骤任务：先列出计划步骤，执行中及时把进行中/已完成项更新，便于用户了解进度；单步简单任务无需调用。',
    parameters: {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          description: '任务清单条目，建议 2–12 项，按执行顺序排列',
          items: {
            type: 'object',
            properties: {
              content: { type: 'string', description: '步骤描述' },
              status: { type: 'string', enum: ['pending', 'in_progress', 'done'], description: '状态，默认 pending' },
            },
            required: ['content'],
          },
        },
      },
      required: ['items'],
    },
  },
  {
    name: 'exit_plan_mode',
    description: '在计划模式（Plan Mode）下提交执行计划供用户审批：计划经用户批准后才会退出计划模式并允许执行修改；若被拒绝或附带回馈，请根据反馈修改计划后重新提交。仅在计划模式下可用。',
    parameters: {
      type: 'object',
      properties: {
        plan: { type: 'string', description: '完整的执行计划：目标、将执行的步骤/命令、涉及的路径、风险与预期验证方式' },
        summary: { type: 'string', description: '一句话概述计划' },
      },
      required: ['plan'],
    },
  },
  {
    name: 'gui_screenshot',
    description: '截取当前远程桌面画面并返回压缩后的截图（含 remoteWidth/remoteHeight/imageWidth/imageHeight）。点击/移动坐标使用最近截图的图像像素坐标。',
    parameters: {
      type: 'object',
      properties: { fresh: { type: 'boolean', description: '是否跳过短暂缓存强制重新截取' } },
      required: [],
    },
  },
  {
    name: 'gui_commands',
    description: '在远程桌面上按顺序批量执行一行一条的 GUI 命令，执行后自动截图验证。命令语法（坐标为最近截图的图像像素坐标）：move X Y；click X Y [left|right|middle] [xN]；double X Y；scroll X Y DX DY；type "text"；press KEY[+KEY]（如 press ctrl+l、press return）；inspect X Y W H；screenshot；wait MS。一次建议 2–6 行，最多 8 行；只放 GUI 操作，ssh/sftp 请用对应工具。',
    parameters: {
      type: 'object',
      properties: {
        commands: {
          type: 'string',
          description: '多行命令文本，每行一条命令，例如：click 420 300\ntype "hello"\npress return',
        },
      },
      required: ['commands'],
    },
  },
  {
    name: 'gui_wait',
    description: '短暂等待（毫秒，最大 10000），用于等待远程界面响应。',
    parameters: {
      type: 'object',
      properties: { ms: { type: 'integer', minimum: 0, maximum: 10000 } },
      required: ['ms'],
    },
  },
  {
    name: 'gui_move',
    description: '将远程鼠标移动到最近截图的 (x, y) 坐标位置。',
    parameters: {
      type: 'object',
      properties: { x: { type: 'number' }, y: { type: 'number' } },
      required: ['x', 'y'],
    },
  },
  {
    name: 'gui_scroll',
    description: '在最近截图的 (x, y) 位置滚动滚轮；deltaY 正数向下，负数向上。',
    parameters: {
      type: 'object',
      properties: {
        x: { type: 'number' },
        y: { type: 'number' },
        deltaX: { type: 'number' },
        deltaY: { type: 'number' },
      },
      required: ['x', 'y', 'deltaY'],
    },
  },
  {
    name: 'gui_click',
    description: '在最近截图的 (x, y) 位置点击鼠标。button 为 left/right/middle，clickCount 为 1 或 2。',
    parameters: {
      type: 'object',
      properties: {
        x: { type: 'number' },
        y: { type: 'number' },
        button: { type: 'string', enum: ['left', 'right', 'middle'] },
        clickCount: { type: 'integer', enum: [1, 2] },
      },
      required: ['x', 'y'],
    },
  },
  {
    name: 'gui_type',
    description: '向当前远程焦点输入文本（支持 Unicode）。',
    parameters: {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
    },
  },
  {
    name: 'gui_key',
    description: '向远程发送单个按键（如 Enter、Tab、Escape、Backspace、Delete、F5、ArrowDown）或带修饰键的组合。',
    parameters: {
      type: 'object',
      properties: {
        key: { type: 'string', description: '按键名' },
        modifiers: { type: 'array', items: { type: 'string' }, description: '修饰键，如 Control、Alt、Shift' },
      },
      required: ['key'],
    },
  },
  {
    name: 'gui_chord',
    description: '发送一组同时按下的组合键，例如 ["Control", "c"] 或 ["Alt", "Tab"]。',
    parameters: {
      type: 'object',
      properties: { keys: { type: 'array', items: { type: 'string' } } },
      required: ['keys'],
    },
  },
  {
    name: 'gui_clipboard_get',
    description: '读取最近同步到的远程剪贴板文本。',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'gui_clipboard_set',
    description: '把文本发送到远程剪贴板（之后可在远程按 Ctrl+V 粘贴）。',
    parameters: {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
    },
  },
  {
    name: 'ui_snapshot',
    description: '获取远程界面的 Harness 结构化快照并返回带标注截图：Windows agent-rdp 使用 UI Automation 并分配 @eN 引用；其他协议返回带坐标网格的截图。优先用它识别界面元素，再配合 ui_click / ui_fill / ui_toggle / ui_select / ui_expand / ui_wait 操作。',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'locate_text',
    description: '使用本地 OCR 在远程 Windows 画面中查找文本，返回 @tN 文本引用、远程坐标与带标注截图（需 Windows agent-rdp 且启用 OCR）。',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '要查找的文本' },
        pattern: { type: 'boolean', description: '是否使用通配符模式' },
      },
      required: ['text'],
    },
  },
  {
    name: 'ui_click',
    description: '点击最近一次 ui_snapshot（@eN）或 locate_text（@tN）返回的元素引用。Windows UIA 优先使用结构化 Click，失败或 OCR 引用自动按中心坐标点击；执行前请先快照。',
    parameters: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: '元素引用，如 @e5 或 @t2' },
        button: { type: 'string', enum: ['left', 'right', 'middle'] },
        clickCount: { type: 'integer', enum: [1, 2] },
      },
      required: ['ref'],
    },
  },
  {
    name: 'ui_fill',
    description: '在最近快照的输入元素引用（@eN）中填写文本：Windows UIA 使用 Fill 结构化填充并尝试读取值验证；其他引用回退为点击后输入。',
    parameters: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: '输入元素引用，如 @e5' },
        text: { type: 'string', description: '要填入的文本' },
      },
      required: ['ref', 'text'],
    },
  },
  {
    name: 'ui_toggle',
    description: '切换复选框/开关元素（@eN，Windows UI Automation TogglePattern）。',
    parameters: {
      type: 'object',
      properties: {
        ref: { type: 'string' },
        state: { type: 'string', enum: ['on', 'off'] },
      },
      required: ['ref'],
    },
  },
  {
    name: 'ui_select',
    description: '选择列表项/单选项元素（@eN，Windows UI Automation SelectionItemPattern）。',
    parameters: {
      type: 'object',
      properties: {
        ref: { type: 'string' },
        item: { type: 'string', description: '可选：在容器内选择指定名称的子项' },
      },
      required: ['ref'],
    },
  },
  {
    name: 'ui_expand',
    description: '展开菜单/树节点/组合框元素（@eN，Windows UI Automation ExpandCollapsePattern）。',
    parameters: {
      type: 'object',
      properties: { ref: { type: 'string' } },
      required: ['ref'],
    },
  },
  {
    name: 'ui_windows',
    description: '列出远程 Windows 会话中的可见窗口（仅 Windows agent-rdp）。',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'ui_focus_window',
    description: '切换焦点到指定 Windows 窗口（仅 Windows agent-rdp）；selector 可使用通配符如 ~*记事本*。',
    parameters: {
      type: 'object',
      properties: { selector: { type: 'string', description: '窗口选择器或标题匹配' } },
      required: ['selector'],
    },
  },
  {
    name: 'ui_wait',
    description: '等待远程界面条件：text（等待 OCR 文本出现）、stable（等待画面稳定）、change（等待画面变化）、element（等待 UIA 元素状态 visible/enabled/gone）、time（短暂等待，最大 15 秒）。',
    parameters: {
      type: 'object',
      properties: {
        condition: { type: 'string', enum: ['text', 'stable', 'change', 'element', 'time'] },
        text: { type: 'string' },
        pattern: { type: 'boolean' },
        selector: { type: 'string' },
        state: { type: 'string', enum: ['visible', 'enabled', 'gone'] },
        timeout_ms: { type: 'integer', description: '最大等待时间，默认 15000' },
        poll_ms: { type: 'integer', description: '轮询间隔，默认 700' },
        min_stable_ms: { type: 'integer', description: 'stable 条件所需稳定时长，默认 500' },
      },
      required: ['condition'],
    },
  },
  {
    name: 'gui_inspect',
    description: '放大查看远程画面局部区域以识别细节（返回裁剪放大图，不改变后续 gui_click 坐标使用的整体截图）。可用 ref 指定元素，或用远程桌面像素 x/y/width/height。',
    parameters: {
      type: 'object',
      properties: {
        ref: { type: 'string' },
        x: { type: 'number' },
        y: { type: 'number' },
        width: { type: 'number' },
        height: { type: 'number' },
        scale: { type: 'number' },
      },
      required: [],
    },
  },
];

function openAiTools() {
  return TOOL_DEFINITIONS.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  }));
}

function toolNames() {
  return new Set(TOOL_DEFINITIONS.map((t) => t.name));
}

function normalizeResult(name, result) {
  if (!result || typeof result !== 'object') {
    return { success: false, error: `${name} 没有返回有效结果` };
  }
  const out = { ...result };
  if (typeof out.success !== 'boolean') out.success = !out.error;
  if (out.error == null) out.error = '';
  return out;
}

class ToolRouter {
  constructor({ gui, harness, sshProvider, shellProvider, terminalProvider, emit, localRoots, settings } = {}) {
    this.gui = gui || null;
    this.harness = harness || null;
    this.sshProvider = sshProvider || null;
    this.shellProvider = shellProvider || null;
    this.terminalProvider = terminalProvider || null;
    this.emit = typeof emit === 'function' ? emit : () => {};
    this.localRoots = localRoots || null;
    this.settings = settings || {};
  }

  async _ssh() {
    if (!this.sshProvider) throw new Error('当前会话未配置 SSH 通道，无法执行 SSH / SFTP 操作');
    const adapter = await this.sshProvider();
    if (!adapter) throw new Error('当前会话未配置 SSH 通道，无法执行 SSH / SFTP 操作');
    return adapter;
  }

  async _shell() {
    if (!this.shellProvider) return null;
    try {
      const shell = await this.shellProvider();
      if (!shell) return null;
      if (typeof shell.hasSession === 'function' && !shell.hasSession()) return null;
      return shell;
    } catch {
      return null;
    }
  }

  async execute(name, args, { signal } = {}) {
    const a = args && typeof args === 'object' ? args : {};
    try {
      switch (name) {
        case 'ssh_exec': {
          const command = String(a.command || '');
          const timeoutMs = Math.min(120000, Math.max(1000, Number.parseInt(a.timeout_ms, 10) || 20000));
          let res = null;
          const shell = command.length <= 3000 ? await this._shell() : null;
          if (shell) {
            res = await shell.exec(command, { timeoutMs, signal });
            if (res && res.terminalUnavailable) res = null;
          }
          if (!res) {
            const adapter = await this._ssh();
            res = await adapter.exec(command, { timeoutMs, signal });
            res = { ...res, executedIn: 'exec' };
          }
          const stdout = truncateText(res.stdout, 12000);
          const stderr = truncateText(res.stderr, 6000);
          let errorText = res.success ? '' : res.error || res.stderr || '命令执行失败';
          if (!res.success && res.timedOut) {
            if (/nohup|\bsha256sum\b|\bmd5sum\b|&\s*$/.test(command)) {
              errorText += '；提示：后台任务请使用分号分隔，例如 `cd 目录; nohup 命令 </dev/null >日志 2>&1 & echo $!`，避免 `cd ... && nohup ... &` 让子 shell 持有 SSH 通道导致超时；大文件校验请后台运行并用短轮询查看日志。';
            } else {
              errorText += '；若命令确实耗时较长，请设置 timeout_ms（最大 120000）或改为后台运行并使用短轮询。';
            }
          }
          return normalizeResult(name, {
            success: Boolean(res.success),
            exitCode: res.exitCode,
            stdout: stdout.text,
            stderr: stderr.text,
            truncated: Boolean(res.truncated || stdout.truncated || stderr.truncated),
            durationMs: res.durationMs,
            timedOut: Boolean(res.timedOut),
            executedIn: res.executedIn || 'exec',
            error: errorText,
          });
        }
        case 'ssh_system_status': {
          let res = null;
          const shell = await this._shell();
          if (shell) {
            res = await shell.systemStatus({ signal });
            if (res && res.terminalUnavailable) res = null;
          }
          if (!res) {
            const adapter = await this._ssh();
            res = await adapter.systemStatus({ signal });
            res = { ...res, executedIn: 'exec' };
          }
          return normalizeResult(name, res);
        }
        case 'ssh_list_processes': {
          let res = null;
          const shell = await this._shell();
          if (shell) {
            res = await shell.listProcesses({ limit: a.limit, signal });
            if (res && res.terminalUnavailable) res = null;
          }
          if (!res) {
            const adapter = await this._ssh();
            res = await adapter.listProcesses({ limit: a.limit, signal });
            res = { ...res, executedIn: 'exec' };
          }
          return normalizeResult(name, res);
        }
        case 'todo_write':
          return normalizeResult(name, { success: false, error: 'todo_write 仅由 Agent 运行时处理' });
        case 'exit_plan_mode':
          return normalizeResult(name, { success: false, error: 'exit_plan_mode 仅由 Agent 运行时处理' });
        case 'open_remote_directory': {
          const targetPath = String(a.path || '').trim();
          if (!targetPath) return normalizeResult(name, { success: false, error: '缺少要打开的目录路径' });
          const adapter = await this._ssh();
          const res = await adapter.exec(buildOpenDirectoryCommand(targetPath), { timeoutMs: 25000, signal });
          const parsed = parseOpenResult(res.stdout);
          const inner = parsed.result || {};
          const dir = inner.dir || parsed.dir || targetPath;
          if (res.success && inner.success) {
            return normalizeResult(name, {
              success: true,
              opened: true,
              path: dir,
              target: inner.target || targetPath,
              display: inner.display || '',
              source: inner.source || '',
              command: inner.command || '',
              attempts: inner.attempts || 0,
              executedIn: 'exec',
            });
          }
          return normalizeResult(name, {
            success: false,
            opened: false,
            path: dir,
            target: inner.target || targetPath,
            error: inner.error || res.error || '打开远程目录失败',
            tried: Array.isArray(inner.tried) ? inner.tried : undefined,
            output: parsed.output ? truncateText(parsed.output, 1200).text : undefined,
            executedIn: 'exec',
          });
        }
        case 'observe_terminal': {
          if (this.terminalProvider) {
            const text = await this.terminalProvider();
            return normalizeResult(name, { success: true, output: truncateText(text || '', 8000).text });
          }
          return normalizeResult(name, { success: false, error: '当前会话没有可读取的 SSH 终端输出' });
        }
        case 'sftp_list': {
          const adapter = await this._ssh();
          return normalizeResult(name, await adapter.list(a.path, { signal }));
        }
        case 'sftp_read': {
          const adapter = await this._ssh();
          const res = await adapter.readFile(a.path, { maxBytes: a.max_bytes });
          if (res.content != null) {
            const clipped = truncateText(res.content, 12000);
            res.content = clipped.text;
            res.truncated = clipped.truncated;
          }
          return normalizeResult(name, res);
        }
        case 'sftp_write': {
          const adapter = await this._ssh();
          return normalizeResult(name, await adapter.writeFile(a.path, a.content, { append: Boolean(a.append) }));
        }
        case 'sftp_upload': {
          const adapter = await this._ssh();
          const resolved = resolveLocalPath(a.localPath, this.localRoots);
          if (!resolved.ok) return normalizeResult(name, { success: false, error: resolved.reason });
          return normalizeResult(name, await adapter.uploadFile(resolved.path, a.remotePath));
        }
        case 'sftp_download': {
          const adapter = await this._ssh();
          const remoteFile = String(a.remotePath || '');
          const fallbackName = path.posix.basename(remoteFile.replace(/\\/g, '/')) || 'download.bin';
          const defaultDir = (this.localRoots && this.localRoots[0]) || path.join(os.homedir(), 'Downloads');
          const wanted = a.localPath ? String(a.localPath) : path.join(defaultDir, fallbackName);
          const resolved = resolveLocalPath(wanted, this.localRoots);
          if (!resolved.ok) return normalizeResult(name, { success: false, error: resolved.reason });
          return normalizeResult(name, await adapter.downloadFile(remoteFile, resolved.path));
        }
        case 'ui_snapshot': {
          if (!this.harness) return normalizeResult(name, { success: false, error: '当前任务未启用 Harness 快照能力' });
          return normalizeResult(name, redactDeep(await this.harness.uiSnapshot(a, { signal })));
        }
        case 'locate_text': {
          if (this.harness) return normalizeResult(name, redactDeep(await this.harness.locateText(a, { signal })));
          if (!this.gui) return normalizeResult(name, { success: false, error: '当前会话没有可用的远程桌面画面' });
          return normalizeResult(name, redactDeep(await this.gui.invoke(name, a, { signal })));
        }
        case 'ui_click':
        case 'ui_fill':
        case 'ui_toggle':
        case 'ui_select':
        case 'ui_expand':
        case 'ui_windows':
        case 'ui_focus_window':
        case 'ui_wait': {
          if (!this.harness) return normalizeResult(name, { success: false, error: '当前任务未启用 Harness 能力' });
          const method = {
            ui_click: 'uiClick',
            ui_fill: 'uiFill',
            ui_toggle: 'uiToggle',
            ui_select: 'uiSelect',
            ui_expand: 'uiExpand',
            ui_windows: 'uiWindows',
            ui_focus_window: 'uiFocusWindow',
            ui_wait: 'uiWait',
          }[name];
          return normalizeResult(name, redactDeep(await this.harness[method](a, { signal })));
        }
        case 'gui_wait': {
          const ms = Math.max(0, Math.min(10000, Math.round(Number(a.ms) || 0)));
          if (ms > 0) {
            await new Promise((resolve, reject) => {
              const timer = setTimeout(resolve, ms);
              const onAbort = () => {
                clearTimeout(timer);
                reject(new Error('任务已取消'));
              };
              if (signal) {
                if (signal.aborted) onAbort();
                else signal.addEventListener('abort', onAbort, { once: true });
              }
            });
          }
          return normalizeResult(name, { success: true, waitedMs: ms });
        }
        case 'gui_commands': {
          const parsed = parseBatch(a.commands);
          if (parsed.errors.length) {
            return normalizeResult(name, {
              success: false,
              error: `gui_commands 解析失败：${parsed.errors.map((e) => `第 ${e.line} 行 ${e.error}`).join('；')}`,
            });
          }
          return normalizeResult(name, { success: false, error: 'gui_commands 需由 Agent 运行时按行展开执行' });
        }
        case 'gui_inspect': {
          if (this.harness) return normalizeResult(name, redactDeep(await this.harness.guiInspect(a, { signal })));
          if (!this.gui) return normalizeResult(name, { success: false, error: '当前会话没有可用的远程桌面画面' });
          return normalizeResult(name, redactDeep(await this.gui.invoke(name, a, { signal })));
        }
        case 'gui_screenshot':
        case 'gui_move':
        case 'gui_scroll':
        case 'gui_click':
        case 'gui_type':
        case 'gui_key':
        case 'gui_chord':
        case 'gui_clipboard_get':
        case 'gui_clipboard_set': {
          if (!this.gui) return normalizeResult(name, { success: false, error: '当前会话没有可用的远程桌面画面' });
          const res = await this.gui.invoke(name, a, { signal });
          if (name === 'gui_screenshot' && res && typeof res.image === 'string' && res.image.startsWith('data:')) {
            // Image payload is attached separately by the runtime; keep structured metadata.
            return normalizeResult(name, { ...res, success: res.success !== false });
          }
          return normalizeResult(name, redactDeep(res));
        }
        default:
          return normalizeResult(name, { success: false, error: `未知工具：${name}` });
      }
    } catch (err) {
      return normalizeResult(name, { success: false, error: redactString(err && err.message ? err.message : String(err)) });
    }
  }
}

module.exports = { TOOL_DEFINITIONS, openAiTools, toolNames, ToolRouter, normalizeResult };
