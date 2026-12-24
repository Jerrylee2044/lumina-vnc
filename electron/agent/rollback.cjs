const crypto = require('crypto');
const path = require('path');
const { redactString } = require('./redact.cjs');
const { analyzeShellCommand } = require('./policy.cjs');

const STATE_ROOT = '.lumina/agent-tasks';
const IGNORED_PATHS = ['~/.cache', '~/.npm', '~/.local/share/Trash', '~/snap'];
const TRACKED_CONFIGS = ['.bashrc', '.profile', '.bash_profile', '.bash_login', '.zshrc', '.npmrc', '.gitconfig', '.config/npm/npmrc'];
const MAX_LIST = 1500;

function shQuote(value) {
  return `'${String(value == null ? '' : value).replace(/'/g, `'\\''`)}'`;
}

function normalizePosix(value) {
  const raw = String(value == null ? '' : value);
  if (!raw.includes('/')) return raw;
  const normalized = path.posix.normalize(raw);
  return normalized.length > 1 && normalized.endsWith('/') ? normalized.slice(0, -1) : normalized;
}

function remoteStateDir(home, taskId) {
  return `${home.replace(/\/+$/, '')}/${STATE_ROOT}/${taskId}`;
}

function buildInitScript(taskId) {
  const state = `$HOME/${STATE_ROOT}/${taskId}`;
  const prune = [
    `-path "${state}"`,
    '-path "$HOME/.lumina"',
    '-path "$HOME/.cache"',
    '-path "$HOME/.npm"',
    '-path "$HOME/.local/share/Trash"',
    '-path "$HOME/snap"',
  ].join(' -o ');
  return [
    'set -u',
    `STATE="${state}"`,
    'umask 077',
    'mkdir -p "$STATE/backups" "$STATE/files" || exit 0',
    ': > "$STATE/marker"',
    'printf "__HOME__%s\\n" "$HOME"',
    'printf "__HOST__%s\\n" "$(hostname 2>/dev/null || true)"',
    'printf "__USER__%s\\n" "$(whoami 2>/dev/null || true)"',
    `find "$HOME" -xdev \\( ${prune} \\) -prune -o -printf '%p\\n' 2>/dev/null | sort -u > "$STATE/baseline.txt"`,
    ': > "$STATE/backup-names.txt"',
    `for name in ${TRACKED_CONFIGS.map(shQuote).join(' ')}; do`,
    '  if [ -f "$HOME/$name" ]; then',
    '    mkdir -p "$STATE/backups/$(dirname "$name")" 2>/dev/null || true',
    '    if cp -p "$HOME/$name" "$STATE/backups/$name" 2>/dev/null; then printf \'%s\\n\' "$name" >> "$STATE/backup-names.txt"; fi',
    '  fi',
    'done',
    'echo "__BACKUPS__"',
    'cat "$STATE/backup-names.txt" 2>/dev/null || true',
    'echo "__END__"',
  ].join('\n');
}

function buildFinalizeScript(taskId) {
  const state = `$HOME/${STATE_ROOT}/${taskId}`;
  const prune = [
    `-path "${state}"`,
    '-path "$HOME/.lumina"',
    '-path "$HOME/.cache"',
    '-path "$HOME/.npm"',
    '-path "$HOME/.local/share/Trash"',
    '-path "$HOME/snap"',
  ].join(' -o ');
  return [
    'set -u',
    `STATE="${state}"`,
    'if [ ! -d "$STATE" ]; then echo "__NOT_INIT__"; exit 0; fi',
    `find "$HOME" -xdev \\( ${prune} \\) -prune -o -printf '%p\\n' 2>/dev/null | sort -u > "$STATE/current.txt"`,
    `find "$HOME" -xdev \\( ${prune} \\) -prune -o -newer "$STATE/marker" \\( -type f -o -type l \\) -printf '%p\\n' 2>/dev/null | sort -u > "$STATE/changed.txt"`,
    'comm -23 "$STATE/current.txt" "$STATE/baseline.txt" > "$STATE/new.txt" 2>/dev/null || true',
    'comm -12 "$STATE/current.txt" "$STATE/baseline.txt" > "$STATE/existing.txt" 2>/dev/null || true',
    'comm -12 "$STATE/changed.txt" "$STATE/existing.txt" > "$STATE/modified.txt" 2>/dev/null || true',
    'comm -23 "$STATE/baseline.txt" "$STATE/current.txt" > "$STATE/deleted.txt" 2>/dev/null || true',
    ': > "$STATE/changed-backups.txt"',
    'if [ -f "$STATE/backup-names.txt" ]; then',
    '  while IFS= read -r name; do',
    '    [ -z "$name" ] && continue',
    '    if [ ! -e "$HOME/$name" ] || ! cmp -s "$HOME/$name" "$STATE/backups/$name"; then printf \'%s\\n\' "$name" >> "$STATE/changed-backups.txt"; fi',
    '  done < "$STATE/backup-names.txt"',
    'fi',
    'printf "__HOME__%s\\n" "$HOME"',
    'echo "__NEW__"',
    `head -n ${MAX_LIST} "$STATE/new.txt" 2>/dev/null || true`,
    'echo "__MODIFIED__"',
    `head -n ${MAX_LIST} "$STATE/modified.txt" 2>/dev/null || true`,
    'echo "__DELETED__"',
    `head -n ${MAX_LIST} "$STATE/deleted.txt" 2>/dev/null || true`,
    'echo "__CHANGED_BACKUPS__"',
    `head -n ${MAX_LIST} "$STATE/changed-backups.txt" 2>/dev/null || true`,
    'echo "__END__"',
  ].join('\n');
}

function buildBackupFileScript(stateDir, target, backupPath) {
  return [
    `STATE=${shQuote(stateDir)}`,
    'umask 077',
    'mkdir -p "$STATE/files" 2>/dev/null || true',
    `target=${shQuote(target)}`,
    `backup=${shQuote(backupPath)}`,
    'if [ -e "$target" ] || [ -L "$target" ]; then',
    '  if cp -a -- "$target" "$backup" 2>/dev/null; then echo "__EXISTED__"; else echo "__ERROR__"; fi',
    'else',
    '  echo "__MISSING__"',
    'fi',
  ].join('\n');
}

function buildCleanupScript(stateDir, home) {
  return [
    `STATE=${shQuote(stateDir)}`,
    `HOME_DIR=${shQuote(home)}`,
    'if [ -n "$STATE" ] && [ "$STATE" != "/" ] && [ "$STATE" != "$HOME_DIR" ]; then rm -rf -- "$STATE"; fi',
    'rmdir "$HOME_DIR/.lumina/agent-tasks" "$HOME_DIR/.lumina" 2>/dev/null || true',
    'echo "__END__"',
  ].join('\n');
}

function isSafeDeletePath(target, home, stateDir) {
  const p = normalizePosix(target);
  if (!p || p === '/' || p === '.' || p.includes('\0') || /\n/.test(p)) return false;
  if (home && p === home) return false;
  if (stateDir && (p === stateDir || p.startsWith(`${stateDir}/`))) return false;
  const homeNorm = home ? home.replace(/\/+$/, '') : '';
  return Boolean(homeNorm && p.startsWith(`${homeNorm}/`)) || p.startsWith('/tmp/');
}

function collapsePaths(paths, home, stateDir) {
  const clean = [];
  const seen = new Set();
  for (const raw of Array.isArray(paths) ? paths : []) {
    const p = normalizePosix(String(raw || '').trim());
    if (!p || seen.has(p)) continue;
    if (p === '/' || p === '.' || p === home || (stateDir && (p === stateDir || p.startsWith(`${stateDir}/`)))) continue;
    if (p.includes('\0') || /\n/.test(p)) continue;
    seen.add(p);
    clean.push(p);
  }
  const sorted = clean.sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
  const kept = [];
  for (const p of sorted) {
    if (kept.some((k) => p === k || p.startsWith(`${k}/`))) continue;
    kept.push(p);
  }
  return kept;
}

function buildRollbackScript(record) {
  const home = String(record.home || '');
  const stateDir = String(record.stateDir || '');
  const deletions = (Array.isArray(record.deletions) ? record.deletions : []).filter((p) => isSafeDeletePath(p, home, stateDir));
  const restores = (Array.isArray(record.restores) ? record.restores : []).filter(
    (r) => r && typeof r.backup === 'string' && r.backup && typeof r.path === 'string' && r.path && !/\n/.test(r.path)
  );
  const processes = (Array.isArray(record.processes) ? record.processes : [])
    .map((p) => (p && typeof p === 'object' ? p.pid : p))
    .map((pid) => Number(pid))
    .filter((pid) => Number.isInteger(pid) && pid > 1);

  const lines = ['set -u', `HOME_DIR=${shQuote(home)}`, `STATE=${shQuote(stateDir)}`, 'echo "__STOP__"'];
  for (const pid of processes) {
    lines.push(`if kill -0 ${pid} 2>/dev/null; then kill ${pid} 2>/dev/null && echo "stopped ${pid}" || true; fi`);
  }
  if (processes.length) {
    lines.push('sleep 1');
    for (const pid of processes) {
      lines.push(`if kill -0 ${pid} 2>/dev/null; then kill -9 ${pid} 2>/dev/null && echo "killed ${pid}" || true; fi`);
    }
  }
  lines.push('echo "__RESTORE__"');
  for (const item of restores) {
    const src = shQuote(item.backup);
    const dst = shQuote(normalizePosix(item.path));
    lines.push(`if [ -e ${src} ] || [ -L ${src} ]; then mkdir -p "$(dirname ${dst})" 2>/dev/null || true; if cp -a -- ${src} ${dst} 2>/dev/null; then echo "restored ${normalizePosix(item.path)}"; else echo "__FAIL__restore ${normalizePosix(item.path)}"; fi; else echo "__FAIL__missing-backup ${normalizePosix(item.path)}"; fi`);
  }
  lines.push('echo "__REMOVE__"');
  lines.push('REMOVED=0');
  lines.push('if [ -n "$STATE" ] && [ -s "$STATE/new.txt" ]; then');
  lines.push('  while IFS= read -r f; do');
  lines.push('    case "$f" in');
  lines.push('      "$HOME_DIR"/*)');
  lines.push('        case "$f" in');
  lines.push('          "$HOME_DIR/.lumina"|"$HOME_DIR/.lumina/"*|"$HOME_DIR/.cache"|"$HOME_DIR/.cache/"*|"$HOME_DIR/.npm"|"$HOME_DIR/.npm/"*|"$HOME_DIR/snap"|"$HOME_DIR/snap/"*|"$HOME_DIR/.local/share/Trash"|"$HOME_DIR/.local/share/Trash/"*) ;;');
  lines.push('          *) if [ -e "$f" ] || [ -L "$f" ]; then if rm -rf -- "$f" 2>/dev/null; then REMOVED=$((REMOVED+1)); else echo "__FAIL__remove $f"; fi; fi ;;');
  lines.push('        esac');
  lines.push('        ;;');
  lines.push('    esac');
  lines.push('  done < "$STATE/new.txt"');
  lines.push('fi');
  for (const target of deletions) {
    const t = shQuote(target);
    lines.push(
      `f=${t}; if [ "$f" != "/" ] && [ "$f" != "$HOME_DIR" ] && { [ -e "$f" ] || [ -L "$f" ]; }; then if rm -rf -- "$f" 2>/dev/null; then REMOVED=$((REMOVED+1)); else echo "__FAIL__remove $f"; fi; fi`
    );
  }
  lines.push('echo "removed $REMOVED"');
  lines.push('if [ -n "$STATE" ] && [ "$STATE" != "/" ] && [ "$STATE" != "$HOME_DIR" ]; then rm -rf -- "$STATE" 2>/dev/null || true; fi');
  lines.push('rmdir "$HOME_DIR/.lumina/agent-tasks" "$HOME_DIR/.lumina" 2>/dev/null || true');
  lines.push('echo "__END__"');
  return lines.join('\n');
}

function parseSections(stdout, markers) {
  const sections = {};
  let current = null;
  for (const line of String(stdout || '').split(/\r?\n/)) {
    if (markers.includes(line)) {
      current = line;
      sections[current] = [];
      continue;
    }
    if (line === '__END__') {
      current = null;
      continue;
    }
    if (current) sections[current].push(line);
  }
  return sections;
}

function parseInitOutput(stdout) {
  const result = { home: '', hostname: '', user: '', backups: [] };
  let section = '';
  for (const line of String(stdout || '').split(/\r?\n/)) {
    if (line.startsWith('__HOME__')) result.home = line.slice('__HOME__'.length).trim();
    else if (line.startsWith('__HOST__')) result.hostname = line.slice('__HOST__'.length).trim();
    else if (line.startsWith('__USER__')) result.user = line.slice('__USER__'.length).trim();
    else if (line === '__BACKUPS__') section = 'backups';
    else if (line === '__END__') section = '';
    else if (section === 'backups' && line.trim()) result.backups.push(line.trim());
  }
  return result;
}

function parseFinalizeOutput(stdout) {
  const markers = ['__NEW__', '__MODIFIED__', '__DELETED__', '__CHANGED_BACKUPS__'];
  const sections = parseSections(stdout, markers);
  const homeLine = String(stdout || '')
    .split(/\r?\n/)
    .find((line) => line.startsWith('__HOME__'));
  return {
    home: homeLine ? homeLine.slice('__HOME__'.length).trim() : '',
    notInit: String(stdout || '').includes('__NOT_INIT__'),
    newPaths: sections.__NEW__ || [],
    modifiedPaths: sections.__MODIFIED__ || [],
    deletedPaths: sections.__DELETED__ || [],
    changedBackups: sections.__CHANGED_BACKUPS__ || [],
  };
}

function parseRollbackOutput(stdout) {
  const lines = String(stdout || '').split(/\r?\n/);
  const failures = lines.filter((line) => line.startsWith('__FAIL__')).map((line) => line.slice('__FAIL__'.length).trim());
  const actions = lines.filter((line) => /^(stopped|killed|restored|removed)\s/.test(line));
  return { failures, actions, done: lines.includes('__END__') };
}

const INLINE_SCRIPT_COMMAND_LIMIT = 48 * 1024;

async function runScript(adapter, script, { timeoutMs = 25000 } = {}) {
  const encoded = Buffer.from(script, 'utf8').toString('base64');
  const inline = `printf '%s' '${encoded}' | base64 -d | bash`;
  if (inline.length <= INLINE_SCRIPT_COMMAND_LIMIT || typeof adapter.writeFile !== 'function') {
    return adapter.exec(inline, { timeoutMs });
  }
  const remotePath = `/tmp/.lumina-script-${crypto.randomBytes(8).toString('hex')}.sh`;
  try {
    await adapter.writeFile(remotePath, script);
  } catch (err) {
    return {
      success: false,
      exitCode: null,
      stdout: '',
      stderr: '',
      error: `无法上传回退脚本：${err && err.message ? err.message : String(err)}`,
    };
  }
  try {
    return await adapter.exec(
      `bash ${shQuote(remotePath)}; __lumina_rc=$?; rm -f ${shQuote(remotePath)}; exit "$__lumina_rc"`,
      { timeoutMs }
    );
  } catch (err) {
    return {
      success: false,
      exitCode: null,
      stdout: '',
      stderr: '',
      error: err && err.message ? err.message : String(err),
    };
  }
}

function resolveSftpTarget(home, input) {
  const raw = String(input || '').replace(/\\/g, '/').trim();
  if (!raw) return '';
  if (raw.startsWith('~/')) return normalizePosix(`${home}/${raw.slice(2)}`);
  if (raw.startsWith('/')) return normalizePosix(raw);
  return normalizePosix(`${home}/${raw}`);
}

function summarizeRecord(record) {
  if (!record) return null;
  return {
    taskId: record.taskId,
    sessionId: record.sessionId,
    connectionId: record.connectionId,
    hostname: record.hostname || '',
    user: record.user || '',
    home: record.home || '',
    status: record.status || 'empty',
    createdAt: record.createdAt || '',
    updatedAt: record.updatedAt || '',
    deletions: Array.isArray(record.deletions) ? record.deletions : [],
    restores: Array.isArray(record.restores) ? record.restores : [],
    modified: Array.isArray(record.modified) ? record.modified : [],
    deleted: Array.isArray(record.deleted) ? record.deleted : [],
    processes: Array.isArray(record.processes) ? record.processes : [],
    ignoredPaths: Array.isArray(record.ignoredPaths) ? record.ignoredPaths : IGNORED_PATHS,
    warnings: Array.isArray(record.warnings) ? record.warnings : [],
    errors: Array.isArray(record.errors) ? record.errors : [],
    rolledBackAt: record.rolledBackAt || null,
    lastRollback: record.lastRollback || null,
  };
}

class TaskChangeTracker {
  constructor({ taskId, sessionId, connectionId, sshProvider, persist, timeoutMs = 25000, now = () => Date.now(), secrets = [] } = {}) {
    this.taskId = String(taskId || '');
    this.sessionId = sessionId || null;
    this.connectionId = connectionId || null;
    this.sshProvider = sshProvider;
    this.persist = typeof persist === 'function' ? persist : () => {};
    this.timeoutMs = Number(timeoutMs) > 0 ? Number(timeoutMs) : 25000;
    this.now = now;
    this.secrets = Array.isArray(secrets) ? secrets : [];
    this.initialized = false;
    this.initPromise = null;
    this.finalized = false;
    this.home = '';
    this.hostname = '';
    this.user = '';
    this.stateDir = '';
    this.backups = [];
    this.fileBackups = [];
    this.processes = new Map();
    this.errors = [];
    this.createdAt = new Date(this.now()).toISOString();
  }

  _recordError(message) {
    const safe = redactString(String(message || ''), this.secrets);
    if (safe && !this.errors.includes(safe)) this.errors.push(safe.slice(0, 500));
  }

  async _adapter() {
    if (typeof this.sshProvider !== 'function') return null;
    return this.sshProvider();
  }

  shouldTrack(name, execArgs, decision) {
    if (name === 'sftp_write' || name === 'sftp_upload') return true;
    if (name !== 'ssh_exec') return false;
    if (decision && typeof decision.risk === 'string') return decision.risk !== 'read';
    try {
      return analyzeShellCommand(execArgs && execArgs.command).risk !== 'read';
    } catch {
      return true;
    }
  }

  async _ensureInit() {
    if (this.initialized) return;
    if (this.initPromise) {
      await this.initPromise;
      return;
    }
    this.initPromise = (async () => {
      try {
        const adapter = await this._adapter();
        if (!adapter) return;
        const res = await runScript(adapter, buildInitScript(this.taskId), { timeoutMs: this.timeoutMs });
        if (!res || !res.success) {
          this._recordError(`远端变更快照初始化失败：${(res && res.error) || '未知错误'}`);
          return;
        }
        const parsed = parseInitOutput(res.stdout);
        if (!parsed.home) {
          this._recordError('远端变更快照初始化失败：未获取到 HOME');
          return;
        }
        this.home = parsed.home;
        this.hostname = parsed.hostname || '';
        this.user = parsed.user || '';
        this.stateDir = remoteStateDir(this.home, this.taskId);
        this.backups = parsed.backups;
        this.initialized = true;
      } catch (err) {
        this._recordError(`远端变更快照初始化失败：${err && err.message ? err.message : err}`);
      } finally {
        this.initPromise = null;
      }
    })();
    await this.initPromise;
  }

  async beforeTool(name, execArgs, decision) {
    if (!this.shouldTrack(name, execArgs, decision)) return;
    await this._ensureInit();
    if (!this.initialized) return;
    if (name === 'sftp_write' || name === 'sftp_upload') {
      const rawPath = name === 'sftp_upload' ? execArgs.remotePath : execArgs.path;
      const target = resolveSftpTarget(this.home, rawPath);
      if (!target) return;
      if (this.fileBackups.some((item) => item.path === target)) return;
      try {
        const adapter = await this._adapter();
        if (!adapter) return;
        const key = crypto.createHash('sha1').update(target).digest('hex').slice(0, 16);
        const backupPath = `${this.stateDir}/files/${key}`;
        const res = await runScript(adapter, buildBackupFileScript(this.stateDir, target, backupPath), { timeoutMs: this.timeoutMs });
        const out = String((res && res.stdout) || '');
        if (out.includes('__ERROR__') || !res || !res.success) {
          this._recordError(`备份远端文件失败（${target}）：${(res && res.error) || '未知错误'}`);
          return;
        }
        this.fileBackups.push({ path: target, backup: backupPath, existed: out.includes('__EXISTED__') });
      } catch (err) {
        this._recordError(`备份远端文件失败（${target}）：${err && err.message ? err.message : err}`);
      }
    }
  }

  afterTool(name, execArgs, result) {
    if (name !== 'ssh_exec' || !result || typeof result !== 'object') return;
    const command = String((execArgs && execArgs.command) || '');
    const stdout = String(result.stdout || '');
    const found = new Set();
    const labeled = stdout.matchAll(/\b(?:PID|pid)\s*[=:]\s*(\d{2,})\b/g);
    for (const m of labeled) found.add(Number(m[1]));
    if (!found.size && /(&\s*$|nohup\b)/.test(command)) {
      const linesOut = stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      const last = linesOut[linesOut.length - 1] || '';
      if (/^\d{2,}$/.test(last)) found.add(Number(last));
    }
    for (const pid of found) {
      if (!Number.isInteger(pid) || pid <= 1) continue;
      const existing = this.processes.get(pid);
      if (!existing) {
        this.processes.set(pid, {
          pid,
          command: redactString(command.replace(/\s+/g, ' ').slice(0, 300), this.secrets),
          firstSeenAt: new Date(this.now()).toISOString(),
        });
      }
    }
  }

  async finalize() {
    if (this.finalized) return null;
    this.finalized = true;
    if (!this.initialized) return null;
    let changed = { home: this.home, newPaths: [], modifiedPaths: [], deletedPaths: [], changedBackups: [] };
    let adapter = null;
    try {
      adapter = await this._adapter();
      if (adapter && this.stateDir) {
        const res = await runScript(adapter, buildFinalizeScript(this.taskId), { timeoutMs: Math.max(this.timeoutMs, 30000) });
        if (res && res.success) {
          changed = parseFinalizeOutput(res.stdout);
        } else {
          this._recordError(`任务变更清单生成失败：${(res && res.error) || '未知错误'}`);
        }
      }
    } catch (err) {
      this._recordError(`任务变更清单生成失败：${err && err.message ? err.message : err}`);
    }

    const home = changed.home || this.home;
    const stateDir = this.stateDir;
    const restores = [];
    const restoreTargets = new Set();
    const changedBackups = new Set(changed.changedBackups || []);
    for (const name of this.backups) {
      if (!changedBackups.has(name)) continue;
      const target = normalizePosix(`${home}/${name}`);
      restores.push({ path: target, backup: `${stateDir}/backups/${name}`, kind: 'config' });
      restoreTargets.add(target);
    }
    const extraDeletions = [];
    for (const item of this.fileBackups) {
      if (!item || !item.path) continue;
      if (item.existed) {
        restores.push({ path: item.path, backup: item.backup, kind: 'sftp' });
        restoreTargets.add(item.path);
      } else {
        extraDeletions.push(item.path);
      }
    }
    const newPaths = collapsePaths([...(changed.newPaths || []), ...extraDeletions], home, stateDir).filter((p) =>
      isSafeDeletePath(p, home, stateDir)
    );
    const deletions = newPaths.filter((p) => !restoreTargets.has(p));
    const modified = (changed.modifiedPaths || []).map((p) => normalizePosix(String(p || ''))).filter(Boolean);
    const deleted = (changed.deletedPaths || []).map((p) => normalizePosix(String(p || ''))).filter(Boolean);
    const unbackedModified = modified.filter((p) => !restoreTargets.has(p));
    const unbackedDeleted = deleted.filter((p) => !restoreTargets.has(p));
    const processes = [...this.processes.values()];
    const warnings = [];
    warnings.push(`以下位置不纳入自动回退：${IGNORED_PATHS.join('、')}`);
    if (unbackedModified.length) warnings.push(`有 ${unbackedModified.length} 个已存在文件被修改但未备份，无法自动恢复，仅列出供人工处理`);
    if (unbackedDeleted.length) warnings.push(`有 ${unbackedDeleted.length} 个原有文件被删除且未备份，无法自动恢复`);
    if (this.errors.length) warnings.push(...this.errors);

    const hasChanges =
      deletions.length > 0 ||
      restores.length > 0 ||
      processes.length > 0 ||
      unbackedModified.length > 0 ||
      unbackedDeleted.length > 0;
    const nowIso = new Date(this.now()).toISOString();
    const record = summarizeRecord({
      taskId: this.taskId,
      sessionId: this.sessionId,
      connectionId: this.connectionId,
      hostname: this.hostname,
      user: this.user,
      home,
      status: hasChanges ? 'ready' : 'empty',
      createdAt: this.createdAt,
      updatedAt: nowIso,
      stateDir,
      deletions,
      restores,
      modified: unbackedModified,
      deleted: unbackedDeleted,
      processes,
      ignoredPaths: IGNORED_PATHS,
      warnings,
      errors: this.errors,
    });
    record.stateDir = stateDir;
    if (!hasChanges && adapter && stateDir) {
      try {
        await runScript(adapter, buildCleanupScript(stateDir, home), { timeoutMs: 10000 });
        record.stateDir = '';
      } catch {}
    }
    try {
      this.persist(record);
    } catch {}
    return record;
  }
}

async function applyRollback(record, adapter) {
  if (!record) return { success: false, error: '缺少回退记录', failures: [], actions: [], output: '' };
  const script = buildRollbackScript(record);
  let res;
  try {
    res = await runScript(adapter, script, { timeoutMs: 45000 });
  } catch (err) {
    return { success: false, error: err && err.message ? err.message : String(err), failures: [], actions: [], output: '' };
  }
  const parsed = parseRollbackOutput(res && res.stdout);
  const failed = (parsed.failures.length > 0) || !res || res.success === false;
  return {
    success: !failed,
    error: failed ? (res && res.error) || parsed.failures.join('；') || '回退脚本执行失败' : '',
    failures: parsed.failures,
    actions: parsed.actions,
    output: String((res && res.stdout) || '').slice(-4000),
  };
}

module.exports = {
  TaskChangeTracker,
  applyRollback,
  summarizeRecord,
  buildInitScript,
  buildFinalizeScript,
  buildRollbackScript,
  buildBackupFileScript,
  buildCleanupScript,
  parseInitOutput,
  parseFinalizeOutput,
  parseRollbackOutput,
  collapsePaths,
  isSafeDeletePath,
  resolveSftpTarget,
  runScript,
  shQuote,
  IGNORED_PATHS,
};
