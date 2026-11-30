# dev-pr-review-bot — GitHub Review App

A self-hosted TypeScript GitHub App built with **Probot**. Every review runs static code checks followed by static JSX/template accessibility checks. Optional source-only AI analysis runs separate code and accessibility passes using bundled and approved external skill/agent instructions through a configured provider API key or existing authorized GitHub Copilot SDK access. If Copilot is unavailable, the deterministic results remain. It never prompts for login or tokens. **MVP, not production-hardened.**

## Features

- Reviews opened, updated, reopened, and ready-for-review PRs.
- Always runs bot-owned ESLint code checks, then `eslint-plugin-jsx-a11y` accessibility checks.
- Adds parser-backed, limited HTML/Vue/Svelte template accessibility checks without executing components.
- Supports OpenAI, Anthropic, Google Gemini, and Mistral, with Copilot SDK fallback for optional AI.
- Loads bundled `SKILL.md` and custom-agent profiles, plus explicitly configured, commit-pinned GitHub plugin sources.
- Validates finding file paths and new-side diff line numbers to avoid fabricated locations.
- Publishes one updateable summary comment rather than spamming comments.
- Checks the current PR head before analysis and publication; ignores superseded, closed, or draft PR results.
- Matches the summary to the authenticated App identity; duplicate App-owned summaries are errors.
- Redacts recognized credential patterns from model inputs and rendered findings; escapes untrusted Markdown/mentions.
- Offers opt-in informational code and accessibility Check Runs, disabled by default.
- Accepts `/ai-review` or `/qantra-review` from users with write permissions.
- Keeps static checks for fork PRs but blocks AI transmission unless explicitly enabled. Skips draft PRs and unsupported/binary files.
- Limits diff context, number of files and findings.
- Suggests Playwright tests, selector/POM improvements and security checks when relevant.

## Setup

1. `npm install`; copy `.env.example` to `.env`.
2. On GitHub, navigate to **Settings → Developer settings → GitHub Apps → New GitHub App**.
3. Set webhook URL to `https://YOUR_HOST/api/github/webhooks` (the Probot default). Generate a strong webhook secret and download an App private key.
4. Set permissions: **Pull requests: Read and write**, **Issues: Write**, **Contents: Read**, **Metadata: Read**. The live pilot received HTTP 403 when posting PR comments with Pull requests set to Read-only. After changing App permissions, approve the change on the existing installation. For `/ai-review` permission checks, also set **Administration: Read** only if required by your installation's permission API; use the least privilege that works. Subscribe to **Pull request** and **Issue comment** events.
5. Set `APP_ID`, `PRIVATE_KEY` (PEM string with escaped newlines), and `WEBHOOK_SECRET` in `.env`. Configure a provider below, or reuse existing Copilot access. For guaranteed static-only reviews, leave provider keys unset and set `ENABLE_COPILOT_REVIEW=false`.
6. `npm run dev`; expose port 3000 through a public HTTPS tunnel for development. Configure webhook URL to match the exposed endpoint.
7. Install the App on a **test repository** and open a PR. To trigger a manual review, comment `/ai-review` as a repository writer.

## Commands

```bash
npm install
npm run build
npm test
npm run dev
npm run format:check
# Apply formatting explicitly:
# npm run format
# or
# docker build -t qantra-review .
# docker run --env-file .env -p 3000:3000 qantra-review
```

## Architecture

GitHub webhook or trusted Actions dispatch → existing Probot handler → immutable-head file text → static code checks → static JSX/template accessibility checks → optional skill-guided AI code pass → optional skill-guided AI accessibility pass → validated/deduplicated changed-line findings → head recheck → one GitHub App PR summary comment.

No dashboard, database, OAuth flow, persistent worker, or new hosting service is required.

## Skill and agent instructions

