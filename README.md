# 会话资源（chat-reclaim）

Orca 的「资源管理器」能看清每个 bot/工作区占了多少内存，却没有关闭会话的按钮；关掉页签也不会结束会话进程。这个本地插件在右侧栏与 Orca 资源管理器保持 1:1 同步，列出全部工作区的活跃与历史 agent 会话，并精确关闭空闲（`done`）**且页签已在 Orca 里关掉**的会话：带终端的走终端 API，chat 会话直接读取 Orca 会话数据库的权威租约（`lease`）并在 `ps` 中核验启动时间（`lstart`）后向进程组发 SIGTERM。官方补上这个能力后可以直接停用。

## 面板做什么

- **与 Orca 资源管理器 1:1 对齐**：读取 `orca diagnostics memory --json`（资源管理器的官方同源数据源）并与 `workspace.list` + `agents.list` 做 Union + Merge。即使某个工作区被 `workspace.list` 截断、隐藏或 `agents.list` 未回报，资源管理器里正在运行的全部 chat（`claude`、`pi`、`antigravity`、`codex`、`omp` 等）和终端会话也都会出现在列表里，并附带对应内存占用（如 `226 MB`）。
- 按工作区（目录）分组，当前工作区排最前，其后是有匹配到进程的会话的工作区，其余排在最后；**组默认折叠**，点组标题展开/收起，组标题右侧分别列出 `在运行 N · 无法判定 M · 未运行 K` 里非零的项（类型与总会话数见组标题悬浮提示）。
- 列表默认**只显示匹配到进程的会话**（没有运行会话的工作区组也一并隐藏）。顶部一行对账：`Orca 会话 N 条 · 匹配到进程 M 条`；M<N 时说明其余行里多少条确认未运行、多少条无法判定。右侧「显示无进程 (n)」开关打开后才出现这些组与行。开关状态和每个工作区的展开状态都存在 `orca.storage`，刷新、重开面板、插件重载后沿用。
- 不管哪种 agent，每行结构一致、固定两行：第一行是会话标题（过长截到 40 字加省略号），第二行依次是 `状态徽章 · <agent> · 已空闲/状态持续 <时长> · <标识>`；右侧是「关闭」按钮。标识优先显示 Orca 规范 `sessionId` 前 8 位（如 `会话 3bfdeb92 · 226 MB`），绝不截取 `pi` 等采用的文件系统路径（不会再出现 `会话 /Users/z`）。解释性长文案不占行，收在「关闭」按钮的悬浮提示里。
- **基于租约（`lease`）的精确进程判定**：读取 `~/Library/Application Support/orca/agent-session-domain.db` 的 `agent_session_records`：
  - `claimStatus === 'live'` 且 `!unreconciled` 且存在 `ownerProcess`：通过 `LC_ALL=C ps -Ao pid,ppid,pgid,lstart,command` 核验 `ownerProcess.pid` 为 `orca-provider-exec` 的直接子进程、agent 种类一致、自成进程组、且 `lstart` 与 `ownerProcess.processStartTimeMs` 差值在 ±2000ms 以内（防 PID 复用）→ 标为 `running`（`pairing: 'lease'`）。
  - `claimStatus === 'released'` 且 `ownerProcess === null` 且 `!unreconciled`：再交叉核验命令行 `--resume=`/`--session-id=` 与 `diagnostics.memory`；均无活跃进程 → 确认标为 **未运行**（`stopped`），并附带退出原因（如 `exit-observed`）；不再把已退出会话误判为「无法判定」。
  - `reserved` / `conflicted` / `unreconciled` / 远端宿主机 / 数据库不可读或未命中时才标 **无法判定**（`unknown`），并在「关闭」按钮悬浮提示写明具体原因。
  - 若某活跃会话仅出现在 `diagnostics.memory` 而 `agents.list` 未回报其状态，则标记 `stateKnown: false`（显示「状态未知」），禁用关闭按钮并提示「未从 Orca 获取到会话空闲状态，暂不可关闭」，也不会进入「回收空闲」队列。
