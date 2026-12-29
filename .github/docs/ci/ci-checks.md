# CI 检查说明

本文档说明 **dsh-git-workflow-guard（全局 Git 工作流规则）** 的 CI 检查规则。工作流定义见 [lint.yml](../../../.github/workflows/lint.yml)，各项检查配置位于仓库根目录的 `.lintrc/`。

## 触发时机与汇总门禁

- **Pull Request**：目标分支为 `master` 时触发
- **Push**：推送到 `master` 时触发
- **并发控制**：同一 PR 或引用上的旧运行会被自动取消
- **权限**：默认仅 `contents: read`；Semgrep 任务额外申请 `security-events: write`

工作流包含 **17 个检查任务** 和 **1 个汇总任务 `all-checks`**。只有汇总任务也通过，门禁才算通过。

## 检查任务总览

| Job | 检查内容 | 主要工具 / 配置 |
| --- | --- | --- |
| `markdown-lint` | Markdown 格式 | markdownlint-cli2；[.markdownlint.json](../../../.lintrc/docs/markdown/.markdownlint.json) |
| `yaml-lint` | YAML 语法与格式 | action-yamllint；[.yamllint.yml](../../../.lintrc/general/.yamllint.yml) |
| `js-lint` | JavaScript 格式化与静态分析 | Prettier；[eslint.config.js](../../../.lintrc/frontend/javascript/eslint.config.js) |
| `json-lint` | JSON 语法与格式 | jsonlint、Prettier |
| `github-actions-lint` | GitHub Actions 工作流 | actionlint + ShellCheck |
| `secret-scan` | 密钥与凭据泄露 | Gitleaks；[.gitleaks.toml](../../../.lintrc/security/.gitleaks.toml) |
| `sast-scan` | 静态应用安全测试 | Semgrep；[.semgrep.yml](../../../.lintrc/security/.semgrep.yml) |
| `dependency-scan` | 依赖已知漏洞 | Trivy；[.trivyignore](../../../.lintrc/security/.trivyignore) |
| `license-check` | Node.js 依赖许可证 | license-checker；[.licensed.yml](../../../.lintrc/security/.licensed.yml) |
| `editorconfig-lint` | EditorConfig 规范 | editorconfig-checker；[.editorconfig](../../../.editorconfig) |
| `biome-lint` | JS 统一 lint + 格式 | Biome；[biome.json](../../../.lintrc/frontend/biome.json) |
| `vale-lint` | 文档写作质量 | Vale；[vale.ini](../../../.lintrc/docs/vale.ini) |
| `commitlint-lint` | 提交信息规范 | Commitlint；[.commitlintrc.cjs](../../../.lintrc/git/.commitlintrc.cjs) |
| `knip-lint` | 未使用文件/依赖/导出 | Knip；[knip.json](../../../.lintrc/frontend/knip.json) |
| `cspell-lint` | 英文拼写 | CSpell；[cspell.json](../../../.lintrc/general/cspell.json) |
| `yamllint-strict` | 严格 YAML 检查 | yamllint；[.yamllint.yml](../../../.lintrc/general/.yamllint.yml) |
| `ls-lint` | 文件与目录命名 | ls-lint；[.ls-lint.yml](../../../.lintrc/general/.ls-lint.yml) |

---

## Markdown Lint

使用 `DavidAnson/markdownlint-cli2-action@v25` 检查全部 `**/*.md`，先复制 `.lintrc/docs/markdown/.markdownlint.json` 为工作目录的 `.markdownlint.json`。

| 规则 | 配置 | 说明 |
| --- | --- | --- |
| 默认规则 | 启用 | 标题、列表、空行、代码块等默认检查全部开启 |
| `MD013` | 行宽上限 400；不检查表格和代码块 | 长行超过 400 字符会报错 |
| `MD033` | 仅允许 `<!--` | 限制内联 HTML |
| `MD041` | 关闭 | 允许文件首行不是 H1 |

## YAML Lint

使用 `ibiqlik/action-yamllint@v3` 对仓库 YAML 执行 [.yamllint.yml](../../../.lintrc/general/.yamllint.yml)：

