# Lumina VNC

> 远程桌面，优雅而至。

Lumina VNC 是一款基于 **Electron + React + noVNC** 的现代 VNC 远程桌面客户端。它把 CLI 工具的强大能力装进了一个精致、顺手的桌面应用：多标签会话、X509Plain/TLS、SSH 隧道、灵活缩放与画质控制、剪贴板同步、全分辨率截图、WebM 会话录制、命令面板与主题系统，一应俱全。

![Lumina VNC 工作台](docs/screenshots/home.png)

## 功能亮点

- **连接管理**：保存连接、分组、标签、收藏、备注、搜索筛选；支持 JSON 配置导入导出（不包含密码）。
- **多标签会话**：同时连接多台主机，后台标签保持连接；支持断线自动重连与手动重连。
- **完整 VNC 协议能力**：基于 noVNC 1.7，支持 Raw、CopyRect、RRE、Hextile、Zlib、Tight、TightPNG、ZRLE、JPEG 等编码，以及 DesktopSize / ExtendedDesktopSize、本地光标、QEMU 扩展键、XVP、Extended Clipboard 等扩展。
- **X509Plain（TLS + 用户名密码）**：针对 TigerVNC 的 X509Plain 安全类型，主进程代理完成 VeNCrypt 协商、SNI、X509 CA 证书链校验与 TLS 卸载，再透明桥接给 noVNC。
- **SSH 隧道**：支持 OpenSSH 密钥、ssh-agent 或应用内 `ssh2` 账号密码认证（无需在系统里配置 ssh）；隧道失败时给出明确错误信息。
- **一键初始化远程桌面**：输入 SSH 主机、端口、账号与密码，向导自动登录远程主机，检测系统与依赖，安装并配置 TigerVNC 与桌面环境，生成随机 VNC 密码，开启 systemd 开机自启，将连接与凭据保存到本地并可直接通过 SSH 隧道连接。
- **画面适配**：适应窗口 / 1:1 原始比例 / 远程自适应分辨率 / 自定义缩放（25%–400%）；超出画面可滚动查看。
- **画质与压缩**：0–9 级画质、0–9 级压缩，内置“流畅 / 均衡 / 高清”预设，调节立即生效。
- **剪贴板**：自动把远程复制文本同步到本机（可关闭），一键发送本机剪贴板到远程，保留会话剪贴板历史。
- **截图与录制**：任意时刻保存完整分辨率 PNG 截图；把当前会话录制为 WebM（VP9/VP8）视频，即使画面静止也能连续录制。
- **特殊按键与输入**：一键发送 Ctrl+Alt+Del、Alt+Tab、Alt+F4、Super、Print Screen 等；仅查看模式禁止键鼠输入；支持共享会话。
- **实时信息面板**：连接信息、TLS 套件、分辨率、协议版本、实时上下行速率、流量曲线、累计流量与连接时长。
- **可自定义侧边面板**：右侧“连接信息 / 远程资源 / 发送特殊按键 / 剪贴板 / 操作提示”每个一级分区均可独立收起或展开；连接后默认展开“连接信息”和“远程资源”，“发送特殊按键 / 剪贴板 / 操作提示”默认收起；“远程资源”作为一级目录，下含“实时流量 / CPU / 内存 / 硬盘”二级目录，折叠“远程资源”即可统一收起，折叠状态自动保存。
- **远程资源监控**：在右侧“实时流量”下方通过只读 SSH 会话每 2 秒采集远端 CPU、内存、根分区磁盘占用与平均负载，带进度条和高占用提示；可复用 SSH 隧道配置或单独配置监控 SSH 账号。
- **不遮挡画面**：缩放、适配模式与实时状态（TLS、上下行速率、连接时长、录制状态）全部集中在顶部工具栏中，位于“适应 / 1:1 / 自适应”切换的左侧，画面区域不再叠加任何悬浮控件；窄窗口时状态芯片自动收起，信息仍可在右侧面板查看。
- **现代界面**：深色 / 浅色 / 跟随系统三种主题，5 种强调色，毛玻璃面板、流畅动效、响应式布局；全屏模式沉浸显示，工具栏自动隐藏。
- **效率工具**：命令面板（Ctrl+K）、快捷键速查、快速连接（支持 `host:port`、`user@host`、`host:display`）、命令行传入目标、内置演示桌面。
- **演示桌面入口**：侧栏左下角的“体验演示桌面”卡片可一键关闭并记住偏好；关闭后可在“设置 → 交互体验”重新开启或直接打开演示桌面。
- **凭据安全**：优先使用系统密钥环（Electron `safeStorage`）加密保存密码；不可用时自动回退为本地基础保护并在界面明确提示。

