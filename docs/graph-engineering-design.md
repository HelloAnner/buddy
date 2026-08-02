# Graph Engineering CLI：第一阶段设计共识

## 1. 产品定义

Graph Engineering CLI 全局安装，但会从启动目录向上发现最近的项目 `.buddy` 定义作用域；未命中的定义回退到全局 Buddy Home。运行时、认证和结果始终位于全局 Home。

核心概念：

- 一个用户可以保存多套固定 Workflow。
- 一个 Workflow 就是一张 Graph。
- Graph 中的 Node 引用一个预定义 Agent。
- Agent 是可被多张 Graph 复用的领域专家。
- Graph Runtime 负责确定性调度，Agent 只负责完成节点任务。
- Graph、Agent、Skill、Tool 可位于项目 `.buddy`（项目优先）或全局 Home；运行数据库、认证、临时工作区和交付结果仅位于全局 Home。

逻辑关系：

```text
User
├── Graph A
│   ├── Node 1 → Agent X
│   └── Node 2 → Agent Y
├── Graph B
│   ├── Node 1 → Agent X
│   └── Node 2 → Agent Z
└── Global Agent Catalog
    ├── Agent X
    ├── Agent Y
    └── Agent Z
```

## 2. 已确定的设计决策

### 2.1 调度控制权

采用确定性调度器。

- 调度器决定节点何时启动、成功、失败、重试、跳过和结束。
- Agent 不能自行修改 Graph，也不能自行决定流程跳转。
- 第一阶段不引入拥有最终控制权的 Supervisor Agent。

### 2.2 图类型

第一版只支持 DAG（有向无环图）。

- 不允许 `A → B → A` 形式的任意循环。
- 节点有限重试属于执行策略，不属于 Graph 循环。
- `foreach`、`repeatUntil` 等受控循环暂不实现。

### 2.3 Agent 间通信

Agent 之间不直接聊天，也不共享可写工作目录。

节点通过以下内容交付结果：

- 文件产物
- 结构化 Manifest

Manifest 至少记录：

```json
{
  "name": "specification",
  "path": "outputs/specification.md",
  "producer": {
    "nodeId": "design",
    "attempt": 1
  },
  "mediaType": "text/markdown",
  "size": 12480,
  "sha256": "...",
  "createdAt": "..."
}
```

### 2.4 节点成功判定

Agent 必须调用 Runtime 提供的 `graph_submit` 工具请求提交。

```json
{
  "status": "success",
  "summary": "设计工作已完成",
  "outputs": {
    "specification": "outbox/specification.md"
  }
}
```

Agent 的进程退出、自然语言回复或自行声明成功都不是最终依据。调度器必须验证：

- 输出文件真实存在
- 文件位于当前 Attempt 的 `outbox/` 内
- 路径没有越界或经过危险 symlink
- 文件大小、Hash 和 Manifest 可以生成
- 提交属于当前 Run、Node 和 Attempt

只有验证通过后，节点才能进入 `SUCCEEDED`。

### 2.5 Node 输出策略

采用动态输出：Node 不必在 Graph 中提前声明固定输出契约。

- Agent 可以通过 `graph_submit` 提交任意命名产物。
- Runtime 为每个产物生成 Manifest。
- 下游节点通过运行时 Manifest 获取上游产物。
- 如果下游要求的逻辑产物不存在，应由调度器将该节点阻塞或判定失败。

该选择提高了灵活性，但意味着第一版无法在 Graph 启动前完整验证所有数据依赖。

### 2.6 Attempt 工作区隔离

每个节点的每次 Attempt 使用独立目录：

```text
runs/<run-id>/nodes/<node-id>/attempts/<attempt>/
├── input/       # 冻结、只读的输入
├── workspace/   # Agent 临时工作目录
├── outbox/      # 尚未提交的输出
├── outputs/     # 已验证并提交的输出
├── logs/
└── session/
```

规则：

- 上游输入只读。
- Agent 只能在自己的 workspace 和 outbox 中写入。
- 重试创建新的 Attempt，不复用上一次工作目录。
- 失败现场可以保留用于诊断。
- 第一版直接复制输入文件，不实现复杂的内容寻址和文件去重。

