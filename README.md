# Lumina VNC

> 远程连接与终端，优雅而至。

![License](https://img.shields.io/badge/license-MIT-blue.svg)
![Platform](https://img.shields.io/badge/platform-Linux%20x64-2f6f9f.svg)
![Electron](https://img.shields.io/badge/Electron-45-47848F?logo=electron&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=white)
![noVNC](https://img.shields.io/badge/noVNC-1.7-6c63ff.svg)
![Version](https://img.shields.io/badge/version-1.8.2-8b7bff.svg)

Lumina VNC 是一款基于 **Electron + React + noVNC + Guacamole/FreeRDP + IronRDP + xterm.js** 的现代远程连接客户端，支持 VNC、RDP（Windows 远程桌面）、SSH（交互式终端）与 SFTP，并内置 **远程会话 Agent** 自动化能力。它把命令行工具的强大能力装进一个精致、顺手的桌面应用：多标签会话、X509Plain/TLS、SSH 终端、跳板机、主机指纹校验、一键初始化远程桌面、远程资源监控、SFTP、灵活缩放与画质控制、剪贴板同步、全分辨率截图、WebM / asciicast 会话录制、命令面板、主题系统，以及可观察、可计划、可确认、可审计的远程任务自动化。

![Lumina VNC 工作台](docs/screenshots/home.png)

## 目录

- [功能特性](#功能特性)
- [界面预览](#界面预览)
- [技术栈](#技术栈)
- [架构说明](#架构说明)
- [安装与启动](#安装与启动)
- [快速上手](#快速上手)
- [连接方式详解](#连接方式详解)
- [远程资源监控](#远程资源监控)
- [SFTP 文件浏览](#sftp-文件浏览)
- [RDP 远程桌面（Windows）](#rdp-远程桌面windows)
- [SSH 终端](#ssh-终端)
- [远程会话 Agent](#远程会话-agent)
- [会话内操作与快捷键](#会话内操作与快捷键)
- [数据与安全](#数据与安全)
- [常见问题与排查](#常见问题与排查)
- [已知限制](#已知限制)
- [开发与测试](#开发与测试)
- [开发文档与过程记录](#开发文档与过程记录)
- [项目结构](#项目结构)
- [贡献与反馈](#贡献与反馈)
- [许可证与第三方声明](#许可证与第三方声明)

## 功能特性

### 连接与协议

- **连接管理**：保存连接、分组、标签、收藏、备注、自定义配色、搜索筛选；支持 JSON 配置导入导出（不包含密码）。
- **多标签会话**：同时连接多台主机，后台标签保持连接；支持断线自动重连（次数可配置）与手动重连。
- **完整 VNC 协议能力**：基于 noVNC 1.7，支持 Raw、CopyRect、RRE、Hextile、Zlib、Tight、TightPNG、ZRLE、JPEG 等编码，以及 DesktopSize / ExtendedDesktopSize、本地光标、QEMU 扩展键、XVP、Extended Clipboard 等扩展。
- **RDP（Windows 远程桌面）**：支持连接 Windows 7/10/11/Server 的远程桌面，Linux 版内置 Guacamole + FreeRDP 引擎，Windows 版内置 agent-rdp（IronRDP）引擎，均可在应用内直接渲染，支持多标签、缩放、鼠标键盘、剪贴板、特殊按键、截图与录制。
- **SSH 终端**：支持密码、私钥（含口令）、ssh-agent 与 keyboard-interactive 认证；首次连接确认 SSH 主机指纹并保存到本地 `known_hosts`，指纹变更时明确警告；支持单跳跳板机（ProxyJump）、多标签、断线重连与终端尺寸自适应。
- **终端工具栏**：xterm.js 交互式终端，支持 256 色/真彩色、CJK 宽字符、终端搜索、复制粘贴、字号缩放、清屏、滚动缓冲设置、终端输出导出与 asciinema `.cast` 录制。
- **多会话同步输入**：开启“同步输入”后，键盘输入会广播到所有已连接的 SSH 终端标签，便于批量执行命令。
- **连接模板**：新建连接提供 VNC 标准、RDP Windows、SSH 终端、SSH 跳板机四种模板，一键填充协议、端口与终端选项。
- **X509Plain（TLS + 用户名密码）**：针对 TigerVNC 的 X509Plain 安全类型，主进程代理完成 VeNCrypt 协商、SNI、X509 CA 证书链校验与 TLS 卸载，再透明桥接给 noVNC。
- **SSH 隧道**：支持 OpenSSH 密钥、ssh-agent，或应用内 `ssh2` 账号密码认证（无需预先配置公钥）；隧道失败时给出明确错误信息。
- **一键初始化远程桌面**：输入 SSH 主机、端口、账号与密码，向导自动登录远程主机，检测系统与依赖，安装并配置 TigerVNC 与桌面环境，生成随机 8 位 VNC 密码，配置 systemd 开机自启，将连接与凭据保存到本地并可直接通过 SSH 隧道连接。
- **SFTP 文件浏览**：连接成功后左侧边栏自动连接 SFTP 并切换到文件视图，可浏览远端所有可读目录；支持上传文件、上传文件夹、下载文件、递归下载文件夹，并显示传输进度。
- **远程会话 Agent**：主进程内置 Agent Runtime，支持任意 OpenAI 兼容接口与本地/自建模型端点，使用 tool calling 完成“观察 → 计划 → 执行 → 验证”循环；统一会话工具层覆盖 SSH 命令/SFTP/系统诊断、VNC/RDP 截图/键鼠/剪贴板/快捷键、RDP UI Automation 与本地 OCR 文本定位；三档权限模式（始终询问 / 必要时询问 / 完全自动）、风险分类器、动作绑定确认、取消/超时/预算、日志导出、JSONL 审计与敏感信息脱敏。

### 画面与交互

- **画面适配**：适应窗口 / 1:1 原始比例 / 远程自适应分辨率 / 自定义缩放（25%–400%）；超出画面可滚动查看。
- **画质与压缩**：0–9 级画质、0–9 级压缩，内置“流畅 / 均衡 / 高清”预设，调节立即生效。
- **剪贴板**：自动把远程复制文本同步到本机（可关闭），一键发送本机剪贴板到远程，保留会话剪贴板历史。
- **截图与录制**：任意时刻保存完整分辨率 PNG 截图；把当前会话录制为 WebM（VP9/VP8）视频，即使画面静止也能连续录制。
- **特殊按键与输入**：一键发送 Ctrl+Alt+Del、Alt+Tab、Alt+F4、Super、Print Screen、Backspace 等；仅查看模式禁止键鼠输入；支持共享会话。
- **不遮挡画面**：缩放、适配模式与实时状态（TLS、上下行速率、连接时长、录制状态）全部集中在顶部工具栏中，位于“适应 / 1:1 / 自适应”切换的左侧，画面区域不叠加任何悬浮控件；窄窗口时状态芯片自动收起，信息仍可在右侧面板查看。

### 信息面板与诊断

- **可自定义侧边面板**：右侧“连接信息 / 远程资源 / 发送特殊按键 / 剪贴板 / 操作提示”每个一级分区均可独立收起或展开；连接后默认展开“连接信息”和“远程资源”，“发送特殊按键 / 剪贴板 / 操作提示”默认收起，折叠状态自动保存。
- **远程资源层级**：“远程资源”作为一级目录，可整体收起/展开；其下包含“实时流量 / CPU / 内存 / 硬盘”二级项。实时流量显示下行/上行速率、最近 48 秒曲线与累计流量。
- **远程资源监控**：通过只读 SSH 会话每 2 秒采集远端 CPU、内存、根分区磁盘占用与平均负载，带进度条与高占用高亮；可复用 SSH 隧道配置或单独配置监控 SSH 账号。
- **实时信息面板**：连接信息、TLS 套件、分辨率、协议版本、实时上下行速率、流量曲线、累计流量与连接时长。

### 界面与效率

- **现代界面**：深色 / 浅色 / 跟随系统三种主题，5 种强调色，毛玻璃面板、流畅动效、响应式布局；全屏模式沉浸显示，工具栏自动隐藏。
- **命令面板**：`Ctrl+K` 搜索连接、会话与操作（新建连接、初始化远程桌面、切换主题、打开演示桌面等）。
- **快速连接**：支持 `host:port`、`user@host`、`host:display`、`ssh://user@host:22`、`rdp://host:3389`，也可通过命令行参数直接传入目标。
- **演示桌面**：内置本地演示服务，无需服务器即可体验全部功能；侧栏入口可关闭并在“设置 → 交互体验”重新打开或直接启动。
- **凭据安全**：优先使用系统密钥环（Electron `safeStorage`）加密保存密码；不可用时自动回退为本地基础保护并在界面明确提示。

## 界面预览

| 主界面 | 会话界面 |
| --- | --- |
| ![主界面](docs/screenshots/home.png) | ![会话界面](docs/screenshots/session.png) |

| 新建连接 | 远程资源监控配置 |
| --- | --- |
| ![新建连接](docs/screenshots/connection.png) | ![远程资源监控配置](docs/screenshots/connection-monitor.png) |

| 设置 | 浅色主题 |
| --- | --- |
| ![设置](docs/screenshots/settings.png) | ![浅色主题](docs/screenshots/light.png) |

| 命令面板 | 全屏沉浸模式 |
| --- | --- |
| ![命令面板](docs/screenshots/commands.png) | ![全屏](docs/screenshots/fullscreen.png) |

| RDP 连接配置（Windows） | SSH 连接配置 |
| --- | --- |
| ![RDP 连接配置](docs/screenshots/rdp.png) | ![SSH 连接配置](docs/screenshots/ssh-modal.png) |

| SSH 交互式终端（含 SFTP 与资源监控联动） | 主机指纹确认 |
| --- | --- |
| ![SSH 终端](docs/screenshots/ssh-terminal.png) | ![主机指纹确认](docs/screenshots/ssh-hostkey.png) |

| 一键初始化远程桌面 |
| --- |
| ![初始化向导](docs/screenshots/provision.png) |

### 远程资源面板（局部）

右侧面板中的“远程资源”一级目录及“实时流量 / CPU / 内存 / 硬盘”二级项：

<p align="center">
  <img src="docs/screenshots/resources.png" alt="远程资源面板" width="320">
</p>

## 技术栈

| 层次 | 技术 | 说明 |
| --- | --- | --- |
| 桌面容器 | Electron 45 | 主进程使用 CommonJS，渲染进程启用上下文隔离与禁用 Node 集成 |
| 安全桥接 | `contextBridge` / `preload.cjs` | 只暴露最小 IPC API |
| 界面框架 | React 19 + TypeScript 5.9 | 单页应用与类型安全状态管理 |
| 构建工具 | Vite 7 | 生产构建与开发热更新 |
| 样式体系 | 原生 CSS 设计变量 | 深色/浅色/跟随系统、5 种强调色，无 UI 组件库依赖 |
| 图标与字体 | lucide-react、Inter、JetBrains Mono | 矢量图标与本地打包字体 |
| VNC 协议 | noVNC 1.7（`@novnc/novnc`） | RFB 协议协商、画面渲染、键鼠与剪贴板 |
| RDP 协议 | Linux：Apache Guacamole 1.3 (`guacd`) + FreeRDP 2 + `guacamole-common-js`；Windows：agent-rdp（IronRDP） | 通过本地代理/WebSocket 在应用内渲染 Windows 远程桌面 |
| SSH 终端 | `ssh2` + `@xterm/xterm` + Fit/Search/WebLinks addons | 主进程 PTY 通道、跳板机转发、主机指纹校验与终端渲染 |
| 本地代理 | Node.js `net` / `tls` / `crypto` / `stream` + `ws` | `127.0.0.1` 随机端口 WebSocket 代理与流量统计 |
| X509Plain | 自研 VeNCrypt 桥接 | 协商、SNI、CA 证书链校验、TLS 卸载与认证中转 |
| SSH 能力 | OpenSSH + `ssh2` | 交互式终端、跳板机、密钥/agent/密码认证、隧道、初始化部署、资源监控、SFTP 文件浏览 |
| 媒体能力 | `MediaRecorder`、Electron `clipboard`、`pngjs` | WebM 录制、剪贴板、PNG 处理 |
| 本地存储 | JSON + Electron `safeStorage` | 配置、历史与加密凭据 |
| 打包发布 | electron-builder 26 | `linux-unpacked` 目录与 AppImage |
| 自动化测试 | Playwright（`playwright-core`）+ 模拟服务 | 驱动真实 Electron 窗口的端到端测试 |

## 架构说明

```mermaid
flowchart LR
  subgraph Renderer["渲染进程（React + TypeScript）"]
    UI["工作台 / 会话界面"]
    NOVNC["noVNC 1.7 · RFB"]
  end

  subgraph Bridge["安全桥接"]
    IPC["preload.cjs · contextBridge"]
  end

  subgraph Main["主进程（Electron / Node.js）"]
    PROXY["本地 TCP ↔ WebSocket 代理"]
    X509["X509Plain / VeNCrypt 桥接"]
    TUN["SSH 隧道（OpenSSH / ssh2）"]
    MON["远程资源监控（ssh2）"]
    SFTP["SFTP 文件浏览（ssh2）"]
    TERM["SSH 终端（ssh2 + xterm.js）"]
    RDP["RDP 引擎（guacd / FreeRDP）"]
    PROV["一键初始化 Provisioner"]
    STORE["Store · safeStorage"]
  end

  REMOTE["远程 VNC / SSH / Windows RDP 主机"]

  UI <--> IPC
  IPC <--> Main
  NOVNC --> PROXY
  PROXY --> X509 --> REMOTE
  PROXY --> TUN --> REMOTE
  MON --> REMOTE
  SFTP --> REMOTE
  TERM --> REMOTE
  RDP --> REMOTE
  PROV --> REMOTE
  STORE --> Main
```

设计要点：

- **进程隔离**：所有特权操作（文件、网络、SSH、TLS、密钥）都在主进程完成；渲染进程只通过白名单 IPC 调用。
- **本地回环代理**：noVNC 只连接本机 `127.0.0.1` 随机端口的 WebSocket，不直接接触远端凭据或 TLS 套接字。
- **X509Plain 桥接**：主进程先与远端完成 VeNCrypt/TLS 协商并校验 CA 证书链，再在本地代理中把内部 Plain 认证透明地转交给 noVNC。
- **凭据边界**：导出配置永远不包含密码；认证弹窗中只有认证成功后才写入保存凭据。
- **资源采集隔离**：资源监控使用独立的只读 SSH 执行通道，只读取 `/proc` 与 `df`，不修改远端系统，并在会话断开时释放。

## 安装与启动

### 克隆与源码运行

环境要求：Linux x64（开发与验证环境为 Linux Mint 22.3 X11）、Node.js 20+（开发使用 Node 24）、npm。

```bash
git clone https://github.com/Jerrylee2044/lumina-vnc.git
cd lumina-vnc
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

### 打包与本地安装

```bash
npm run dist:dir          # 生成 release/linux-unpacked
./scripts/install-local.sh
```

### 构建 Debian 安装包

```bash
npm run dist:deb          # 生成 release/Lumina-VNC-1.8.2-amd64.deb
sudo dpkg -i release/Lumina-VNC-1.8.2-amd64.deb
```

Debian/Ubuntu 系也可直接从 GitHub Releases 下载 `.deb` 安装包。

安装后可直接使用：

- 命令行：`lumina-vnc`（或 `lumina-vnc 192.168.1.20:5900` 直接发起连接）
- 应用菜单 / 桌面环境：搜索 **Lumina VNC**
- 安装位置：`~/.local/opt/lumina-vnc`，启动器：`~/.local/bin/lumina-vnc`

卸载（保留用户配置）：

```bash
./scripts/uninstall-local.sh
```

> 打包便携版 AppImage：`npm run dist`，产物位于 `release/Lumina-VNC-1.8.2-x86_64.AppImage`；Debian 安装包使用 `npm run dist:deb`（需要网络下载 electron-builder 的打包工具）。

### 构建 Windows 安装包

在 Linux 上可直接交叉构建 Windows x64 NSIS 安装器：

```bash
npm run dist:win          # 生成 release/Lumina-VNC-Setup-1.8.2-x64.exe
```

安装器支持自选安装目录、桌面快捷方式与开始菜单快捷方式，未配置代码签名证书时 Windows 可能显示 SmartScreen 提示。

Windows 版内置 VNC、RDP、SSH 终端、SFTP 与远程资源监控。RDP 使用随应用打包的 agent-rdp（IronRDP）原生引擎，通过本机 WebSocket 传输 JPEG 画面、鼠标键盘与剪贴板，无需额外安装 FreeRDP 或 guacd。

## 快速上手

1. **新建连接**：点击左侧“新建连接”，填写主机、端口、分组、标签、备注，按需填写用户名与密码。
2. **连接**：在“全部连接”卡片上点击“连接”（或双击卡片）。也可以在首页顶部快速连接栏直接输入
   `192.168.1.20:5901`、`user@vnc.example.com`、`vnc.example.com:2`（显示号 2 即端口 5902）。
3. **保存密码**：勾选保存后，密码通过系统密钥环加密写入本地配置；再次连接会自动登录。
4. **认证提示**：如果连接时远程请求凭据，会话内会弹出认证面板；勾选“加密保存凭据到此连接”后，只有认证成功才会真正保存。
5. **体验演示**：点击侧栏底部的“体验演示桌面”，无需任何服务器即可查看画面、缩放、截图、录制和剪贴板流程。

## 连接方式详解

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
- 证书校验支持三种信任形式：① CA 文件就是自签服务器证书（如叶证书 `CA:FALSE`）；② 服务器证书由 CA 文件中的 CA 直接签发；③ 服务器证书经中间证书链到 CA 文件中的根证书。校验同时检查证书有效期。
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

## 远程资源监控

连接后右侧“远程资源”面板通过只读 SSH 连接每 2 秒采样一次远端主机状态：

| 指标 | 数据来源 | 显示 |
| --- | --- | --- |
| CPU 使用率 | `/proc/stat` 前后两次采样差值 | 百分比 + 进度条，≥85% 高亮提醒 |
| 内存 | `/proc/meminfo`（MemTotal / MemAvailable） | 百分比、已用 / 总量 + 进度条 |
| 根分区磁盘 | `df -Pk /` | 百分比、已用 / 总量 + 进度条 |
| 平均负载 | `/proc/loadavg` | 1 / 5 / 15 分钟负载，显示在“远程资源”标题右侧 |

配置方式（二选一）：

1. **复用 SSH 隧道**：连接的“SSH 隧道”已启用时，资源监控会自动复用该 SSH 连接与凭据，无需额外配置。
2. **独立监控账号**：在连接编辑器“远程资源监控”区域打开“使用独立 SSH 监控配置”，填写监控 SSH 主机、端口、用户名与认证方式（密钥 / ssh-agent 或账号密码）。

说明：

- 监控 SSH 密码保存于 `monitorPasswordEnc`，与 VNC 密码、SSH 隧道密码一样加密保存在本地，导出配置不包含。
- 未配置 SSH 的直连连接在面板中会提示“未配置远程资源监控”，可点击“配置监控”直接打开连接编辑器。
- 快速连接（未保存为连接）与演示桌面不会采集远程资源。
- 右侧“远程资源”一级目录可整体收起/展开；折叠后仍保留标题，展开后显示实时流量与 CPU / 内存 / 硬盘明细。默认连接后“连接信息”与“远程资源”展开，其余分区默认收起。

## RDP 远程桌面（Windows）

在“新建连接”的 **远程协议** 中选择 **RDP（Windows 远程桌面）** 即可连接 Windows 主机：

| 字段 | 说明 |
| --- | --- |
| 主机地址 / 端口 | Windows 主机地址与 RDP 端口，默认 `3389` |
| Windows 用户名 / 密码 | Windows 登录账号与密码（密码同样加密保存在本地） |
| 域（可选） | Windows 域或工作组，本地账号可留空 |
| 安全模式 | 自动协商（默认）、NLA、TLS 或 RDP 安全层 |
| 忽略证书校验 | 默认开启，适配 Windows 自签证书；关闭后需要可信证书 |

实现方式：

- 应用内置 Apache Guacamole 的 `guacd` 与 FreeRDP 2 运行时（位于 `vendor/guacd`，打包后位于 `resources/guacd`），渲染层使用 `guacamole-common-js` 在应用画布内显示远程画面。
- 主进程为每个 RDP 会话创建本地 WebSocket 代理，完成 Guacamole 协议握手后桥接到 `guacd`，渲染层不直接接触 RDP 凭据。
- 支持多标签、适应窗口 / 1:1 / 自适应（窗口或侧栏尺寸变化时自动同步远程分辨率）/ 自定义缩放、远程剪贴板同步、特殊按键（Ctrl+Alt+Del、Alt+Tab 等）、截图与 WebM 录制；右侧面板显示 RDP 连接信息。
- RDP 连接不启用 SFTP 与 Linux 资源监控，右侧会给出提示；如需文件传输可在 Windows 远程桌面内使用 Windows 工具。

## SSH 终端

在“新建连接”的 **远程协议** 中选择 **SSH（终端）**，或在“连接模板”中点击 **SSH 终端 / SSH 跳板机**，即可打开交互式 SSH 终端。

| 字段 | 说明 |
| --- | --- |
| 主机地址 / 端口 | 目标主机与 SSH 端口，默认 `22` |
| SSH 用户名 | 远端登录用户名 |
| 认证方式 | 账号密码（默认）或私钥 / ssh-agent；私钥可填写口令，也支持 keyboard-interactive 登录 |
| 终端字号 / 滚动缓冲 / TERM | 默认 `14px`、`5000` 行、`xterm-256color` |
| 跳板机（ProxyJump） | 可配置跳板机主机、端口、用户名及密码 / 私钥认证；终端、SFTP 与资源监控都会复用跳板机 |

功能说明：

- **主机指纹校验**：首次连接弹出确认窗口，展示主机、密钥算法与 `SHA256` 指纹；确认后写入用户数据目录的 `known_hosts.json`。服务器指纹变化时会显示高风险警告，避免中间人攻击。
- **交互式终端**：基于 xterm.js，支持全屏程序（vim/top/htop/tmux）、256 色 / 真彩色、CJK 宽字符、鼠标事件、终端搜索、复制粘贴、字号缩放、清屏、滚动缓冲与窗口/侧栏尺寸变化时的 PTY 行列同步。
- **会话稳定**：已连接后的网络抖动会触发最多 120 次自动重连（重试间隔上限 4 秒），重连后自动重新建立 Shell；首次连接失败按设置的重试次数处理。
- **SFTP 与资源监控联动**：SSH 会话建立后左侧边栏自动切换到 SFTP 并复用同一凭据浏览/上传/下载文件；右侧“远程资源”展示 CPU、内存、硬盘与负载。
- **终端录制与导出**：工具栏支持将终端输出录制为 asciinema v2 `.cast` 文件，或把当前终端缓冲区导出为文本文件。
- **同步输入（广播命令）**：工具栏的广播按钮开启后，键盘输入会同时发送到所有已连接的 SSH 终端会话，适合批量维护多台主机。
- **右侧快捷键**：SSH 会话的“发送特殊按键”提供 Ctrl+C、Ctrl+D、Ctrl+L、Ctrl+Z、Esc、Tab 快捷发送。

## SFTP 文件浏览

连接成功后，左侧边栏会自动连接 SFTP 并切换到 **SFTP** 文件视图，无需额外登录。

### 使用方式

- 侧栏顶部提供 **连接 / SFTP** 切换标签；连接支持 SFTP 的主机后自动切到 SFTP，也可手动切回连接列表。
- 顶部工具按钮：主目录（`~`）、上一级、根目录（`/`）、刷新，以及当前路径显示（过长时自动省略，悬停可查看完整路径）。
- 文件列表显示目录与文件（含隐藏文件），目录优先排序；点击目录进入，双击文件直接下载；每行右侧的下载按钮支持下载文件或整个文件夹。
- **上传文件**：选择本机一个或多个文件上传到当前远端目录。
- **上传目录**：选择本机文件夹，递归上传到当前远端目录下同名文件夹。
- **下载**：文件弹出保存对话框；文件夹选择保存目录后递归下载到本地，保留目录结构。
- 传输过程中在侧栏底部显示文件名、已传输大小与进度条，完成或失败通过 Toast 提示。

### 凭据与连接规则

- SFTP 复用连接的 SSH 访问配置（SSH 终端会话直接复用其登录凭据与跳板机），不额外保存密码：
  - 连接启用了“独立 SSH 监控配置”时，优先使用该 SSH 账号；
  - 否则使用“SSH 隧道”的 SSH 账号（密钥 / ssh-agent 或账号密码）。
- 当前连接既没有 SSH 隧道也没有独立监控 SSH 账号时，SFTP 面板会显示“无法开启 SFTP”，并提供 **重试** 与 **配置连接** 按钮，引导到连接编辑器补充 SSH 信息。
- SFTP 操作使用远端 SSH 账号自身的文件权限：从主目录开始，可通过根目录/上一级浏览所有有权限访问的路径。
- 上传遇到同名文件会直接覆盖；当前版本暂不包含远端删除、重命名、权限修改与在线编辑。

## 远程会话 Agent

Lumina 在会话工作区中内置了 **会话 Agent**，通过顶部工具栏的 Agent 图标（`会话 Agent`）打开独立面板。Agent 采用“本机 Agent 编排 + 统一会话工具层 + 协议适配器”架构：运行时位于主进程，模型密钥只保存在主进程的加密存储中；所有远程动作都经过统一安全策略、确认绑定与审计，渲染层不直接接触模型密钥。

### 快速开始

1. 打开 **设置 → 会话 Agent**，填写：
   - **模型服务地址**：任意 OpenAI 兼容端点，例如 `https://api.openai.com/v1`、`http://127.0.0.1:11434/v1`（Ollama）或企业自建网关；
   - **模型名称**：如 `gpt-4o-mini`、`qwen2.5:14b` 或自建模型名；
   - **API Key**：使用系统密钥环加密保存为 `settings.json` 中的 `agentApiKeyEnc`，不会返回渲染进程、不会出现在日志/审计记录/提示词上下文中。
2. 按需调整 **最大步数（1–2000 步，可自定义）**、**任务总超时 / 单步工具超时 / 模型请求超时**，以及是否启用 **本地 OCR 与元素定位**、**RDP UI Automation** 与 **截图视觉输入**；还可配置 **默认启用计划模式**、**自动压缩上下文** 与 **权限规则**。不设 Token 预算上限，实际 Token 消耗仅作展示与日志记录。
3. 连接任意 VNC / RDP / SSH 会话，打开 Agent 面板，描述任务并点击 **开始任务**。Agent 会展示步骤计划、每一步工具调用、耗时、执行日志与最终结果；可随时 **停止任务**，完成后可一键 **重试**。

### 权限模式

参考 XYCode 的权限策略，提供三档权限模式（默认「始终询问」），可在 **设置 → 会话 Agent** 全局选择，也可在连接编辑器中按连接覆盖：

| 模式 | 行为 |
| --- | --- |
| **始终询问（默认）** | 只读观察自动执行；所有会改变远程状态的动作（执行命令、写入/上传/下载文件、点击/输入/按键/设置剪贴板等）都会弹出确认窗口，显示精确命令、路径、按键、坐标与风险等级；确认绑定到具体动作内容哈希，确认后若动作内容发生变化会被拒绝。 |
| **必要时询问** | 只读观察与低风险界面操作（截图、定位、点击/移动/滚动/输入、剪贴板读取等）自动执行；命令执行、文件写入/传输、特殊按键与设置剪贴板等按需弹出确认。不再用白名单拒绝普通命令。 |
| **完全自动** | 非高危动作全部自动执行，包括任意只读/普通 shell 命令、自动化脚本、文件操作与界面键鼠，不再弹出确认；高危操作仍由风险分类器硬性拦截。 |

所有模式都会先经过 **风险分类器**：递归删除、磁盘格式化/分区、关机重启、修改系统安全配置、提权、读取凭据/私钥、本地路径越界、远程路径穿越等高风险操作会被硬性拦截，模型无法绕过。原有的 `readonly/confirm/auto` 配置会自动映射到新三档模式。

### 计划模式与任务清单（借鉴 XY Code Plan 模式）

- **计划模式（Plan Mode）**：可在 **设置 → 会话 Agent** 设默认开启，也可在 Agent 面板底部按任务切换。计划模式期间只允许只读观察（截图、系统/进程状态、只读命令、列目录/读取文件、读取剪贴板、`todo_write`、`exit_plan_mode`），任何会改变远程状态的工具或非只读命令都会被阻止并提示先提交计划。
- Agent 完成调查后调用 `exit_plan_mode` 提交执行计划（目标、步骤、涉及路径或命令、风险与验证方式），Lumina 弹出 **计划审阅** 弹窗展示完整计划；用户批准后退出计划模式并开始执行，拒绝时可填写 **修改意见** 反馈给 Agent，Agent 保持计划模式并根据反馈调整后重新提交。
- **任务清单**：多步骤任务可用 `todo_write` 维护步骤清单（`pending / in_progress / done`），Agent 面板展示任务清单并随进度更新，导出日志也包含清单状态；长任务进度提醒会附带当前清单。

### 权限规则（借鉴 XY Code Permission Rules）

在 **设置 → 会话 Agent → 权限规则** 中按行配置，格式为 `allow|ask|deny 工具名(参数通配符)`：

- 示例：`allow ssh_exec(git *)`（免去 git 命令确认）、`deny ssh_exec(rm -rf*)`（拦截递归删除）、`ask gui_type(*)`（所有键盘输入强制确认）、`deny sftp_write(*/etc/*)`（禁止写入 /etc 路径）、`allow *`（对所有工具免确认）。也支持工具名通配符（如 `deny sftp_*`）。
- 参数通配符对 `ssh_exec` 匹配完整命令，对 `sftp_* / open_remote_directory` 匹配路径，对 `gui_type / gui_clipboard_set / gui_fill / locate_text` 匹配文本，对 `gui_key` 匹配按键，对 `gui_chord` 匹配组合键（如 `Control+Alt+*`），其余工具匹配参数 JSON。
- 优先级为 **deny > ask > allow**，之后才按权限模式判断：deny 直接拦截（`blocked`）；ask 即使在「完全自动」下也强制弹出确认；allow 可免去常规确认。**高危操作（递归删除、格式化、关机重启、提权、读取凭据等）默认由风险分类器硬性拦截，规则无法放行**；仅在上传变更方案并按流程批准计划后，高风险命令才可转为逐条人工确认（拒绝或未确认立即中断任务）；计划模式期间仍只允许只读操作。

### 上下文压缩（借鉴 XY Code Full Compaction）

- 长任务上下文接近上限（约 3.2 万字符，且至少经过 3 步）时，运行时自动调用当前模型生成 **交接摘要**（保留用户目标与约束、关键事实与路径/命令/证据、已完成与失败原因、未完成事项与下一步、任务清单状态），用摘要 + 最近关键消息替换较早历史，并保持 tool_call/tool 消息配对完整。
- 压缩过程生成 `compaction` 事件、日志与 `context_compaction` 审计记录（含压缩前后消息数/字符数）；即使摘要模型请求失败或返回空内容，也会记录警告并回退到确定性裁剪，不会中断任务；仍保留原有的图片裁剪、单条工具输出截断与总长度保护。

### 工具能力

- **SSH（直接在可见控制台操作，复用 ssh2 会话 / 跳板机）**：SSH 会话中 Agent 的命令、系统诊断与进程诊断会直接输入到用户面前的交互式终端控制台并实时显示命令与输出，通过唯一标记捕获结构化退出码与输出；终端不可用时才回退到独立 exec 通道。提供 `ssh_exec`、`ssh_system_status`、`ssh_list_processes`、`observe_terminal`；`sftp_list / sftp_read / sftp_write / sftp_upload / sftp_download` 文件操作优先走结构化 SFTP。
- **RDP / 远程控制 Harness（参考 XYCode 浏览器控制能力）**：
  - `ui_snapshot`：Windows agent-rdp 获取 UI Automation 结构化元素并编号为 `@eN`，同时返回带标注框与标签的截图；VNC / Linux RDP 返回带远程像素坐标网格的截图，辅助视觉定位。
  - `locate_text`：本地 OCR 查找文本，返回 `@tN` 引用、远程中心坐标与标注截图（仅 Windows agent-rdp，启用 OCR 时）。
  - 结构化操作：`ui_click`（优先 UIA Click，失败或 OCR 引用自动回退中心坐标点击）、`ui_fill`（UIA Fill 并回读值验证）、`ui_toggle`、`ui_select`、`ui_expand`；`ui_windows` 枚举窗口、`ui_focus_window` 切换焦点。
  - 等待与细节：`ui_wait` 支持等待 OCR 文本出现（`text`）、画面稳定（`stable`）、画面变化（`change`）、UIA 元素状态（`element`）与短暂等待（`time`）；`gui_inspect` 可按引用或区域裁剪放大查看细节，不改变整体截图坐标映射。
  - 仍保留 `gui_screenshot / gui_click / gui_move / gui_scroll / gui_type / gui_key / gui_chord / gui_clipboard_get / gui_clipboard_set` 作为通用视觉与键鼠通道；脚本化引导仅在连接时临时注入，不在远程留下常驻代理。
- **批量 GUI 命令（`gui_commands`）**：模型可一次输出多行逐行命令（`click` / `double` / `move` / `scroll` / `type "..."` / `press ctrl+l` / `inspect` / `screenshot` / `wait`），运行时逐行展开为顺序工具调用并分别做安全策略与确认，坐标仍按最近截图映射；批次中任一行失败或被拦截会跳过后续行，批次完成后统一截图验证（若以 `wait` 结尾则在等待后验证），减少多轮工具往返与 Token 消耗。模型客户端支持 OpenAI 兼容的 SSE 流式响应：当模型以流式返回 `gui_commands` 的 `commands` 参数时，运行时增量解析 JSON 字符串并按行立即执行（上一行执行时模型仍在写下一行），流结束后再统一完成授权/验证；不支持 SSE 的端点自动回退为整批解析。
- **本地 MCP 服务（可选）**：**设置 → 会话 Agent → 启用本地 MCP 服务** 后在 `127.0.0.1:8766` 提供 Streamable HTTP MCP（实际端口与 Bearer 令牌写入数据目录 `mcp.json`，权限 0600，端口冲突时自动顺延）；已连接的会话会向主进程注册，外部 Agent 可调用 `lumina_sessions`、`lumina_run_task`、`lumina_task_status`、`lumina_observe`、`lumina_stop`，任务仍走同一套 Agent 运行时、权限策略、确认流程与审计日志，`lumina_observe` 只返回最新截图与元数据、不发送输入。
- **帧差门控与变更等待**：渲染层截图附带 96×60 灰度缩略图，主进程 `FrameRing` 计算帧差（均值阈值 1.5 或明显变化像素占比 ≥0.2%、2 秒心跳）并保留最近 8 帧；动作后验证会带 `wait_change_ms=2000` 在同一画面上等待实际变化，返回 `changed / diffScore / diffRatio / frameSeq`，避免固定延迟后截图造成的误判或空等。
- **快决策模型（可选）**：**设置 → 会话 Agent → 启用快决策模型** 后，动作前对中风险操作做一次简短风险评估（超过阈值自动升级为需确认），动作后结合新截图判断 `step_done` 并记录 `semanticDone`；复用当前模型端点，使用小输出预算，失败时仅告警并回退现有策略。
- **VNC**：复用 noVNC 帧缓冲与输入通道，提供截图、鼠标/键盘/滚轮、剪贴板与快捷键；配置了 SSH 隧道/监控时，文件与命令操作走 SFTP/SSH。
- **打开远程桌面目录**：`open_remote_directory` 针对 VNC/RDP/SSH 会话（需配置 SSH 通道）的“打开目录/打开所在位置”需求，自动读取远程桌面会话进程的 `DISPLAY / WAYLAND_DISPLAY / DBUS_SESSION_BUS_ADDRESS / XAUTHORITY / XDG_RUNTIME_DIR`，校验 X11 socket 后调用文件管理器（nemo / nautilus / thunar / pcmanfm / dolphin 等）或 `xdg-open` 打开目标目录（传入文件时打开其所在目录）；无需模型手工探测 X11、窗口管理器或逐个尝试 display，低风险动作在「必要时询问 / 完全自动」下自动执行，在「始终询问」下需确认。
- **坐标与验证**：模型使用最近一次截图的图像像素坐标，运行时按 `imageWidth/imageHeight → remoteWidth/remoteHeight` 换算为远程分辨率，渲染层再按当前缩放与画布矩形映射；执行坐标动作前必须先截图。所有 GUI 动作后自动重新截图验证，优先使用帧差门控的 `changed` 结果，否则回退前后截图哈希比对输出 `changed=true/false`；连续 6 次敏感操作画面未变化会触发无进展保护并停止任务，避免无效循环。
- **任务回退**：SSH 会话中，任务首次执行会改变远端状态的工具（非只读 `ssh_exec`、`sftp_write`、`sftp_upload`）前，自动在远端 `~/.lumina/agent-tasks/<taskId>` 建立变更基线、备份关键配置文件（`.bashrc`/`.profile`/`.npmrc`/`.gitconfig` 等）并备份将被覆盖的 SFTP 文件；任务结束、超时或取消后计算新增/修改/删除文件清单并记录输出中带 `PID=` 标签的后台进程。Agent 面板「任务回退」卡片可预览将停止的进程、将恢复的文件和将删除的新增路径，确认后通过 SSH 执行回退脚本并清理快照目录；`~/.cache`、`~/.npm`、回收站等易变缓存不纳入自动回退，无备份的修改/删除只列出供人工确认，并在审计日志记录 `task_changes`。
- **上传变更方案与确认执行**：Agent 面板底部的「上传变更方案」支持 Markdown/TXT/JSON/YAML 等文本方案（≤256 KB）以及 Word `.docx` 方案（≤8 MB，主进程解析正文文本）。上传后自动进入计划确认流程：Agent 先读取并理解方案、做必要只读核查，再通过 `exit_plan_mode` 输出逐条实施命令、涉及路径、风险点与验证方式；你人工批准后才开始执行。批准后若出现高风险命令（提权、递归删除、系统配置修改等），会逐条弹出高风险确认框；选择拒绝或未确认会立即中断整个任务，未批准前不会执行任何变更。
- **可见的控制台操作**：SSH 会话中 Agent 直接在终端控制台输入命令并显示输出，步骤面板标注“控制台”；GUI 会话直接向远程桌面发送键鼠并通过截图验证。
- **效率与准确率**：只读观察支持短期缓存与节流、重复动作自动跳过；**同一步的多个独立只读 SSH 工具调用会并行执行**（系统状态、进程列表、只读命令、终端观察、SFTP 读取）；上下文自动压缩（长任务先由模型生成交接摘要替换较早历史，再叠加确定性裁剪：最多保留最近 2 张截图、单条工具输出截断、总上下文硬上限约 4.8 万字符），截图默认压缩为 1024 宽 JPEG；系统状态不再返回重复原始输出；普通命令非零退出码（如 grep 无匹配）作为有效观察返回，不计入连续失败阈值；后台命令误把 `nohup` 放在 `cd && nohup ... &` 链尾导致的超时会返回明确修正提示（改用分号分隔并后台重定向）。提示模型信息足够时直接收尾、可选附加动作限次、VNC 不盲猜点击；最大步数可自定义 1–2000 步；长任务每 12 步自动插入一次进度检查提醒，引导模型在已获得答案时立即收尾或聚焦最短路径；Agent 面板默认保留最近 300 个步骤与 500 条日志，避免导出的日志缺失前段步骤。仅受最大步数与超时约束，**不设 Token 预算上限**。风险分类器按命令位置匹配账户修改类命令，`getent passwd` 等只读查询不会被误拦截；另外按语义识别 `credentials / send / delete / close / overwrite` 类动作（如 `gui_chord Alt+F4`、`curl -X POST`、`rm`、覆盖写入等），凭据类动作即使「完全自动」也会强制确认，「必要时询问」下关闭类动作也会确认。提示词会注入当前 SSH 通道来源/主机/用户，并要求 Agent 在执行桌面 GUI 操作前先核对 SSH 主机与画面主机是否一致，遇到“看不到/没打开”类反馈先做端到端一致性检查并在 2 轮内汇报，避免跨主机或 DISPLAY 探测循环。
- **日志导出**：Agent 面板提供「导出日志」按钮，将任务、步骤计划、执行日志、耗时/Token、权限模式与最终结果导出为 `.log` 文件（导出前同样脱敏）；**设置 → 会话 Agent** 还提供「导出审计日志」，可导出完整 JSONL 审计记录。
- **大文件与长任务**：默认预算为 30 步 / 15 分钟（不限制 Token 预算，实际用量仅展示），单步工具超时默认 180 秒，单次模型输出上限 4096；系统提示引导大文本优先使用 `sftp_write` 分块写入并用 `sftp_list` / `sftp_read` 验证；后台下载/长任务使用 `nohup ... </dev/null >log 2>&1 &` 重定向三个标准流并短轮询，避免长时间 sleep；单次工具超时只作为本步失败返回给模型重新规划，不会终止整个任务；`ssh_exec` 会按 `timeout_ms`（最大 120 秒）自动放宽外层超时；超过终端行长度限制的超长命令自动回退到独立 exec 通道。
- **Agent 面板布局**：对话式时间线 + 底部输入区的 XYCode 风格布局——顶部会话标题、权限模式、计划模式标记与导出/设置/新任务；中间滚动展示任务气泡、状态、**任务清单**、步骤计划、执行日志与结果卡片；底部圆角输入框支持 Enter 发送、Shift+Enter 换行，并提供 **上传变更方案** 与 **计划模式** 切换；计划审批弹窗展示完整计划并支持填写修改意见，高风险命令有独立的高风险确认弹窗。

### 审计与脱敏

- 审计日志写入 `<数据目录>/agent-audit.jsonl`（Linux 默认 `~/.config/lumina-vnc/agent-audit.jsonl`，Windows 位于应用数据目录），记录 `task_start / tool_call / plan_mode_blocked / confirm_request / confirm_result / tool_result / context_compaction / task_end`，包含动作哈希、风险等级、确认结果与耗时。
- 日志与模型上下文对密码、Token、API Key、Bearer 头、私钥块等敏感信息脱敏；连接凭据与模型密钥永不进入提示词或审计内容。
- Agent 不提升权限、不默认安装远程代理、不把本地文件任意暴露给远程：本地上传/下载路径被限制在下载、文档、桌面与临时目录内，且禁止访问凭据目录。

## 会话内操作与快捷键

- 点击远程画面即可聚焦键盘；之后普通按键与 Ctrl 组合键会发送给远程主机（包括 Ctrl+Alt+Del，noVNC 会直接处理）。
- 顶部工具栏提供：缩放模式、缩放比例、画质与压缩、发送剪贴板、保存截图、录制、仅查看、全屏、信息面板、断开连接。
- 右侧信息面板提供：连接详情；远程资源（一级目录，含实时流量、CPU、内存、硬盘）；特殊按键（Ctrl+Alt+Del / Alt+Tab / Alt+F4 / Super / Esc / Print Screen / Backspace）；剪贴板历史；保存为常用连接（快速连接会话）。
- 全屏模式下标题栏、侧栏、标签栏与信息面板隐藏；移动鼠标或点击屏幕会显示悬浮工具栏，2.8 秒无操作后自动隐藏。
- 关闭已连接的标签页会先弹出确认（可在设置中关闭确认）。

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
  - `agent-audit.jsonl`：Agent 任务、工具调用、确认与结果审计日志（JSONL，敏感信息脱敏）
- 密码保存：
  - 优先调用 Electron `safeStorage`（系统密钥环，如 gnome-libsecret / kwallet）；
  - 如果系统没有可用的密钥环，会回退到 `b64:` 基础混淆并在“设置 → 数据与安全”以及首页安全卡片中明确提示；
  - SSH 密码保存于连接的 `ssh.passwordEnc`，独立资源监控的 SSH 密码保存于 `monitorPasswordEnc`，VNC 密码保存于 `passwordEnc`；
  - 导出的备份 JSON **永远不包含密码或加密凭据**；
  - 认证弹窗中只有认证成功后才写入保存的凭据，失败或取消不会覆盖旧密码。
- VNC 流量只经过 `127.0.0.1` 上随机端口与随机路径的本地 WebSocket 代理，不监听局域网地址。
- 所有渲染层能力通过 `contextBridge` 暴露的最小 IPC 接口访问，渲染进程禁用 Node.js 集成并启用上下文隔离。
- 资源监控只执行读取 `/proc/stat`、`/proc/meminfo`、`df -Pk /` 与 `/proc/loadavg` 的只读命令，不会修改远端系统。
- SFTP 复用已加密保存的 SSH 凭据（`ssh.passwordEnc` / `monitorPasswordEnc`），不会把密码传给渲染进程；上传操作受远端 SSH 账号文件权限限制。
- Agent 模型 API Key 通过 `safeStorage` 加密保存为 `agentApiKeyEnc`，`settings:get` 仅返回 `hasAgentApiKey`，不会暴露明文；Agent 审计日志与模型上下文在写入前统一脱敏。
- Agent 工具执行前必须经过风险分类器与权限模式判定；确认流程绑定动作内容哈希，模型输出无法绕过确认；所有命令与网络动作都支持超时与随时取消。
- SSH 终端的私钥口令（`terminal.keyPassphraseEnc`）、跳板机密码（`terminal.jumpPasswordEnc`）与跳板机私钥口令（`terminal.jumpKeyPassphraseEnc`）同样使用系统密钥环加密；SSH 主机指纹仅保存 SHA256 指纹到 `known_hosts.json`，不保存私钥或密码。

## 性能与后台节流

为改善长期多会话运行体验，客户端内置以下节流策略：

- 后台标签页与最小化窗口会暂停连接时长/录制计时刷新、停止资源监控 SSH 采样与流量状态更新；切换回前台后自动恢复。
- 资源监控自适应轮询：CPU 与内存每 2 秒采样，根分区磁盘与平均负载每 5 次采样（约 10 秒）更新一次。
- 录制数据按 MediaRecorder 数据块流式写入主进程临时文件，停止时再保存到目标路径，避免长时间录制持续占用渲染进程内存；默认 20fps / 4 Mbps VP8/VP9 WebM。
- 高频计时拆分为独立组件，避免整个会话工作区每秒重渲染；隐藏会话不再参与 React 状态协调。

## 常见问题与排查

**Q：连接 X509Plain 服务器提示“无法读取 CA 证书文件”或证书校验失败？**
A：确认 CA 证书路径为本机可读的 PEM 绝对路径；证书需在有效期内，并且属于服务器证书的信任链（自签叶证书、直接签发 CA 或中间证书链均可）。证书校验比主机名校验更宽松（与 TigerVNC `-X509CA` 一致）。

**Q：连接提示 `Too many security failures`？**
A：TigerVNC 在多次安全失败后会临时拒绝连接，请等待几分钟再试，期间不要反复点击“测试连接”或反复重试。

**Q：右侧没有实时流量或远程资源数据？**
A：实时流量依赖本地代理事件，所有会话都应显示；远程资源需要该连接配置 SSH 监控（启用 SSH 隧道会自动复用，或在连接编辑器中开启“使用独立 SSH 监控配置”）。若监控报错，可点击“配置监控”检查 SSH 主机、端口、账号与认证方式。

**Q：一键初始化失败？**
A：确认 SSH 账号可正常登录，且具备 root 或可用的 sudo 权限；APT（Debian/Ubuntu）完整支持，dnf/yum 为尽力支持。初始化日志区会显示具体失败步骤与原因。

**Q：使用一段时间后感觉卡顿？**
A：先查看右侧“远程资源”：若远端 CPU 持续接近 100% 或负载很高，说明远端编译/任务占满资源；若远端资源正常但本地卡顿，可检查网络延迟、标签页数量、是否长时间录制，以及截图/录像文件是否占满磁盘。建议避免同时开启过多高分辨率会话，并避免超长时间连续录屏。

**Q：忘记密码或需要迁移到另一台机器？**
A：通过“设置 → 数据与安全 → 导出配置”导出连接与设置（不包含密码），在新机器导入后重新输入密码即可。

## 已知限制

- 这是一个 VNC **客户端**（RFB 协议），不提供 VNC 服务端功能。
- VNC/noVNC 协议本身不提供文件传输或音频通道，因此客户端不包含这两项能力；如需文件传输可在远程会话内使用远程主机上的工具。
- 剪贴板：远程 → 本机自动同步文本；本机 → 远程依赖 `ClientCutText`。若服务器不支持 Extended Clipboard，标准 RFB 剪贴板为 Latin-1，中文等非 Latin-1 字符在部分服务器上可能无法正确传输（noVNC 的原生行为）。
- 录制使用浏览器 `MediaRecorder` 生成 WebM（优先 VP9，其次 VP8）；无损/MP4 录制暂不支持。录制数据会分块写入临时文件，避免长时间录制占用大量内存，保存后自动清理临时文件。
- X509Plain 桥接当前面向 TigerVNC 的 `X509Plain` 子类型（TLS + 用户名密码，子类型号 262/263），不覆盖 X509Vnc 等其他 TLS 子类型。
- 命令行/桌面启动器传入的 `vnc://host:port` 形式作为快速连接目标处理；`x-scheme-handler/vnc` 已写入桌面文件，是否生效取决于桌面环境的 MIME 关联设置。
- 一键初始化需要远端账号具有 root 或免密/可提权的 sudo 权限；包管理完整支持 APT（Debian/Ubuntu 系），dnf/yum 为尽力支持。
- 初始化向导在取消或中断时，远端正在执行的包安装命令可能仍会在后台完成；非 systemd 系统重启后需要手动运行 `~/.vnc/lumina-start.sh`。
- 账号密码 SSH 隧道由应用内的 `ssh2` 库实现（支持密码认证，也支持私钥），与密钥模式调用的系统 `ssh` 相互独立。
- 远程资源监控目前面向 Linux 远端（读取 `/proc/stat`、`/proc/meminfo`、`df` 和 `/proc/loadavg`），需要连接具备可用的 SSH 访问；磁盘统计针对根分区 `/`。
- 快速连接（未保存为连接）和演示桌面不会采集远程资源；保存连接后可在编辑器中配置独立 SSH 监控，或直接启用 SSH 隧道自动复用其配置。
- SFTP 依赖连接的 SSH 访问配置，快速连接与演示桌面不会启用 SFTP；SFTP 上传同名文件会覆盖远端文件，暂不支持远端删除/重命名/权限调整，也不支持断点续传。
- RDP 当前提供画面、键鼠与剪贴板，暂不支持音频播放、磁盘重定向（文件拖放）与打印机重定向；RDP 会话不支持 SFTP 与远程 Linux 资源监控。
- Windows 版 RDP 使用 agent-rdp（IronRDP）引擎，画面采用 JPEG 流传输，暂不支持动态修改远程分辨率（“适应窗口”使用本机缩放），安全模式与忽略证书选项由引擎自动协商，暂不单独生效；Linux 版 RDP 仍使用 Guacamole/FreeRDP 引擎并支持远程自适应分辨率。
- RDP 引擎随应用打包，但仍依赖系统基础图形库（如 libcairo2、libjpeg、libpng、libssl 等）；Debian/Ubuntu 桌面环境通常已内置。

## 开发与测试

> 更完整的开发指南（环境、架构、模块地图、Agent 约定、安全基线、打包发布流程）见 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)；版本演进、问题根因与决策记录见 [docs/DEVELOPMENT_LOG.md](docs/DEVELOPMENT_LOG.md)。
>
> 版本号规则（A.B.C）：A = 新增大功能，B = 现有功能增加新特性，C = 现有功能/特性修复 Bug；发布时按改动性质递增对应位。

```bash
npm run build              # TypeScript 检查 + Vite 生产构建
npm run test:demo          # 演示流程端到端测试（26 项）
npm run test:full          # 模拟 VNC 服务：认证/输入/多标签/全屏/导入导出/SFTP 入口（32 项）
npm run test:reconnect     # 断线自动重连、SSH 错误提示（7 项）
npm run test:x509          # 本地模拟 X509Plain 服务器：SNI/CA/认证失败重试/探测（15 项）
npm run test:monitor       # 模拟 SSH 服务器：远程资源监控采集、自适应轮询与面板显示（9 项）
npm run test:rdp           # RDP 连接表单、凭据保存、错误提示与连接流程（6 项）
npm run test:rdp-agent     # Windows 版 agent-rdp RDP 引擎：画面、输入、剪贴板、特殊按键与错误提示（8 项）
npm run test:ssh           # SSH 终端：指纹确认、xterm 交互、重连、SFTP、广播输入、跳板机（14 项）
npm run test:agent-core    # Agent 核心单元：循环/取消/超时恢复/坐标换算/风险拦截/确认绑定/脱敏/大文件写入/无 Token 预算上限/多工具顺序/元素快照引用/OCR/等待/画面变化检测/上下文图片裁剪/最大步数 2000/并行只读/软失败/超时提示/打开远程目录/账户命令误拦截回归/进度提醒/权限规则/Plan 模式与计划审批/任务清单/LLM 上下文压缩/流式批量命令/帧差门控/快决策降级/语义安全类别/主机对齐/本地 MCP/任务回退（99 项）
npm run test:agent-ssh     # Agent SSH 适配器与可见控制台执行：命令/诊断/超时/取消/路由（14 项）
npm run test:agent         # 会话 Agent 端到端：设置（含权限规则与计划/压缩开关）、面板、确认弹窗、GUI 观察→点击→验证、Harness 网格快照与局部放大、日志导出、取消与审计（17 项）
npm run test:agent-console # 会话 Agent SSH 控制台端到端：命令在终端中可见执行、输出实时渲染与面板标记（4 项）
npm run test:provision     # 一键初始化远程桌面端到端测试（需要可 SSH 登录的测试目标）
npm run test:packaged      # 已安装的打包版本冒烟测试（3 项，需先 install-local.sh）
npm test                   # 十二项串行执行（共 251 项）
npm run mock-vnc -- --port 5901 --auth vnc --fail-first
```

> `scripts/e2e-real.cjs` 用于对真实 X509Plain 服务器做连接验证，目标地址、账号、密码与 CA 路径均通过环境变量 `VNC_TEST_HOST` / `VNC_TEST_PORT` / `VNC_TEST_USER` / `VNC_TEST_PASS` / `VNC_TEST_CA` 传入，不在仓库中保存任何凭据。
>
> `scripts/e2e-provision.cjs` 用于一键初始化向导的端到端测试，目标与凭据通过 `PROVISION_HOST` / `PROVISION_PORT` / `PROVISION_USER` / `PROVISION_PASS` 等环境变量传入（默认连接本地 SSH 测试端口），不会写入仓库。
>
> 端到端测试通过 Playwright 驱动真实 Electron 窗口与 noVNC 渲染，需要图形显示环境（测试会以可见窗口运行以便准确截图与计时；可通过 `DISPLAY=:0` 指定显示器）。测试产生的文件写入 `test-artifacts/`（已加入 `.gitignore`）。

内置模拟服务：

- `electron/demo-server.cjs` 提供应用内“演示桌面”与测试用模拟 RFB 服务器，支持 None 认证、VNC 密码认证（`auth: 'vnc'`）以及“首次认证失败”模式（`failFirstAuth: true`）；支持像素格式协商、Raw 编码整帧更新、光标伪编码（-239）、PointerEvent / KeyEvent / ClientCutText 记录，便于断言真实协议交互。
- `scripts/mock-x509-server.cjs` 在内存中生成自签 ECDSA 证书（`CA:FALSE`，SAN `consoleser/localhost`），要求 SNI=`localhost`，完整模拟 VeNCrypt 协商、TLS 升级、Plain 认证与拒绝错误密码，可用于离线验证 X509Plain 桥接。
- `scripts/e2e-monitor.cjs` 使用 `ssh2` Server 模拟 SSH 监控目标，验证资源采集、加密存储、面板层级与折叠状态。
- `scripts/e2e-ssh.cjs` 使用两个 `ssh2` Server 模拟目标主机与跳板机，验证主机指纹确认与持久化、xterm 输入输出、PTY resize、断线重连、SFTP 入口、多会话广播输入与跳板机转发。
- `scripts/mock-agent-rdp.cjs` 与 `scripts/e2e-rdp-agent.cjs` 在 Linux 上模拟 Windows 版 agent-rdp 的 JSON/WebSocket 流协议，验证画面渲染、鼠标键盘、剪贴板同步、特殊按键与连接失败提示。

## 开发文档与过程记录

- [开发文档（docs/DEVELOPMENT.md）](docs/DEVELOPMENT.md)：环境准备、仓库结构与模块地图、架构与数据流、IPC/存储约定、Agent 开发指南、测试体系、打包发布流程、安全基线与贡献约定。
- [开发过程记录（docs/DEVELOPMENT_LOG.md）](docs/DEVELOPMENT_LOG.md)：v1.0.x → v1.8.2 的版本里程碑、关键需求、问题根因、实现方案与验证结果，以及工程经验记录。

## 项目结构

```text
lumina-vnc/
├── electron/
│   ├── main.cjs               # 主进程：窗口、IPC、单实例、CLI 参数、异常保护
│   ├── preload.cjs            # contextBridge 安全 API
│   ├── store.cjs              # 连接/设置/历史存储与凭据加密、导入导出
│   ├── proxy.cjs              # TCP ↔ WebSocket 本地代理 + 流量统计
│   ├── vencrypt-bridge.cjs    # VeNCrypt X509Plain TLS 卸载与认证桥接
│   ├── ssh.cjs                # OpenSSH 密钥/agent 隧道管理
│   ├── ssh-forward.cjs        # 应用内 ssh2 密码认证隧道转发
│   ├── monitor.cjs            # 只读 SSH 远程资源监控（CPU / 内存 / 磁盘 / 负载）
│   ├── sftp.cjs               # SSH SFTP 文件浏览、上传与递归下载
│   ├── ssh-terminal.cjs       # SSH 交互式终端：PTY、跳板机、主机指纹校验、广播输入
│   ├── ssh-connect.cjs        # SFTP/监控共用的 SSH 连接与跳板机转发辅助
│   ├── rdp.cjs                # Linux RDP 引擎管理：guacd 启动、Guacamole 握手与本地 WebSocket 代理
│   ├── rdp-agent.cjs          # Windows RDP 引擎管理：agent-rdp（IronRDP）进程与 WebSocket 流
│   ├── provision.cjs          # 一键初始化：远程检测、安装 TigerVNC 与桌面、systemd、保存连接
│   ├── diagnostics.cjs        # VNC 握手指南/延迟/X509Plain TLS 探测
│   ├── agent/                 # 远程会话 Agent：runtime、工具层、SSH/GUI 适配、策略、脱敏、审计与主进程管理
│   ├── demo-server.cjs        # 内置演示服务 + 测试模拟 RFB 服务
│   └── assets/                # 演示桌面图与图标
├── src/
│   ├── App.tsx                # 应用状态、标签页、快捷键、命令面板
│   ├── components/            # 侧栏、SFTP 面板、SSH 终端 TerminalPane、工作台、会话、AgentPanel、弹窗、初始化向导、Toast 等
│   ├── lib/                   # 地址解析、格式化、VNC 按键、agent RDP 画布/输入控制器、Agent 坐标与桌面输入辅助
│   ├── styles/                # 设计变量与各模块样式（含 sftp.css）
│   └── types.ts
├── scripts/                   # 构建资源、测试、安装/卸载、模拟服务
├── vendor/guacd/              # Linux 内置 RDP 引擎（guacd + FreeRDP 2 + 依赖库与许可证）
├── vendor/agent-rdp/          # Windows 内置 RDP 引擎（agent-rdp.exe + IronRDP 许可）
├── docs/                      # 开发文档（DEVELOPMENT.md）、开发过程记录（DEVELOPMENT_LOG.md）与 README 截图
├── build/icon.png             # 应用图标
├── LICENSE                    # MIT 许可证
├── THIRD-PARTY-NOTICES.md     # 第三方组件许可声明
└── release/                   # 打包产物（linux-unpacked、.deb 与 AppImage）
```

## 贡献与反馈

- 欢迎提交 Issue 描述问题、复现步骤、环境信息（发行版、Electron/Node 版本、连接类型与 VNC 服务器类型）。
- 提交 Pull Request 前请确保 `npm run build` 与相关端到端测试通过。
- 请不要在 Issue、日志或截图中泄露真实主机地址、账号、密码、CA 私钥或 VNC 密码。

## 许可证与第三方声明

本项目基于 [MIT License](LICENSE) 开源。

使用的第三方组件及其许可证（详见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)）：

- Electron、React、React DOM、ws、pngjs、ssh2、Vite、electron-builder：MIT
- noVNC：MPL-2.0
- lucide-react：ISC
- Inter、JetBrains Mono 字体：OFL-1.1
- TypeScript、Playwright：Apache-2.0
- @resvg/resvg-js：MPL-2.0（仅开发构建使用）