## 界面预览

| 会话界面 | 连接配置 |
| --- | --- |
| ![会话界面](docs/screenshots/session.png) | ![新建连接](docs/screenshots/connection.png) |

| 设置 | 浅色主题 |
| --- | --- |
| ![设置](docs/screenshots/settings.png) | ![浅色主题](docs/screenshots/light.png) |

| 命令面板 | 全屏沉浸模式 |
| --- | --- |
| ![命令面板](docs/screenshots/commands.png) | ![全屏](docs/screenshots/fullscreen.png) |

| 一键初始化远程桌面 |
| --- |
| ![初始化向导](docs/screenshots/provision.png) |

## 安装与启动

本机已安装到用户目录，可直接使用：

- 命令行：`lumina-vnc`（或 `lumina-vnc 192.168.1.20:5900` 直接发起连接）
- 应用菜单 / 桌面环境：搜索 **Lumina VNC**
- 安装位置：`~/.local/opt/lumina-vnc`，启动器：`~/.local/bin/lumina-vnc`

从源码运行：

```bash
cd /home/jerrylee/日常维护/lumina-vnc
npm install
npm run build
npm start
```

开发时可以使用 Vite 热更新（需要两个终端）：

```bash
npm run dev
# 另一个终端：
VITE_DEV_SERVER_URL=http://localhost:5173 npm start
```

重新打包并安装到本机：

```bash
npm run dist:dir          # 生成 release/linux-unpacked
./scripts/install-local.sh
```

卸载（保留用户配置）：

```bash
./scripts/uninstall-local.sh
```

> 打包便携版 AppImage：`npm run dist`，产物位于 `release/Lumina-VNC-1.0.0-x86_64.AppImage`（需要网络下载 electron-builder 的打包工具；当前未生成 `.deb`，推荐使用 `dist:dir` + `install-local.sh` 的本地安装方式）。

## 快速上手

1. **新建连接**：点击左侧“新建连接”，填写主机、端口、分组、标签、备注，按需填写用户名与密码。
2. **连接**：在“全部连接”卡片上点击“连接”（或双击卡片）。也可以在首页顶部快速连接栏直接输入
   `192.168.1.20:5901`、`user@vnc.example.com`、`vnc.example.com:2`（显示号 2 即端口 5902）。
3. **保存密码**：勾选保存后，密码通过系统密钥环加密写入本地配置；再次连接会自动登录。
4. **认证提示**：如果连接时远程请求凭据，会话内会弹出认证面板；勾选“加密保存凭据到此连接”后，只有认证成功才会真正保存。
5. **体验演示**：点击侧栏底部的“体验演示桌面”，无需任何服务器即可查看画面、缩放、截图、录制和剪贴板流程。

### 连接 TigerVNC X509Plain 服务器

在“新建连接”中按下面方式配置即可：

| 字段 | 说明 |
| --- | --- |
| 主机地址 / 端口 | VNC 服务器地址与端口，例如 `vnc.example.com` / `5905` |
| 用户名 | X509Plain 登录用户名（必填） |
| 密码 | X509Plain 登录密码 |
| 安全模式 | 选择 **X509Plain** |
| CA 证书文件 | 与 TigerVNC `-X509CA` 相同的 PEM 证书文件路径，例如 `/home/you/.vnc/x509_ca.pem` |

实现说明：

