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
| 创建/切换到本地功能分支、切回基线分支 | `创建分支`、`建分支`、`切换到 … 分支`、`切回 main`、`create branch`、`switch branch`、`switch to main` 等带创建/切换动词的表达；或与 `提交` 同时出现时自动允许先建功能分支 |
| 重命名当前本地分支（`git branch -m/--move`） | `重命名分支`、`分支改名`、`把 master 改名为 … 分支`、`rename branch` 等明确分支授权；目标必须是 `feat/`、`fix/`、`chore/` 分支 |
| 修改已有提交的说明（Git 底层对象维护） | `改一下commit`、`重写历史`、`修复旧提交`、`reword commits`、`rewrite history` 等明确维护授权；只能用于重排本地提交说明，不能改变内容或文件树 |
| 创建空的 `master` 基线（空树根提交） | `空的master分支`、`空init提交`、`empty master branch`、`empty root commit` 等明确授权；与 `history`、`commit`、`branch` 授权互相独立 |
| 将功能分支历史嫁接到 `master`（re-parent） | `rebase`、`嫁接到主分支`、`graft commits onto master`、`reparent ... onto main/master` 等明确 `graft` 授权；与 `history`、`emptyMaster` 独立 |
| 修改已有 PR（`update_pull_request` 的标题/正文/reviewers/draft/base/重新打开） | `修改 PR`、`更新 PR`、`把 PR 标题改成…`、`update PR`、`PR title should be changed` 等 |
| 关闭 PR（`update_pull_request` 的 `state: "closed"`） | 必须另外明确说 `关闭 PR`、`close PR` 等；只说“修改 PR”不授权关闭 |
| PR 评审（`pull_request_review_write`、`add_comment_to_pending_review`） | `review`、`评审`、`审查`、`代码审查`；行内评论也可以用“评论”类触发 |
| 评论/回复（`add_issue_comment`、`update_issue_comment`、`add_reply_to_pull_request_comment`） | `comment`、`评论`、`留言`、`回复`、`回评`；PR review 回复也可以用“评审”类触发 |
| Issue 写（`issue_write`、`sub_issue_write`、`update_issue_status`） | `issue`、`议题`、`问题单`、`工单` |
| `git init` | `初始化仓库`、`初始化 git`、`git init`、`initialize a git repository` |
| `git remote add` | `添加远程`、`关联 GitHub 远程仓库`、`配置 remote`、`add remote` |
| `git fetch` | `fetch`、`同步远端`、`拉取远程更新` |
| `mcp__github__create_pull_request` | `创建 PR`、`开 PR`、`发起 PR`、`提交 PR`、`create PR` 等；并校验 `head` 不能为 `master/main`、`base` 与 `head` 不同、`title`/`body` 非空 |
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

### 允许的 Git 写例外（各自独立授权）

