# Lumina VNC 开发文档

本文档面向参与 Lumina 开发与维护的工程师，覆盖环境准备、架构与模块地图、Agent 运行时约定、安全规则、测试体系、打包发布流程和常见调试方法。面向用户的安装与使用说明见根目录 [README.md](../README.md)，版本演进与问题排查记录见 [DEVELOPMENT_LOG.md](DEVELOPMENT_LOG.md)。

> 当前版本：v1.8.1（2026-12-24）。项目开发目录：`/home/jerrylee/Project/Lumina`（Git 仓库）。

## 1. 快速开始

### 1.1 环境要求

- Linux x64（主开发与打包环境）；Windows x64 可通过交叉构建生成 NSIS 安装包。
- Node.js 24.x、npm（Electron 45 与 `@types/node@24` 为主要目标）。
- 图形环境：端到端测试需要 `DISPLAY`（本机为 `DISPLAY=:0`），会启动真实 Electron 窗口。
- 可选系统依赖：`libcairo2`、`libjpeg`、`libpng`、`libssl` 等（guacd / FreeRDP / Electron 运行库）；打包版已内置 `vendor/guacd` 与 `vendor/agent-rdp`。

### 1.2 安装依赖与启动

```bash
cd /home/jerrylee/Project/Lumina
npm install

# 仅启动 Vite 前端开发服务（需另行启动 Electron 或配合调试）
npm run dev

# 构建并启动桌面应用
npm run app

# 仅做类型检查 + 前端生产构建
npm run build

# 直接以已构建的 dist/ 启动 Electron
npm start
```

网络受限时可通过镜像变量加速 Electron 与打包工具下载：

```bash
export ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
export ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/
```

### 1.3 常用环境变量

| 变量 | 作用 |
| --- | --- |
| `DISPLAY` | 指定 Electron 与端到端测试使用的显示器（例如 `:0`） |
| `ELECTRON_MIRROR` / `ELECTRON_BUILDER_BINARIES_MIRROR` | 指定 Electron 与 electron-builder 二进制下载镜像 |
| `LUMINA_MCP_ENABLED=1` | 临时强制启用本地 MCP 服务（也可在设置中开启 `agentMcpEnabled`） |
| `LUMINA_RDP_ENGINE=agent` | 强制使用 agent-rdp（IronRDP）RDP 引擎 |
| `VNC_TEST_HOST` / `VNC_TEST_PORT` / `VNC_TEST_USER` / `VNC_TEST_PASS` / `VNC_TEST_CA` | 真实 X509Plain 验证脚本 `scripts/e2e-real.cjs` 的目标与凭据，仅通过环境变量传入 |
| `PROVISION_HOST` / `PROVISION_PORT` / `PROVISION_USER` / `PROVISION_PASS` | 一键初始化端到端测试目标，仅通过环境变量传入 |

严禁把真实主机、账号、密码、CA 私钥或 API Key 写入源码、测试、README、docs、提交信息或日志。

## 2. 仓库结构

