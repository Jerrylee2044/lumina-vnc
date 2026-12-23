function shellQuote(value) {
  return `'${String(value == null ? '' : value).replace(/'/g, `'\\''`)}'`;
}

function buildOpenDirectoryPython() {
  return String.raw`import os, sys, re, json, shutil, subprocess, time

target = os.path.abspath(os.path.expanduser(sys.argv[1]))
if not os.path.exists(target):
    print("OPEN_RESULT=" + json.dumps({"success": False, "error": "路径不存在", "target": target}, ensure_ascii=False))
    sys.exit(2)
dirpath = target if os.path.isdir(target) else os.path.dirname(target)
print("OPEN_DIR=" + dirpath)

uid = os.getuid()
home = os.path.expanduser("~")
seen = set()
candidates = []

def parse_env(pid):
    try:
        raw = open("/proc/%s/environ" % pid, "rb").read()
        env = {}
        for item in raw.split(b"\0"):
            if b"=" in item:
                k, v = item.split(b"=", 1)
                env[k.decode("utf-8", "ignore")] = v.decode("utf-8", "ignore")
        return env
    except Exception:
        return {}

def add_candidate(env, source, priority):
    if not env.get("DISPLAY") and not env.get("WAYLAND_DISPLAY"):
        return
    key = (
        env.get("DISPLAY"),
        env.get("WAYLAND_DISPLAY"),
        env.get("XAUTHORITY"),
        env.get("DBUS_SESSION_BUS_ADDRESS"),
        env.get("XDG_RUNTIME_DIR"),
    )
    if key in seen:
        return
    seen.add(key)
    candidates.append((priority, env, source))

session_re = re.compile(
    r"(cinnamon-session|gnome-session|xfce4-session|mate-session|lxsession|openbox|nemo-desktop|nautilus|caja|xfdesktop|gnome-shell|plasmashell|startplasma|muffin|marco|xfwm4|kwin)",
    re.I,
)
for name in os.listdir("/proc"):
    if not name.isdigit():
        continue
    try:
        if os.stat("/proc/%s" % name).st_uid != uid:
            continue
        comm = open("/proc/%s/comm" % name).read().strip()
        env = parse_env(name)
        if not env.get("DISPLAY") and not env.get("WAYLAND_DISPLAY"):
            continue
        priority = 1 if session_re.search(comm) else 3
        add_candidate(env, "%s:%s" % (comm, name), priority)
    except Exception:
        pass

for name in os.listdir("/proc"):
    if not name.isdigit():
        continue
    try:
        cmdline = open("/proc/%s/cmdline" % name, "rb").read().replace(b"\0", b" ").decode("utf-8", "ignore")
        if re.search(r"(Xtigervnc|Xvnc|x11vnc|Xorg|Xwayland)", cmdline, re.I):
            m = re.search(r"(:\d+)", cmdline)
            if m:
                env = {"DISPLAY": m.group(1)}
                xa = os.path.join(home, ".Xauthority")
                if os.path.exists(xa):
                    env["XAUTHORITY"] = xa
                add_candidate(env, "vnc-display:%s" % name, 2)
    except Exception:
        pass

xa = os.path.join(home, ".Xauthority")
for d in (":0", ":1", ":2", ":3", ":4", ":5"):
    env = {"DISPLAY": d}
    if os.path.exists(xa):
        env["XAUTHORITY"] = xa
    add_candidate(env, "fallback", 4)

file_managers = [fm for fm in ("nemo", "nautilus", "thunar", "pcmanfm", "dolphin", "dde-file-manager", "caja") if shutil.which(fm)]
xdg_open = shutil.which("xdg-open")
if not file_managers and not xdg_open:
    print("OPEN_RESULT=" + json.dumps({"success": False, "error": "远程主机未找到文件管理器或 xdg-open", "dir": dirpath}, ensure_ascii=False))
    sys.exit(3)

def display_available(env):
    disp = env.get("DISPLAY") or ""
    m = re.match(r"^:(\d+)", disp)
    if m:
        sock = "/tmp/.X11-unix/X%s" % m.group(1)
        return os.path.exists(sock)
    return True

candidates.sort(key=lambda item: item[0])
tried = []
attempts = 0
for priority, env, source in candidates:
    if not display_available(env):
        continue
    full_env = os.environ.copy()
    for key in (
        "DISPLAY",
        "WAYLAND_DISPLAY",
        "XAUTHORITY",
        "DBUS_SESSION_BUS_ADDRESS",
        "XDG_RUNTIME_DIR",
        "XDG_CURRENT_DESKTOP",
        "DESKTOP_SESSION",
    ):
        if env.get(key):
            full_env[key] = env[key]
    commands = [[fm, dirpath] for fm in file_managers]
    if xdg_open:
        commands.append([xdg_open, dirpath])
    for cmd in commands:
        attempts += 1
        try:
            proc = subprocess.Popen(
                cmd,
                env=full_env,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                start_new_session=True,
            )
            time.sleep(0.45)
            rc = proc.poll()
            if rc is None or rc == 0:
                result = {
                    "success": True,
                    "dir": dirpath,
                    "target": target,
                    "source": source,
                    "display": full_env.get("DISPLAY") or full_env.get("WAYLAND_DISPLAY"),
                    "command": " ".join(cmd),
                    "pid": proc.pid,
                    "attempts": attempts,
                }
                print("OPEN_RESULT=" + json.dumps(result, ensure_ascii=False))
                sys.exit(0)
            tried.append("%s %s rc=%s" % (source, " ".join(cmd), rc))
        except Exception as exc:
            tried.append("%s %s err=%s" % (source, " ".join(cmd), exc))
        if attempts >= 10:
            break
    if attempts >= 10:
        break

print("OPEN_RESULT=" + json.dumps({"success": False, "error": "未能打开远程桌面目录", "dir": dirpath, "target": target, "tried": tried[-8:]}, ensure_ascii=False))
sys.exit(1)
`;
}

function buildOpenDirectoryCommand(targetPath) {
  const target = String(targetPath || '').trim();
  if (!target) return '';
  const quote = shellQuote(target);
  return [
    `if command -v python3 >/dev/null 2>&1; then python3 - ${quote} <<'LUMINA_OPEN_PY'`,
    buildOpenDirectoryPython(),
    'LUMINA_OPEN_PY',
    'else echo "OPEN_RESULT={\\"success\\":false,\\"error\\":\\"远程主机缺少 python3\\"}"; exit 3; fi',
  ].join('\n');
}

function parseOpenResult(stdout) {
  const text = String(stdout || '');
  const lines = text.split(/\r?\n/);
  let dir = '';
  let result = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (line.startsWith('OPEN_DIR=')) dir = line.slice(9);
    if (line.startsWith('OPEN_RESULT=')) {
      try {
        result = JSON.parse(line.slice(12));
      } catch {}
    }
  }
  return { dir, result, output: text.slice(0, 4000) };
}

module.exports = { buildOpenDirectoryCommand, buildOpenDirectoryPython, parseOpenResult, shellQuote };