### 2.7 Pi 集成方式

Graph CLI 将 Pi SDK 作为自身依赖，不要求用户全局安装 Pi。

采用内置 Worker 子进程：

```text
Graph CLI Scheduler
        ↓ 内部 IPC
Bundled Worker Process
        ↓
Pi SDK AgentSession
```

这样可以同时获得：

- CLI 独立分发
- 不依赖本机 `pi` 命令
- Agent 与 Scheduler 的进程隔离
- 每个 Worker 独立设置 cwd、模型、Tools 和 Skills
- 超时或崩溃时可以终止 Worker，而不直接破坏 Scheduler

Worker 与 Scheduler 之间需要一个私有、版本化的 IPC 协议，但不需要兼容公开的 Pi RPC 协议。

Buddy 只有一种 Agent Runtime：内嵌 Pi SDK。用户不需要安装本地 `pi` 命令，Buddy 也不自动读取 `~/.pi`。Worker 保留 Pi SDK 同版本生成的默认 Coding Prompt，再依次追加 Agent `SYSTEM.md` 和 Buddy 执行协议。Agent 的 Tools、Skills 由项目优先/全局回退的 Buddy 定义显式管理；模型和认证仅由全局 Buddy Home 管理。

默认提示词不复制为 Buddy 自己维护的静态文本，而是使用 SDK ResourceLoader 提供的 `base`：

```ts
systemPromptOverride: (base) => `${base}\n\n${agentSystemPrompt}\n\n${buddyProtocol}`
```

完整规则参见 [`agent-runtime.md`](agent-runtime.md)。

### 2.8 状态与文件存储

采用 SQLite + 文件系统：

SQLite 保存关系和运行状态：

- Run
- Node Instance
- Attempt
- Artifact
- Approval
- Event
- Lease/heartbeat

文件系统保存实际内容：

- Graph、Agent、Skill 和 Tool 定义
- 输入文件
- 工作区
- 输出产物
- Manifest
- 日志
- Pi session
- 最终交付结果

不采用完整 Event Sourcing。可以保留 append-only 事件表，但当前状态直接保存在关系表中。

### 2.9 配置格式

Graph 和 Agent 配置使用 JSON，并提供 JSON Schema 校验。

原因：

- 格式标准
- 跨语言
- 不执行任意代码
- 适合生成和校验
- 不需要定义自有 DSL

第一版不使用 YAML 或 TypeScript 配置。

### 2.10 Agent 定义

Agent 是独立、全局、可复用的定义。Graph Node 只引用 Agent ID。

```json
{
  "id": "reviewer",
  "name": "代码审查专家",
  "version": "1.0.0",
  "systemPrompt": "./SYSTEM.md",
  "model": "default",
  "tools": ["read", "grep"],
  "skills": ["code-review"]
}
```

Graph 中的 Node：

```json
{
  "id": "software-development",
  "version": "1.0.0",
  "nodes": {
    "review": {
      "agent": "reviewer",
      "prompt": "./prompts/review.md",
      "dependsOn": ["implementation"],
      "tools": ["read"]
    }
  }
}
```

职责边界：

- Pi SDK 默认 Prompt 定义基础 Coding Harness 行为。
- Agent `SYSTEM.md` 在默认 Prompt 后追加，定义“它是谁、擅长什么、最大权限是什么”。
- Node Prompt 定义“它在当前 Workflow 中要完成什么任务”。
- Buddy Protocol 定义 Attempt 边界和 `graph_submit` 提交要求。
- 定义从最近项目 `.buddy` 与全局 Buddy Home 显式解析；不隐式继承 `~/.pi`，运行时与认证始终全局。

### 2.11 Tool 权限

Agent 定义其最大工具权限，Node 只能进一步收紧，不能扩大。

```text
Agent 最大权限：read, grep, edit, write, bash
Node 实际权限：read, grep
Runtime 工具：graph_submit
```

`graph_submit` 等系统工具由 Runtime 注入，不要求 Agent 自己声明。