```text
Lumina/
├── electron/                 # 主进程（CommonJS）
│   ├── main.cjs              # 窗口、单实例、CLI 参数、全部 IPC 注册、服务装配
│   ├── preload.cjs           # contextBridge 白名单 API（window.lumina.*）
│   ├── store.cjs             # 连接/设置/历史/凭据加密（safeStorage）、导入导出、校验
│   ├── proxy.cjs             # VNC 本地 TCP ↔ WebSocket 代理与流量统计
│   ├── vencrypt-bridge.cjs   # TigerVNC X509Plain/VeNCrypt TLS 卸载与认证桥接
│   ├── ssh.cjs               # 系统 OpenSSH 隧道与密钥/agent 管理
│   ├── ssh-forward.cjs       # 应用内 ssh2 隧道转发（密码/私钥）
│   ├── monitor.cjs           # 只读 SSH 远程资源监控（CPU / 内存 / 磁盘 / 负载）
│   ├── sftp.cjs              # SFTP 浏览、上传与递归下载
│   ├── ssh-terminal.cjs      # SSH 交互式终端：PTY、跳板机、主机指纹、广播输入、Agent 可见执行
│   ├── ssh-connect.cjs       # SFTP/监控复用的 SSH 连接与跳板机构建
│   ├── rdp.cjs               # Linux RDP：guacd 启动、Guacamole 握手与 WS 代理
│   ├── rdp-agent.cjs         # Windows RDP：agent-rdp 进程、JSON/WebSocket 流、会话命令
│   ├── provision.cjs         # 一键初始化远程桌面：检测、安装、systemd、保存连接
│   ├── diagnostics.cjs       # VNC 握手指南、延迟与 X509Plain TLS 探测
│   ├── demo-server.cjs       # 内置演示桌面 + 测试用模拟 RFB 服务器
│   ├── assets/               # 演示桌面图与图标
│   └── agent/                # 远程会话 Agent（见下表）
├── src/                      # 渲染进程（React 19 + TypeScript）
│   ├── App.tsx               # 全局状态、标签页、快捷键、命令面板、通知
│   ├── types.ts              # 配置、会话、IPC、Agent 事件类型与默认值
│   ├── components/           # Sidebar、SessionWorkspace、AgentPanel、SettingsModal、TerminalPane、SftpPanel、弹窗、向导等
│   ├── lib/                  # 地址解析、格式化、VNC 按键、agentRdp 画布控制、Agent 坐标与输入辅助
│   └── styles/               # 原生 CSS 设计变量与模块样式（agent.css / session.css 等）
├── scripts/                  # 构建资源、模拟服务、测试、安装/卸载脚本
├── docs/                     # 截图、开发文档、开发过程记录
├── build/                    # 应用图标等构建资源
├── vendor/                   # 内置 guacd / agent-rdp 及许可证
├── release/                  # 打包产物（gitignore）
└── THIRD-PARTY-NOTICES.md    # 第三方组件许可
```

### 2.1 `electron/agent/` 模块地图

| 文件 | 职责 |
| --- | --- |
| `manager.cjs` | 每个会话一个 `AgentManager` 任务生命周期：构建 SSH/SFTP/GUI/Harness 适配器、模型客户端、确认桥、回退追踪器、MCP 会话注册；处理取消、审计、回退查询/应用 |
| `runtime.cjs` | Agent 主循环：观察→计划→执行→验证、流式 tool call 解析、`gui_commands` 批量行命令、并行只读、上下文压缩、Plan 模式、Todo、快进决策器（decider）、帧差验证、自动验证、失败阈值、进度提醒、安全确认与回退事件 |
| `tools.cjs` | OpenAI tool 定义与 `ToolRouter`：SSH/SFTP/GUI/Harness/打开远程目录/todo/exit_plan_mode 等工具路由，结果规范化与截断 |
| `policy.cjs` | 风险分类器（高危拦截 + 语义类别 credentials/send/delete/close/overwrite）、三档权限模式、自定义 allow/ask/deny 权限规则、路径越界与凭据路径保护、Plan 模式只读判定、确认绑定哈希 |
| `harness.cjs` | 远程 UI 自动化抽象：UIA 快照 `@eN`、OCR 文本定位 `@tN`、结构化点击/填写/切换/选择/展开、窗口枚举/聚焦、等待条件、局部放大与截图 |
| `gui-bridge.cjs` | 主进程 ↔ 渲染层 GUI 请求桥（`agent:ui-request` / `agent:ui-respond` / `agent:ui-cancel`），把键鼠/截图/剪贴板动作发到当前会话画布 |
| `commands.cjs` | 解析 `gui_commands` 多行逐行命令（click/double/move/scroll/type/press/inspect/screenshot/wait），做参数归一化与批量上限 |
| `decider.cjs` | 快决策模型：低成本风险打分（`risk`）与完成后语义验证（`step_done`），失败时降级到规则/截图哈希 |
| `frame-ring.cjs` | 帧差门控：保存最近 8 帧 96×60 灰度缩略图，计算帧差分数，支持动作后等待真实变化 |
| `rollback.cjs` | 任务级远程变更追踪与回退：基线快照、关键配置备份、SFTP 备份、任务后差异计算、后台 PID 收集、回退脚本生成/预览/执行与清理 |
| `tools.cjs` / `ssh-adapter.cjs` / `terminal-adapter.cjs` | SSH 结构化 exec/SFTP 适配与终端可见执行适配 |
| `desktop-open.cjs` | 远程 Linux 桌面打开目录：探测会话 DISPLAY/DBUS/XAUTHORITY 并调用文件管理器或 xdg-open |
| `mcp-server.cjs` | 可选本地 Streamable HTTP MCP 服务（默认 `127.0.0.1:8766`，`mcp.json` 存端口与 Bearer 令牌） |
| `audit.cjs` / `redact.cjs` | JSONL 审计日志与敏感信息脱敏（密码、Token、API Key、Bearer、私钥块等） |
| `coords.cjs` | 截图图像坐标 ↔ 远程分辨率坐标 ↔ CSS 坐标换算 |