- **页签门禁**：每次刷新都会读一次 Orca 当前打开着哪些页签（见下节）。会话仍有一个页签开着 → 行上出现 `页签打开` 徽章；页签状态读不到 → `页签未知`。**只有页签已经在 Orca 里关掉的会话才能关闭或回收**，其余行上的「关闭」按钮置灰，悬浮提示写明「页签仍在 Orca 中打开，先在 Orca 里关掉它的页签，再点刷新」或「页签状态不可读」。
- 每行一个「关闭」按钮，两步确认：点「关闭」后变成「确认关闭」，再点才真的关。**只有 `stateKnown && state === 'done'`、匹配到进程（或带终端）、且页签已关的会话能点**；运行中 / 待确认 / 等待中、状态未知、无法判定、未运行、页签打开、页签未知都置灰，并通过悬浮提示说明原因。
- 每次点击的结果都落在那一行里：成功显示「已关闭」，失败显示「关闭失败：<原因>」，同时顶部还有一条带错误码的提示，最近的记录进「最近操作」。
- 页签存储读不到时（文件不在、`authority` 不是 `sqlite`、表或字段变了、`sqlite3` 报错），顶部出现一条 warning 横幅「页签状态不可读：<原因>。为避免误关正在查看的会话，关闭与回收已停用。」，此时所有「关闭」与「回收空闲」按钮一起置灰——宁可什么都不做，也不猜哪些页签已经关了。
- 顶部「刷新」重新读取全部工作区（页签状态也随这一次读取更新，所以它是刷新时的快照）；「回收空闲 (n)」一次关闭**所有工作区**里状态为 `done`（且 `stateKnown`）、带终端或已核验进程、**页签已关**的会话：确认框先按工作区列出将关闭哪几条（每个工作区最多三个标题，其余写「等 N 个」），确认后才逐条执行。正在跑的（`working`）、状态未知的、页签还开着的永远不会被回收；其中某一条在真正关闭前页签又打开了，或它的终端在别的工作区（见「已知限制」），只跳过这一条，其余继续。
- 底部「最近操作」可展开：每次关闭的目标 pid / pgid / uuid / 标题、成功或失败和原因，最多 50 条（存在 `orca.storage`）。
- 关闭失败会显示 Orca 或系统返回的原始错误码和消息，不会静默跳过。

## 标题从哪来

chat 标题按如下优先级解析，保证与 Orca 资源管理器一致，且绝不拿 agent 名或文件路径充数：

1. `orca diagnostics memory --json` 返回的 `chat.name`（资源管理器当前显示的标题）；
2. `orca bot list --json` + `orca bot chats --json --bot <名字>` 收集的标题表，再通过 `agent_session_records` 的 `session_id`、`adopted_native_id` 与 `providerHandleChain` 双向别名对齐（缓存于 `orca.storage`，60 秒有效）；
3. `agent_session_records` 的 `conversationName`；
4. 规范 Orca `sessionId`（或非路径的 `matchedId` / `rowId`）前 8 位：`会话 <id8>`；
5. 若无非路径 id，则显示 **未命名会话**。

## 页签状态从哪来

Orca 把每个工作区打开着的页签持久化在**当前 profile** 的状态库里，插件只读，不写：

1. `~/Library/Application Support/orca/orca-profile-index.json` → `activeProfileId`；
2. `~/Library/Application Support/orca/profiles/<activeProfileId>/profile-state.db.authority` 内容 trim 后必须等于 `sqlite`；
3. `profile-state.db` 的 `profile_state_document_parts` 表里 `domain='workspaceSession'` 且 `part_key like '["unifiedTabs",%'` 的行：`part_key` 是该工作区的 `["unifiedTabs","<worktreeId>"]`，`payload` 是它当前打开着的页签数组（没有页签的工作区存 `[]`）。

页签对象的 `contentType` 决定怎么匹配会话：`agent-session` 的 `entityId` 是 Orca sessionId（与 `agents.list` 的 `sessionId`、`agent_session_records.session_id` 同一体系），`terminal` 的 `entityId` 是与 `agents.list` 的 `terminalId` 对应的终端 id。**会话的任一 id 出现在任一工作区的页签数组里就是「打开」**：带终端的会话先看 `terminalId`，再看这些会话 id；chat 会话比对它的行 id、规范 Orca sessionId 以及租约记录里的 native id / 别名链（同一个对话也可能以 agent-session 页签的形式开着）。都不在 = 页签已关；带终端的会话有 `terminalId` 可依，只判打开/关闭，而一个 id 都没有的 chat 无法比对，算 `unknown`。`groupId` 为 `headless-terminals:<worktreeId>` 只表示该工作区没有自定义分组，不是隐藏标记，一律按打开处理。