### 2.12 定义与数据库的事实来源

- Definitions 以配置文件为唯一事实来源。
- Runtime 状态以 SQLite 为唯一事实来源。
- SQLite 可以缓存定义索引和校验结果，但缓存必须能从文件重建。
- 不允许文件和数据库同时作为可编辑的定义来源。

### 2.13 版本标识

Graph 和 Agent 同时使用人工版本号和自动 Revision Hash。

```text
id: software-development
version: 1.2.0
revision: sha256:abc123...
```

- `id`：稳定身份。
- `version`：供人理解和沟通的语义版本。
- `revision`：根据实际内容自动计算，用于精确识别变更。
- `snapshot`：某次 Run 使用的完整冻结定义。

Revision 应覆盖当前执行真正依赖的内容，包括 Graph、Agent、Prompt、Skill 和 Tool 权限。

### 2.14 Run 外部输入

外部输入在 Run 启动时导入并冻结，不允许 Agent 直接使用原始路径。

Graph 可以声明入口输入：

```json
{
  "inputs": {
    "requirements": {
      "type": "file",
      "required": true
    },
    "language": {
      "type": "string",
      "required": false
    }
  }
}
```

示例：

```bash
buddy run software-development \
  --file requirements=./requirements.md \
  --value language=typescript
```

CLI 将输入复制到 Run 目录并记录 Manifest 和 Hash。第一版暂不支持外部目录只读挂载。

## 3. 全局隐藏目录

先使用 `<GRAPH_HOME>` 作为逻辑名称。最终产品名确定后，可使用类似：

```text
~/.graph-engineering/
```

建议目录：

```text
<GRAPH_HOME>/
├── config.json
│
├── definitions/
│   ├── graphs/
│   │   ├── software-development/
│   │   │   ├── graph.json
│   │   │   └── prompts/
│   │   │       ├── requirement.md
│   │   │       └── review.md
│   │   └── content-publishing/
│   │       └── graph.json
│   │
│   ├── agents/
│   │   ├── architect/
│   │   │   ├── agent.json
│   │   │   └── SYSTEM.md
│   │   ├── developer/
│   │   │   ├── agent.json
│   │   │   └── SYSTEM.md
│   │   └── reviewer/
│   │       ├── agent.json
│   │       └── SYSTEM.md
│   │
│   ├── skills/
│   │   ├── code-review/
│   │   │   └── SKILL.md
│   │   └── requirement-analysis/
│   │       └── SKILL.md
│   │
│   └── tools/
│       └── business-query/
│           ├── tool.json
│           └── index.js
│
├── runtime/
│   ├── state.db
│   └── runs/
│       └── <run-id>/
│           ├── snapshot/
│           ├── inputs/
│           ├── nodes/
│           │   └── <node-id>/
│           │       └── attempts/
│           │           └── <attempt>/
│           │               ├── input/
│           │               ├── workspace/
│           │               ├── outbox/
│           │               ├── outputs/
│           │               ├── logs/
│           │               └── session/
│           └── deliverables/
│
└── logs/
```

## 4. 路径解析规则

路径不能依赖用户执行 CLI 时的当前目录。

### Agent ID

```text
reviewer
→ <GRAPH_HOME>/definitions/agents/reviewer/agent.json
```

### Skill ID

```text
code-review
→ <GRAPH_HOME>/definitions/skills/code-review/SKILL.md
```

### Graph ID

```text
software-development
→ <GRAPH_HOME>/definitions/graphs/software-development/graph.json
```

### 配置内相对路径

相对于声明该路径的配置文件：

```json
{
  "systemPrompt": "./SYSTEM.md"
}
```

如果该字段位于：

```text
definitions/agents/reviewer/agent.json
```

则解析为：

```text
definitions/agents/reviewer/SYSTEM.md
```

所有路径解析后都应进行规范化和边界检查。

## 5. Run 启动流程