## 3. 架构与数据流

### 3.1 进程边界

- **主进程**：所有文件、网络、SSH、TLS、凭据解密、Agent 模型调用与工具执行都在主进程完成。
- **渲染进程**：通过 `window.lumina.*`（`preload.cjs` 白名单）调用 IPC；不接触凭据与模型密钥；只负责渲染、输入采集、截图上传与画布动作执行。
- **本地回环**：noVNC 只连本机随机端口 WebSocket 代理；RDP 通过本地 guacd WebSocket 或 agent-rdp WebSocket；MCP 只监听 `127.0.0.1` 且要求 Bearer 令牌。

### 3.2 连接协议栈

- **VNC**：`noVNC → 本地 WS 代理 → (可选 SSH 隧道 / VeNCrypt X509Plain 桥接) → VNC 服务器`。X509Plain 由主进程完成 TLS 卸载与 CA 校验，再以内部 Plain 认证转交 noVNC。
- **RDP（Linux）**：内置 `vendor/guacd` 启动并连接远端，主进程提供本地 WebSocket，渲染层用 `guacamole-common-js` 渲染；支持自适应分辨率。
- **RDP（Windows / `agent-rdp`）**：`vendor/agent-rdp` 子进程（IronRDP）输出 JSON/WebSocket 流，渲染层 `src/lib/agentRdp.ts` 负责画布与输入；退出时解析命令结果，兼容 daemon 继承 stdio。
- **SSH 终端**：`ssh2` 建立连接/跳板机，支持密码/私钥/agent、主机指纹校验与持久化、PTY resize、广播输入、asciicast 录制，并暴露 `execInTerminal` 供 Agent 在可见控制台执行命令。
- **SFTP / 监控 / 初始化**：复用 `ssh-connect.cjs` 的连接与跳板机参数；监控只读采集 `/proc` 与 `df`。

### 3.3 Agent 数据流

```text
User → AgentPanel → window.lumina.agent.start (IPC)
  → AgentManager.start
      ├─ SshAgentAdapter / TerminalShellExecutor
      ├─ SessionHarness (GUI bridge + agent-rdp automate/locate)
      ├─ ToolRouter + policy
      ├─ TaskChangeTracker (rollback)
      ├─ ModelClient (OpenAI 兼容 / SSE 流式)
      └─ AgentRuntime.run
           ├─ 流式/批量解析 → 工具调用列表
           ├─ 安全策略：Plan 模式 → 高危拦截 → 权限规则 → 权限模式 → 确认绑定
           ├─ 工具执行（并行只读 / 可见终端 / GUI / Harness）
           ├─ 自动验证（帧差/截图哈希/exit code）+ 可选 decider
           ├─ 变更追踪（任务开始基线、结束差异、审计 task_changes）
           └─ 事件 emitter → agent:event → AgentPanel
```

关键事件（`agent:event`）：`state`、`plan`、`step`、`log`、`confirm_request`、`confirm_cancelled`、`plan_mode`、`todo`、`compaction`、`rollback`、`decider_*` 等。渲染层向主进程回传：`agent:confirm-respond`（可带计划拒绝反馈）、`agent:ui-respond`、`agent:cancel`。

### 3.4 主要 IPC 通道（`electron/main.cjs`）