Bundled profiles live in `.github/skills/<name>/SKILL.md` and `.github/agents/*.agent.md`.
The loader also recognizes external `agents/*.md` profiles and `AGENTS.md` repository instructions.
Skills require YAML frontmatter with `name` and `description`; custom agents require mapping
frontmatter, with an optional name. Agent files and skills are different formats, not a special
case-insensitive root `agent.MD` convention. See [GitHub's customization reference](https://docs.github.com/en/copilot/reference/customization-cheat-sheet)
and [VS Code custom agents](https://code.visualstudio.com/docs/agent-customization/custom-agents).

Set trusted operator configuration in `REVIEW_PLUGINS`, or use the Action's `review-plugins` input:

```json
[
  {
    "repository": "YOUR_ORG/YOUR_PLUGIN_REPO",
    "ref": "REPLACE_WITH_REVIEWED_40_CHARACTER_COMMIT_SHA",
    "root": "plugins/accessibility",
    "stage": "accessibility"
  }
]
```

Replace the placeholder with an actual full commit SHA. Branches and tags are rejected.
`stage` is `code` or `accessibility`; `root` is optional and restricts discovery to that subtree.
Use narrow roots containing only profiles approved for this review task. The loader reads
Markdown from GitHub APIs at the pinned commit, not a checkout. It never installs the plugin.
Public sources need API reachability; private sources require the existing App installation to
have Contents access. This feature does not request another login or token.

The limits are four sources, 20 total profiles including bundled profiles, 32 KiB per profile,
128 KiB combined profile text, and 10,000 tree entries. Truncated trees, symlinks, malformed YAML,
unsafe paths, missing configured profiles, permission errors, and exceeded limits fail explicitly.
No configured profile is silently dropped. Environment/Action configuration and bundled profiles
come from the trusted bot deployment, never the PR head or the reviewed repository's configuration.
Changes to this bot's own profiles take effect only when deploying that trusted bot revision.

This is **instruction-format support**, not a full native Copilot plugin runtime. The bot supplies
approved Markdown bodies as AI review criteria, preserving its own JSON contract and tool denial.
Agent tool/model/MCP settings, hooks, scripts, companion resources, and delegation are not executed.
Configured roots/stages select the guidance; native `applyTo` matching and nested `AGENTS.md`
scope inheritance are not implemented.
External Markdown does not automatically become deterministic checks. With no AI access, the
bundled deterministic rules still run and external guidance is labeled **not run**.
Supporting files and runtime-dependent skills require a separate, explicitly approved implementation.

PR comments distinguish static rules from AI-assisted findings, show per-stage counts, list the
instruction profiles and external commit refs, and retain provider/model attribution. A generic
loader is tested with mocked GitHub responses and a live, commit-pinned skill/agent fixture
in the test repository. An arbitrary third-party plugin has not been validated.

Each AI pass receives only profiles configured for that stage. Up to two inference requests are
made per review, which can increase latency and usage charges. The actual provider/model and
completed, unavailable, or skipped state are recorded per pass. A denied Copilot code pass avoids
another access attempt for the accessibility pass; if access becomes unavailable only on the
second pass, the first pass and all deterministic results remain.

Findings retain their rule ID and validated model-cited profile IDs. Unsupported profile IDs,
wrong-stage categories, non-added lines, and locations outside the supplied AI context are rejected;
rejection counts are visible. Duplicate locations are merged only when the category and rule ID
or normalized title also match. Static evidence is retained when AI corroborates it; unrelated
issues on the same line are not merged. Listed instruction profiles mean supplied guidance,
not proof that an LLM followed every instruction.

Each AI pass also receives at most 100 validated static findings from its disclosed
stage/context, with rule IDs to cite when independently corroborating an issue.
This improves overlap merging without treating every same-line observation as a duplicate.

## App configuration

`src/config.ts` exports `APP_CONFIG`. The app name and version are read from `package.json`, the single source of truth; comment headings and version footers use these values. The config also holds the target GitHub organization (`DevBuildStudio`), file limits, stable comment marker, and SVG status image URLs (info, warning, error, success, AI review, static review).

PR comments use Markdown images from GitHub's public [Primer Octicons](https://github.com/primer/octicons) assets, with alternative text and readable status/severity labels. They do not embed inline SVG or data URIs. Image display depends on GitHub's image proxy and asset availability; the text remains meaningful without images. Logs use plain-text status labels, not images.

Changing the package name does not register or rename the GitHub App. Register the `dev-pr-review-bot` slug separately, subject to availability. Publishing the source repository and installing the app on a separate test repository are separate steps.

Local TypeScript imports omit file extensions. TypeScript uses bundler module resolution, and development/production execution uses `tsx`; `npm run build` checks types without emitting JavaScript.

Prettier settings live in `.prettierrc.json`: single quotes, semicolons, two-space indentation, a 100-character print width, trailing commas, and LF line endings. `npm run format` applies them; `npm run format:check` reports formatting differences without changing files.

## LLM providers

The provider registry and API adapters live in `src/llm.ts`. These are curated model examples, not a live availability list. The first model is the default; set `LLM_MODEL` to use another model available to your account, including models not listed here.

| `LLM_PROVIDER` | Key variable        | Model examples (default first)                 |
| -------------- | ------------------- | ---------------------------------------------- |
| `openai`       | `OPENAI_API_KEY`    | `gpt-4.1-mini`, `gpt-4.1`                      |
| `anthropic`    | `ANTHROPIC_API_KEY` | `claude-sonnet-4-5`, `claude-haiku-4-5`        |
| `gemini`       | `GEMINI_API_KEY`    | `gemini-2.5-flash`, `gemini-2.5-pro`           |
| `mistral`      | `MISTRAL_API_KEY`   | `mistral-small-latest`, `mistral-large-latest` |

- No keys: after deterministic checks, attempt existing Copilot SDK access; retain deterministic results if that access is unavailable.
- One provider key: select that provider automatically.
- Multiple provider keys: require `LLM_PROVIDER`; ambiguous configuration is an error.
- An explicitly selected provider without its key is an error, not a static fallback.
- API/network/JSON failures are logged and fail the review; they never silently switch modes.
- `LLM_BASE_URL` optionally overrides the selected provider's API root, including the version path. Remove any old OpenAI URL override when switching providers. It must support the selected provider's API format.
- Legacy `LLM_API_KEY` still selects OpenAI-compatible chat completions by default. With an explicit `LLM_PROVIDER`, it supplies that provider's key. A provider-specific key takes precedence.
- Existing `LLM_MODEL` overrides apply to whichever provider is selected; remove stale overrides when changing providers.

For example:

```dotenv
MISTRAL_API_KEY=your-own-key
LLM_MODEL=mistral-small-latest
```

Provider usage is billed to the supplied credentials. The app does not supply free LLM inference.

## Copilot SDK fallback

`src/copilot.ts` owns SDK loading, access checks, live model discovery, restricted review sessions, and runtime cleanup. Provider keys always take priority and bypass the SDK. With no provider key, the SDK reuses existing local Copilot/CLI authentication, including an already authenticated GitHub CLI account. It never starts login, asks for a PAT or `GHE_TOKEN`, or opens an authentication flow. Existing authentication does not guarantee a Copilot entitlement.

Set `COPILOT_MODEL` to an enabled model ID returned by the account's live catalog, or leave it unset to use the SDK default. PR comments display the provider and model used: Copilot reports the root assistant's usage model, or the runtime's current model when usage metadata is unavailable, rather than labeling it "SDK default". API-provider reviews show their configured model ID. Static reviews explicitly show **Model used: None (static analysis only)**. Access depends on the account and organization policy, not every advertised model. Copilot usage can incur account or organization charges.

Review sessions have no tools, repository configuration discovery, file hooks, automatic SDK skill discovery, memory, or cross-session store. The bot supplies only its explicitly loaded instruction text in the review prompt; it does not enable native plugin execution. The runtime cannot execute PR code. App private keys and other credential environment variables are not passed into the runtime. Missing runtime/authentication, denied access, unavailable models, connection failures, or timeouts leave the deterministic results with an explicit reason in the comment and logs. Invalid review output and unexpected SDK failures fail the review rather than masquerading as successful AI analysis.

For organization-owned GitHub Actions workflows, the action passes the automatic workflow token only to the SDK; PR comments still authenticate as the installed App. To permit Copilot requests, the **caller workflow** must grant `copilot-requests: write` alongside `contents: read`, and the organization must enable **Allow use of Copilot CLI billed to the organization**. No additional login or personal-token secret is requested. The example below leaves this additional permission ungranted; if access is unavailable, the bot reports static fallback. See [GitHub's Actions guidance](https://docs.github.com/en/copilot/how-tos/copilot-cli/use-copilot-cli-in-actions).

Local Copilot authentication is not transferred to GitHub-hosted runners. An enterprise-host token such as a `microsoft.ghe.com` `GHE_TOKEN` must not be copied into a GitHub.com workflow to work around an organization policy. The action does not read or forward `GHE_TOKEN`; with organization Copilot access disabled, it retains the static fallback and reports that no LLM model was used.

## Static code and left-shift accessibility review

Both deterministic stages run before optional AI. Supported files are fetched once at the PR head commit and their text is reused for both stages. The bot never checks out code, installs PR dependencies, executes PR code, or loads repository ESLint configuration. Inline ESLint directives cannot override either rule set. Only findings on added/modified lines are retained.

The code stage supports `.js`, `.jsx`, `.cjs`, `.mjs`, `.ts`, `.tsx`, `.cts`, and `.mts`.
The accessibility stage additionally supports `.html`, `.htm`, `.vue`, and `.svelte` templates.
Dependency/output directories (`node_modules`, `vendor`, `dist`, `build`, `coverage`), minified JavaScript, deleted files, and unsupported formats are skipped. Supported files larger than 1 MiB or with parsing errors fail the review explicitly.

The limited rule set checks constant conditions/expressions, duplicate branches/keys/cases/arguments, unreachable code, unsafe `finally`, `NaN` comparisons, and invalid `typeof` comparisons. This is not type-aware analysis, a security scanner, or test execution. Reports identify static mode and coverage; zero findings do not mean the whole PR is correct. `ENABLE_SECURITY_REVIEW` and `ENABLE_TEST_REVIEW` affect the AI prompt only.

The following accessibility rules inspect JSX in the supported source formats:
`alt-text`, `anchor-has-content`, `aria-props`, `aria-proptypes`, `aria-role`,
`role-has-required-aria-props`, `label-has-associated-control`,
`click-events-have-key-events`, and `no-static-element-interactions`.
Rule IDs in comments use the `jsx-a11y/` prefix. Code-stage findings are listed first; if
`MAX_FINDINGS` limits the table, full per-stage detected counts and an omitted count remain visible.

HTML, Vue SFC, and Svelte templates additionally have a deliberately limited parser-backed
check, `template-a11y/img-alt`, for native images missing text alternatives.
Decorative, hidden, and statically named images are excluded; alternative-text quality is not assessed.
This is not the full JSX rule set and does not analyze component implementations or
execute script blocks. Dynamic bindings, spread attributes, and other uncertain patterns are
skipped with scope limitations rather than assumed invalid. External/non-HTML Vue templates,
Svelte snippets/special elements, foreign namespaces, and custom-renderer modes are outside scope.
Parser diagnostics fail explicitly, but tolerant HTML/Svelte recovery is not exhaustive
syntax validation.

CSS, runtime accessible names, browser focus behavior,
computed contrast, reflow, and assistive-technology output are not verified. These limitations
remain visible even when AI reports no findings. This is a left-shift source scan, not a WCAG
conformance certification.

Full stage counts remain available when `MAX_FINDINGS` limits the table. Missing/incomplete
patches, AI context truncation, invalid AI findings, and oversized-comment truncation are
explicit limitations, not clean-review signals. Comment text is bounded to 60,000 characters.

### Optional informational Check Runs

Set `ENABLE_CHECK_RUNS=true` on a server, or pass `enable-check-runs: 'true'` to the composite Action.
First grant the registered GitHub App **Checks: Read and write** and approve that permission on
the installation. This feature does not grant itself permissions; permission/API errors fail
explicitly. It is off by default and needs no additional personal token.

The bot creates or reuses two App-owned checks for the PR/head: code and accessibility.
Both begin in progress. Completed reviews and incomplete/error reviews use **neutral** conclusions,
with distinct output explaining the result. Superseded work is **cancelled**. These checks are
informational, not success certifications or intended required merge gates; workflow failures
still propagate normally. No automatic branch-protection changes are made.

Before posting the summary the bot rechecks the head/open/draft state. This narrows the
publication race but cannot make GitHub's separate read/write requests atomic. Existing
in-process locking coalesces concurrent deliveries into a latest-head rerun, but is not a
distributed queue; use trusted Actions concurrency controls for
multi-run orchestration.

## GitHub Actions pilot (no webhook server)

The composite action runs the same review handler on a GitHub-hosted runner and authenticates as your registered GitHub App. Install the App on the target repository. Store its private key as the repository Actions secret `APP_PRIVATE_KEY`, and its numeric App ID as the repository Actions variable `APP_ID`. Never put the key in workflow YAML, commit it, or send it in chat.

Add a workflow on the target repository's default branch:

```yaml
name: Bot PR Review
on:
  pull_request_target:
    types: [opened, synchronize, reopened, ready_for_review]
  workflow_dispatch:
    inputs:
      pull_request:
        description: PR number to review
        required: true
        type: number
permissions:
  contents: read
jobs:
  review:
    runs-on: ubuntu-latest
    steps:
      - uses: DevBuildStudio/dev-pr-review-bot@REPLACE_WITH_FULL_COMMIT_SHA
        with:
          app-id: ${{ vars.APP_ID }}
          private-key: ${{ secrets.APP_PRIVATE_KEY }}
          pull-request: ${{ inputs.pull_request }}
          # Optional: approved, commit-pinned plugin source array (default: []).
          # review-plugins: '[{"repository":"YOUR_ORG/PLUGIN","ref":"FULL_40_CHARACTER_COMMIT_SHA","root":"plugins/a11y","stage":"accessibility"}]'
          # Enable only after approving Checks: Read and write on the App/installation.
          # enable-check-runs: 'true'
```

Pin the action to a reviewed full commit SHA. This workflow deliberately does not check out the PR, run its code, load its configuration, or install its dependencies. The action installs only its own pinned bot dependencies, with lifecycle scripts disabled. `pull_request_target` is privileged; do not add untrusted PR checkout or execution steps.

This pilot requires a workflow in each participating repository; installing the App alone does not activate it. Leave webhooks disabled when using only this workflow, to avoid duplicate reviews. Configure Contents: Read, Pull requests: Read and write, and Issues: Write. Approve permission changes on existing installations before rerunning a failed review. Native inline reviews are not implemented yet.

### Email notifications

Comments are authored by the installed App (for example, `devbuildstudio-bot[bot]`). GitHub handles notifications; this action does not send email directly. Subscribe to the test PR, and enable email for participating/watching notifications in your [GitHub notification settings](https://github.com/settings/notifications). Actual email delivery depends on each recipient's settings and GitHub delivery; confirm it in the recipient's inbox. A custom sender address requires a separate email provider.

## Privacy and security

**Important:** AI mode transmits source code diffs to the configured provider or GitHub Copilot. Static analysis itself does not send source to an LLM; a Copilot timeout or access denial can occur after an AI request was attempted. For no AI transmission at all, unset provider keys and set `ENABLE_COPILOT_REVIEW=false`. Obtain repository/organization approval before enabling AI on proprietary code. Store private keys and API keys only in environment secrets, not in source control. Restrict GitHub App installation to selected repositories. Webhook signatures are verified by Probot. Untrusted PR text is explicitly treated as data in the model prompt; this mitigates but does not eliminate prompt injection. Fork code is never sent to either AI backend unless `ALLOW_FORK_REVIEWS=true`; isolated static text analysis permits fork PRs. Findings are suggestions, not enforcement gates. The app does not execute arbitrary PR code or apply changes.

Recognized PEM private keys, common GitHub/API/AWS token shapes, authorization values,
and common secret assignments are redacted before prompt truncation and at report-text boundaries.
This pattern-based protection is not a complete secret scanner or a guarantee against disclosure.
Keep secrets out of source and authorize the provider for the repository's data regardless.

## Current limitations / next steps

- Findings appear in a PR summary table, **not** native inline review threads.
- No persistent queue, retries, rate limiting, metrics dashboard, or distributed locking; use a production job queue for multi-instance deployments.
- Very large diffs are truncated; files without text patches are skipped.
- No automatic code changes or autonomous fixes. Optional Check Runs are informational only.
- Custom endpoints must implement the selected provider's API format. OpenAI-compatible endpoints must support JSON response mode.
- No automatic Semgrep/Reviewdog integration yet. Run these as separate CI checks initially.
- Verify GitHub App permission settings and webhook path against the installed Probot version before public deployment.

## Suggested roadmap

1. Select and validate the first real external skill/plugin repository.
2. Expand static accessibility support for approved frameworks beyond JSX.
3. Add optional Check Runs or inline reviews without replacing the existing App/Actions flow.
4. Improve stale-head protection and Actions concurrency while retaining one summary comment.
