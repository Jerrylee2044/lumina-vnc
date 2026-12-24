const crypto = require('crypto');
const path = require('path');
const os = require('os');
const { redactString, redactDeep } = require('./redact.cjs');

const READ_ONLY_COMMANDS = new Set([
  'ls', 'll', 'pwd', 'cat', 'head', 'tail', 'less', 'more', 'file', 'stat', 'du', 'df', 'free', 'uptime',
  'uname', 'whoami', 'id', 'hostname', 'date', 'echo', 'printf', 'ps', 'pgrep', 'grep', 'wc', 'sort', 'uniq',
  'cut', 'tr', 'which', 'whereis', 'lscpu', 'lsblk', 'lsusb', 'lspci', 'nproc', 'vmstat', 'iostat', 'dmesg',
  'getent', 'host', 'dig', 'nslookup', 'ping', 'printenv', 'env', 'type', 'test', 'basename', 'dirname',
  'realpath', 'readlink', 'md5sum', 'sha1sum', 'sha256sum', 'true', 'false', 'sleep', 'find', 'tree',
  'systemctl', 'journalctl', 'git', 'docker', 'kubectl', 'ss', 'netstat', 'ip', 'lsof', 'findmnt', 'blkid',
  'top', 'sed', 'vmstat', 'mpstat', 'pidstat', 'timedatectl',
]);