```text
1. 根据 Graph ID 加载 graph.json
2. 验证 JSON Schema
3. 检查 DAG 是否存在环
4. 解析所有 Agent、Skill、Tool 和 Prompt
5. 验证 Node 工具权限没有超过 Agent 最大权限
6. 计算 Graph 和依赖定义的 Revision Hash
7. 导入并冻结外部输入
8. 创建 Run 数据库记录
9. 将完整定义写入 Run Snapshot
10. 创建入口 Node Instance
11. 调度 READY 节点
12. 启动内置 Worker，并由 Worker 使用 Pi SDK 执行 Agent
```

## 6. 节点执行流程

```text
1. Scheduler 创建 Attempt
2. 物化只读 input/
3. Worker 启动 Pi AgentSession
4. Runtime 注入 Node Prompt、Tools、Skills 和 graph_submit
5. Agent 在 workspace/ 中工作
6. Agent 将候选结果写入 outbox/
7. Agent 调用 graph_submit
8. Scheduler 验证并提交 outputs/
9. 生成 Artifact Manifest
10. SQLite 原子更新 Attempt 和 Node Instance 状态
11. Scheduler 重新计算下游 READY 节点
```

## 7. 建议的核心状态

```text
PENDING
BLOCKED
READY
CLAIMED
RUNNING
RETRY_WAIT
SUCCEEDED
FAILED
SKIPPED
CANCELED
```

显式审批 Node 和 Run 级最终审批门使用：

```text
WAITING_APPROVAL
SUCCEEDED
REJECTED
CHANGES_REQUESTED
```

`type: "approval"` Node 可以位于 Agent 阶段之间。其依赖完成后，Run 持久化 Gate ID、标题、Actor、时间、Comment 和决定并进入 `WAITING_APPROVAL`；批准后从冻结 Snapshot 继续 DAG，拒绝或要求修改则进入终态。一个 Run 可以顺序经过多个 Gate。Agent Review 只是结构化建议，不能替代人工 Gate。配置 `approval.required` 时，DAG 全部完成后仍可追加一次 Run 级最终审批。

## 8. 第一版范围

第一版应优先实现：

- 全局隐藏目录初始化
- Graph、Agent 和 Skill 的文件发现
- JSON Schema 校验
- DAG 校验和编译
- SQLite 状态表
- Run Snapshot
- 输入导入
- Attempt 隔离目录
- 内置 Worker 子进程
- Pi SDK AgentSession
- Agent/Node Tool allowlist
- `graph_submit`
- Artifact Manifest
- 基础依赖调度
- 有限重试和超时
- 状态、日志和结果查询
- 中断后的恢复
- Workflow 选择和 Run Input 表单
- 单 Run TUI Center
- DAG、节点详情和实时状态展示
- Attention、执行证据、自动结论和产物视图
- 可位于 Agent 阶段之间的持久化人工审批 Node、可选最终审批及 CLI/TUI 决策
- Workflow 与 Agent 的命令式管理

暂不实现：

- 任意循环
- 分布式 Worker
- 外部目录挂载
- 完整 Event Sourcing
- Supervisor Agent
- Web UI
- TUI 内的对话式 Workflow Builder
- 多用户和 RBAC
- 内容寻址去重
- Graph 私有 Agent 覆盖

## 9. 尚未确定的问题

后续仍需单独设计：

1. CLI 和隐藏目录的最终名称。
2. Scheduler 与 Worker 的 IPC 消息协议。
3. Graph Edge、条件分支、失败降级和重试的 JSON 结构。
4. 动态输出在下游节点中的引用语法和缺失处理。
5. Graph 级最终 Deliverable 的选择方式。
6. 模型 Provider、API Key 和凭据存储。
7. Tool 的安装、信任、沙箱和版本机制。
8. Skill 的版本及依赖管理。
9. Worker 并发数、资源配额和超时策略。
10. 企业身份、RBAC、审批角色和多人会签策略。
11. Run、日志和工作区的清理与保留策略。
12. Definitions 的导入、导出、备份和跨电脑迁移。
13. 用户关闭 TUI 后，当前 Run 是取消、转为后台，还是等待重新 attach。
14. DAG 的终端布局算法及复杂 Graph 的折叠规则。
15. Pi SDK 原始事件到语义化 Activity 的映射规则。
16. TUI 的最终按键、主题和无障碍规范。