- 主进程通过 VeNCrypt 0.2 协商 X509Plain，携带 SNI 完成 TLS 握手，并校验服务器证书链（与 TigerVNC 的 `-X509CA` 行为一致：验证 CA 链，不校验主机名），然后在本地 WebSocket 代理中把内部 Plain 认证透明地交给 noVNC。
- 证书校验支持三种信任形式：① CA 文件就是自签服务器证书（如 `CN=consoleser` 的叶证书，`CA:FALSE`）；② 服务器证书由 CA 文件中的 CA 直接签发；③ 服务器证书经中间证书链到 CA 文件中的根证书。校验同时检查证书有效期。
- 兼容 TigerVNC 在 X509Plain 子类型选择后发送的单字节 `0x01` 确认。
- 会话信息面板会显示协商结果（例如 `RFB 3.8 · TLS 1.3`、加密套件与证书 CN）。
- “测试连接”在 X509Plain 模式下会完成一次 TLS 握手验证 CA（不提交凭据）。注意：TigerVNC 服务器在多次安全失败后会临时返回 `Too many security failures`，如遇此提示请稍候几分钟再试，期间不要反复点击测试。

### 通过 SSH 隧道连接

在连接编辑器的“SSH 隧道”区域启用并填写网关主机、端口、用户名，认证方式可选：

- **密钥 / ssh-agent**：可选私钥路径，留空则使用系统 `ssh` 与 ssh-agent（非交互 `BatchMode`）；
- **账号密码**：由应用内 `ssh2` 建立隧道，直接输入 SSH 密码即可，无需预先配置公钥。

例如目标 `10.0.0.5:5901` 会通过本地随机端口转发到远端，再经 SSH 通道连接 `10.0.0.5:5901`。

### 一键初始化远程桌面

如果远端主机只有 SSH 访问、还没有可用的 VNC 服务，可以用内置的初始化向导自动完成部署：

1. 点击侧栏的 **一键初始化 VNC**、首页的 **初始化远程桌面**，或在命令面板（`Ctrl+K`）中执行该命令。
2. 填写 SSH 主机、端口、用户名与密码；如账号需要提权安装软件，可另填 sudo 密码（留空则与 SSH 密码相同）。
3. 选择桌面环境（自动 / XFCE / 沿用已有桌面 / Openbox 轻量）、分辨率与显示号（默认 `:1` 对应 5901 端口）。
4. 向导会依次完成：SSH 登录 → 系统与依赖检测 → 安装 TigerVNC 与桌面环境 → 生成 8 位随机 VNC 密码并写入 `~/.vnc/passwd` → 生成 `xstartup` 与启动脚本 → 配置 systemd 服务（无 systemd 时直接启动）→ 通过 SSH 隧道验证 RFB 握手 → 保存连接。
5. 完成后可直接点击 **立即连接**。连接会保存到分组“自动部署”，之后在连接列表中双击即可使用。

安全默认值：

- VNC 服务只监听远端 `127.0.0.1:<端口>`，不暴露公网，由应用内的 SSH 隧道访问；
- VNC 密码随机生成并以加密形式保存到本地连接配置，明文仅在完成页供复制；
- 有 systemd 时服务设为 `enabled`，重启后自动恢复。

## 会话内操作

- 点击远程画面即可聚焦键盘；之后普通按键与 Ctrl 组合键会发送给远程主机（包括 Ctrl+Alt+Del，noVNC 会直接处理）。
- 顶部工具栏提供：缩放模式、缩放比例、画质与压缩、发送剪贴板、保存截图、录制、仅查看、全屏、信息面板、断开连接。
- 右侧信息面板提供：连接详情；远程资源（一级目录，可整体收起/展开；内含实时流量与曲线、CPU / 内存 / 硬盘占用与负载二级项，主机指标需配置 SSH 监控）；特殊按键（Ctrl+Alt+Del / Alt+Tab / Alt+F4 / Super / Esc / Print Screen / Backspace）；剪贴板历史；保存为常用连接（快速连接会话）。
- 全屏模式下标题栏、侧栏、标签栏与信息面板隐藏；移动鼠标或点击屏幕会显示悬浮工具栏，2.8 秒无操作后自动隐藏。
- 关闭已连接的标签页会先弹出确认（可在设置中关闭确认）。

## 快捷键

| 快捷键 | 作用 |
| --- | --- |
| `Ctrl + K` | 打开命令面板（搜索连接、会话与操作） |
| `Ctrl + N` | 新建连接 |
| `Ctrl + ,` | 打开设置 |
| `Ctrl + /` | 查看快捷键 |
| `Ctrl + W` | 关闭当前标签页（焦点在远程画面内时不拦截，会发送给远程） |
| `F11` / `Ctrl + Shift + F` | 切换全屏 |
| `Ctrl + Shift + S` | 保存当前会话截图 |
| `Ctrl + Shift + V` | 发送本机剪贴板到远程 |
| `Ctrl + Alt + Del` | 焦点在远程画面内时直接发送给远程 |
| `Esc` | 关闭弹窗；全屏且焦点不在远程画面时退出全屏 |