| 分组 | 通道示例 |
| --- | --- |
| 应用/窗口 | `app:info`、`window:minimize`、`window:close`、`window:set-fullscreen`、`window:toggle-maximize`、`app:open-external` |
| 配置/数据 | `settings:get`、`settings:save`、`connections:*`、`history:*`、`data:export`、`data:import` |
| VNC/X509/诊断 | `vnc:open`、`vnc:close`、`diagnostics:probe`、`clipboard:read-text`、`clipboard:write-text` |
| SSH/SFTP/监控 | `sshterm:*`、`sftp:*`、`monitor:start`、`monitor:stop`、`provision:run`、`provision:cancel` |
| RDP | `rdp:open`、`rdp:close`、`rdp:agent-command` |
| Agent | `agent:start`、`agent:cancel`、`agent:status`、`agent:confirm-respond`、`agent:ui-respond`、`agent:audit`、`agent:rollback-info`、`agent:rollback-latest`、`agent:rollback-apply`、`agent:mcp-info`、`agent:register-session`、`agent:unregister-session` |
| 文件/录制 | `files:save-png`、`files:save-text`、`files:save-video`、`recording:start`、`recording:append`、`recording:finish`、`recording:cancel` |

新增 IPC 时需同步修改：`electron/main.cjs`（注册）→ `electron/preload.cjs`（白名单）→ `src/types.ts`（类型）→ 渲染层调用处与测试。

## 4. 存储、设置与凭据

- `electron/store.cjs` 管理：`settings.json`、`connections.json`、`history.json`、`known_hosts` 等，写入数据目录（Linux 默认 `~/.config/lumina-vnc`，Windows 为应用数据目录）。
- 凭据（VNC 密码、SSH 密码/口令、RDP 密码、Agent API Key）通过 Electron `safeStorage` 加密（字段如 `agentApiKeyEnc`），`getSettings()` 只返回 `hasAgentApiKey`，导出配置不含密码。
- `DEFAULT_SETTINGS` 中的设置键在 `saveSettings` 中按类型校验：枚举、数值区间（如 `agentMaxSteps: [1, 2000]`）、布尔、字符串长度；新增设置需同时更新 `DEFAULT_SETTINGS`、`getAgentConfig`（若 Agent 使用）、`src/types.ts` 的 `Settings` 与默认值、`SettingsModal` UI，并补充持久化测试。
- 安全设置迁移：历史遗留值（如旧默认步数/超时）在 `Store` 读取时做兼容迁移，避免直接改坏旧用户配置。
- 审计日志：`<数据目录>/agent-audit.jsonl`，由 `AuditLogger` 逐行追加并脱敏；记录任务、工具调用、确认、结果、压缩、计划拦截、任务变更等。
- 回退状态：远端 `~/.lumina/agent-tasks/<taskId>` 保存基线清单、配置/SFTP 备份；任务结束输出差异与 `PID=` 后台进程；回退脚本只处理安全路径（禁止删除 `/`、`~`、系统目录等，`~/.cache`、`~/.npm`、回收站等易变目录不纳入自动回退）。

## 5. 开发指南

### 5.1 新增 Agent 工具

以 `open_remote_directory` / `todo_write` 为参考：

1. 在 `electron/agent/tools.cjs` 的 `TOOL_DEFINITIONS` 增加工具描述与 JSON Schema，并在 `ToolRouter.execute` 增加路由分支（返回 `{ success, ... , error }`，由 `normalizeResult` 兜底）。
2. 在 `electron/agent/policy.cjs` 增加 `TOOL_RISK`、`SAFE_AUTO_TOOLS`、`summarizeAction`，必要时在 `isPlanModeAllowed` 的白名单中加入只读工具，在 `analyzeShellCommand` / 语义分类器中补充风险判定。
3. 主进程执行涉及的适配器（SSH/SFTP/GUI/Harness）应保持结构化返回与超时/取消支持；结果中的敏感字段由 `redactDeep` 处理。
4. 若工具会改变远程状态，考虑在 `ACT_TOOL_RE` / `GUI_ACT_TOOL_RE` 中启用动作后验证，并与 `rollback.cjs` 的基线触发规则（非只读 `ssh_exec`、`sftp_write`、`sftp_upload`）保持一致。
5. 在 `scripts/test-agent-core.cjs` 中补充策略矩阵、路由执行与失败路径测试；涉及 UI 的工具补充 `scripts/e2e-agent.cjs`。
6. 更新 README 工具能力说明与开发过程记录。

