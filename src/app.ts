import type { Context, Probot } from 'probot';
import { renderReview, reviewChanges, type ChangedFile } from './review';
import { resolveLLMConfig } from './llm';
import { APP_CONFIG } from './config';
import { loadReviewInstructions, parsePluginSources } from './skills';
import { ownedReviewComment, ReviewChecks } from './publication';
import { redact } from './security';

const inFlight = new Set<string>();
const pending = new Set<string>();
const enabled = (name: string) => process.env[name] !== 'false';

export async function reviewPR(
  context: Pick<Context, 'octokit' | 'log'>,
  owner: string,
  repo: string,
  number: number,
) {
  const key = `${owner}/${repo}#${number}`;
  if (inFlight.has(key)) {
    pending.add(key);
    return;
  }
  inFlight.add(key);
  let checks: ReviewChecks | undefined;
  try {
    const { data: pr } = await context.octokit.pulls.get({ owner, repo, pull_number: number });
    if (pr.state !== 'open' || pr.draft) return;
    const headRepo = pr.head.repo;
    if (!headRepo) throw new Error('The PR head repository is unavailable');
    const allowAI = !headRepo.fork || process.env.ALLOW_FORK_REVIEWS === 'true';
    const llm = allowAI ? resolveLLMConfig() : undefined;
    const files = await context.octokit.paginate(context.octokit.pulls.listFiles, {
      owner,
      repo,
      pull_number: number,
      per_page: 100,
    });
    const eligible: ChangedFile[] = files
      .slice(0, APP_CONFIG.maxFiles)
      .filter((f) => f.patch && !/\.(lock|svg|png|jpg|jpeg|gif|pdf|snap)$/i.test(f.filename))
      .map((f) => ({
        filename: f.filename,
        patch: f.patch,
        status: f.status,
        additions: f.additions,
        deletions: f.deletions,
      }));
    if (!eligible.length) return;
    const { data: app } = await context.octokit.apps.getAuthenticated();
    if (!app || !app.id || !app.slug)
      throw new Error('Authenticated GitHub App identity is unavailable');
    const assertCurrent = async () => {
      const { data: current } = await context.octokit.pulls.get({
        owner,
        repo,
        pull_number: number,
      });
      return current.state === 'open' && !current.draft && current.head.sha === pr.head.sha;
    };
    if (!(await assertCurrent())) {
      context.log.info({ key }, '[INFO] Review superseded before analysis');
      return;
    }
    const checksFlag = process.env.ENABLE_CHECK_RUNS;
    if (checksFlag && !['true', 'false'].includes(checksFlag)) {
      throw new Error('ENABLE_CHECK_RUNS must be true or false');
    }
    if (checksFlag === 'true') {
      checks = new ReviewChecks(context.octokit, {
        owner,
        repo,
        number,
        sha: pr.head.sha,
        appId: app.id,
      });
      await checks.start();
    }
    const maxDiffChars = Math.min(
      Math.max(Number(process.env.MAX_DIFF_CHARS) || 45000, 1000),
      100000,
    );
    const { review, mode, skipped, fallbackReason } = await reviewChanges(eligible, {
      llm,
      security: enabled('ENABLE_SECURITY_REVIEW'),
      tests: enabled('ENABLE_TEST_REVIEW'),
      maxDiffChars,
      allowAI,
      instructions: await loadReviewInstructions({
        sources: parsePluginSources(process.env.REVIEW_PLUGINS),
        reader: {
          tree: async (source) => {
            const [pluginOwner, pluginRepo] = source.repository.split('/');
            const { data } = await context.octokit.git.getTree({
              owner: pluginOwner,
              repo: pluginRepo,
              tree_sha: source.ref,
              recursive: '1',
              request: { timeout: 20000 },
            });
            return data;
          },
          read: async (source, path) => {
            const [pluginOwner, pluginRepo] = source.repository.split('/');
            const { data } = await context.octokit.repos.getContent({
              owner: pluginOwner,
              repo: pluginRepo,
              path,
              ref: source.ref,
              request: { timeout: 20000 },
            });
            if (
              Array.isArray(data) ||
              data.type !== 'file' ||
              data.encoding !== 'base64' ||
              typeof data.content !== 'string' ||
              data.size > 32768
            ) {
              throw new Error(
                `Cannot load plugin instruction ${path}: expected text of at most 32 KiB`,
              );
            }
            return Buffer.from(data.content, 'base64').toString('utf8');
          },
        },
      }),
      maxFindings: Math.min(Math.max(Number(process.env.MAX_FINDINGS) || 8, 1), 30),
      loadContent: async (file) => {
        const { data } = await context.octokit.repos.getContent({
          owner: headRepo.owner.login,
          repo: headRepo.name,
          path: file.filename,
          ref: pr.head.sha,
        });
        if (
          Array.isArray(data) ||
          data.type !== 'file' ||
          data.encoding !== 'base64' ||
          typeof data.content !== 'string' ||
          data.size > APP_CONFIG.maxStaticFileBytes
        ) {
          throw new Error(
            `Cannot statically analyze ${file.filename}: expected a text file of at most 1 MiB`,
          );
        }
        return Buffer.from(data.content, 'base64').toString('utf8');
      },
    });
    if (fallbackReason)
      context.log.warn(
        { key },
        `[WARN] ${mode === 'static' ? 'Static fallback' : 'Partial AI review'}: ${redact(fallbackReason)}`,
      );
    if (files.length > eligible.length) {
      review.limitations = [
        ...(review.limitations || []),
        `${files.length - eligible.length} changed file(s) omitted for file limits, unsupported/binary content, or missing GitHub patches.`,
      ];
    }
    const body = renderReview(review, files.length - eligible.length + skipped, mode);
    // Reuse existing bot comment instead of spamming a new comment on each synchronize event.
    const comments = await context.octokit.paginate(context.octokit.issues.listComments, {
      owner,
      repo,
      issue_number: number,
      per_page: 100,
    });
    const previous = ownedReviewComment(comments, { id: app.id, slug: app.slug });
    if (!(await assertCurrent())) {
      context.log.info({ key }, '[INFO] Review superseded before publication');
      await checks?.finish(
        'cancelled',
        'PR head changed, closed, or became a draft; stale results were not published.',
      );
      return;
    }
    if (previous)
      await context.octokit.issues.updateComment({ owner, repo, comment_id: previous.id, body });
    else await context.octokit.issues.createComment({ owner, repo, issue_number: number, body });
    await checks?.finish(
      'reviewed',
      'See the App-authored PR summary for findings and evidence.',
      review,
    );
    context.log.info(
      {
        key,
        mode,
        provider: review.provider ? redact(review.provider) : undefined,
        model: review.model ? redact(review.model) : undefined,
        findings: review.findings.length,
      },
      '[OK] Review published',
    );
  } catch (error) {
    const message = redact(error instanceof Error ? error.message : 'Unknown review error');
    context.log.error({ error: message, key }, '[ERROR] Review failed');
    try {
      await checks?.finish('error', message);
    } catch (checkError) {
      const checkMessage = redact(
        checkError instanceof Error ? checkError.message : 'Unknown check error',
      );
      context.log.error({ error: checkMessage, key }, '[ERROR] Check finalization failed');
      throw new AggregateError(
        [new Error(message), new Error(checkMessage)],
        'Review and Check Run finalization failed',
      );
    }
    throw new Error(message);
  } finally {
    inFlight.delete(key);
    if (pending.delete(key)) await reviewPR(context, owner, repo, number);
  }
}

export default function app(probot: Probot) {
  probot.on(
    [
      'pull_request.opened',
      'pull_request.synchronize',
      'pull_request.reopened',
      'pull_request.ready_for_review',
    ],
    async (context) => {
      const { owner, repo } = context.repo();
      await reviewPR(context, owner, repo, context.payload.pull_request.number);
    },
  );
  probot.on('issue_comment.created', async (context) => {
    if (
      !context.payload.issue.pull_request ||
      !/^\/(ai-review|qantra-review)\s*$/i.test(context.payload.comment.body.trim())
    )
      return;
    const { owner, repo } = context.repo();
    // Restrict commands to collaborators with write or higher permission.
    const username = context.payload.comment.user.login;
    const permission = await context.octokit.repos.getCollaboratorPermissionLevel({
      owner,
      repo,
      username,
    });
    if (!['admin', 'maintain', 'write'].includes(permission.data.permission)) return;
    await reviewPR(context, owner, repo, context.payload.issue.number);
  });
}