> 焦点位于远程画面内时，普通按键与 Ctrl 组合键优先发送给远程应用；此时先点击界面空白处、标题栏或标签栏再使用全局快捷键。

## 数据与安全

- 配置目录：`~/.config/lumina-vnc`
  - `connections.json`：连接、分组、标签、CA 路径与加密后的凭据
  - `settings.json`：主题、默认会话、重连与提醒等设置
  - `history.json`：最近会话历史（最多保留 250 条）
- 密码保存：
  - 优先调用 Electron `safeStorage`（系统密钥环，如 gnome-libsecret / kwallet）；
  - 如果系统没有可用的密钥环，会回退到 `b64:` 基础混淆并在“设置 → 数据与安全”以及首页安全卡片中明确提示；
  - SSH 密码保存于连接的 `ssh.passwordEnc`，独立资源监控的 SSH 密码保存于 `monitorPasswordEnc`，VNC 密码保存于 `passwordEnc`；
  - 导出的备份 JSON **永远不包含密码或加密凭据**；
  - 认证弹窗中只有认证成功后才写入保存的凭据，失败或取消不会覆盖旧密码。
- VNC 流量只经过 `127.0.0.1` 上随机端口与随机路径的本地 WebSocket 代理，不监听局域网地址。
- 所有渲染层能力通过 `contextBridge` 暴露的最小 IPC 接口访问，渲染进程禁用 Node.js 集成并启用上下文隔离。

## 已知限制

- 这是一个 VNC **客户端**（RFB 协议），不提供 VNC 服务端功能。
- VNC/noVNC 协议本身不提供文件传输或音频通道，因此客户端不包含这两项能力；如需文件传输可在远程会话内使用远程主机上的工具。
- 剪贴板：远程 → 本机自动同步文本；本机 → 远程依赖 `ClientCutText`。若服务器不支持 Extended Clipboard，标准 RFB 剪贴板为 Latin-1，中文等非 Latin-1 字符在部分服务器上可能无法正确传输（noVNC 的原生行为）。
- 录制使用浏览器 `MediaRecorder` 生成 WebM（优先 VP9，其次 VP8）；无损/MP4 录制暂不支持。
- X509Plain 桥接当前面向 TigerVNC 的 `X509Plain` 子类型（TLS + 用户名密码，子类型号 262/263），不覆盖 X509Vnc 等其他 TLS 子类型。
- 命令行/桌面启动器传入的 `vnc://host:port` 形式作为快速连接目标处理；`x-scheme-handler/vnc` 已写入桌面文件，是否生效取决于桌面环境的 MIME 关联设置。
- 一键初始化需要远端账号具有 root 或免密/可提权的 sudo 权限；包管理完整支持 APT（Debian/Ubuntu 系），dnf/yum 为尽力支持。
- 初始化向导在取消或中断时，远端正在执行的包安装命令可能仍会在后台完成；非 systemd 系统重启后需要手动运行 `~/.vnc/lumina-start.sh`。
- 账号密码 SSH 隧道由应用内的 `ssh2` 库实现（支持密码认证，也支持私钥），与密钥模式调用的系统 `ssh` 相互独立。
- 远程资源监控目前面向 Linux 远端（读取 `/proc/stat`、`/proc/meminfo`、`df` 和 `/proc/loadavg`），需要连接具备可用的 SSH 访问；磁盘统计针对根分区 `/`。
- 快速连接（未保存为连接）和演示桌面不会采集远程资源；保存连接后可在编辑器中配置独立 SSH 监控，或直接启用 SSH 隧道自动复用其配置。

## 开发与测试