### 5.2 修改权限规则 / 安全分类器

- 高危硬拦截在 `HIGH_RISK_PATTERNS`，匹配任意位置或命令位置要谨慎：历史问题中 `passwd` 任意位置匹配会误伤 `getent passwd`，现已改为命令位置匹配。
- 语义类别位于 `policy.cjs` 的 `semanticCategories`：`credentials`（凭据/密钥/密码输入，强制确认）、`send`（发送/提交）、`delete`（删除）、`close`（关闭/退出/结束服务）、`overwrite`（覆盖写入）。新增类别时同步更新 `evaluatePolicy` 的确认逻辑与测试。
- 权限规则顺序：**高危拦截 > 用户规则 deny > ask > allow > 权限模式**；Plan 模式只读约束独立于规则且不可被 allow 绕过。规则匹配支持工具名通配符与参数通配符（`*`/`?`），参数主体映射见 `permissionRuleSubjects`。
- 修改分类器后必须补充正例与误拦截回归测试（尤其只读查询命令、`getent`、`grep` 引号内文本）。

### 5.3 Agent 运行时约定

- **消息顺序**：assistant 的 `tool_calls` 之后必须先连续追加所有 `tool` 结果，再追加截图等 `user` 视觉消息，否则 OpenAI 兼容接口可能返回 400。
- **坐标**：模型使用最近截图的图像像素坐标；`runtime` 用 `screenshotToRemote` 转远程分辨率，渲染层再按画布矩形映射。任何坐标动作前必须有最近完整截图；`gui_inspect` 局部放大不改变映射。
- **自动验证**：`ACT_TOOL_RE` 动作后默认重新观察；GUI 动作优先通过 `FrameRing` 帧差（均值或明显变化像素占比）与 `wait_change_ms` 判断 `changed`；连续 6 次无变化触发无进展停止。`ssh_exec` 以退出码与结果验证。
- **上下文压缩**：超过阈值（默认约 32k 字符，至少 3 步）调用模型生成交接摘要，保留用户任务与最近消息，维持 tool 配对；失败回退确定性裁剪（`compactMessages`，最多保留最近 2 张截图、工具输出截断、总上限约 48k 字符）。
- **Plan 模式**：只允许白名单只读工具/只读命令；`exit_plan_mode` 弹出计划审阅确认，批准后退出计划模式，拒绝可带反馈；计划审批与普通动作确认都使用 `createConfirmBinding` 哈希绑定，确认后内容变化必须拒绝执行。
- **变更方案流程**：`agent.start` 可携带 `changePlan: { name, content }`（限制 200 KB 文本）；上传支持文本方案与 Word `.docx`（渲染进程读取文件字节，经 `agent:extract-plan` 在 `electron/agent/plan-doc.cjs` 中解析 ZIP 与 `word/document.xml` 提取正文）；存在方案时强制开启计划模式并把方案全文注入用户消息与系统提示，要求先只读核查并通过 `exit_plan_mode` 提交逐条实施命令，批准后才执行。批准后 `evaluatePolicy` 以 `allowHighRiskConfirm` 将 `ssh_exec` 高风险分类转为 `highRisk` + `requiresConfirm`（仅限该流程，默认仍硬拦截）；高风险确认被拒绝或未通过时抛出 `AgentStopError('high_risk_aborted')` 立即中断任务。
- **流式与批量**：`createModelClient` 支持 SSE 流式，`gui_commands` 的 `commands` 参数可流式增量解析并逐行执行；执行中的每行仍走策略与确认。批量任一失败/拦截跳过后续行，批次结束统一验证。
- **快决策器**：配置后对非只读/低风险动作做风险打分（默认阈值 0.6 转确认），对 GUI 动作后截图做语义完成度判断；不可用时降级为规则与截图哈希，不阻塞主流程。
- **回退追踪**：`TaskChangeTracker` 在任务首次修改前初始化基线；结束时生成差异记录并通过 `rollback` 事件发给面板；回退前只做预览，用户确认后执行并清理快照；审计记录 `task_changes`。修改远程状态的新工具需接入该追踪并把后台进程号以 `PID=<数字>` 输出。
- **提示词**：`buildSystemPrompt` 中的指导（后台命令分号写法、大文件分块写入、打开目录优先 `open_remote_directory`、主机一致性核对、进度检查等）都对应真实故障经验；修改时保持精炼并同步测试/文档。

