# dev-pr-review-bot — GitHub Review App

A self-hosted TypeScript GitHub App built with **Probot**. Reviews use a configured provider API key first, otherwise existing authorized GitHub Copilot SDK access, otherwise static JavaScript/TypeScript checks. It never prompts for login or tokens. Supports manual `/ai-review` commands. **MVP, not production-hardened.**

## Features
- Reviews opened, updated, reopened, and ready-for-review PRs.
- Supports OpenAI, Anthropic, Google Gemini, and Mistral, with Copilot SDK and static-analysis fallbacks.
- Validates finding file paths and new-side diff line numbers to avoid fabricated locations.
- Publishes one updateable summary comment rather than spamming comments.
- Accepts `/ai-review` or `/qantra-review` from users with write permissions.
- Skips fork PRs by default in AI mode, and skips draft PRs and unsupported/binary files.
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
GitHub webhook → Probot (signature validation) → PR files → provider API / Copilot SDK / static selection → changed-line findings → GitHub PR summary comment.

## App configuration
`src/config.ts` exports `APP_CONFIG`. The app name and version are read from `package.json`, the single source of truth; comment headings and version footers use these values. The config also holds the target GitHub organization (`DevBuildStudio`), file limits, stable comment marker, and SVG status image URLs (info, warning, error, success, AI review, static review).

PR comments use Markdown images from GitHub's public [Primer Octicons](https://github.com/primer/octicons) assets, with alternative text and readable status/severity labels. They do not embed inline SVG or data URIs. Image display depends on GitHub's image proxy and asset availability; the text remains meaningful without images. Logs use plain-text status labels, not images.

Changing the package name does not register or rename the GitHub App. Register the `dev-pr-review-bot` slug separately, subject to availability. Publishing the source repository and installing the app on a separate test repository are separate steps.

Local TypeScript imports omit file extensions. TypeScript uses bundler module resolution, and development/production execution uses `tsx`; `npm run build` checks types without emitting JavaScript.

Prettier settings live in `.prettierrc.json`: single quotes, semicolons, two-space indentation, a 100-character print width, trailing commas, and LF line endings. `npm run format` applies them; `npm run format:check` reports formatting differences without changing files.

## LLM providers
The provider registry and API adapters live in `src/llm.ts`. These are curated model examples, not a live availability list. The first model is the default; set `LLM_MODEL` to use another model available to your account, including models not listed here.

| `LLM_PROVIDER` | Key variable | Model examples (default first) |
|---|---|---|
| `openai` | `OPENAI_API_KEY` | `gpt-4.1-mini`, `gpt-4.1` |
| `anthropic` | `ANTHROPIC_API_KEY` | `claude-sonnet-4-5`, `claude-haiku-4-5` |
| `gemini` | `GEMINI_API_KEY` | `gemini-2.5-flash`, `gemini-2.5-pro` |
| `mistral` | `MISTRAL_API_KEY` | `mistral-small-latest`, `mistral-large-latest` |

- No keys: attempt existing Copilot SDK access, then static analysis if that access is unavailable.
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

Review sessions have no tools, repository configuration discovery, file hooks, skills, memory, or cross-session store. The runtime cannot execute PR code. App private keys and other credential environment variables are not passed into the runtime. Missing runtime/authentication, denied access, unavailable models, connection failures, or timeouts cause an explicitly labeled static fallback with a reason in the comment and logs. Invalid review output and unexpected SDK failures fail the review rather than masquerading as a successful AI review.

