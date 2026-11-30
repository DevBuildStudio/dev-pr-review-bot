# Feature gaps compared with qantra-bot

Date: 2026-11-30

## Approved ten-feature delivery

This section tracks the current implementation rather than the older comparison
snapshot below. The Probot/Actions hosting and App-authored summary stay unchanged.

| #   | Feature                      | Implementation scope                                                                                                                             |
| --- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Hybrid rules and AI          | Code rules and accessibility rules always run before optional AI.                                                                                |
| 2   | Bundled skills/agents        | Trusted deployed profiles supply stage-specific review instructions.                                                                             |
| 3   | External plugins             | Configurable, immutable-commit GitHub Markdown loading; fixtures verify the generic path. A real plugin source has not yet been selected/tested. |
| 4   | Dedicated AI accessibility   | Separate sequential code and accessibility requests, profiles, state, and actual model attribution.                                              |
| 5   | Broader static accessibility | JSX rules plus a limited parser-backed HTML/Vue/Svelte template rule set; dynamic/runtime uncertainty is reported.                               |
| 6   | Secret redaction             | Recognized credential patterns removed from prompts and report text; not a complete secret scanner.                                              |
| 7   | Stale-head protection        | Head/open/draft checks before analysis and immediately before comment publication.                                                               |
| 8   | Exact comment ownership      | Authenticated App ID/slug matching; duplicate App summaries fail explicitly.                                                                     |
| 9   | Unified evidence             | Conservative overlap deduplication, rule/model/validated skill citations, rejected findings and partial-scope notes.                             |
| 10  | Optional Check Runs          | Separate head-bound code/a11y checks, neutral or cancelled, disabled until explicitly enabled with approved App permissions.                     |

Validation: the TypeScript build and all 106 tests passed. The independent
integration review found a redaction-before-truncation defect; it was repaired
and covered by a credential-boundary regression.