### 5.4 渲染层与样式

- 组件集中在 `src/components/`；会话工作区 `SessionWorkspace.tsx` 负责 noVNC/RDP/SSH 终端、SFTP、Agent 面板桥接（`gui_screenshot`、`gui_click` 等 UI 动作实现）与标签切换。
- 样式使用 `src/styles/` 下的原生 CSS 变量与模块文件，需同时适配深色/浅色主题与 5 种强调色；新增组件样式放在对应模块（如 `agent.css`），避免硬编码颜色。
- 交互文案统一使用中文优雅简洁风格；不要破坏既有测试依赖的文案/流程（如侧栏折叠按钮数量、设置 tab 名称、Agent 面板按钮 aria-label）。
- Agent 面板保持“对话式时间线 + 底部输入区”布局；修改布局需验证日志/步骤/结果区域不收缩重叠（参见 v1.6.1 修复）。

### 5.5 演示与模拟服务

- `electron/demo-server.cjs`：应用内“演示桌面”与测试 RFB 服务器，支持 None / VNC 密码 / 首次失败、Raw 编码、光标伪编码、输入事件记录。
- `scripts/mock-vnc-server.cjs` / `mock-x509-server.cjs` / `mock-agent-rdp.cjs`：独立模拟服务，用于复现协议握手、TLS/CA、agent-rdp JSON/WS 流。
- 测试通过 Playwright 驱动真实 Electron 窗口；新增测试优先复用现有 mock 服务与断言 helper，避免依赖真实网络。

## 6. 测试体系

### 6.1 自动化测试清单（共 251 项）

| 命令 | 覆盖范围 | 项数 |
| --- | --- | --- |
| `npm run test:demo` | 演示桌面流程、设置、标签、录制、导出导入等 | 26 |
| `npm run test:full` | 模拟 VNC：认证、输入、多标签、全屏、导入导出、SFTP 入口 | 32 |
| `npm run test:reconnect` | 断线自动重连、SSH 错误提示 | 7 |
| `npm run test:x509` | 模拟 X509Plain：SNI/CA、认证失败重试、探测 | 15 |
| `npm run test:monitor` | SSH 远程资源监控采集、自适应轮询、面板层级 | 9 |
| `npm run test:rdp` | RDP 连接表单、凭据保存、错误提示与连接流程 | 6 |
| `npm run test:rdp-agent` | Windows agent-rdp：画面、输入、剪贴板、特殊按键、错误提示 | 8 |
| `npm run test:ssh` | SSH 终端：指纹、xterm、重连、SFTP、广播、跳板机 | 14 |
| `npm run test:agent-core` | Agent 核心单元：运行时循环/取消/超时、策略与权限规则、Plan 模式与审批、Todo、上下文压缩、坐标换算、Harness、帧差门控、快决策、流式批量命令、回退脚本、MCP 工具、脱敏与审计 | 99 |
| `npm run test:agent-ssh` | SSH 适配器与可见控制台执行 | 14 |
| `npm run test:agent` | 会话 Agent 端到端：设置、面板、确认、GUI 观察/点击/验证、Harness、日志导出、取消、审计 | 17 |
| `npm run test:agent-console` | Agent SSH 控制台端到端 | 4 |
| `npm test` | 以上 12 项串行 | **251** |
| `npm run test:packaged` | 已安装打包版冒烟（需先执行 `install-local.sh`） | 3 |
| `npm run test:provision` | 一键初始化端到端（需要可用 SSH 测试目标） | — |
| `node scripts/e2e-real.cjs` | 真实 X509Plain 服务器手工验证（环境变量传参） | — |