| 命令 | 强制条件 |
|---|---|
| `git switch -c feat\|fix\|chore/<description>`、`git switch <已有功能分支>` | 最新消息有明确“提交”或“建分支”类授权；目标必须匹配 `feat/`、`fix/`、`chore/` 前缀；拒绝 `--force-create`、`--detach`、`--orphan` 等选项 |
| `git switch main`、`git switch master`，「切回/切换到主分支」 | 最新消息有明确“提交”或“建分支”类授权；只允许直接切换到已有基线分支，不能用 `-c/--create` 创建 `main/master` |
| `git branch -m <new-name>`、`git branch --move <new-name>`、`--move=<new-name>` | 只需明确分支授权；**只能重命名当前本地分支**，且新名字必须匹配 `feat/`、`fix/`、`chore/` 前缀；现有提交随分支一起移动，不改写历史；拒绝 `-M`/force、显式指定旧分支再给新名字、`-d/-D/--delete` 和其他 branch 写形式；`--git-dir/--work-tree` 与 `terminal_send` 写同样拒绝 |
| `git commit-tree <tree-oid> [-p <parent-oid>] -F <message-file>` | 必须使用独立的 `history` 授权；只接受一个 40-64 位十六进制 tree OID、最多一个 `-p` parent OID 和必需的 `-F` 消息文件；拒绝 merge 多 parent、`-m`、额外选项、任意 treeish 表达式、间接 `--git-dir/--work-tree` 和 `terminal_send` 写 |
| `git update-ref refs/heads/<current-feature-branch> <new-oid> <expected-old-oid>` | 必须使用独立的 `history` 授权；只接受三个参数且必须带旧值 CAS；当前分支必须是 `feat/`、`fix/`、`chore/`，且与目标 ref 完全一致；工作区与暂存区必须干净；不得移动 master/main、tag 或其他 ref；间接 `--git-dir/--work-tree` 和 `terminal_send` 写同样拒绝 |
| `git commit-tree <empty-tree-oid> -F <message-file>`（无 `-p`） | 使用独立的 `emptyMaster` 授权（或 `history`）；tree 必须是 Git 规范的 SHA-1 空树 `4b825dc642cb6eb9a060e54bf8d69288fbee4904` 或 SHA-256 空树 `6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321`；不能带 parent，消息必须来自 `-F` 文件；用于创建空的根提交对象 |
| `git update-ref refs/heads/master <new-oid> 000…000` | 必须使用独立的 `emptyMaster` 授权；只允许创建 `refs/heads/master`，`<old-oid>` 必须是全零（与 `<new-oid>` 等长，Git CAS 要求该 ref 不存在）；当前分支必须是功能分支；该操作只创建新 ref，不触碰工作区或暂存区，因此允许已有已跟踪改动；不能移动已有 master、main、tag 或其他 ref；间接 `--git-dir/--work-tree` 和 `terminal_send` 写同样拒绝；特性分支的既有历史和父提交不会被修改 |
| `git commit-tree <tree-oid> -p <new-parent-oid> -F <message-file>` + `git update-ref refs/heads/<current-feature-branch> <new-tip-oid> <old-tip-oid>`（`graft` 授权） | 用于把现有功能分支的提交按原顺序嫁接到 `master` 空根提交上；必须保留每个提交的 tree、说明、作者和提交者元数据，只替换第一个提交的父为 master、后续父为新前驱；只移动当前功能分支，`master` 与其他 ref 不变；只允许 `feat/`、`fix/`、`chore/` 当前分支；因为树必须保持一致、操作不触碰工作区/暂存区，允许功能分支已有已跟踪未提交改动；仍然禁止原生 `rebase/reset/cherry-pick` 等命令、间接 `--git-dir/--work-tree` 与 `terminal_send` 写 |
| `git init` | 最新消息有明确“初始化仓库 / 初始化 git / git init”授权；只允许普通初始化及 `-q/--quiet`、`--bare`、`-b/--initial-branch`、最多一个目标目录；`--separate-git-dir`、`--template` 等其他选项拒绝 |
| `git remote add <name> <url>` | 最新消息有明确“添加远程 / 配置 remote / 关联远程仓库”授权；只接受不带额外选项的三参数形式；`set-url`、`remove`、`rename` 等仍拒绝 |
| `git fetch` | 最新消息有明确 `fetch / 同步远端 / 拉取远端` 授权；拒绝 `--upload-pack`、`--exec`、`--server-option`、`--config` 等可覆盖传输或执行辅助程序的选项；`pull/merge/rebase` 仍拒绝 |
| `git commit` | 最新消息有明确“提交/commit”授权；已有提交的仓库中当前分支必须是 `feat/`、`fix/` 或 `chore/`；**全新仓库（HEAD 尚无任何提交）允许在初始默认分支上做第一次提交**；暂存区必须非空；拒绝 `-a/--all`、`--include`、`--only`、pathspec 等绕过手工暂存的参数 |
| `git push` | 最新消息有明确“push/推送”授权；当前分支必须是功能分支；拒绝 force 类选项/前导 `+` refspec、`--all`/`--mirror`/`--delete`/`--tags` 等；禁止推送到 `master`/`main`；首次推送可用 `git push -u origin <feature-branch>` |