| 规则 | 配置 |
| --- | --- |
| 基础 | `extends: default` |
| `line-length` | 最大 200 字符 |
| `colons` | 冒号后最多 2 个空格 |
| `truthy` | 只允许 `true`、`false`、`on`；不检查键名 |
| `comments` | 行内注释前至少 1 个空格 |

## YAML Lint Strict

使用 `requirements-dev.txt` 固定的 `yamllint==1.38.0` 再检查一次 `.github/` 之外、排除 `node_modules` 和 `vendor` 的 `*.yml` / `*.yaml`，配置同样为 [.yamllint.yml](../../../.lintrc/general/.yamllint.yml)。

## JSON Lint

通过 `npm ci` 使用锁文件中的 `@prantlf/jsonlint@17.0.1` 与 `prettier@3.10.3` 检查 JSON：

- 范围：`package.json`、`package-lock.json`、`locale/*.json` 等
- 排除：`.github/`、`.lintrc/`、`.vscode/`、`.git/`、`node_modules/`
- Prettier 的 JSON 规则：行宽 80、无尾随逗号

## EditorConfig Lint

使用官方 `editorconfig-checker/action-editorconfig-checker@v3.0.0` 安装检查器，再运行 `editorconfig-checker` 对仓库执行 [.editorconfig](../../../.editorconfig) 检查，工作流在 `.editorconfig` 不存在时跳过。Action 版本由 Dependabot 的 `github-actions` 生态更新，安装时使用默认的 `github.token` 访问 GitHub API，避免匿名限额。

## GitHub Actions Lint

使用 `actionlint v1.7.7` 和 ShellCheck 检查 `.github/workflows/` 下全部 `*.yml` / `*.yaml`，覆盖工作流语法、Action 输入、表达式、权限、外部输入注入、`run:` 脚本和条件表达式等。

---

## 安全与合规检查

### Secret Scan（Gitleaks）

- 触发：PR 与 push；`actions/checkout` 设置 `fetch-depth: 0` 扫描完整历史
- Action：`gitleaks/gitleaks-action@v3`
- 配置：[.gitleaks.toml](../../../.lintrc/security/.gitleaks.toml)
- 规则：启用默认规则集，并保留自定义 `generic-api-key`、`generic-secret`（均为 HIGH）
- Allowlist 只包含 `.lintrc/security/.gitleaks.toml`、`package-lock.json`、`assets/icon.svg`，以及 GitHub Actions 的 `${{ secrets.* }}` 引用
- 不豁免 `lib/`、`vendor/`、源码或测试文件

### SAST（Semgrep）

- 环境：Python 3.12，通过 `requirements.txt` 安装固定版本的 Semgrep（当前 `1.190.0`）；依赖版本由 Dependabot 的 `pip` 生态更新
- 配置：[.semgrep.yml](../../../.lintrc/security/.semgrep.yml)，包含 17 条自定义规则（以 JavaScript/TypeScript 为主，部分同时覆盖 Python、Java、Go、Ruby 等语言）
- 同时启用社区规则集：`p/owasp-top-ten`、`p/secrets`、`p/security-audit`、`p/r2c-security-audit`、`p/jwt`、`p/xss`
- 排除：`.lintrc/`、`node_modules/`、`dist/`、`*.lock`、`*.sum`
- 使用 `--exclude-rule yaml.github-actions.security.github-actions-mutable-action-tag.github-actions-mutable-action-tag` 显式放行由 Dependabot 管理的 Action tag（如 `actions/checkout@v7`），该规则之外仍按 `--error` 运行：发现匹配即失败，不忽略退出码

### Dependency Vulnerability Scan（Trivy）

- 使用 `aquasecurity/trivy-action@v0.36.0`，不再通过 `curl | sh` 安装
- 等价扫描命令：`trivy fs --ignore-unfixed --vuln-type library --severity CRITICAL,HIGH,MEDIUM --ignorefile .lintrc/security/.trivyignore --exit-code 1 .`
- 覆盖依赖库的中危、高危和严重漏洞；只忽略没有可用修复的条目
- [.trivyignore](../../../.lintrc/security/.trivyignore) 当前没有任何生效的忽略项