运行要求：

- `DISPLAY=:0 npm test`（或 `xvfb-run -a npm test`）。端到端测试驱动真实 Electron 窗口，建议测试前停止本机正在运行的 Lumina 实例，避免窗口焦点/端口干扰。
- 测试产出写入 `test-artifacts/`（已 gitignore）；提交前清理 `test-artifacts/`、`release/builder-debug.yml`、`/tmp/lumina-e2e-*` 等临时产物。
- 核心单元测试（`scripts/test-agent-core.cjs`）使用 `check(name, cond, extra)` 输出 `PASS/FAIL`，退出码非 0 表示失败；新增测试应断言真实行为、错误原因与边界，不只断言“未抛异常”。
- 凭据规则：测试和模拟服务禁止写入真实主机/账号/密码；真实连接验证全部通过环境变量传入。

### 6.2 测试数据与模拟约定

- 使用 `ssh2` 的 Server 模式搭建临时 SSH 目标（见 `e2e-monitor.cjs`、`e2e-ssh.cjs`、`test-agent-ssh.cjs`）。
- GUI 动作测试使用 `demo-server.cjs` 或 mock agent-rdp；坐标断言需覆盖 `image → remote → CSS` 换算。
- Agent 测试通过 mock 模型脚本驱动工具调用循环，并断言消息配对、确认哈希、审计字段、事件顺序与最终状态；压缩/Plan/Todo/回退/流式协议均有独立测试。
- 修改测试数量或范围时，同步更新 README、本文档与 `DEVELOPMENT_LOG.md`。

## 7. 构建与发布流程

### 7.1 本机构建与安装

```bash
npm run build                 # tsc --noEmit + vite build

# 生成 Debian 安装包
npm run dist:deb              # 产物：release/Lumina-VNC-<version>-amd64.deb
./scripts/install-local.sh    # 安装到 ~/.local/opt/lumina-vnc-<version> 与 ~/.local/bin/lumina-vnc
DISPLAY=:0 node scripts/e2e-packaged.cjs   # 已安装包冒烟（3 项）

# 生成 Windows x64 NSIS 安装包（Linux 交叉构建）
npm run dist:win              # 产物：release/Lumina-VNC-Setup-<version>-x64.exe
```

- 构建 Windows 时脚本会运行 `scripts/patch-builder-win.cjs`，确保内置 `vendor/agent-rdp/bin/agent-rdp.exe` 与资源正确打包。
- `scripts/uninstall-local.sh` 卸载本机安装；桌面入口、CLI 包装脚本由安装脚本维护。
- 交叉构建/打包需要网络下载 Electron 与 electron-builder 资源，网络受限时使用第 1.3 节镜像变量。

### 7.2 版本发布检查清单

**版本号规则（A.B.C）**：采用三段式版本号，发布时必须按改动性质选择对应位递增：

- **A（主版本）**：新增大功能；
- **B（次版本）**：在现有功能上增加新特性；
- **C（修订版本）**：现有功能/特性的 Bug 修复（含行为与稳定性修复）。

同一版本包含多类改动时取最高级别递增，其余位清零。日常修复提交也需按此规则同步 `package.json` 与 `package-lock.json` 的版本号。