其他所有 Git 写命令全部禁止，包括：

- `git add` **永远禁止**（原规则：用户手动暂存）；提交时暂存区为空会返回：`Git workflow rule: Staging area is empty. Please stage files with git add first.`
- `checkout`、`pull`、`clone`、`merge`、`rebase`、`cherry-pick`、`revert`、`reset`、`restore`、`rm`、`mv`、`tag`、`config`、`clean`、`am`、`apply`、`stash` 除 `list`、`branch` 中仅允许的当前分支改名以外的写形式、除单列 `remote add <name> <url>` 外的 remote 写形式，以及任何未知子命令。

### 分支和暂存区如何校验

- 插件直接读取当前工作目录向上找到的 `.git`（支持 worktree 的 `gitdir:` 指针）中的 `HEAD`，得到当前分支，不依赖外部 Git 进程。
- `git commit` 用只读的 `git diff --cached --quiet`（无管道 stdio）检查暂存区状态。
- `git commit` 用 `git rev-parse --verify --quiet HEAD` 判断是否已有提交；只有全新仓库的根提交可以在初始默认分支上发生，建立首个提交后仍必须在功能分支上提交、且 `git push` 永远不推 `master/main`。
- 支持 `git -C <path>` 定位工作目录；为避免绕过校验，带 `--git-dir`/`--work-tree` 覆盖的写操作会被拒绝。
- 同一个 shell 调用里的多个命令段都会检查（例如 `git status; git commit -m x`）；引号内的分号不会被当作命令分隔符。
- `cd <path>` / `Set-Location` 在同一个命令串内会被跟踪，用于后续 `git` 命令的仓库定位。
- `terminal_send`（持久终端）中的 Git/GitHub **写**命令会被直接拒绝，避免无法核对分支和暂存区；只读命令可正常使用。需要写时使用一次性 `pwsh`。

## GitHub MCP 策略

当前官方远程 GitHub MCP 提供 47 个工具，插件不会把全部工具都当作可写：

- **只读工具放行**：`get_*`、`list_*`、`search_*`、`issue_read`、`pull_request_read`、`ui_get`、`run_secret_scanning`、`load_tools`
- **所有允许的写工具都必须先满足对应触发词，然后由 DSH 再弹一次界面批准确认**；关键词只负责进入确认，不会直接写。歧义时弹歧义确认，没有触发词时直接拒绝。
- **允许的写工具（14 个）**：
  - 分支/文件：`create_branch`、`push_files`、`create_or_update_file`
  - PR：`create_pull_request`、`merge_pull_request`、`update_pull_request`
  - 评审：`pull_request_review_write`、`add_comment_to_pending_review`
  - 评论/回复：`add_reply_to_pull_request_comment`、`add_issue_comment`、`update_issue_comment`
  - Issue：`issue_write`、`sub_issue_write`、`update_issue_status`
- **`create_pull_request` 结构校验**：`head` 不能是 `master/main`（支持 `owner:branch`，跨仓库同名分支不算同一 ref）；同一仓库内 `base` 与 `head` 不能相同；`title`、`body` 必须是非空字符串。违规直接拒绝，不弹确认。
- **`update_pull_request`**：普通编辑使用 `prEdit` 授权；若 `state: "closed"`，必须使用单独的 `prClose` 授权，只有“修改 PR”指令不够。两种都仍会弹确认。
- **`merge_pull_request`**：当前 guard 不限制 `merge_method`（`merge`/`squash`/`rebase` 或缺省均不检查），只要求明确“合并/merge”授权 + 界面确认；通过 MCP 合并时仍按提示偏好 merge commit，多数合并你可以直接在网页手动操作。
- **继续无条件拒绝的写工具**：`create_repository`、`fork_repository`、`delete_file`、`request_copilot_review`、`update_pull_request_branch`，以及任何未知/未来写工具。需要时先更新本插件白名单。