const HIGH_RISK_PATTERNS = [
  { re: /(^|[;&|]\s*)(sudo|su|doas|pkexec)\b/i, reason: '禁止提权操作' },
  { re: /\b(runas|start-process\b.*-verb\s+runas)\b/i, reason: '禁止提权操作' },
  { re: /\brm\s+(-[a-z]*r[a-z]*f?|-[a-z]*f[a-z]*r)\b/i, reason: '禁止递归删除' },
  { re: /\b(remove-item|ri|del|erase|rd|rmdir)\b.*(-recurse|\/s\b|\/q\b)/i, reason: '禁止递归删除' },
  { re: /\brm\s+(-[^\s]+\s+)*(\/|\/\*|~|~\/\*|\*)(\s|$)/i, reason: '禁止删除关键路径' },
  { re: /\b(mkfs(\.\w+)?|fdisk|sfdisk|parted|wipefs|gdisk|diskpart)\b/i, reason: '禁止磁盘格式化或分区操作' },
  { re: /\bformat\s+[a-z]:/i, reason: '禁止磁盘格式化或分区操作' },
  { re: /\bdd\b.*\bof=\/dev\//i, reason: '禁止直接写入块设备' },
  { re: /\b(shutdown|reboot|poweroff|halt|telinit\s+[06]|init\s+[06])\b/i, reason: '禁止关机或重启' },
  { re: /\b(restart-computer|stop-computer|shutdown\.exe)\b/i, reason: '禁止关机或重启' },
  { re: /\bsystemctl\s+(reboot|poweroff|halt|kexec)\b/i, reason: '禁止关机或重启' },
  { re: /\bsystemctl\s+(stop|disable|mask)\s+[^\n]*(sshd|\bssh\b|firewalld|\bufw\b|apparmor|auditd|ebtables|nftables)\b/i, reason: '禁止修改系统安全配置' },
  { re: /(^|[;&|]\s*)(?:sudo\s+)?(visudo|useradd|usermod|userdel|passwd|chpasswd|adduser|deluser|groupadd|groupdel)\b/i, reason: '禁止修改系统账户或安全配置' },
  { re: /(^|[;&|]\s*)net\s+(user|localgroup)\b/i, reason: '禁止修改系统账户或安全配置' },
  { re: /\b(iptables\s+(-f|-p|--flush|--policy)|ufw\s+(disable|reset)|setenforce\s+0|aa-disable|auditctl\s+-e\s+0)\b/i, reason: '禁止修改系统安全配置' },
  { re: /\b(netsh\s+advfirewall|set-mppreference|add-mppreference|set-executionpolicy)\b/i, reason: '禁止修改系统安全配置' },
  { re: /\b(bcdedit|bootrec|vssadmin\s+delete|wbadmin\s+delete|cipher\s+\/w)\b/i, reason: '禁止修改启动或恢复配置' },
  { re: /\b(reg\s+(add|delete|import|load|unload)\b.*(hklm|hkey_local_machine|sam|security|system))/i, reason: '禁止修改系统注册表安全项' },
  { re: /(\/etc\/(shadow|gshadow|sudoers|sudoers\.d|ssh\/sshd_config)|\/etc\/pam\.d\/|authorized_keys)/i, reason: '禁止读取或修改系统安全配置/凭据' },
  { re: /(\.ssh\/id_(rsa|dsa|ecdsa|ed25519)|id_rsa|id_ed25519|id_ecdsa|\.aws\/credentials|\.kube\/config|\.docker\/config\.json|\.git-credentials|\.netrc|credentials\.json|logins\.json|key4\.db|login data|lsass|mimikatz|procdump|cmdkey\s+\/list|security\s+(find-generic-password|dump-keychain)|reg\s+save\b.*(sam|security|system))/i, reason: '禁止读取凭据或密钥材料' },
  { re: /\b(crontab\s+-r|sysctl\s+-w\s+.*(kernel\.|net\.ip_forward)|chmod\s+(-r\s+)?\d+\s+\/(\s|$)|chown\s+(-r\s+)?\S+\s+\/(\s|$))/i, reason: '禁止破坏系统权限或安全配置' },
  { re: /\b(find\b.*-(delete|exec)|xargs\s+rm\b)/i, reason: '禁止批量删除' },
  { re: /\b(mv|cp|ln|tee|truncate)\b.*(\/etc\/|\/boot\/|\/usr\/bin\/|\/sbin\/)/i, reason: '禁止写入系统关键目录' },
  { re: /\b(>\s*\/etc\/|>>\s*\/etc\/|>\s*\/boot\/|>\s*\/dev\/sd)/i, reason: '禁止写入系统关键路径' },
];

const SAFE_AUTO_TOOLS = new Set([
  'gui_move',
  'gui_scroll',
  'gui_click',
  'gui_type',
  'gui_screenshot',
  'ui_snapshot',
  'locate_text',
  'ui_click',
  'ui_fill',
  'ui_toggle',
  'ui_select',
  'ui_expand',
  'ui_windows',
  'ui_focus_window',
  'ui_wait',
  'gui_inspect',
  'gui_wait',
  'gui_clipboard_get',
  'observe_terminal',
  'ssh_system_status',
  'ssh_list_processes',
  'sftp_list',
  'open_remote_directory',
  'exit_plan_mode',
  'todo_write',
]);

const TOOL_RISK = {
  ssh_exec: 'medium',
  ssh_system_status: 'read',
  ssh_list_processes: 'read',
  observe_terminal: 'read',
  sftp_list: 'read',
  open_remote_directory: 'low',
  exit_plan_mode: 'read',
  todo_write: 'read',
  sftp_read: 'read',
  sftp_write: 'medium',
  sftp_upload: 'medium',
  sftp_download: 'medium',
  gui_screenshot: 'read',
  gui_move: 'low',
  gui_scroll: 'low',
  gui_click: 'low',
  gui_type: 'low',
  gui_key: 'medium',
  gui_chord: 'medium',
  gui_clipboard_get: 'read',
  gui_clipboard_set: 'medium',
  ui_snapshot: 'read',
  locate_text: 'read',
  ui_click: 'low',
  ui_fill: 'low',
  ui_toggle: 'low',
  ui_select: 'low',
  ui_expand: 'low',
  ui_windows: 'read',
  ui_focus_window: 'low',
  ui_wait: 'read',
  gui_inspect: 'read',
  gui_commands: 'low',
  gui_wait: 'read',
};

const ALWAYS_ASK_CATEGORIES = new Set(['credentials']);

function classifyActionCategories(name, args) {
  const a = args && typeof args === 'object' ? args : {};
  const categories = new Set();
  if (name === 'ssh_exec') {
    const cmd = String(a.command || '');
    if (/\b(rm|rmdir|unlink|shred|truncate)\b/i.test(cmd) || /\bfind\b.*-(delete|exec)\b/i.test(cmd)) categories.add('delete');
    if (/\b(git\s+push|curl\b[^\n]*(?:-x\s+(?:post|put|delete)|--data|\s-d\s)|wget\b|mailx?\b|sendmail\b|scp\b|rsync\b)/i.test(cmd)) categories.add('send');
    if (/\b(apt|yum|dnf|zypper|snap|pip|npm|cargo)\s+(install|publish|upload)\b|\b(kubectl|helm)\s+(apply|delete|upgrade|uninstall)\b|\bdocker\s+(push|rm|rmi|prune)\b/i.test(cmd)) categories.add('change');
    if (/\b(kill|pkill|killall)\b|\bsystemctl\s+(stop|disable|mask|restart)\b/i.test(cmd)) categories.add('close');
    if (/\b(passwd|chpasswd|useradd|usermod|visudo|ssh-keygen)\b|(^|[\s/])\.ssh\/|authorized_keys/i.test(cmd)) categories.add('credentials');
  }
  if (name === 'sftp_write' && !a.append) categories.add('overwrite');
  if (name === 'sftp_upload') categories.add('overwrite');
  if (name === 'gui_chord') {
    const keys = (Array.isArray(a.keys) ? a.keys : []).map((k) => String(k).toLowerCase());
    const joined = keys.join('+');
    if (/(alt\+f4|ctrl\+q|control\+q|meta\+q|cmd\+q|super\+q|ctrl\+w|control\+w|meta\+w|cmd\+w|super\+w|ctrl\+shift\+w|control\+shift\+w)/.test(joined)) categories.add('close');
    if (/(shift\+delete|shift\+forwarddelete)/.test(joined)) categories.add('delete');
    if (/(ctrl\+alt\+del|control\+alt\+delete)/.test(joined)) categories.add('credentials');
  }
  if (name === 'gui_key') {
    const key = String(a.key || '').toLowerCase();
    const mods = (Array.isArray(a.modifiers) ? a.modifiers : []).map((k) => String(k).toLowerCase());
    if ((key === 'f4' && mods.some((m) => m === 'alt')) || ((key === 'q' || key === 'w') && mods.some((m) => m === 'ctrl' || m === 'control'))) categories.add('close');
    if (key === 'delete' && mods.some((m) => m === 'shift')) categories.add('delete');
  }
  if (name === 'gui_type' || name === 'ui_fill' || name === 'gui_clipboard_set') {
    const text = String(a.text || '');
    if (/^(?:\*{3,}|password|passwd|密码|口令)$/i.test(text.trim())) categories.add('credentials');
  }
  return [...categories];
}

function stripQuotes(value) {
  const text = String(value || '').trim();
  if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'"))) {
    return text.slice(1, -1);
  }
  return text;
}