1. 更新版本号：`package.json`、`package-lock.json`（顶层与 `packages[""].version`）、`README.md` 徽章与安装包文件名、`src/components/HomeView.tsx` 兜底版本；`electron/agent/mcp-server.cjs` 的 `SERVER_VERSION` 如涉及 MCP 协议变化也需检查。
2. 更新 `README.md`、`docs/DEVELOPMENT.md`（如架构/测试变化）与 `docs/DEVELOPMENT_LOG.md`（记录本次问题、方案、验证）。
3. 验证：`npx tsc --noEmit`、`npm run build`、`DISPLAY=:0 npm test` 全绿；构建 deb 后 `install-local.sh` + `e2e-packaged`；构建 exe 并确认 `release/win-unpacked/resources/agent-rdp/bin/agent-rdp.exe` 存在。
4. 敏感信息扫描（排除目录 `node_modules/.git/release/dist/vendor`）确认无真实凭据、主机、Token；清理临时产物。
5. Git 提交（Conventional Commits，发布提交包含 `release vX.Y.Z`）→ 打 tag `vX.Y.Z` → 推送 `main` 与 tag。
6. 创建 GitHub Release（`gh release create vX.Y.Z --title "Lumina VNC vX.Y.Z" --notes-file ... --verify-tag`），上传 `.deb` 与 `-Setup-...-x64.exe`，验证资产大小与 Release 页面。
7. 本机安装新版本并启动；确认无残留旧版本进程（`pkill -f ~/.local/opt/lumina-vnc/lumina-vnc`、`pkill -x guacd`、`pkill -x agent-rdp`）。
8. 推送网络不稳定时可使用 GitHub API 兜底创建/更新提交与 tag，但确保远端 `main` 与本地提交树一致。

## 8. 调试与常见问题

- **Agent 日志**：Agent 面板「导出日志」包含任务、步骤、日志、token、计划模式与任务清单；审计记录在数据目录 `agent-audit.jsonl`（JSONL，可用 `jq`/文本查看，已脱敏）。
- **审计导出**：设置 → 会话 Agent → 导出审计日志。
- **MCP 调试**：开启本地 MCP 后，数据目录 `mcp.json` 记录实际端口与 Bearer 令牌（权限 0600）；可用 `curl` 带 `Authorization: Bearer <token>` 调 `tools/list` / `tools/call`，或从设置面板查看 URL。端口冲突会自动顺延。
- **GUI/Harness 问题**：确认会话有画面、截图尺寸与远程分辨率；Windows RDP 需要 agent-rdp 启用 automation；VNC/Linux RDP 无 UIA 时使用网格截图与 OCR（如可用）。帧差验证依赖渲染层上传缩略图，若无缩略图会回退前后截图哈希。
- **SSH 终端显示异常**：xterm 内边距需计入 FitAddon 计算（v1.6.2 修复底部裁切与滚动条重叠）；终端尺寸变化会触发 `sshterm:resize`。
- **回退失败**：检查远端 `~/.lumina/agent-tasks/<taskId>` 是否存在、SSH 用户是否有权限、路径是否在安全删除白名单内；无备份的修改/删除只列出供人工确认，不自动执行。
- **测试环境问题**：确认 `DISPLAY` 可用、无残留 Electron/Lumina 进程、`test-artifacts/` 可写；必要时先运行单个测试脚本定位。

## 9. 安全基线

- 不把真实凭据写入仓库、文档、测试与回复；日志/审计/导出均脱敏。
- 不提升权限、不默认安装远程代理、不把本地文件任意暴露给远程；上传/下载限制在下载/文档/桌面/临时目录。
- 远程动作先经过风险分类器：递归删除、磁盘格式化/分区、关机重启、修改系统安全配置、提权、读取凭据/私钥、路径越界等硬性拦截。
- 权限规则 deny > ask > allow 优先于权限模式，但无法放行高危操作；Plan 模式只读约束不可绕过；确认绑定动作内容哈希，确认后变更即拒绝执行。
- 任务回退仅作用于本次任务记录的变更与安全路径；不自动删除系统目录、家目录、缓存/回收站等易变目录，执行前必须用户预览确认。
- 新增第三方依赖需检查许可证并更新 `THIRD-PARTY-NOTICES.md`。

## 10. 贡献约定

- 版本号遵循 `A.B.C` 规则：A = 新增大功能，B = 现有功能增加新特性，C = 现有功能/特性修复 Bug；每次改动按性质递增对应位。
- 提交信息使用英文 Conventional Commits 风格（`feat:`, `fix:`, `perf:`, `docs:`, `build:` 等），发布提交带 `release vX.Y.Z`。
- 每次修复尽量包含：根因分析、实现、自动化测试、文档/日志记录、版本与发布产物。
- 不提交构建产物、本地日志、测试截图、个人配置与真实凭据。
- 修改已有行为前先阅读对应测试与 `docs/DEVELOPMENT_LOG.md` 中相关历史记录，避免回归。