MCP 服务器当前在 DSH 中配置为 `toolLoading: on-demand`：先调用 `mcp__github__load_tools` 加载需要的工具，再调用具体工具；加载行为本身只读，不受限制。on-demand 加载的工具仍在 guard 检查范围内。

## 规则文本里的工作流程

- 本地 commit 是唯一的事实来源，MCP 不能替代本地 `git commit`。
- commit message（标题和正文）必须为英文，禁止中文字符，每行最多 100 字符。**该条仍只是提示词软规则，插件不硬校验；后续计划由 CI 校验。**
- 提交前检查 `git status` 与 `git diff`，只提交与任务相关的已暂存文件。
- 不再要求本地 `tmp/pr-<number>-body.md` 草稿文件；创建 PR 前在对话里展示拟定的标题和正文，等待用户确认，并经过 MCP 界面确认。
- PR 模板后续统一提供；仓库存在 `.github/PULL_REQUEST_TEMPLATE.md` 时必须逐节完整遵循，无模板时使用明确的 Summary / Changes / Verification / Risks 并请求确认。模板遵循目前为提示词软规则，不做硬校验。
- 合并仅允许在明确“合并/merge”授权并通过界面确认后，通过 `mcp__github__merge_pull_request` 执行。

## 受限与诚实边界

- guard 是**指导 + 对 DSH 工具调用的强制检查**，不是操作系统级安全边界。它只能看到经过 DSH `tools` 管线的调用；你在外部终端、IDE 或其他工具里执行的 Git 操作不受它控制，其他 DSH profile 也需要单独安装。
- shell 是任意代码。插件按简单命令段解析 `git`/`gh`；通过 `node -e`、脚本文件、变量拼接、别名、PowerShell 函数等间接调用 Git 的操作可能无法识别，不能把它当作防止刻意绕过的沙箱。
- 授权靠最近一条人类消息的正则/语境判定，不做完整自然语言理解；拿不准时会转成确认提示，仍可能对复杂长句误判（偏安全方向：宁可多问）。
- Commit message 的英文/行长规则目前没有硬校验，后续交给 CI；PR 模板和草稿正文确认也属于提示词要求。MCP 写调用的界面确认、参数校验和授权分类是硬拦截。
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

- 授权关键词、否定、疑问、规则讨论、PR/commit 区分，init/remote/fetch/基线切换/分支改名/提交说明维护触发词，以及 history/prEdit/prClose/review/comment/issue 分类隔离；
- shell 分段/tokenizer、多命令、引号、`-C`、`cd`、`git add` 永远拒绝；
- 分支命名/保护、基线分支切换、当前分支受控改名（含 force/指定旧分支/删除等拒绝边界）、受控提交说明维护（仅严格形式的 `commit-tree` 与干净功能分支当前 ref 的 CAS `update-ref` 可通过，其余 rebase/reset/filter-branch 等仍拒绝）、空 `master` 基线（仅规范空树根提交与零旧值 CAS 创建 master 可通过）、功能分支历史嫁接（`graft` 授权下 `commit-tree`/`update-ref` 可通过，脏功能分支允许仅重挂父提交且不能移动 master）、生命周期例外（init/remote add/fetch 的参数边界）、commit 暂存区/分支/参数校验、全新仓库首提交例外、push force/master/refspec 校验（含真实临时 Git 仓库测试）；
- gh 只读、API GET/POST/graphql 校验；
- MCP 只读工具、14 个允许写工具的关键词 + 二次确认、`create_pull_request` 结构校验、`update_pull_request` 关闭单独授权、未授权/歧义/拒绝其他写工具；
- `apply()` 注册 prompt/pre-execute/guard 及 mock ctx 的 allow/deny/ask 行为；
- 清单、图标、locale、文件列表一致性。

当前共 49 项测试，`npm test` 全部通过。