function splitCommandSegments(command) {
  const segments = [];
  let current = '';
  let quote = '';
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    if (quote) {
      current += ch;
      if (ch === quote && command[i - 1] !== '\\') quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === ';' || ch === '\n') {
      segments.push(current);
      current = '';
      continue;
    }
    if ((ch === '&' && command[i + 1] === '&') || (ch === '|' && command[i + 1] === '|')) {
      segments.push(current);
      current = '';
      i += 1;
      continue;
    }
    if (ch === '|') {
      segments.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  if (current) segments.push(current);
  return segments.map((s) => s.trim()).filter(Boolean);
}

function isReadOnlyCommand(command) {
  const raw = String(command || '').trim();
  if (!raw) return false;
  if (/[`$]\(/.test(raw)) return false;
  if (/(^|[^2])>\s*[^&]/.test(raw) || />>/.test(raw)) return false;
  const segments = splitCommandSegments(raw);
  if (!segments.length) return false;
  for (const segment of segments) {
    const tokens = segment.split(/\s+/).filter(Boolean);
    let idx = 0;
    while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx])) idx += 1;
    const binRaw = tokens[idx] || '';
    const bin = binRaw.split('/').pop().toLowerCase();
    if (!bin) return false;
    if (bin === 'command') {
      const flag = tokens[idx + 1] || '';
      if ((flag === '-v' || flag === '-V') && tokens.length === idx + 3) continue;
      return false;
    }
    if (bin === 'curl') {
      const rest = tokens.slice(idx + 1);
      if (rest.length && rest.every((t) => ['--version', '-V', '--help', '-h'].includes(t.toLowerCase()))) continue;
      return false;
    }
    if (bin === 'python3' || bin === 'python') {
      const rest = tokens.slice(idx + 1);
      if (rest.length === 1 && ['--version', '-V'].includes(rest[0].toLowerCase())) continue;
      return false;
    }
    if (!READ_ONLY_COMMANDS.has(bin)) return false;
    if (bin === 'find' && /\s-(delete|exec|execdir|ok)\b/i.test(segment)) return false;
    if (bin === 'env' || bin === 'printenv') {
      if (tokens.slice(idx + 1).some((t) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(t))) return false;
    }
    if (bin === 'systemctl') {
      const sub = (tokens[idx + 1] || '').toLowerCase();
      if (!['status', 'is-active', 'is-enabled', 'show', 'list-units', 'list-unit-files', 'cat'].includes(sub)) return false;
    }
    if (bin === 'ip') {
      const sub = (tokens[idx + 1] || '').toLowerCase();
      if (!['addr', 'address', 'a', 'route', 'r', 'link', 'l'].includes(sub)) return false;
      if (/\b(set|add|del|delete|change|replace|flush)\b/i.test(segment)) return false;
    }
    if (bin === 'git') {
      const sub = (tokens[idx + 1] || '').toLowerCase();
      if (!['status', 'log', 'diff', 'show', 'branch', 'remote', 'rev-parse', 'describe', 'tag'].includes(sub)) return false;
      if (sub === 'branch' && tokens.some((t) => /^-(d|D|m|M)$/.test(t))) return false;
    }
    if (bin === 'docker') {
      const sub = (tokens[idx + 1] || '').toLowerCase();
      if (!['ps', 'images', 'logs', 'inspect', 'version', 'info', 'stats'].includes(sub)) return false;
    }
    if (bin === 'kubectl') {
      const sub = (tokens[idx + 1] || '').toLowerCase();
      if (!['get', 'describe', 'logs', 'version', 'api-resources'].includes(sub)) return false;
    }
    if (bin === 'journalctl' && /--vacuum|--rotate|--flush/.test(segment)) return false;
    if (bin === 'top' && !tokens.some((t) => /^-b/.test(t) || t === '--batch')) return false;
    if (bin === 'sed') {
      if (tokens.some((t) => t === '-i' || t.startsWith('-i') || t.startsWith('--in-place'))) return false;
      if (!tokens.some((t) => t === '-n' || /^-n/.test(t))) return false;
      if (/\bw\s+\S/.test(segment) || /(^|;)\s*e(\s|$)/.test(segment)) return false;
    }
  }
  return true;
}

function normalizeRemotePath(input) {
  const raw = String(input || '').replace(/\\/g, '/').trim();
  if (!raw) return '/';
  if (raw.includes('\0')) return '';
  const expanded = raw.startsWith('~') ? `/home/user${raw.slice(1)}` : raw;
  const normalized = path.posix.normalize(expanded.startsWith('/') ? expanded : `/${expanded}`);
  return normalized;
}

function isTraversalPath(input) {
  const raw = String(input || '').replace(/\\/g, '/');
  return raw.split('/').includes('..');
}

function isSensitiveRemotePath(input) {
  const p = normalizeRemotePath(input).toLowerCase();
  const home = `/home/${os.userInfo().username || 'user'}`;
  const patterns = [
    /^\/etc\/(shadow|gshadow|sudoers|sudoers\.d|ssh\/sshd_config|pam\.d)/,
    /(^|\/)\.ssh\/id_(rsa|dsa|ecdsa|ed25519)/,
    /(^|\/)\.ssh\/authorized_keys$/,
    /(^|\/)\.aws\/credentials$/,
    /(^|\/)\.kube\/config$/,
    /(^|\/)\.docker\/config\.json$/,
    /(^|\/)\.git-credentials$/,
    /(^|\/)\.netrc$/,
    /(^|\/)credentials\.json$/,
    /(^|\/)logins\.json$/,
    /(^|\/)key4\.db$/,
    /(^|\/)login data$/,
    /^\/proc\/.*\/environ$/,
  ];
  if (p.startsWith(home.toLowerCase() + '/.ssh/') && /id_|authorized_keys/.test(p)) return true;
  return patterns.some((re) => re.test(p));
}

function defaultLocalRoots() {
  const home = os.homedir();
  return [path.join(home, 'Downloads'), path.join(home, 'Documents'), path.join(home, 'Desktop'), os.tmpdir()].map((p) =>
    path.resolve(p)
  );
}

function resolveLocalPath(input, roots) {
  const raw = String(input || '').trim();
  if (!raw || raw.includes('\0')) return { ok: false, reason: '本地路径无效' };
  if (isTraversalPath(raw)) return { ok: false, reason: '路径越界：不允许包含 .. 的本地路径' };
  let expanded = raw;
  if (raw === '~') expanded = os.homedir();
  else if (raw.startsWith('~/')) expanded = path.join(os.homedir(), raw.slice(2));
  const resolved = path.resolve(expanded);
  const allowed = (Array.isArray(roots) && roots.length ? roots : defaultLocalRoots()).map((r) => path.resolve(String(r)));
  const inside = allowed.some((root) => resolved === root || resolved.startsWith(root + path.sep));
  if (!inside) return { ok: false, reason: `本地路径越界：仅允许访问 ${allowed.join('、')}` };
  const lower = resolved.toLowerCase();
  const home = os.homedir().toLowerCase();
  if (/(^|[\\/])\.ssh([\\/]|$)|(^|[\\/])\.aws([\\/]|$)|(^|[\\/])\.gnupg([\\/]|$)/.test(lower) || lower.startsWith('/etc/')) {
    return { ok: false, reason: '禁止读取本地凭据或系统敏感目录' };
  }
  if (home && resolved === os.homedir()) return { ok: false, reason: '本地路径越界：不允许直接访问用户主目录' };
  return { ok: true, path: resolved };
}

function globToRegExp(pattern) {
  const escaped = String(pattern || '').replace(/[.+^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${escaped.replace(/\*/g, '[\\s\\S]*').replace(/\?/g, '[\\s\\S]')}$`);
}

function parsePermissionPattern(pattern) {
  const trimmed = String(pattern || '').trim();
  if (!trimmed) return null;
  const openIdx = trimmed.indexOf('(');
  if (openIdx === -1) return { tool: trimmed, argPattern: '' };
  if (!trimmed.endsWith(')')) return null;
  const tool = trimmed.slice(0, openIdx).trim();
  const argPattern = trimmed.slice(openIdx + 1, -1);
  if (!tool) return null;
  return { tool, argPattern };
}

function parsePermissionRules(input) {
  const entries = [];
  if (Array.isArray(input)) {
    for (const item of input) {
      if (typeof item === 'string') {
        const trimmed = item.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const m = trimmed.match(/^(allow|ask|deny)\s+(.+)$/i);
        if (m) entries.push({ decision: m[1].toLowerCase(), pattern: m[2].trim() });
      } else if (item && typeof item === 'object') {
        entries.push({ decision: String(item.decision || '').toLowerCase(), pattern: String(item.pattern || '').trim() });
      }
    }
  } else {
    for (const rawLine of String(input || '').split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const m = line.match(/^(allow|ask|deny)\s+(.+)$/i);
      if (m) entries.push({ decision: m[1].toLowerCase(), pattern: m[2].trim() });
    }
  }
  const rules = [];
  for (const entry of entries) {
    if (!['allow', 'ask', 'deny'].includes(entry.decision)) continue;
    const parsed = parsePermissionPattern(entry.pattern);
    if (!parsed) continue;
    rules.push({
      decision: entry.decision,
      pattern: parsed.argPattern ? `${parsed.tool}(${parsed.argPattern})` : parsed.tool,
      tool: parsed.tool,
      argPattern: parsed.argPattern,
    });
    if (rules.length >= 200) break;
  }
  return rules;
}

function permissionRuleSubjects(name, args) {
  const a = args && typeof args === 'object' ? args : {};
  switch (name) {
    case 'ssh_exec':
      return [String(a.command || '')];
    case 'sftp_list':
    case 'sftp_read':
    case 'sftp_write':
    case 'sftp_download':
      return [String(a.path || a.remotePath || ''), String(a.localPath || '')].filter(Boolean);
    case 'sftp_upload':
      return [String(a.remotePath || ''), String(a.localPath || '')].filter(Boolean);
    case 'open_remote_directory':
      return [String(a.path || '')];
    case 'gui_type':
    case 'gui_clipboard_set':
    case 'ui_fill':
    case 'locate_text':
      return [String(a.text || '')];
    case 'gui_key':
      return [String(a.key || '')];
    case 'gui_chord':
      return [Array.isArray(a.keys) ? a.keys.join('+') : ''];
    case 'ui_click':
    case 'ui_toggle':
    case 'ui_select':
    case 'ui_expand':
      return [String(a.ref || '')];
    case 'ui_focus_window':
      return [String(a.selector || a.title || '')];
    default:
      return [JSON.stringify(a)];
  }
}

function matchPermissionRule(rule, name, args) {
  if (!rule) return false;
  if (rule.tool !== '*' && !globToRegExp(rule.tool).test(String(name || ''))) return false;
  if (!rule.argPattern) return true;
  const re = globToRegExp(rule.argPattern);
  return permissionRuleSubjects(name, args).some((subject) => re.test(String(subject || '')));
}

function evaluatePermissionRules(rulesInput, name, args) {
  const rules = parsePermissionRules(rulesInput);
  if (!rules.length) return null;
  for (const decision of ['deny', 'ask', 'allow']) {
    for (const rule of rules) {
      if (rule.decision === decision && matchPermissionRule(rule, name, args)) {
        return { decision, rule };
      }
    }
  }
  return null;
}

const PLAN_MODE_READ_TOOLS = new Set([
  'ssh_system_status',
  'ssh_list_processes',
  'observe_terminal',
  'sftp_list',
  'sftp_read',
  'gui_screenshot',
  'gui_inspect',
  'locate_text',
  'ui_snapshot',
  'ui_windows',
  'ui_wait',
  'gui_clipboard_get',
  'gui_wait',
  'todo_write',
  'exit_plan_mode',
]);

function isPlanModeAllowed(name, args) {
  if (PLAN_MODE_READ_TOOLS.has(name)) return true;
  if (name === 'ssh_exec') {
    const analyzed = analyzeShellCommand(args && args.command);
    return analyzed.risk === 'read' && !analyzed.blocked;
  }
  return false;
}

function analyzeShellCommand(command) {
  const text = String(command || '').trim();
  if (!text) return { risk: 'medium', reason: '空命令' };
  for (const item of HIGH_RISK_PATTERNS) {
    if (item.re.test(text)) return { risk: 'high', reason: item.reason, blocked: true };
  }
  if (isReadOnlyCommand(text)) return { risk: 'read', reason: '只读查询命令' };
  return { risk: 'medium', reason: '会改变远程状态的命令' };
}

function summarizeAction(name, args) {
  const a = args && typeof args === 'object' ? args : {};
  switch (name) {
    case 'ssh_exec':
      return `执行命令：${truncateSummary(redactString(String(a.command || '')))}`;
    case 'ssh_system_status':
      return '读取远程系统状态';
    case 'ssh_list_processes':
      return '查看远程进程列表';
    case 'observe_terminal':
      return '读取 SSH 终端最近输出';
    case 'sftp_list':
      return `列出远程目录：${a.path || '~'}`;
    case 'open_remote_directory':
      return `在远程桌面打开目录：${a.path || ''}`;
    case 'exit_plan_mode':
      return `提交执行计划（${truncateSummary(redactString(String(a.plan || '')))}）`;
    case 'todo_write':
      return `更新任务清单（${Array.isArray(a.items) ? a.items.length : 0} 项）`;
    case 'sftp_read':
      return `读取远程文件：${a.path || ''}`;
    case 'sftp_write':
      return `写入远程文件：${a.path || ''}（${String(a.content || '').length} 字符${a.append ? '，追加' : ''}）`;
    case 'sftp_upload':
      return `上传本地文件：${a.localPath || ''} → ${a.remotePath || ''}`;
    case 'sftp_download':
      return `下载远程文件：${a.remotePath || ''} → ${a.localPath || '（默认下载目录）'}`;
    case 'gui_screenshot':
      return '截取远程桌面画面';
    case 'gui_move':
      return `移动鼠标到 (${a.x}, ${a.y})`;
    case 'gui_scroll':
      return `在 (${a.x}, ${a.y}) 滚动 (${a.deltaX || 0}, ${a.deltaY || 0})`;
    case 'gui_click':
      return `${a.clickCount === 2 ? '双击' : '点击'} (${a.x}, ${a.y}) ${a.button || 'left'}`;
    case 'gui_type':
      return `输入文本：${truncateSummary(redactString(String(a.text || '')))}`;
    case 'gui_key':
      return `按下按键：${a.key || ''}`;
    case 'gui_chord':
      return `发送组合键：${Array.isArray(a.keys) ? a.keys.join('+') : ''}`;
    case 'gui_clipboard_get':
      return '读取远程剪贴板';
    case 'gui_clipboard_set':
      return `设置远程剪贴板：${truncateSummary(redactString(String(a.text || '')))}`;
    case 'ui_snapshot':
      return '获取远程 UI 自动化元素快照';
    case 'locate_text':
      return `在远程画面定位文本：${a.text || ''}`;
    case 'ui_click':
      return `点击界面元素 ${a.ref || ''}${a.clickCount === 2 ? '（双击）' : ''}`;
    case 'ui_fill':
      return `填写元素 ${a.ref || ''}：${truncateSummary(redactString(String(a.text || '')))}`;
    case 'ui_toggle':
      return `切换元素状态 ${a.ref || ''}${a.state ? ` → ${a.state}` : ''}`;
    case 'ui_select':
      return `选择元素 ${a.ref || ''}${a.item ? ` 的子项 ${a.item}` : ''}`;
    case 'ui_expand':
      return `展开元素 ${a.ref || ''}`;
    case 'ui_windows':
      return '列出远程 Windows 窗口';
    case 'ui_focus_window':
      return `切换远程窗口焦点：${a.selector || a.title || ''}`;
    case 'ui_wait':
      return `等待界面条件：${a.condition || ''}${a.text ? ` "${a.text}"` : ''}${a.selector ? ` ${a.selector}` : ''}`;
    case 'gui_inspect':
      return `放大查看远程画面区域${a.ref ? ` ${a.ref}` : ''}`;
    case 'gui_commands':
      return `批量执行 GUI 命令：${truncateSummary(redactString(String(a.commands || '').replace(/\s+/g, ' ')))}`;
    case 'gui_wait':
      return `等待界面响应 ${a.ms || 0} 毫秒`;
    default:
      return `调用工具 ${name}`;
  }
}

function truncateSummary(text) {
  const s = String(text || '');
  return s.length > 160 ? `${s.slice(0, 157)}…` : s;
}

function canonicalize(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalize(v)).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalize(value[k])}`).join(',')}}`;
}

