const path = require('path');
const os = require('os');
const { truncateText, redactDeep, redactString } = require('./redact.cjs');
const { resolveLocalPath } = require('./policy.cjs');

const TOOL_DEFINITIONS = [
  {
    name: 'ssh_exec',
    description: '在远程主机执行一条 shell 命令并返回退出码、stdout、stderr。优先用只读命令观察；写操作会经过安全策略确认。',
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
    name: 'gui_screenshot',
    description: '截取当前远程桌面画面并返回压缩后的截图（含 remoteWidth/remoteHeight/imageWidth/imageHeight）。点击/移动坐标使用最近截图的图像像素坐标。',
    parameters: {
      type: 'object',
      properties: { fresh: { type: 'boolean', description: '是否跳过短暂缓存强制重新截取' } },
      required: [],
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
    description: '获取远程 Windows UI Automation 结构化元素快照（仅 agent-rdp 引擎可用时）。优先于纯视觉点击。',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'locate_text',
    description: '使用本地 OCR 在远程 Windows 画面中定位文本（仅 agent-rdp 引擎且启用 OCR 时可用）。',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '要查找的文本' },
        pattern: { type: 'boolean', description: '是否使用通配符模式' },
      },
      required: ['text'],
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
  constructor({ gui, sshProvider, shellProvider, terminalProvider, emit, localRoots, settings } = {}) {
    this.gui = gui || null;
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
          return normalizeResult(name, {
            success: Boolean(res.success),
            exitCode: res.exitCode,
            stdout: stdout.text,
            stderr: stderr.text,
            truncated: Boolean(res.truncated || stdout.truncated || stderr.truncated),
            durationMs: res.durationMs,
            executedIn: res.executedIn || 'exec',
            error: res.success ? '' : res.error || res.stderr || '命令执行失败',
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
        case 'gui_screenshot':
        case 'gui_move':
        case 'gui_scroll':
        case 'gui_click':
        case 'gui_type':
        case 'gui_key':
        case 'gui_chord':
        case 'gui_clipboard_get':
        case 'gui_clipboard_set':
        case 'ui_snapshot':
        case 'locate_text': {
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