### License 合规检查

- 仅运行 Node.js 检查：`license-checker --production --onlyAllow "MIT;Apache-2.0;BSD-2-Clause;BSD-3-Clause;ISC;CC0-1.0;Unlicense;0BSD;GPL-3.0-only" --excludePrivatePackages`
- [.licensed.yml](../../../.lintrc/security/.licensed.yml) 只启用 `npm` 来源，允许的许可证与上面的列表一致
- 实际运行时不带任何 npm 依赖；ESLint、Prettier、Knip、TypeScript、CSpell、Biome 等检查工具都属于开发依赖，不会打进安装包，也不参与 `--production` 检查；包自身的 `GPL-3.0-only` 仍会由 `license-checker` 检查，因此白名单包含该许可证

---

## JavaScript 代码检查说明

`js-lint` 使用 Node.js 22，通过 `npm ci` 按 `package-lock.json` 安装 ESLint 10、Prettier 3 及配置引用的插件，对 `*.js / *.jsx / *.mjs / *.cjs` 执行两层检查。

- 排除：`.github/`、`.lintrc/`、`.git/`、`node_modules/`、`coverage/`、`test/.tmp-*`
- Prettier 仅检查格式；ESLint 以 `--max-warnings 0` 运行，任何 warning 或 error 都会失败

### Prettier

配置：[.prettierrc](../../../.lintrc/frontend/prettier/.prettierrc)

| 项目 | 配置 |
| --- | --- |
| 行宽 | 100 |
| 缩进 | 2 空格，不使用 Tab |
| 引号 | 单引号 |
| 分号 | 保留 |
| 尾随逗号 | `all` |
| 箭头函数括号 | `always` |
| 换行符 | `lf` |
| 嵌入语言格式化 | `auto` |
| Markdown | 行宽 80，`proseWrap: always` |

### ESLint

配置：[eslint.config.js](../../../.lintrc/frontend/javascript/eslint.config.js)（ESLint 10 flat config）

- 语言选项：ES2022、ESM 模块；全局变量仅合并 `globals.es2022`、`globals.node`（纯 Host 插件，不启用 browser 与 JSX 解析）
- 继承：`@eslint/js` 的 `recommended`、`eslint-plugin-import-x` 的 `flatConfigs.recommended`、`eslint-plugin-unicorn` 的 `recommended`、`eslint-plugin-sonarjs` 的 `recommended`、`eslint-plugin-security` 的 `recommended`、`eslint-plugin-promise` 的 `flat/recommended`、`eslint-plugin-n` 的 `flat/recommended`、`eslint-plugin-jsdoc` 的 `flat/recommended`
- 插件：`import-x`、`unicorn`、`sonarjs`、`security`、`promise`、`n`、`jsdoc`（均通过 flat config 原生加载）

主要严格规则：

| 类别 | 规则与阈值 |
| --- | --- |
| 安全 | `no-console`、`no-debugger`、`no-alert`、`no-eval`、`no-implied-eval`、`no-new-func`、`no-script-url` 均为 error |
| 现代语法 | `no-var`、`prefer-const`、`prefer-template`、`prefer-destructuring`、`prefer-spread`、`prefer-arrow-callback` 等为 error |
| 代码质量 | `no-param-reassign`、`no-shadow`、`no-use-before-define`、`require-await`、`eqeqeq`、`curly: all` 等 |
| 规模限制 | `max-params: 5`、`max-lines: 500`、`max-lines-per-function: 60`、`max-depth: 3`、`max-nested-callbacks: 3` |
| 复杂度 | `complexity: 10`、`sonarjs/cognitive-complexity` 推荐规则启用 |
| 导入 | `import-x/order`（按字母排序并强制分组空行）、`import-x/no-cycle`、`import-x/no-duplicates`、`import-x/no-self-import` |
| 命名 | `unicorn/filename-case` 要求 `kebab-case` 或 `camelCase`；`camelcase` 要求属性也遵守 |

ESLint、Prettier 的规则配置保持严格校验。源码中对有意复杂的策略解析/正则匹配、受控路径读取和 Git CLI 测试保留了带原因的定向 `eslint-disable`；新增豁免需要在评审中说明理由并尽量以边界测试覆盖。