```bash
npm run build              # TypeScript 检查 + Vite 生产构建
npm run test:demo          # 演示流程端到端测试（26 项）
npm run test:full          # 模拟 VNC 服务：认证/输入/多标签/全屏/导入导出（31 项）
npm run test:reconnect     # 断线自动重连、SSH 错误提示（7 项）
npm run test:x509          # 本地模拟 X509Plain 服务器：SNI/CA/认证失败重试/探测（15 项）
npm run test:monitor       # 模拟 SSH 服务器：远程资源监控采集与面板显示（8 项）
npm run test:provision     # 一键初始化远程桌面端到端测试（需要可 SSH 登录的测试目标）
npm run test:packaged      # 已安装的打包版本冒烟测试（3 项，需先 install-local.sh）
npm test                   # 前五项串行执行（共 87 项）
npm run mock-vnc -- --port 5901 --auth vnc --fail-first
```

> `scripts/e2e-real.cjs` 用于对真实 X509Plain 服务器做连接验证，目标地址、账号、密码与 CA 路径均通过环境变量 `VNC_TEST_HOST` / `VNC_TEST_PORT` / `VNC_TEST_USER` / `VNC_TEST_PASS` / `VNC_TEST_CA` 传入，不在仓库中保存任何凭据。
>
> `scripts/e2e-provision.cjs` 用于一键初始化向导的端到端测试，目标与凭据通过 `PROVISION_HOST` / `PROVISION_PORT` / `PROVISION_USER` / `PROVISION_PASS` 等环境变量传入（默认连接本地 SSH 测试端口），不会写入仓库。
>
> 端到端测试通过 Playwright 驱动真实 Electron 窗口与 noVNC 渲染，需要图形显示环境（测试会以可见窗口运行以便准确截图与计时；可通过 `DISPLAY=:0` 指定显示器）。测试产生的文件写入 `test-artifacts/`（已加入 `.gitignore`）。

内置模拟 RFB 服务位于 `electron/demo-server.cjs`，模拟 X509Plain TLS 服务器位于 `scripts/mock-x509-server.cjs`：

- `DemoVncServer` 同时提供应用内“演示桌面”与测试用模拟服务器，支持 None 认证、VNC 密码认证（`auth: 'vnc'`）以及“首次认证失败”模式（`failFirstAuth: true`）；
- 支持像素格式协商、Raw 编码整帧更新、光标伪编码（-239）、PointerEvent / KeyEvent / ClientCutText 记录，便于断言真实协议交互；
- `scripts/mock-x509-server.cjs` 在内存中生成自签 ECDSA 证书（`CA:FALSE`，SAN `consoleser/localhost`），要求 SNI=`localhost`，完整模拟 VeNCrypt 协商、TLS 升级、Plain 认证与拒绝错误密码，可用于离线验证 X509Plain 桥接。

## 项目结构

```
lumina-vnc/
├── electron/
│   ├── main.cjs               # 主进程：窗口、IPC、单实例、CLI 参数
│   ├── preload.cjs            # contextBridge 安全 API
│   ├── store.cjs              # 连接/设置/历史存储与凭据加密、导入导出
│   ├── proxy.cjs              # TCP ↔ WebSocket 本地代理 + 流量统计
│   ├── vencrypt-bridge.cjs    # VeNCrypt X509Plain TLS 卸载与认证桥接
│   ├── ssh.cjs                # OpenSSH 密钥/agent 隧道管理
│   ├── ssh-forward.cjs        # 应用内 ssh2 密码认证隧道转发
│   ├── monitor.cjs            # 只读 SSH 远程资源监控（CPU / 内存 / 磁盘 / 负载）
│   ├── provision.cjs          # 一键初始化：远程检测、安装 TigerVNC 与桌面、systemd、保存连接
│   ├── diagnostics.cjs        # VNC 握手指南/延迟/X509Plain TLS 探测
│   ├── demo-server.cjs        # 内置演示服务 + 测试模拟 RFB 服务
│   └── assets/                # 演示桌面图与图标
├── src/
│   ├── App.tsx                # 应用状态、标签页、快捷键、命令面板
│   ├── components/            # 侧栏、工作台、会话、弹窗、初始化向导、Toast 等
│   ├── lib/                   # 地址解析、格式化、VNC 按键
│   ├── styles/                # 设计变量与各模块样式
│   └── types.ts
├── scripts/                   # 构建资源、测试、安装/卸载、模拟服务
├── docs/screenshots/          # README 截图
├── build/icon.png             # 应用图标
└── release/linux-unpacked/    # 打包产物（npm run dist:dir）
```

## 许可证

MIT