## 10. 当前一句话架构

> Graph Engineering CLI 是一个全局安装、文件定义、SQLite 驱动、基于 Pi SDK Worker 执行的确定性 DAG 工作流系统；Graph 组织任务，Agent 提供可复用专业能力，节点通过不可变文件与 Manifest 交付结果。

## 11. CLI 交互定位

CLI 同时提供两个客户端入口，但共用同一个 Application Core：

```text
Application Core
├── TUI Client
├── Command Client
└── Future Client
```

### 11.1 TUI 入口

```bash
graph
```

打开 Workflow 选择器；选定后配置输入、创建 Run，并进入该 Run 的专用 Center。

```bash
buddy run software-development
```

跳过 Workflow 选择器，直接进入输入配置和 Run Center。

```bash
buddy attach <run-id>
```

重新打开已有 Run 的 Center。具体后台生命周期仍待设计。

### 11.2 非交互入口

```bash
buddy run software-development --no-ui \
  --file requirements=./requirements.md \
  --value language=typescript

buddy status <run-id>
buddy status <run-id> --json
buddy cancel <run-id>
buddy logs <run-id>
```

默认输出适合终端阅读；`--json` 用于脚本和其他 Coding Agent 调用。

### 11.3 单次启动原则

一个 TUI 进程只服务一张 Graph 的一次 Run：

```text
Terminal A → Graph A → Run A
Terminal B → Graph B → Run B
Terminal C → Graph A → Run C
```

用户可以开启多个终端并行执行不同 Workflow，或多次执行同一 Workflow。TUI 不承担全局 Run Dashboard 的职责。

## 12. TUI 用户流程

```text
Workflow Selector
        ↓
Run Input Form
        ↓
Create Run
        ↓
Single Run Center
        ↓
Result / Deliverables
```

正常执行过程中没有聊天输入框。TUI 的职责是：

- 选择并启动 Workflow
- 填写 Run 输入
- 展示 DAG 和节点状态
- 查看节点活动、日志和产物
- 处理审批与失败
- 重试、取消或恢复 Run
- 查看最终 Deliverables

TUI 不负责创建 Graph 或 Agent，也不提供对话式 Workflow Builder。

## 13. Workflow 和 Agent 的命令式管理

Workflow 和 Agent 通过 JSON、JSON Schema 和稳定命令管理。Claude Code、Codex 或其他 Coding Agent 可以读取 Schema 和示例，生成定义文件，再调用 CLI 安装。

### 13.1 Workflow 命令

```bash
buddy workflow validate ./graph.json
buddy workflow create --file ./graph.json
buddy workflow update software-development --file ./graph.json
buddy workflow export software-development
buddy workflow delete software-development
```

### 13.2 Agent 命令

```bash
buddy agent validate ./reviewer/agent.json
buddy agent create --file ./reviewer/agent.json
buddy agent update reviewer --file ./reviewer/agent.json
buddy agent export reviewer
buddy agent delete reviewer
```

第一版不为嵌套 Graph 结构设计大量细碎命令参数。复杂定义以 JSON 文件为交付单元，CLI 负责校验、安装、更新和导出。

## 14. Workflow 选择器

当用户执行：

```bash
graph
```

首先只展示可执行 Workflow：

```text
Select a Workflow

> Software Development
  Security Review
  Content Publishing

/ search   enter select   q quit
```

选中后立即进入 Run Input Form，不进入多 Workflow 首页，也不显示其他 Run。

## 15. Run Input Form

采用“命令参数预填 + TUI 补全”。

```bash
buddy run development --value language=typescript
```

行为：

1. Graph Input Schema 决定表单字段。
2. 命令参数已经提供的值自动预填。
3. 缺少的值在 TUI 中填写或选择文件。
4. 提交前统一进行 Schema 校验。
5. 确认后导入并冻结输入，再创建 Run。
6. 使用 `--no-ui` 时，缺少必填输入立即报错。

示意：

```text
Run: Software Development

Requirements file  /Users/me/requirements.md
Language           typescript
Target              staging

[ Start Workflow ]
```