---

## Biome 代码检查说明

使用 `@biomejs/biome@2.6.11` 运行 `biome check --config-path .lintrc/frontend/biome.json --diagnostic-level=warn .`。配置已迁移到 Biome 2 schema，保持严格的统一 lint + 格式化，不关闭 formatter、import 排序或 linter。

| 类别 | 配置 |
| --- | --- |
| VCS | 启用 Git ignore，默认分支 `master` |
| 格式化 | 2 空格、LF、行宽 100、多行属性 |
| 导入排序 | 启用（`assist.actions.source.organizeImports`） |
| 复杂度 | 推荐规则 + `noExcessiveCognitiveComplexity` 上限 10、禁止 `forEach` 等 |
| 正确性 | 推荐规则 + 未使用变量/导入、未声明变量、危险操作等大量 error 规则 |
| 安全/风格 | 禁止 `dangerouslySetInnerHTML`、强制 `const`、模板字面量等推荐与严格规则 |
| 忽略 | `files.includes` 否定模式：`node_modules`、`dist`、`build`、`coverage`、`.next`、`.nuxt`、`.svelte-kit`、`.lintrc`、`.github`、`.vscode`、`test/.tmp-*`、`*.min.js`、`*.min.css`、`package-lock.json`、`yarn.lock`、`pnpm-lock.yaml` |

## Knip 死代码检测说明

使用 `knip@6.59.0` 检查未使用文件、依赖、导出、未解析导入、重复导出等；配置中全部规则均为 `error`，且 `includeEntryExports: true`。入口 `src/index.js` 仅保留 `apply`、`inject`、`POLICY_ERROR` 三个公共导出；内部模块未使用的导出直接移除，不使用 `@public` 或源码文件级忽略来保留死代码。

配置：[knip.json](../../../.lintrc/frontend/knip.json)

| 项目 | 配置 |
| --- | --- |
| 入口 | `src/index.js`、`test/**/*.mjs` |
| 分析范围 | `src/**/*.js`、`test/**/*.mjs` |
| 忽略路径 | `.github/**`、`.lintrc/**`、`.vscode/**`、`node_modules/**`、`dist/**`、`build/**`、`coverage/**`、`test/.tmp-*/**`、`*.config.{js,ts,mjs,cjs}`、`eslint.config.*`、`prettier.config.*` |
| 公共导出 | `src/index.js` 仅导出 `apply`、`inject`、`POLICY_ERROR`；内部模块未使用的导出已移除 |
| 外部注入依赖 | 运行时无 npm 依赖；`devDependencies` 为锁定的 lint/检查工具，不参与运行时许可证检查 |

## Vale 文档质量检查说明

使用 Vale `3.9.4`，先 `vale sync` 安装规则包，再以 [vale.ini](../../../.lintrc/docs/vale.ini) 检查仓库 Markdown 文档。

| 风格包 | 说明 |
| --- | --- |
| Microsoft | 微软写作风格指南 |
| Google | Google 开发者文档风格指南 |
| write-good | 清晰写作建议 |
| proselint | 散文质量检查 |

保留 error / warning / suggestion 三级规则；`Microsoft`、`Google`、`write-good`、`proselint` 的原有严格配置没有删除或降级。

## Commitlint 提交信息检查说明

仅在 `pull_request` 事件运行，通过 `npm ci` 使用锁文件中的 `@commitlint/cli@21.3.0`、`@commitlint/config-conventional@19.8.1` 与 `conventional-changelog-conventionalcommits@10.4.3` 检查 PR 中每个新提交。

配置：[.commitlintrc.cjs](../../../.lintrc/git/.commitlintrc.cjs)

