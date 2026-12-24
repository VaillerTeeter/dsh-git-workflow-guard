# Git 工作流规则（Git workflow guard）

为 DSH 提供一套**全局、始终生效**的 Git 工作流规则。安装到 profile 后，它不依赖仓库里的 `AGENTS.md`，而是由 Host 插件向所有会话和子代理注入规则，并在工具执行前做硬拦截。

插件本身是纯 Host 模块：不修改仓库、不安装 Git 钩子、不主动访问网络。

## 它做什么

1. **全局规则注入**：通过 `ctx.systemPrompt.section()` 注入一段精简的 Git 工作流规则，所有项目、会话和子代理共享同一套规则。
2. **Git / gh 命令策略**：使用 `tools/pre-execute` 和 `ctx.tools.guard()` 检查 `pwsh`、`bash` 等一次性 shell 工具的 `command` 参数，按命令段逐条判定。
3. **GitHub MCP 策略**：检查 `mcp__github__*` 工具名。只读工具放行；写工具按白名单和明确授权放行；其余写工具默认拒绝。
4. **授权判定**：从当前 Agent 的 Session 中取最近一条原始人类消息（`role: "user"` 且 `source.kind === "user"`），只有明确触发词才视为授权。规则讨论、否定句、疑问句里的关键词只会进入“请求确认”或直接拒绝，不会静默放行。

## 授权规则

没有明确指令时，禁止任何 Git/GitHub 写操作。“改完了 / 做好了 / 完成了 / 写好了”不算授权。

| 操作 | 需要的明确触发词（示例） |
|---|---|
| 本地 `git commit` | `提交`、`commit` |
| `git push` | `push`、`推送` |
| 创建/切换到本地功能分支 | `创建分支`、`建分支`、`切换到 … 分支`、`create branch`、`switch branch`、`branch` 等带创建/切换动词的表达；或与 `提交` 同时出现时自动允许先建分支 |
| `mcp__github__create_pull_request` | `创建 PR`、`开 PR`、`发起 PR`、`提交 PR`、`create PR` 等 |
| `mcp__github__merge_pull_request` | `合并`、`merge` |
| `mcp__github__create_branch` | 建分支或提交的明确授权 |
| `mcp__github__push_files` / `create_or_update_file` | 必须明确要求**直接写远程文件**（如“直接改 GitHub 上的文件”“直接远程更新”“push_files”），不能用普通“提交/推送”代替 |

补充判定：

- 出现在否定语境（“不要提交”“先别 push”“don't commit”）→ 不授权，直接拒绝。
- 出现在规则讨论、引用、疑问句（“如果我说提交”“能提交吗？”“commit message 怎么改”）→ 视为**歧义**，若模型尝试写操作，会弹出确认提示由你批准，而不是自动放行。
- “别忘了提交”“don't forget to commit”按正向请求处理。
- 多句指令按句判定；例如“不要提交这个 PR，只创建 PR”会只授权创建 PR。

## Git 强制策略

### 始终允许的只读命令

- `git status`、`git diff`、`git log`、`git show`、`git rev-parse`
- `git branch` / `-a` / `-r` / `-v` / `-vv` / `--list` / `--show-current`
- `git remote` / `git remote -v`
- `git stash list`
- `gh pr view/list/diff`、`gh issue view/list`、`gh auth status`
- `gh api` 的 GET 请求（不允许 `-X POST` 等、不允许 `-f/-F/--field/--input`、不允许 `graphql`）
- `gh` 永远只读；`gh auth token` 明确禁止

### 唯一允许的 Git 写例外

| 命令 | 强制条件 |
|---|---|
| `git switch -c feat\|fix\|chore/<description>`、`git switch <已有功能分支>` | 最新消息有明确“提交”或“建分支”类授权；目标必须匹配 `feat/`、`fix/`、`chore/` 前缀；拒绝 `--force-create`、`--detach`、`--orphan` 等选项 |
| `git commit` | 最新消息有明确“提交/commit”授权；当前本地分支必须是 `feat/`、`fix/` 或 `chore/`；暂存区必须非空；拒绝 `-a/--all`、`--include`、`--only`、pathspec 等绕过手工暂存的参数 |
| `git push` | 最新消息有明确“push/推送”授权；当前分支必须是功能分支；拒绝 force 类选项/前导 `+` refspec、`--all`/`--mirror`/`--delete`/`--tags` 等；禁止推送到 `master`/`main`；首次推送可用 `git push -u origin <feature-branch>` |

其他所有 Git 写命令全部禁止，包括：

- `git add` **永远禁止**（原规则：用户手动暂存）；提交时暂存区为空会返回：`Git workflow rule: Staging area is empty. Please stage files with git add first.`
- `checkout`、`pull`、`fetch`、`clone`、`merge`、`rebase`、`cherry-pick`、`revert`、`reset`、`restore`、`rm`、`mv`、`tag`、`config`、`clean`、`am`、`apply`、`stash` 除 `list`、`branch`/`remote` 的写形式，以及任何未知子命令。

### 分支和暂存区如何校验

- 插件直接读取当前工作目录向上找到的 `.git`（支持 worktree 的 `gitdir:` 指针）中的 `HEAD`，得到当前分支，不依赖外部 Git 进程。
- `git commit` 用只读的 `git diff --cached --quiet`（无管道 stdio）检查暂存区状态。
- 支持 `git -C <path>` 定位工作目录；为避免绕过校验，带 `--git-dir`/`--work-tree` 覆盖的写操作会被拒绝。
- 同一个 shell 调用里的多个命令段都会检查（例如 `git status; git commit -m x`）；引号内的分号不会被当作命令分隔符。
- `cd <path>` / `Set-Location` 在同一个命令串内会被跟踪，用于后续 `git` 命令的仓库定位。
- `terminal_send`（持久终端）中的 Git/GitHub **写**命令会被直接拒绝，避免无法核对分支和暂存区；只读命令可正常使用。需要写时使用一次性 `pwsh`。