## 16. 单 Run Center

Run Center 只展示当前 Run，不展示其他 Workflow、其他 Run、Workflow 创建入口或聊天记录。

### 16.1 自适应布局

宽终端使用 DAG + Node Details 双栏：

```text
┌ Workflow ───────────────────┬ Node Details ───────────────┐
│                             │ implementation               │
│  ● requirements             │ Status    Running            │
│         │                   │ Agent     developer          │
│  ● architecture             │ Attempt   1                  │
│      ┌──┴──┐                │ Elapsed   03:24              │
│  ◉ frontend  ◉ backend      │                             │
│      └──┬──┘                │ Latest activity             │
│      ○ review               │ Running tests...            │
│                             │                             │
├─────────────────────────────┴─────────────────────────────┤
│ Progress 2/5   Running 2   Cost $0.84   Elapsed 08:42    │
└───────────────────────────────────────────────────────────┘
```

窄终端降级为节点状态列表：

```text
● requirements       Completed
● architecture       Completed
◉ implementation    Running
○ review             Waiting
```

按 Enter 打开选中节点的全屏详情或 Overlay，不在窄屏中强行绘制 DAG。

### 16.2 状态视觉

建议基础状态符号：

```text
○ Pending / Waiting
◉ Running
● Succeeded
× Failed
! Attention / Approval
– Skipped
```

颜色只是辅助信息，符号和文字必须能够独立表达状态。

## 17. Agent 执行信息分层

主界面不实时倾倒完整模型对话，而是显示语义化活动：

```text
Latest Activity

12:31  Reading requirements.md
12:32  Searching authentication code
12:33  Editing src/auth.ts
12:34  Running tests
12:35  18/24 tests passed
```

推荐信息层级：

### Level 1：Run Center

- 节点状态
- 当前动作
- 进度
- 耗时
- 成本

### Level 2：Node Details

- Agent
- Attempt
- 输入
- 活动时间线
- 重试记录
- 输出摘要

### Level 3：技术视图

- 完整日志
- Tool Call 和 Tool Result
- Worker stdout/stderr
- Pi SDK 原始事件
- Agent 最终文本
- `graph_submit` 内容
- Artifact Manifest

原始信息必须持久化，但默认不占据 Run Center。

## 18. Attention 与人工处理

等待审批、节点失败、输入缺失、重试耗尽或 Worker 异常时，采用非阻塞提醒。

```text
⚠ Approval required: release
```

同时：

- 对应节点高亮
- Footer 显示 `1 action required`
- 终端标题可以显示 Attention 状态
- 可以配置 terminal bell
- 按快捷键打开 Attention 面板
- 不强制打断用户正在查看的日志或产物

如果 Graph 已无法继续，Run Center 可以自动聚焦失败节点，但不直接执行重试、跳过、批准或拒绝。

用户主动进入操作后，再显示最终确认：

```text
┌ Approval Required ─────────────┐
│ Release node requests approval │
│                                │
│ [Approve] [Reject]             │
└────────────────────────────────┘
```

## 19. TUI 技术方向

TUI 可以复用 `@earendil-works/pi-tui` 的基础组件和终端能力：

- `SelectList`：Workflow 和节点选择
- `SettingsList`：结构化设置
- `BorderedLoader`：可取消异步操作
- `Markdown`：结果和文档预览
- Overlay：审批、错误和节点详情
- Theme：状态和品牌视觉
- Keybindings：统一快捷键
- Focusable/IME：中文输入支持

不直接复用 Pi 的聊天式 `InteractiveMode`，也不复制其 Editor/Transcript 信息架构。Graph Engineering 需要自己的 Workflow Selector、Run Input Form 和 Run Center，底层只复用成熟 TUI 组件。

## 20. 当前交互一句话定义

> 每次启动 Graph Engineering TUI，用户选择或指定一个 Workflow，补全输入后进入该 Run 的专用 Center；界面以 DAG、节点状态和语义化活动为中心，Workflow 与 Agent 的创建则通过 JSON Schema 和命令式 CLI 完成。
