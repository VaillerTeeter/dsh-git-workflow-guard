# Project Identity

## Project Name & Purpose

`dsh-git-workflow-guard` is a DeepSeek Harness (DSH)
plugin that provides global, always-on Git workflow rules. Once installed in a
profile, the Host plugin injects a shared policy prompt into every Session and
subagent and hard-guards Git, gh, shell, and GitHub MCP tool calls before they
execute.

The plugin itself does not modify repositories, install Git hooks, or access the
network. The plugin requires DSH `^0.3.0-rc.4` and Node.js `>=22.13`.

## Nature

This repository is a single pure-Host DSH plugin. It is not a multi-language
example collection and has no browser client.

- `src/index.js` is the Host entry and exports the plugin API plus
  `POLICY_ERROR`.
- `src/host/` contains prompt injection, authorization classification, shell
  parsing, Git/gh policies, Git state checks, MCP policy, and allow/deny/ask
  decisions.
- There is no `lib/client.js` and no `scripts/` build step; runtime uses only
  Node built-ins, while `devDependencies` hold the lint and check toolchain.
- `test/` uses Node's built-in `node:test`; `npm test` runs the suite directly.

## Key Rules

- **All changes go through feature branches.** Never commit or push to `master`.
  This repository enforces the same rule globally through the plugin; do not
  duplicate the full policy text in this file.
- **[README.md](./README.md) is the policy source of truth.** It documents every
  authorization trigger, allowed Git/gh command, parameter restriction, MCP
  write-tool whitelist, and the plugin's honest security boundaries. Keep
  `src/host/prompt.js`, locale metadata, policy implementation, tests, and README
  consistent.
- **Do not weaken hard guards for convenience.** Write operations require an
  explicit trigger in the latest raw human message; ambiguous/negated/discussion
  mentions must ask or deny, never silently allow. Unlisted writes stay denied.
- **Preserve the core Git invariants.** `git add` is always rejected for DSH
  agents; commit/push require explicit authorization and feature branches;
  pushing to `master`/`main` or force-pushing is rejected; `terminal_send`
  writes are rejected; existing history is only touched through the explicitly
  allowed `commit-tree`/CAS `update-ref` exceptions.
- **Preserve the GitHub MCP invariants.** Read-only tools are allowed; only the
  documented write-tool whitelist is eligible; writes still require the
  interactive confirmation. `create_pull_request` validates head/base/title/body;
  closing a PR requires separate close authorization; unknown/future write tools
  are denied.
- **Do not overstate coverage.** This is guidance plus a hard guard on DSH tool
  calls, not an OS sandbox. Commit-message language rules and PR-template
  requirements are prompt-level rules unless CI enforces them. CI Commitlint
  enforces Conventional Commits and line lengths, but not language.
- **CI is strict.** The lint workflow runs 17 checks plus `all-checks`; see
  [CI checks](./.github/docs/ci/ci-checks.md). Fix code or docs instead of
  weakening `.lintrc`. The top-level `cspell.words` list holds project, Git
  terminology, tooling, and editor identifiers; add terms only for real
  spelling failures.
- **Add tests for behavior changes.** Policy, parser, authorization, or Git
  state changes need allow and deny boundary coverage, plus real temporary Git
  repository tests where lifecycle behavior is involved.

## Directory Structure

The tree lists every repository file (excluding `.git/`, `node_modules/`, and local temporary caches) with a brief purpose for each file.