不用 `profile_state_documents` 表的 workspaceSession：那是迁移前的旧快照，实测落后一小时；parts 表才是实时写入的。

这是 Orca 的内部存储而不是公开 API，表名或字段可能随版本变化，Orca 自己也是异步写库（秒级以内）。所以读取是**双向 fail-closed** 的：定位不到库、`authority` 不是 `sqlite`、`sqlite3` 报错、输出不是 JSON 数组、**任何一行 `unifiedTabs` 的 `part_key` 或 `payload` 不是这个版本认识的样子（包括空字符串、NULL、`{tabs:[…]}` 这种改了形状的 payload）**，整体就是 `unknown`，所有行显示「页签未知」并停用关闭。不会跳过坏行继续用剩下的行——那会把该工作区的页签当成空、把它的会话判成「已关」。页签对象同理：`contentType` 是 `agent-session` / `terminal` 却没有非空字符串 `entityId` 的页签（比如 Orca 把 `entityId` 改名）也算形状变了，整体 `unknown`；只有插件本就无关的页签类型（编辑器、预览等）才跳过。

## 关闭是怎么实现的

任何一次关闭都先重新读一次该工作区的 `agents.list`：会话不在了（通过 `sessionId` 与 `SessionRecord` 别名匹配）就报「已经不在了」，状态不是 `done` 就拒绝；**随后再读一次页签存储**，用**这行能拿到的全部 id**——`agents.list` 报的行 id、调用方给的规范 Orca sessionId、工作区路径下重新查到的租约记录里的 `session_id` / `native_id` / 别名链——当场重算页签状态：任一 id 命中打开着的页签就报 `tab_open` 拒绝（面板的列表可能是几秒前的，这期间你可能刚打开了那个页签），读不到就报 `tab_unknown` 拒绝。这条复查比面板快照只宽不严，所以快照判「已关」的会话不会因为 id 体系不同而被漏判。只有页签确实已关才往下走，再按会话形态选路径；带终端的会话走 `terminal.close` 前同样过这一关（用的是 `terminalId` 与该行能拿到的会话 id，不查 `native_id` / 别名链，因为这些 id 已在上面那一步里并进来了），chat 会话的租约路径（记录的 `session_id` / `native_id` / 别名链）与命令行 id 兜底路径（行 id、调用方 id、候选 id）在发 SIGTERM 前也各自再过一次。干跑也走这些步骤并在返回里带上 `tab`。

**带终端的会话**（`terminalId` 不为空）走 Orca 自己的路径，但先做一次同样的预判：

0. `workspace.readContext` 读出**当前活动工作区**的终端列表（宿主判 `terminal.close` 能不能关时用的是同一份状态）；这个 `terminalId` 不在里面 → 直接报 `terminal_other_workspace` 并跳过，**不调 `terminal.focus` / `terminal.close`**。`terminal.focus` 只驱动 renderer，主进程的会话状态要防抖后才回写，聚焦后立刻 close 必被宿主拒绝（`action_failed`），所以靠聚焦「绕开」门禁是行不通的；
1. `terminal.focus` 把这个终端所在的工作区显示出来并聚焦；
2. `terminal.close` 关闭终端，里面跑的进程随之结束。

**chat 会话**（`terminalId` 为空）在发信号前做二次核验（防 TOCTOU 与 PID 复用）：

1. **重读租约数据库**：从 `agent-session-domain.db` 查出唯一匹配记录（`session_id` → `adopted_native_id` → `providerHandleChain`），确认 `!unreconciled`、`claimStatus === 'live'`、`ownerProcess !== null`、`ownerProcess.hostId === 'local'`；若调用传入期望 `pid`，必须与 `ownerProcess.pid` 一致（不一致报 `process_changed` 拒绝）。
2. **重读进程表**：以 `LC_ALL=C ps -Ao pid,ppid,pgid,lstart,command` 解析全部进程及其启动时间，确认目标 pid 仍在运行且满足所有安全门禁：
   - 父进程必须是 `orca-provider-exec`；
   - 若已知 agent 种类，进程可执行文件归类必须一致（`claude`、`agy` → `antigravity`、`pi`、`codex`、`omp`）；
   - `pgid === pid`（自成进程组）且不与插件 worker 同组；
   - `ps` `lstart` 毫秒时间戳与 `ownerProcess.processStartTimeMs` 差值 `<= 2000ms`，防止 PID 复用误杀。