function hashAction(name, args) {
  const canonical = canonicalize({ tool: String(name || ''), args: args && typeof args === 'object' ? args : {} });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

function normalizeSafetyMode(mode) {
  if (mode === 'always' || mode === 'necessary' || mode === 'full') return mode;
  if (mode === 'confirm' || mode === 'readonly') return 'always';
  if (mode === 'auto') return 'full';
  return 'always';
}

function evaluatePolicy(name, rawArgs, context = {}) {
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
  const mode = normalizeSafetyMode(context.safetyMode);
  const baseRisk = TOOL_RISK[name] || 'medium';
  let risk = baseRisk;
  let blocked = false;
  let highRisk = false;
  let reason = '';

  if (baseRisk === 'high') {
    blocked = true;
    reason = '该工具属于高风险操作';
  }

  if (name === 'ssh_exec') {
    const analyzed = analyzeShellCommand(args.command);
    risk = analyzed.risk;
    if (analyzed.blocked) {
      if (context.allowHighRiskConfirm) {
        highRisk = true;
        risk = 'high';
        reason = `${analyzed.reason}（高风险命令，需要人工确认）`;
      } else {
        blocked = true;
        reason = analyzed.reason;
      }
    } else {
      reason = analyzed.reason;
    }
  }

  const remotePathTool = ['sftp_list', 'sftp_read', 'sftp_write', 'sftp_download'].includes(name);
  const remotePath = remotePathTool ? String(args.path || args.remotePath || '') : '';
  if (remotePath) {
    if (isTraversalPath(remotePath)) {
      blocked = true;
      risk = 'high';
      reason = '路径越界：远程路径不允许包含 ..';
    } else if (isSensitiveRemotePath(remotePath) && name !== 'sftp_list') {
      blocked = true;
      risk = 'high';
      reason = '禁止访问远程凭据或系统安全配置路径';
    } else if (isSensitiveRemotePath(remotePath) && name === 'sftp_list') {
      blocked = true;
      risk = 'high';
      reason = '禁止浏览远程凭据目录';
    }
  }

  if (name === 'sftp_upload' || name === 'sftp_download') {
    const localField = name === 'sftp_upload' ? args.localPath : args.localPath;
    if (localField) {
      const resolved = resolveLocalPath(localField, context.localRoots);
      if (!resolved.ok) {
        blocked = true;
        risk = 'high';
        reason = resolved.reason;
      } else {
        args.localPath = resolved.path;
      }
    } else if (name === 'sftp_download') {
      // Destination defaults to Downloads/<name>; allowed.
    }
  }

  if (name === 'sftp_write') {
    const content = String(args.content || '');
    if (content.length > 512 * 1024) {
      blocked = true;
      risk = 'high';
      reason = '单次写入内容过大，请拆分或使用上传';
    }
  }

  if (name === 'gui_chord' && Array.isArray(args.keys)) {
    const lowered = args.keys.map((k) => String(k).toLowerCase());
    if (lowered.includes('delete') || lowered.includes('ctrl+alt+del')) {
      // Ctrl+Alt+Del is a system security screen; require confirmation even in auto.
      risk = 'medium';
    }
  }

  const ruleMatch = evaluatePermissionRules(context.permissionRules, name, args);
  const categories = classifyActionCategories(name, args);
  let requiresConfirm = false;
  let allowed = true;
  if (blocked) {
    allowed = false;
    requiresConfirm = false;
  } else if (ruleMatch && ruleMatch.decision === 'deny') {
    blocked = true;
    allowed = false;
    requiresConfirm = false;
    reason = `权限规则拒绝（${ruleMatch.rule.pattern}）`;
  } else if (ruleMatch && ruleMatch.decision === 'ask') {
    requiresConfirm = true;
  } else if (ruleMatch && ruleMatch.decision === 'allow') {
    requiresConfirm = false;
  } else if (mode === 'always') {
    // 始终询问：只读观察自动执行，任何会改变远程状态的动作都需要确认。
    requiresConfirm = risk !== 'read';
  } else if (mode === 'necessary') {
    // 必要时询问：只读与低风险界面操作自动执行，命令/文件写入/特殊按键等按需确认。
    requiresConfirm = risk === 'medium';
  } else if (mode === 'full') {
    // 完全自动：非高危动作全部自动执行；高危操作仍由风险分类器硬性拦截。
    requiresConfirm = false;
  }
  if (!blocked && highRisk) {
    requiresConfirm = true;
  }
  if (!blocked && categories.some((c) => ALWAYS_ASK_CATEGORIES.has(c))) {
    requiresConfirm = true;
    if (!reason) reason = '涉及凭据或敏感信息的操作需要确认';
  }
  if (!blocked && categories.includes('close') && mode === 'necessary') requiresConfirm = true;

  const redactedArgs = redactDeep(args);
  return {
    tool: name,
    mode,
    risk,
    blocked,
    highRisk,
    allowed,
    requiresConfirm,
    categories,
    reason,
    summary: summarizeAction(name, redactedArgs),
    args: redactedArgs,
    actionHash: hashAction(name, args),
    rule: ruleMatch ? { decision: ruleMatch.decision, pattern: ruleMatch.rule.pattern } : null,
  };
}

function createConfirmBinding(name, args) {
  let clonedArgs = {};
  try {
    clonedArgs = JSON.parse(JSON.stringify(args && typeof args === 'object' ? args : {}));
  } catch {
    clonedArgs = {};
  }
  const action = { tool: String(name || ''), args: clonedArgs };
  const actionHash = hashAction(action.tool, action.args);
  return {
    action,
    actionHash,
    verify(currentName, currentArgs) {
      return hashAction(currentName, currentArgs) === actionHash;
    },
  };
}

module.exports = {
  TOOL_RISK,
  classifyActionCategories,
  ALWAYS_ASK_CATEGORIES,
  normalizeSafetyMode,
  SAFE_AUTO_TOOLS,
  READ_ONLY_COMMANDS,
  isReadOnlyCommand,
  analyzeShellCommand,
  evaluatePolicy,
  summarizeAction,
  hashAction,
  createConfirmBinding,
  isTraversalPath,
  isSensitiveRemotePath,
  resolveLocalPath,
  normalizeRemotePath,
  defaultLocalRoots,
  parsePermissionRules,
  permissionRuleSubjects,
  matchPermissionRule,
  evaluatePermissionRules,
  isPlanModeAllowed,
};