For organization-owned GitHub Actions workflows, the action passes the automatic workflow token only to the SDK; PR comments still authenticate as the installed App. To permit Copilot requests, the **caller workflow** must grant `copilot-requests: write` alongside `contents: read`, and the organization must enable **Allow use of Copilot CLI billed to the organization**. No additional login or personal-token secret is requested. The example below leaves this additional permission ungranted; if access is unavailable, the bot reports static fallback. See [GitHub's Actions guidance](https://docs.github.com/en/copilot/how-tos/copilot-cli/use-copilot-cli-in-actions).

Local Copilot authentication is not transferred to GitHub-hosted runners. An enterprise-host token such as a `microsoft.ghe.com` `GHE_TOKEN` must not be copied into a GitHub.com workflow to work around an organization policy. The action does not read or forward `GHE_TOKEN`; with organization Copilot access disabled, it retains the static fallback and reports that no LLM model was used.

## Static-only review
Static mode fetches supported files at the PR head commit and lints their text with bot-owned ESLint rules. It never checks out code, installs PR dependencies, executes PR code, or loads repository ESLint configuration. Inline ESLint directives cannot override bot rules. Only findings on added/modified lines are retained.

Supports `.js`, `.jsx`, `.cjs`, `.mjs`, `.ts`, `.tsx`, `.cts`, and `.mts`. Dependency/output directories (`node_modules`, `vendor`, `dist`, `build`, `coverage`), minified JavaScript, deleted files, and unsupported formats are skipped. Supported files larger than 1 MiB or with parsing errors fail the review explicitly.

The limited rule set checks constant conditions/expressions, duplicate branches/keys/cases/arguments, unreachable code, unsafe `finally`, `NaN` comparisons, and invalid `typeof` comparisons. This is not type-aware analysis, a security scanner, or test execution. Reports identify static mode and coverage; zero findings do not mean the whole PR is correct. `ENABLE_SECURITY_REVIEW` and `ENABLE_TEST_REVIEW` affect the AI prompt only.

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
```

Pin the action to a reviewed full commit SHA. This workflow deliberately does not check out the PR, run its code, load its configuration, or install its dependencies. The action installs only its own pinned bot dependencies, with lifecycle scripts disabled. `pull_request_target` is privileged; do not add untrusted PR checkout or execution steps.

This pilot requires a workflow in each participating repository; installing the App alone does not activate it. Leave webhooks disabled when using only this workflow, to avoid duplicate reviews. Configure Contents: Read, Pull requests: Read and write, and Issues: Write. Approve permission changes on existing installations before rerunning a failed review. Native inline reviews are not implemented yet.

### Email notifications
Comments are authored by the installed App (for example, `devbuildstudio-bot[bot]`). GitHub handles notifications; this action does not send email directly. Subscribe to the test PR, and enable email for participating/watching notifications in your [GitHub notification settings](https://github.com/settings/notifications). Actual email delivery depends on each recipient's settings and GitHub delivery; confirm it in the recipient's inbox. A custom sender address requires a separate email provider.

## Privacy and security
**Important:** AI mode transmits source code diffs to the configured provider or GitHub Copilot. Static analysis itself does not send source to an LLM; a Copilot timeout or access denial can occur after an AI request was attempted. For no AI transmission at all, unset provider keys and set `ENABLE_COPILOT_REVIEW=false`. Obtain repository/organization approval before enabling AI on proprietary code. Store private keys and API keys only in environment secrets, not in source control. Restrict GitHub App installation to selected repositories. Webhook signatures are verified by Probot. Untrusted PR text is explicitly treated as data in the model prompt; this mitigates but does not eliminate prompt injection. Fork code is never sent to either AI backend unless `ALLOW_FORK_REVIEWS=true`; isolated static text analysis permits fork PRs. Findings are suggestions, not enforcement gates. The app does not execute arbitrary PR code or apply changes.

## Current limitations / next steps
- Findings appear in a PR summary table, **not** native inline review threads.
- No persistent queue, retries, rate limiting, metrics dashboard, or distributed locking; use a production job queue for multi-instance deployments.
- Very large diffs are truncated; files without text patches are skipped.
- No automatic code changes, autonomous fixes, or GitHub Check Runs yet.
- Custom endpoints must implement the selected provider's API format. OpenAI-compatible endpoints must support JSON response mode.
- No automatic Semgrep/Reviewdog integration yet. Run these as separate CI checks initially.
- Verify GitHub App permission settings and webhook path against the installed Probot version before public deployment.

## Suggested roadmap
1. Inline review threads and Check Runs with severity thresholds.
2. Separate deterministic security agent using Semgrep SARIF and test agent using Playwright artifacts.
3. Queue, durable review runs, audit logging, and per-repo policy YAML.
4. Human-approved fix agent creating a branch and PR.
5. Next.js dashboard with runs, agent logs, token spend, and reviewer feedback.
