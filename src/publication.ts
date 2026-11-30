import type { Context } from 'probot';
import type { Review } from './review';
import { APP_CONFIG } from './config';
import { markdownText } from './security';

type Octokit = Context['octokit'];
export type AppIdentity = { id: number; slug: string };
export type ReviewComment = {
  id: number;
  body?: string | null;
  user?: { type?: string; login?: string } | null;
  performed_via_github_app?: { id?: number } | null;
};

export function ownedReviewComment(
  comments: ReviewComment[],
  app: AppIdentity,
): ReviewComment | undefined {
  const owned = comments.filter(
    (comment) =>
      comment.body?.includes(APP_CONFIG.reviewCommentMarker) &&
      comment.user?.type === 'Bot' &&
      (comment.performed_via_github_app
        ? comment.performed_via_github_app.id === app.id
        : comment.user.login === `${app.slug}[bot]`),
  );
  if (owned.length > 1) {
    throw new Error('Duplicate App-owned review comments found; reconcile them before rerunning');
  }
  return owned[0];
}

export class ReviewChecks {
  private readonly checks: Array<{ id: number; stage: 'code' | 'accessibility' }> = [];

  constructor(
    private readonly octokit: Octokit,
    private readonly target: {
      owner: string;
      repo: string;
      number: number;
      sha: string;
      appId: number;
    },
  ) {}

  async start(): Promise<void> {
    const { owner, repo, number, sha, appId } = this.target;
    for (const stage of ['code', 'accessibility'] as const) {
      const name = `${APP_CONFIG.name}: ${stage}`;
      const externalId = `${APP_CONFIG.reviewCommentMarker}:${number}:${sha}:${stage}`;
      const runs = await this.octokit.paginate(this.octokit.checks.listForRef, {
        owner,
        repo,
        ref: sha,
        check_name: name,
        filter: 'all',
        per_page: 100,
      });
      const matching = runs.filter(
        (run) => run.app?.id === appId && run.external_id === externalId,
      );
      if (matching.length > 1) throw new Error(`Duplicate App-owned ${stage} checks found`);
      if (matching.length) {
        this.checks.push({ id: matching[0].id, stage });
        await this.octokit.checks.update({
          owner,
          repo,
          check_run_id: matching[0].id,
          status: 'in_progress',
          started_at: new Date().toISOString(),
          output: {
            title: `${stage} review running`,
            summary: 'Source-only analysis is in progress.',
          },
        });
      } else {
        const { data } = await this.octokit.checks.create({
          owner,
          repo,
          name,
          head_sha: sha,
          external_id: externalId,
          status: 'in_progress',
          output: {
            title: `${stage} review running`,
            summary: 'Source-only analysis is in progress.',
          },
        });
        this.checks.push({ id: data.id, stage });
      }
    }
  }

  async finish(
    state: 'reviewed' | 'cancelled' | 'error',
    detail: string,
    review?: Review,
  ): Promise<void> {
    const failures: unknown[] = [];
    for (const check of this.checks) {
      const deterministic = review?.staticStages?.find((stage) => stage.stage === check.stage);
      const ai = review?.aiStages?.find((stage) => stage.stage === check.stage);
      try {
        await this.octokit.checks.update({
          owner: this.target.owner,
          repo: this.target.repo,
          check_run_id: check.id,
          status: 'completed',
          completed_at: new Date().toISOString(),
          // Source-only reviews are informational, including incomplete/error outcomes.
          conclusion: state === 'cancelled' ? 'cancelled' : 'neutral',
          output: {
            title:
              state === 'reviewed'
                ? `${check.stage}: informational review`
                : `${check.stage}: ${state === 'error' ? 'review incomplete' : 'superseded'}`,
            summary: [
              markdownText(detail),
              deterministic
                ? `Static: ${deterministic.analyzed} file(s) analyzed; ${deterministic.skipped} skipped; ${deterministic.detected} added-line finding(s).`
                : '',
              ai
                ? `AI: ${ai.status}. ${markdownText(ai.summary || ai.reason || '')} ${markdownText(ai.model || '')}`
                : '',
              ...(review?.limitations || []).map((note) => markdownText(note)),
              'Informational only. This check is not a merge gate or accessibility certification.',
            ]
              .filter(Boolean)
              .join('\n\n')
              .slice(0, 60000),
          },
        });
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) throw new AggregateError(failures, 'Failed to finalize review Check Runs');
  }
}