- 允许 type：`feat`、`fix`、`docs`、`style`、`refactor`、`perf`、`test`、`build`、`ci`、`chore`、`revert`、`security`、`deps`
- `type-case`、`scope-case` 必须小写；scope 可为空
- subject 最短 10 字符、最长 100 字符；禁止 sentence-case、start-case、pascal-case、upper-case 和句尾句号
- `header` 最短 15、最长 **100** 字符
- body 前必须有空行，body 每行最长 **100** 字符
- footer 前必须有空行，footer 每行最长 **100** 字符
- 不忽略 `Initial commit:` 等任何历史格式，不为现有提交放宽规则
- Dependabot 自动生成的提交（作者 `dependabot[bot]`）跳过 Commitlint：其自动正文中的链接可能超过 100 字符且分支不可修改；人工提交仍严格检查

## CSpell 拼写检查说明

使用 `cspell@10.7.0` 检查全仓库文本：

```bash
cspell lint --config .lintrc/general/cspell.json --no-progress --no-summary --gitignore --exclude ".lintrc/**" "**"
```

配置：[cspell.json](../../../.lintrc/general/cspell.json)

- **顶层 `words` 当前包含 59 个词条**，收录项目、Git 语义、工具与 VS Code 扩展标识符；`**/*.{md,mdx}` 的 override 将 `words` 与 `flagWords` 设为 `[]`，并通过 `ignoreWords` 忽略文档中的示例拼写错误
- 保留 `flagWords` 常见拼写错误列表（`hte`、`teh`、`recieve`、`occured` 等）
- `reportUnknownWords: true`、`minWordLength: 4`、`maxNumberOfProblems: 50`
- 词典：`en_US`、`companies`、`softwareTerms`、`misc`、`filetypes`、`fonts`、`html`、`css`、`typescript`、`node`、`npm`、`bash`、`git`、`markdown`
- 忽略配置：`ignorePaths` 只有 `.git/**` 与 `node_modules`，`globRoot` 指向仓库根目录，同时启用 `useGitignore: true` 并配合命令行的 `--gitignore`；命令再通过 `--exclude ".lintrc/**"` 排除 lint 配置目录。生成文件、配置与文档均参与拼写检查，不做整体豁免

## ls-lint 文件命名检查说明

使用 ls-lint 和 [.ls-lint.yml](../../../.lintrc/general/.ls-lint.yml) 检查文件/目录命名。

| 文件类型 | 允许的命名规范 |
| --- | --- |
| `.js` | `kebab-case` / `camelCase` / `PascalCase` |
| `src/**/*.js` | `camelCase` / `kebab-case` |
| `.mjs`（脚本） | `kebab-case` |
| `.test.mjs` | `kebab-case` |
| `.json` | `kebab-case` / `camelCase` / `regex:[A-Z._-]+` |
| `.yml` / `.yaml` | `kebab-case` / `regex:[A-Z._-]+` |
| `.patch.yml` | `kebab-case` |
| `.md` | `SCREAMING_SNAKE_CASE` / `kebab-case` / `regex:[A-Z._-]+` |
| `.svg` | `kebab-case` |
| `.github/ISSUE_TEMPLATE/*.md` | `snake_case` |

忽略：`.git`、`node_modules`、`coverage`、`.lintrc`

---

## 汇总门禁 `all-checks`

```yaml
  all-checks:
    name: All Lint Checks Passed
    if: always()
    needs:
      - markdown-lint
      - yaml-lint
      - js-lint
      - json-lint
      - github-actions-lint
      - secret-scan
      - sast-scan
      - dependency-scan
      - license-check
      - editorconfig-lint
      - biome-lint
      - vale-lint
      - commitlint-lint
      - knip-lint
      - cspell-lint
      - yamllint-strict
      - ls-lint
    runs-on: ubuntu-latest
    steps:
      - name: Check all jobs passed
        env:
          RESULTS: ${{ toJSON(needs.*.result) }}
        run: |
          echo "Job results: $RESULTS"
          if echo "$RESULTS" | grep -qE '"failure"|"cancelled"'; then
            echo "One or more jobs failed or were cancelled."
            exit 1
          fi
          echo "All jobs passed (or were skipped)."
```

- 任意一个 `needs` 任务结果为 `failure` 或 `cancelled`：`all-checks` 失败
- 仅因条件不适用而 `skipped` 的任务（例如 `push` 时的 `commitlint-lint`）：不算失败
- Gitleaks、Semgrep、Trivy、License 合规检查均已纳入 `all-checks` 的依赖列表