3. **命令行 id 兜底**：仅当数据库不可读或无此记录且会话 id 为非路径标识时，退回到 `--resume=<id>` / `--session-id=<id>` 精确匹配并同样过安全门禁。
4. **关闭**：`process.kill(-pgid, 'SIGTERM')`，杀掉整个进程组（agent 的 MCP 子进程同组）；最多轮询 5 秒确认进程消失。**不升级 SIGKILL**，5 秒后还在就报失败。

杀之前/后把目标 pid / pgid / uuid / 标题写进 `orca.storage` 的 `recentOps`（最多 50 条），写入失败只记日志，不会把一个已经完成的关闭变成错误。

## 需要的权限

| capability | 用途 |
| --- | --- |
| `storage:own` | `recentOps` 最近操作记录与面板持久化状态 |
| `workspace:read` | `workspace.list`、`workspace.readContext`（判 `terminal.close` 能否关这个终端），以及接收工作区事件 |
| `workspace:write` | `terminal.focus`（先聚焦才能关终端） |
| `agent:read` | `agents.list`，以及接收 agent 状态事件 |
| `terminal:send` | `terminal.close` |

`execution` 是 `trusted-worker`：插件有自己的 Node worker，代码在你本机、你的账号下运行；SIGTERM 由这个 worker 发出。调用 `orca diagnostics memory --json` 复用已有 worker CLI 权限，不新增任何 capability；读页签状态只是多读一个本机文件（`profile-state.db`，用 `sqlite3 -readonly`），也不需要新 capability。

## 启用

插件是**开发目录**，没有发布到插件市场。它运行代码并操作进程，首次加载、改权限或换版本都要批准一次（批准绑定当前文件内容和权限清单）：

```sh
cd ~/Documents/github/orca-chat-reclaim
orca plugin dev load . --json    # 输出会给出 --approve ap1-…
orca plugin dev watch . --check --json --approve <fingerprint>
```

之后在这个目录里每次保存代码都会自动重载，按 Ctrl-C 卸载。批准过一次以后，只加载不盯着也可以：

```sh
orca plugin dev load .
orca plugin open local.chat-reclaim --panel chat-reclaim   # 在右侧栏打开面板
```

如果在 **Settings → Plugins** 里启用，命令是 `orca plugin enable local.chat-reclaim --approve <fingerprint>`。改动代码或新增权限都会产生新的 fingerprint。

## 官方修复后怎么退场

Orca 自带「关闭会话」之后，这个插件就没有存在意义了：

- 在 **Settings → Plugins** 里关掉「会话资源」；或
- `orca plugin disable local.chat-reclaim`；开发目录再用 `orca plugin dev unload .` 移除。

停用后 worker 和面板都不再运行，不会启动或结束任何进程。目录可以直接删掉；`recentOps` 也随之失效。

## 开发与验证

```sh
orca plugin types .             # 生成类型声明到 .orca/types
npx tsc -p .                    # TypeScript 严格类型检查
orca plugin validate . --json   # 清单与 host 方法校验
orca plugin check . --json      # 多场景渲染校验（real、withId、piLease、stateUnknown、tabOpen、tabsUnreadable、realOpen、empty、failed）
orca plugin test . --json       # node:test：租约/lstart 解析、页签解析、筛选、状态与页签闸门、worker 合并与关闭、面板交互；外加一条读本机 profile-state.db 的对照（只读，页签解析结果必须与直接 SQL 查询一致）
orca plugin shot . --scenario realOpen --panel chat-reclaim --json   # 用真实快照渲染一张 PNG（需隐藏 Orca 窗口）
```

干跑一次（只解析不杀，`dev request` 需要插件已批准）：

```sh
orca plugin dev request . sessions.close --data '{"workspaceId":"<id>","sessionId":"<uuid>","dryRun":true}' --json
```

返回里带 `pid` / `pgid` / `parentArgs`（及命令行 id 时的 `sessionUuid`）和复查过的 `tab`，可以核对父进程确实是 `orca-provider-exec`、页签确实已关。

文件：