<!-- editorconfig-checker-disable -->
```text
dsh-git-workflow-guard/
├─ .editorconfig  # EditorConfig rules: UTF-8, LF, 2-space indent; Markdown keeps trailing spaces and GPL LICENSE indentation is unchecked.
├─ .gitignore  # Git ignore rules for dependencies, caches, local build/test artifacts, environment files, and OS/IDE files.
├─ AGENTS.md  # This agent-facing repository guide and file map.
├─ CODE_OF_CONDUCT.md  # Contributor Covenant code of conduct.
├─ CONTRIBUTING.md  # Contribution guide covering local development, branch/commit flow, and PR requirements.
├─ cordis.patch.yml  # DSH bundle load declaration for this plugin.
├─ LICENSE  # GNU General Public License v3 legal text.
├─ package-lock.json  # npm lockfile for the development and lint toolchain.
├─ package.json  # npm/DSH manifest for the pure-Host bundle: exports, test script, lint tooling devDependencies, and bundle metadata.
├─ README.md  # Primary Chinese documentation; it is the functional source of truth.
├─ requirements-dev.txt  # CI Python dependency: pinned yamllint for the strict YAML lint job.
├─ requirements.txt  # CI Python dependency: pinned Semgrep for the SAST scan job.
├─ SECURITY.md  # Security policy and vulnerability reporting guidance.
├─ .github/
│  ├─ dependabot.yml  # Dependabot update config for npm, pip, and GitHub Actions.
│  ├─ PULL_REQUEST_TEMPLATE.md  # Pull request description template.
│  ├─ docs/
│  │  └─ ci/
│  │     └─ ci-checks.md  # Chinese reference for the active CI jobs and their rules.
│  ├─ ISSUE_TEMPLATE/
│  │  ├─ bug_report_en.md  # English bug report issue template.
│  │  ├─ bug_report_zh.md  # Chinese bug report issue template.
│  │  ├─ config.yml  # Issue template chooser configuration.
│  │  ├─ feature_request_en.md  # English feature request issue template.
│  │  └─ feature_request_zh.md  # Chinese feature request issue template.
│  └─ workflows/
│     ├─ lint.yml  # GitHub Actions lint workflow: 17 checks plus the all-checks summary gate.
│     └─ publish.yml  # GitHub Actions npm publish workflow triggered by v* tags using NPM_TOKEN.
├─ .lintrc/
│  ├─ data-formats/
│  │  └─ yaml/
│  │     └─ issue-config.schema.json  # JSON Schema for GitHub Issue template chooser configuration.
│  ├─ docs/
│  │  ├─ vale.ini  # Vale prose-quality configuration for Markdown documentation.
│  │  └─ markdown/
│  │     └─ .markdownlint.json  # markdownlint configuration used by CI and the VS Code Markdownlint extension.
│  ├─ frontend/
│  │  ├─ biome.json  # Strict Biome 2 lint/format configuration and file inclusion rules.
│  │  ├─ knip.json  # Knip configuration for unused files, dependencies, exports, and dead code.
│  │  ├─ javascript/
│  │  │  └─ eslint.config.js  # Strict ESLint 10 flat configuration for JavaScript sources and tests.
│  │  └─ prettier/
│  │     └─ .prettierrc  # Prettier formatting configuration shared by JS, JSON, Markdown, and YAML.
│  ├─ general/
│  │  ├─ .ls-lint.yml  # ls-lint file and directory naming rules.
│  │  ├─ .yamllint.yml  # yamllint rules used by both YAML CI jobs.
│  │  └─ cspell.json  # CSpell configuration: project/tooling word list, Markdown overrides, and gitignore-based ignores.
│  ├─ git/
│  │  └─ .commitlintrc.cjs  # Commitlint Conventional Commits rules, including strict 100-character line limits.
│  └─ security/
│     ├─ .gitleaks.toml  # Gitleaks secret-scanning rules and narrow allowlist.
│     ├─ .licensed.yml  # Licensed policy: npm dependencies only, with an allowlist of permissive licenses.
│     ├─ .semgrep.yml  # Custom multilingual Semgrep rules for JavaScript/TypeScript plus select Python, Java, Go, and Ruby checks.
│     └─ .trivyignore  # Trivy vulnerability ignore list; currently no vulnerabilities are ignored.
├─ .vscode/
│  ├─ extensions.json  # Recommended VS Code extensions.
│  └─ settings.json  # VS Code settings for schemas, cSpell, Markdown, JavaScript formatting, ESLint, and YAML.
├─ assets/
│  └─ icon.svg  # Plugin icon (shield with check mark) exported as package subpath "./icon".
├─ locale/
│  ├─ en.json  # English plugin-list and detail metadata.
│  └─ zh.json  # Chinese plugin-list and detail metadata.
├─ src/
│  ├─ index.js  # Host entry: exports inject, apply, and POLICY_ERROR.
│  └─ host/
│     ├─ authorization.js  # Reads the latest raw human message and classifies triggers, negation, questions, and rule discussion.
│     ├─ decisions.js  # Constructs allow, deny, and ask decisions with stable error identities.
│     ├─ gh-policy.js  # gh read-only allowlist and API GET-only validation.
│     ├─ git-policy.js  # Git subcommand whitelist plus branch, commit, push, and controlled plumbing validation.
│     ├─ git-state.js  # Reads branch state from .git/HEAD, checks the staging area, and validates feature branches.
│     ├─ mcp-policy.js  # GitHub MCP read-tool allowlist and write-tool authorization/confirmation mapping.
│     ├─ plugin.js  # Host apply registers the global prompt section, pre-execute ask/deny gate, and monotonic tool guard.
│     ├─ policy.js  # Tool entry dispatcher: routes MCP, shell, and non-Git tools to allow/deny/ask.
│     ├─ prompt.js  # Global rule text and system-prompt section name.
│     └─ shell-command.js  # PowerShell/Bash command segmentation, quote handling, and git/gh invocation parsing.
└─ test/
   ├─ authorization.test.mjs  # Tests explicit triggers, non-trigger completion phrases, lifecycle authorization, rename/history/graft categories, and ambiguity handling.
   ├─ gh-policy.test.mjs  # Tests gh read-only allowlist, write denials, API GET-only rules, blocked HTTP clients, and compound shell commands.
   ├─ git-policy.test.mjs  # Tests read-only Git calls, git add denial, commit/branch/rename/plumbing/push boundaries, and real temporary-repository scenarios.
   ├─ manifest.test.mjs  # Checks exports/files describe the Host-only global bundle and stay consistent.
   ├─ mcp-policy.test.mjs  # Tests MCP read tools, write triggers plus confirmation, category isolation, PR create/update validation, and ambiguous/missing authorization.
   ├─ plugin.test.mjs  # Tests apply registers prompt/pre-execute/guard hooks and exercises allow/deny/ask behavior with a mock ctx.
   └─ shell-command.test.mjs  # Tests shell tokenization, git global-option parsing (-C/-c/repo overrides), and gh/executable recognition.
```
<!-- editorconfig-checker-enable -->

## Development Commands

```bash
npm ci     # install the lint and check toolchain used by CI
npm test   # Node.js built-in node:test; no install or build step is required for tests
```