Live pilot validation in [the test repository](https://github.com/DevBuildStudio/dev-pr-review-bot-test):

- PR 1 reported the expected correctness issue; PR 2 reported zero findings.
- PR 3 reported four missing-image findings across JSX, HTML, Vue and Svelte,
  with no findings on the four decorative-image controls.
- Original App comment IDs were preserved on existing PRs. Commit-pinned external
  skill and custom-agent fixture discovery succeeded through the GitHub API.
- Both real local Copilot passes completed using `claude-sonnet-5.5`. Accessibility
  findings cited the external skill and merged with static rule evidence into four
  findings. Static evidence is supplied as bounded reference material for corroboration.
- Hosted Actions correctly retained static results because Copilot access/policy
  denied inference. Local authentication was not transferred to the runner.
- Optional Check Runs stayed disabled; live Checks publication and arbitrary
  third-party plugin compatibility are not established by these tests.

The HTML/Vue/Svelte extension currently checks native image alternatives only
(`template-a11y/img-alt`), not the full JSX rule set. Dynamic/uncertain patterns
are explicitly limited; no runtime accessibility certification is implied.

The feature candidate is published for review and pinned in the test repository,
not merged or broadly deployed. This is not proof of native plugin execution.
No external plugin scripts, tools, or hooks run. Runtime WCAG
verification and distributed orchestration remain out of scope.

## Primary requirement: skill-driven PR review and left-shift accessibility

The approved priority is a changed-file review bot that runs deterministic code
checks, then deterministic accessibility checks, with optional source-only AI
guided by bundled and approved external skill/agent instructions. This supersedes
the earlier recommendation to treat combined static/AI analysis as optional later work.

The initial skill-driven implementation added:

- Bundled `SKILL.md` profiles and Copilot-style `.agent.md` instructions.
- A generic GitHub plugin loader using operator-approved repositories and immutable
  commit refs, with file/count/byte limits and explicit configuration errors.
- Always-run ESLint correctness checks followed by static JSX accessibility checks.
- Optional instruction-guided AI through the existing provider/Copilot adapters,
  retaining deterministic results when Copilot is unavailable.
- Changed-line filtering, per-stage counts, static/AI labels, profile/source
  attribution, and explicit runtime/browser/assistive-technology limitations.

Generic-loader verification uses fixture GitHub responses and a live controlled
external fixture in the test repository. No third-party plugin was selected.
Arbitrary plugin scripts, resources, hooks,
tools/MCP configuration, or native agent workflows are not executed; external
Markdown alone cannot create a new deterministic rule.

See [setup and supported formats](./README.md#skill-and-agent-instructions).
The reference comparison below records the earlier `8fc6159` baseline; its
current-state descriptions and priorities should be read as that snapshot.

## Architecture boundary

**Keep the basic bot architecture that we tested.** This is a comparison and a candidate backlog, not approval to replace the application or implement the reference stack.

The hosting and publication architecture remains; the review stages now become:

```text
GitHub PR event / authorized command / Actions dispatch
  -> existing Probot review handler and GitHub App authentication
  -> GitHub API diffs
  -> deterministic code checks -> deterministic JSX accessibility checks
  -> optional skill-guided provider API / existing Copilot SDK analysis
  -> validated changed-line findings
  -> one updateable PR summary comment
```

Optional AI selects a configured provider first, otherwise Copilot. An error from
a configured API provider remains explicit; it does not silently switch backends.
Unavailable Copilot leaves the deterministic results and a reason.

Preserve:

- The webhook-free GitHub Actions pilot and the existing Probot webhook option.
- App-authored comments, their stable marker, and one comment per PR.
- Separate GitHub App and Copilot credentials.
- Provider/model disclosure and deterministic results when Copilot is unavailable.
- No login/token prompts, PR checkout, PR dependency installation, PR code execution, or model tools.
- Fork privacy controls and analysis of static file content at the immutable PR head SHA.

Do not introduce Fastify, React, OAuth sign-in, SQLite, a persistent worker, or a separate hosting requirement just to match the reference.

Current entry points: [Actions runner](./src/actions.ts), [Probot handler](./src/app.ts), [review pipeline](./src/review.ts), [Copilot adapter](./src/copilot.ts).

## Comparison baseline

- Current app: local branch `fix/copilot-static-fallback-log`, commit `8fc6159`. This includes the repair/model-reporting candidate; it is not a claim that the candidate has merged into `main`.
- Reference: the local sibling folder `D:\github\qantra-bot`. It was not a Git worktree when inspected, so no reference commit could be recorded.
- "Implemented in reference" means a source implementation and reachable call path were inspected. Tests were read where relevant; the reference app, OAuth flow, Ollama service, Docker deployment, and browser UI were not run for this report.
- Links beginning with `../qantra-bot/` point to the local sibling folder. They require that folder and are not links to a published reference repository.

## 1. Useful additions that fit our existing bot

These are gaps in behavior or reporting that can be addressed inside the current handlers and adapters. None requires adopting the reference server or dashboard.

| Priority | Additional reference feature                                                                                                                                                                                                                              | What our app currently has                                                                                                                                                                                                                                                                         | Architecture-preserving adoption                                                                                                                                                                                              |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1       | Credential-pattern redaction before AI transmission and before report publication. See [redaction helpers](../qantra-bot/src/security.ts#L34) and [Ollama input/output handling](../qantra-bot/src/review.ts#L93).                                        | The Copilot adapter strips credential environment variables from its runtime, but [prompt construction](./src/review.ts#L40) does not redact credential-like text embedded in a PR diff. These are different protections.                                                                          | Add a shared text-redaction helper at the existing AI and publication boundaries. Preserve filenames and line numbers. Redaction is defense-in-depth, not a guarantee that every secret is recognized.                        |
| P1       | Broader Markdown escaping and suppression of active mentions. See [markdownText](../qantra-bot/src/security.ts#L41).                                                                                                                                      | The [comment renderer](./src/review.ts#L141) escapes table pipes and some newlines, but has no comparable shared escaping/redaction helper for finding text, paths, summaries, or test recommendations.                                                                                            | Harden the existing renderer without changing the table layout, App identity, or comment marker. Keep code locations readable and avoid unwanted mentions from untrusted text.                                                |
| P1       | Recheck the PR head before publishing; cancel superseded work. See the [worker's head checks](../qantra-bot/src/worker.ts#L23).                                                                                                                           | [reviewPR](./src/app.ts#L9) fetches PR metadata once and pins static content to that SHA, but does not re-fetch the head after analysis and before posting.                                                                                                                                        | Add a final GitHub API check in the existing handler. If the head changed or the PR closed, do not publish the stale result. No database or worker is needed.                                                                 |
| P1       | Explicit partial reports for missing/incomplete patches, file/byte limits, and finding limits. See [selectFiles](../qantra-bot/src/review.ts#L56), [review](../qantra-bot/src/review.ts#L130), and [report formatting](../qantra-bot/src/review.ts#L180). | We report omitted files and label static fallback. However, [buildPrompt](./src/review.ts#L40) slices the diff budget without carrying a structured truncation reason into the comment. The AI path returns `skipped: 0` for files passed to it even when the prompt budget excludes some content. | Carry scope counts and reasons through the existing review result and renderer. Clearly distinguish complete scope, limited scope, and static-only scope. Preserve the chosen fallback policy and explicit provider failures. |
| P1       | Match publication targets to the exact App identity and detect duplicate matches. See [publishComment](../qantra-bot/src/github.ts#L175).                                                                                                                 | Our handler checks the stable marker and `user.type === 'Bot'`, rather than the specific App identity. It takes the first matching comment.                                                                                                                                                        | Verify ownership against our App identity and handle duplicates explicitly. Keep our one-comment-per-PR marker; do not copy the reference's per-run comment strategy.                                                         |
| P2       | Deterministic diff heuristics for credential-like strings, `eval`, HTML injection boundaries, missing image alternatives, wildcard dependency versions, and TODO/FIXME markers. See [ruleReview](../qantra-bot/src/review.ts#L24).                        | Our trusted [ESLint configuration](./src/review.ts#L53) checks a different set of JavaScript/TypeScript correctness rules. Security is already an AI category, but these additional deterministic checks are absent.                                                                               | Add selected rules to the existing review module, with changed-line filtering and focused tests. Keep ESLint; do not replace it with weaker regular expressions. Label heuristic matches as review candidates.                |
| P2       | First-class accessibility, documentation, and dependency categories. See [contracts](../qantra-bot/src/contracts.ts#L1) and the [review prompt](../qantra-bot/src/review.ts#L93).                                                                         | Our finding categories are `bug`, `security`, `testing`, and `maintainability`. The prompt already includes security and test guidance, but not those three additional category contracts.                                                                                                         | Extend the existing types, validation, prompt, renderer, and tests together if these categories are approved. No agent framework or separate specialist services are required.                                                |
| P2       | Findings identify their source as `rule` or `ai`. See [Finding](../qantra-bot/src/contracts.ts#L4).                                                                                                                                                       | We disclose the overall review backend and model. Individual findings have no source field because the current flow chooses one backend for the review.                                                                                                                                            | Add source labels if supplemental deterministic checks are introduced alongside AI. Do not remove the provider/model fields we already have.                                                                                  |
| P2       | Rules and AI run in the same review, with deterministic results retained when AI is unavailable. See [review](../qantra-bot/src/review.ts#L130).                                                                                                          | Our [routing](./src/review.ts#L90) intentionally chooses provider API, Copilot, or static fallback; it does not run ESLint alongside successful AI inference.                                                                                                                                      | Treat hybrid analysis as an optional later enhancement, not a change to the tested default. Any opt-in must retain trusted lint configuration, immutable-SHA content reads, source labels, and bounded work.                  |
| P2       | Bounded remote JSON reads and a serialized AI-input budget. See [readJson](../qantra-bot/src/github.ts#L13) and [ollamaReview](../qantra-bot/src/review.ts#L93).                                                                                          | We have diff/file caps and timeouts. The API-provider adapter parses response JSON without an application-level streamed response-size cap; the prompt budget is character-based rather than a bound on the serialized request.                                                                    | Add limits inside the existing adapters. Choose limits for our providers rather than copying the reference's Ollama-specific context values.                                                                                  |
| P2       | Schema-backed boundary validation. See [schemas](../qantra-bot/src/schema.ts#L4) and [configuration validation](../qantra-bot/src/config.ts#L23).                                                                                                         | We already have manual response-shape and changed-line validation, so validation is not missing altogether. Invalid individual findings are filtered.                                                                                                                                              | Tighten the existing guards and make rejected/limited output visible where useful. Adopting Zod or another dependency is optional, not an architecture requirement.                                                           |
| P3       | Non-root container execution, health checks, and lockfile-based CI installation. See [Dockerfile](../qantra-bot/Dockerfile) and [reference CI](../qantra-bot/.github/workflows/ci.yml).                                                                   | We already have a [Dockerfile](./Dockerfile) and [CI workflow](./.github/workflows/ci.yml). The Actions review itself already uses `npm ci --ignore-scripts`.                                                                                                                                      | Consider packaging improvements separately, using the current TypeScript execution model and checking SDK platform compatibility. Do not copy the dashboard build, database volume, or reference deployment stack.            |

### Limits of the additional checks

- The accessibility heuristic only spots a complete single-line image without an explicit `alt` attribute. It does not prove a WCAG violation or replace runtime/browser/assistive-technology testing.
- The dependency heuristic spots wildcard/latest text in `package.json`; it does not query vulnerability advisories or fully parse dependency intent.
- Credential patterns are not a complete secret scanner. Findings should omit the matched value.
- TODO/FIXME and missing test/documentation-file changes are reminders, not demonstrated product defects or measured coverage.
- Our AI path already accepts eligible text diffs beyond JavaScript/TypeScript. The reference's language-pattern list does not establish a new full-language analysis capability.

Evidence: [reference rule implementation](../qantra-bot/src/review.ts#L24), [scope notes](../qantra-bot/src/review.ts#L146), and [rule/scope tests](../qantra-bot/tests/review.test.ts#L12).

## 2. Additive features that need a separate decision

| Reference feature                                                                                                                                                           | Evidence                                                                                                                                                           | Fit with our bot                                                                                                                                                                                                                                                                                                                                                    |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GitHub Check Runs tied to a head SHA, with in-progress/completed/cancelled states.                                                                                          | [Check APIs](../qantra-bot/src/github.ts#L153), [worker publication](../qantra-bot/src/worker.ts#L32).                                                             | Can be added through the existing Octokit client without replacing Probot. Requires Checks permission approval and a defined conclusion policy. Keep it optional initially; do not make AI suggestions automatic merge blockers.                                                                                                                                    |
| Conservative check conclusions: blocking deterministic high/critical findings, neutral partial/AI observations, success only for completed scope without non-info findings. | [conclusion](../qantra-bot/src/review.ts#L174), [conclusion tests](../qantra-bot/tests/review.test.ts#L69).                                                        | Useful only if we add Check Runs. Our summary comments currently do not enforce branch protection. Evaluate false positives before adopting any blocking rule.                                                                                                                                                                                                      |
| Self-hosted Ollama inference using `/api/chat` and structured output.                                                                                                       | [Adapter](../qantra-bot/src/review.ts#L93), [configuration](../qantra-bot/src/config.ts#L16).                                                                      | A possible future adapter, not a replacement for our tested provider/Copilot/static order. Requires an approved, reachable model endpoint and resources; no running Ollama service was verified. It is not a way to bypass Copilot authorization.                                                                                                                   |
| Durable retry state and publication recovery.                                                                                                                               | [Retry storage](../qantra-bot/src/store.ts#L116), [saved-report reuse](../qantra-bot/src/worker.ts#L36), [check reconciliation](../qantra-bot/src/github.ts#L153). | Our app has an in-memory in-flight guard, not a persisted review retry system. Use Actions reruns/concurrency for the current pilot. If adding bounded retries inside the bot, distinguish transport retries from whole-review retries and do not retry permanent authorization failures or malformed model output. A SQLite service is not required for the pilot. |

The reference reuses a comment for the same stored run, but its marker contains the run ID. A new head produces a new run and may produce another comment. That behavior differs from our tested one-updateable-comment-per-PR design and should not be copied.

## 3. Additional reference features outside this bot's scope

These features exist in the reference code. Their absence is not a recommendation to redesign our bot.

| Reference-only capability                                                                                                             | Source evidence                                                                                                                              | Why not adopt for this request                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| React dashboard with repository selection, manual review requests, history, grouped findings, deep links, polling, and retry buttons. | [Dashboard](../qantra-bot/web/App.tsx#L230), [review/history APIs](../qantra-bot/src/app.ts#L152).                                           | Adds a frontend, API surface, deployment, and ongoing UI maintenance. GitHub PRs and Actions remain our interface.                                                                                      |
| GitHub OAuth sign-in, opaque session cookies, encrypted user tokens, live repository authorization, and logout.                       | [OAuth/session routes](../qantra-bot/src/app.ts#L77), [encryption helpers](../qantra-bot/src/security.ts#L19).                               | Supports the dashboard, not the bot's inference entitlement. Do not introduce user sign-in into the existing review flow.                                                                               |
| Durable SQLite job queue, delivery/job deduplication, interrupted-work recovery, and a sequential polling worker.                     | [Store](../qantra-bot/src/store.ts#L17), [delivery deduplication](../qantra-bot/src/store.ts#L56), [worker](../qantra-bot/src/worker.ts#L7). | Adds persistent storage and worker lifecycle responsibilities. The tested Actions deployment does not require this stack. The reference is single-instance, not a distributed queue.                    |
| Local report history, installation/repository revocation cleanup, and retention.                                                      | [Lifecycle handling](../qantra-bot/src/app.ts#L218), [purge/retention](../qantra-bot/src/store.ts#L132).                                     | Needed because the reference stores review records. Our bot does not keep an equivalent local report database. Preserve GitHub permissions and avoid adding storage solely to reproduce these controls. |
| Dashboard request throttling, Origin/CSRF checks, security headers, and setup checklist.                                              | [HTTP controls](../qantra-bot/src/app.ts#L50), [setup endpoint](../qantra-bot/src/app.ts#L110).                                              | Primarily protects the reference's new browser/API surface. We should not add that surface just to adopt its supporting controls. Existing webhook signature verification must remain in Probot.        |
| Docker Compose with a persistent database volume and private-key secret mount.                                                        | [Compose configuration](../qantra-bot/compose.yaml).                                                                                         | The database volume is specific to the reference architecture. Keep our current Action deployment; independently review container hardening only if deploying the existing Probot server.               |

## 4. Existing features we must not lose

| Current capability                                                                                   | Current evidence                                                                                         | Reference comparison                                                                                                                                         |
| ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Four provider-native API adapters and explicit provider selection rules.                             | [llm.ts](./src/llm.ts#L1).                                                                               | The inspected reference review pipeline uses Ollama, not this provider registry.                                                                             |
| Non-interactive Copilot SDK fallback, permitted-model discovery, tool denial, and runtime cleanup.   | [copilot.ts](./src/copilot.ts).                                                                          | No Copilot SDK adapter was found in the inspected reference source/dependencies.                                                                             |
| Actual Copilot model disclosure in PR comments and explicit `None` for static mode.                  | [review renderer](./src/review.ts#L141).                                                                 | The reference setup screen exposes a configured model, but its stored review contract/comment formatter does not report a per-review actual inference model. |
| Webhook-free, App-authenticated composite Action with trusted dependency installation.               | [action.yml](./action.yml), [actions.ts](./src/actions.ts).                                              | The reference CI validates its application; it is not an equivalent reusable PR-review Action.                                                               |
| Bot-owned ESLint analysis without repository configuration or inline-directive overrides.            | [static linter](./src/review.ts#L53).                                                                    | The reference's deterministic rules are diff regex heuristics, not an ESLint replacement.                                                                    |
| Writer-authorized `/ai-review` and `/qantra-review` commands.                                        | [command handler](./src/app.ts#L61).                                                                     | The reference implements dashboard-based manual review instead.                                                                                              |
| Stable single-comment updates, package-derived branding/version, and readable provider/model labels. | [comment publication](./src/app.ts#L46), [config.ts](./src/config.ts), [renderer](./src/review.ts#L141). | Keep these existing contracts rather than importing a different marker, naming, or comment lifecycle.                                                        |

Both projects already support GitHub App authentication, PR event handling, changed-line AI evidence checks, summary comments, Docker packaging, and CI. Those are not missing features just because the implementations differ.

## 5. Features not implemented in either inspected bot

Do not describe these as available to port from the reference:

- Native inline PR review threads. Both inspected publication paths use PR issue-summary comments; the reference additionally creates Check Runs.
- Direct SMTP/provider email, scheduled email digests, or guaranteed delivery. Preserve native GitHub notifications.
- Autonomous code fixes, fix PR generation, automatic merges, or test execution.
- Measured test coverage, browser/assistive-technology accessibility verification, or dependency-advisory scanning.
- Full-repository semantic analysis, distributed worker scaling, or a verified hosted multi-tenant service.

The reference's Azure project plan is planning material, not proof of provisioned infrastructure.

## 6. Recommended next steps without an architecture change

This is a proposed order, not an implementation performed by this report.

1. **Publication safeguards:** add final head-SHA verification and exact App-owned comment matching. Test a head change during analysis, a different bot using the marker, and repeated delivery without duplicate comments.
2. **Safe text boundaries:** add redaction and Markdown/mention escaping in the current prompt/rendering functions. Test that credential-like fixture values are absent from both outgoing model requests and published comments.
3. **Honest scope reporting:** carry truncation, omitted-file, and rejected-output counts into the existing summary. Test that limited inspection is never presented as a complete review.
4. **Selected extra checks:** add only the approved deterministic heuristics/category extensions. Keep changed-line filtering, source labels where needed, and the trusted ESLint configuration.
5. **Optional GitHub integration:** consider Check Runs after permission approval and a trial of non-blocking conclusions. Keep dashboard/database/OAuth/worker work out of this backlog.

For implementation, preserve provider priority, explicit API failures, deterministic results when Copilot is unavailable, model disclosure, fork controls, and App-authored single-comment updates. Use the existing test runner and handler-level regression patterns. The original comparison did not change application source; the subsequent approved skill-driven feature is described above.