- `orca-plugin.json` 清单
- `src/protocol.ts` 面板 ↔ worker 的请求契约
- `src/worker.ts` 合并 `diagnostics.memory` 与工作区列表、基于租约解析状态、选择关闭路径、写操作记录
- `src/sessions.ts` 纯函数：`selectDone`（全工作区的空闲统计，面板「空闲 X 个」用它）、`isClosable`（状态/进程/句柄门禁）、`selectIdle`（全工作区、页签已关的可回收筛选）、`describeReclaim`（确认框的按工作区分组文案）、`groupSessions`（分组，当前工作区最前）
- `src/tabState.ts` 页签存储的解析：profile/authority → 库路径、`unifiedTabs` parts 行 → `OpenTabs`、按会话算 `open` / `closed` / `unknown`
- `src/sessionProcess.ts` `diagnostics.memory` 解析、`stopSessionByLease` 与命令行 id 兜底关闭编排（注入 `SignalOps`）
- `src/processTable.ts` 解析 `LC_ALL=C ps ... lstart`、按 `orca-provider-exec` 归类、租约 pid + 启动时间容差核验与安全门禁
- `src/sessionRecord.ts` 解析 `agent_session_records` 租约与链字段、优先级查找与工作区收窄、标题别名
- `src/botChats.ts` 遍历 bot 的 `orca bot chats` 拼标题表（按 Orca 会话 id）
- `src/hostOps.ts` 真实机器侧：`sqlite3`、`LC_ALL=C ps`、`process.kill`、`orca` CLI（含 `diagnostics memory`）
- `src/labels.ts` 状态文案、标题截断、路径识别与内存格式化
- `src/node.d.ts` worker 用到的三个 Node 模块的最小类型声明（插件无依赖）
- `src/panel.tsx` 组件面板
- `src/machineSnapshot.test.ts` 唯一一条读本机的测试：真实 worker ops 读 `profile-state.db`，与直接 SQL 查询逐 tab 对照（不读页面、不碰进程）
- `src/*.test.ts(x)`、`src/panel.check.ts` 测试与 check 场景

## 已知限制

- 只对 macOS 成立：会话数据库路径与 `LC_ALL=C ps ... lstart` 输出格式按 macOS 写。
- 仅支持本地宿主机进程关闭：租约 `ownerProcess.hostId !== 'local'`（如 SSH/远端容器会话）会标为 `无法判定` 或在关闭时拒绝，绝不向本地同名 PID 误发信号。
- 租约处于 `reserved`、`conflicted`、`unreconciled` 或启动时间超过 ±2000ms 容差时，统一标为 `无法判定` 并在按钮悬浮提示写出原因，不会盲杀。
- 仅在 `orca diagnostics memory` 出现而 `agents.list` 未回报状态的活跃会话，会保留在列表以与资源管理器对齐，但标为「状态未知」并禁止关闭或批量回收。
- SIGTERM 后 5 秒仍在就报失败，不自动升级 SIGKILL。
- 只关 `stateKnown && state === 'done'` 且页签已关的会话，没有自动关闭；任何关闭都来自你点两次按钮。
- 页签状态来自 Orca 的内部存储（`profile-state.db` 的 `profile_state_document_parts`），不是公开 API：表名、字段或 authority 方式变了就读不到，插件会显示「页签状态不可读」并停用关闭，等适配后再用。Orca 写库是异步的，面板上的页签状态是**刷新时的快照**，所以关闭前还会再读一次。
- 页签判定只认「会话 id 在某个工作区的打开页签里」：如果 Orca 换了 id 体系（例如某个 agent 的页签 `entityId` 不再等于会话 id），那个会话会被当成页签已关——这类变化和租约一样属于要跟着 Orca 版本适配的部分。
- `terminal.focus` 是 desktop-only，浏览器客户端里带终端的会话会失败并显示 `not_focused` / `not_permitted`。
- **其他工作区的终端会话不会自动回收**：`terminal.close` 只接受「当前活动工作区」的终端或本插件自己打开的终端（本插件不开终端），所以「回收空闲」遇到别的工作区的终端行会报 `terminal_other_workspace` 跳过，并继续跑完其余会话（面板提示「另有 N 个未回收：终端在别的工作区」）。要先切到那个工作区，再回收或单行关闭。chat 会话不受此限，仍跨工作区回收。
- 面板每次读取都会问一遍全部工作区；某个工作区被拒绝或读取失败时，面板顶部会给出数量提示。