## GitHub MCP 策略

当前官方远程 GitHub MCP 提供 47 个工具，插件不会把全部工具都当作可写：

- **只读工具放行**：`get_*`、`list_*`、`search_*`、`issue_read`、`pull_request_read`、`ui_get`、`run_secret_scanning`、`load_tools`
- **有条件的写工具**：`create_branch`、`create_pull_request`、`merge_pull_request`、`push_files`、`create_or_update_file`（各自需要上表对应授权）
- **其余 GitHub 写工具一律拒绝**：包括 `add_issue_comment`、`add_comment_to_pending_review`、`add_reply_to_pull_request_comment`、`create_repository`、`delete_file`、`fork_repository`、`issue_write`、`pull_request_review_write`、`request_copilot_review`、`sub_issue_write`、`update_issue_comment`、`update_issue_status`、`update_pull_request`、`update_pull_request_branch` 等。需要时先更新本插件白名单。

MCP 服务器当前在 DSH 中配置为 `toolLoading: on-demand`：先调用 `mcp__github__load_tools` 加载需要的工具，再调用具体工具；加载行为本身只读，不受限制。on-demand 加载的工具仍在 guard 检查范围内。

## 规则文本里的工作流程

- 本地 commit 是唯一的事实来源，MCP 不能替代本地 `git commit`。
- commit message（标题和正文）必须为英文，禁止中文字符，每行最多 100 字符。
- 提交前检查 `git status` 与 `git diff`，只提交与任务相关的已暂存文件。
- PR 正文草稿写到 `tmp/pr-<number>-body.md`，等待用户明确确认；仓库有 `.github/PULL_REQUEST_TEMPLATE.md` 时必须逐节完整遵循，无模板时使用明确的 Summary / Changes / Verification / Risks 并请求确认；已有草稿只追加不覆盖。
- 合并仅允许在明确“合并/merge”授权后，通过 `mcp__github__merge_pull_request` 使用 merge commit。

## 受限与诚实边界

- guard 是**指导 + 对 DSH 工具调用的强制检查**，不是操作系统级安全边界。它只能看到经过 DSH `tools` 管线的调用；你在外部终端、IDE 或其他工具里执行的 Git 操作不受它控制，其他 DSH profile 也需要单独安装。
- shell 是任意代码。插件按简单命令段解析 `git`/`gh`；通过 `node -e`、脚本文件、变量拼接、别名、PowerShell 函数等间接调用 Git 的操作可能无法识别，不能把它当作防止刻意绕过的沙箱。
- 授权靠最近一条人类消息的正则/语境判定，不做完整自然语言理解；拿不准时会转成确认提示，仍可能对复杂长句误判（偏安全方向：宁可多问）。
- 建议同时在 GitHub 仓库启用分支保护（禁止 force push、禁止直接推 `master/main`），并在需要时给仓库添加 `commit-msg`/`pre-push` Git 钩子作为 DSH 之外的防线。

## 源码结构

参考另外两个插件：根目录只留清单、加载声明、说明、图标、元数据和 `.gitignore`；代码全部在 `src/`。本插件是纯 Host 插件，没有浏览器端，因此没有 `lib/client.js` 和前端构建脚本，也没有任何运行时 npm 依赖。

```text
git-workflow-guard/
├─ package.json                 # DSH bundle 清单；exports "." -> src/index.js
├─ cordis.patch.yml             # 插入 @local/git-workflow-guard
├─ README.md
├─ .gitignore
├─ assets/icon.svg              # 盾牌 + 对勾图标
├─ locale/
│  ├─ en.json / zh.json         # 插件列表/详情元数据
└─ src/
   ├─ index.js                  # 导出 inject、apply、POLICY_ERROR
   └─ host/
      ├─ plugin.js              # apply：注册系统提示 section、pre-execute ask/deny、guard
      ├─ prompt.js              # 全局规则文本与 section 名
      ├─ policy.js              # 工具入口分发：MCP / shell / 非 Git 工具放行
      ├─ authorization.js       # 最近人类消息读取、触发词、否定/疑问/规则讨论识别
      ├─ decisions.js           # allow / deny / ask 与错误身份
      ├─ shell-command.js       # PowerShell/Bash 分段、引号处理、git/gh 解析
      ├─ git-state.js           # .git/HEAD 分支读取、暂存区检查、功能分支校验
      ├─ git-policy.js          # git 子命令白名单、分支/提交/推送校验
      ├─ gh-policy.js           # gh 只读白名单与 API GET 校验
      └─ mcp-policy.js          # mcp__github__* 读工具与写工具映射
```

## 测试

```powershell
npm test
```

使用 Node 内置 `node:test`，覆盖：

- 授权关键词、否定、疑问、规则讨论、PR/commit 区分；
- shell 分段/tokenizer、多命令、引号、`-C`、`cd`、`git add` 永远拒绝；
- 分支命名/保护、commit 暂存区/分支/参数校验、push force/master/refspec 校验（含真实临时 Git 仓库测试）；
- gh 只读、API GET/POST/graphql 校验；
- MCP 只读工具、白名单写工具、未授权/歧义/拒绝其他写工具；
- `apply()` 注册 prompt/pre-execute/guard 及 mock ctx 的 allow/deny/ask 行为；
- 清单、图标、locale、文件列表一致性。
