import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { Probot, ProbotOctokit } from 'probot';
import { reviewPR } from '../src/app';
import { ownedReviewComment } from '../src/publication';
import { APP_CONFIG } from '../src/config';

const app = { id: 42, slug: 'fixture-bot' };
const own = {
  id: 12,
  body: APP_CONFIG.reviewCommentMarker,
  user: { login: 'fixture-bot[bot]', type: 'Bot' },
};

test('comment reconciliation requires exact App ownership and detects duplicate owned comments', () => {
  const other = {
    ...own,
    id: 13,
    user: { login: 'other-bot[bot]', type: 'Bot' },
    performed_via_github_app: { id: 99 },
  };
  assert.equal(ownedReviewComment([other], app), undefined);
  assert.equal(ownedReviewComment([other, own], app)?.id, 12);
  assert.equal(
    ownedReviewComment([{ ...own, performed_via_github_app: { id: 99 } }], app),
    undefined,
  );
  assert.throws(() => ownedReviewComment([own, { ...own, id: 14 }], app), /Duplicate App-owned/);
});

function fixture(
  t: TestContext,
  config: {
    checks?: boolean;
    changedAt?: number;
    closed?: boolean;
    draft?: boolean;
    duplicate?: boolean;
    otherBot?: boolean;
    existingCheck?: boolean;
    failCheckStart?: boolean;
    badSource?: boolean;
    enqueueUpdate?: boolean;
  } = {},
) {
  const keys = [
    'LLM_PROVIDER',
    'LLM_API_KEY',
    'OPENAI_API_KEY',
    'ANTHROPIC_API_KEY',
    'GEMINI_API_KEY',
    'MISTRAL_API_KEY',
    'ENABLE_COPILOT_REVIEW',
    'ENABLE_CHECK_RUNS',
    'REVIEW_PLUGINS',
    'ALLOW_FORK_REVIEWS',
  ];
  const previous = new Map(keys.map((key) => [key, process.env[key]]));
  keys.forEach((key) => delete process.env[key]);
  process.env.ENABLE_COPILOT_REVIEW = 'false';
  process.env.ENABLE_CHECK_RUNS = config.checks ? 'true' : 'false';
  t.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  let headReads = 0;
  let contentReads = 0;
  let created = 0;
  let posted = 0;
  const checkWrites: Array<{ method: string; body: Record<string, unknown> }> = [];
  const octokit = new ProbotOctokit({
    auth: 'fixture-token',
    request: {
      fetch: async (url: string, options?: RequestInit) => {
        const path = new URL(String(url)).pathname;
        const method = options?.method || 'GET';
        if (path === '/app') return Response.json(app);
        if (path === '/repos/fixture/repo/pulls/1') {
          headReads++;
          const stale = config.changedAt !== undefined && headReads >= config.changedAt;
          return Response.json({
            state: stale && config.closed ? 'closed' : 'open',
            draft: stale && config.draft,
            head: {
              sha: stale ? 'new-head' : 'original-head',
              repo: { fork: false, owner: { login: 'fixture' }, name: 'repo' },
            },
          });
        }
        if (path.endsWith('/pulls/1/files'))
          return Response.json([
            {
              filename: 'A.tsx',
              status: 'added',
              additions: 1,
              deletions: 0,
              patch: '@@ -0,0 +1 @@\n+const image = <img />;',
            },
          ]);
        if (path.endsWith('/contents/A.tsx')) {
          contentReads++;
          assert.equal(
            new URL(String(url)).searchParams.get('ref'),
            config.enqueueUpdate && contentReads > 1 ? 'new-head' : 'original-head',
          );
          if (config.enqueueUpdate && contentReads === 1) {
            await reviewPR({ octokit, log }, 'fixture', 'repo', 1);
          }
          return Response.json({
            type: 'file',
            encoding: 'base64',
            size: 24,
            content: Buffer.from(
              config.badSource ? 'const = ;' : 'const image = <img />;',
            ).toString('base64'),
          });
        }
        if (path.endsWith('/issues/1/comments') && method === 'GET') {
          return Response.json(
            config.duplicate
              ? [own, { ...own, id: 13 }]
              : config.otherBot
                ? [{ ...own, id: 99, user: { type: 'Bot', login: 'other-bot[bot]' } }]
                : [],
          );
        }
        if (path.endsWith('/issues/1/comments') && method === 'POST') {
          posted++;
          return Response.json({ id: 15 });
        }
        if (path.includes('/commits/original-head/check-runs')) {
          const name = new URL(String(url)).searchParams.get('check_name')!;
          const stage = name.endsWith('accessibility') ? 'accessibility' : 'code';
          return Response.json({
            total_count: config.existingCheck ? 1 : 0,
            check_runs: config.existingCheck
              ? [
                  {
                    id: stage === 'code' ? 100 : 101,
                    app: { id: 42 },
                    external_id: `${APP_CONFIG.reviewCommentMarker}:1:original-head:${stage}`,
                  },
                ]
              : [],
          });
        }
        if (path.includes('/check-runs') && ['POST', 'PATCH'].includes(method)) {
          const body = JSON.parse(String(options?.body)) as Record<string, unknown>;
          checkWrites.push({ method, body });
          if (method === 'POST') {
            if (config.failCheckStart)
              return Response.json({ message: 'Checks permission required' }, { status: 403 });
            created++;
          }
          return Response.json({ id: created + 100 });
        }
        throw new Error(`Unexpected ${method} ${path}`);
      },
    },
  });
  const log = new Probot({ appId: 1, privateKey: 'fixture' }).log;
  t.mock.method(log, 'warn', () => {});
  t.mock.method(log, 'info', () => {});
  t.mock.method(log, 'error', () => {});
  return {
    run: () => reviewPR({ octokit, log }, 'fixture', 'repo', 1),
    checkWrites,
    counts: () => ({ headReads, contentReads, created, posted }),
  };
}

test('a head update before analysis does not fetch files, publish or create checks', async (t) => {
  const f = fixture(t, { checks: true, changedAt: 2 });
  await f.run();
  assert.equal(f.counts().contentReads, 0);
  assert.equal(f.counts().posted, 0);
  assert.equal(f.counts().created, 0);
});

test('a concurrent update coalesces into a latest-head rerun instead of being silently dropped', async (t) => {
  const f = fixture(t, { changedAt: 3, enqueueUpdate: true });
  await f.run();
  assert.equal(f.counts().posted, 1);
  assert.equal(f.counts().contentReads, 2);
  assert.equal(f.counts().headReads, 6);
});

test('superseded, closed or draft PR results are not published and checks are cancelled', async (t) => {
  for (const change of [{}, { closed: true }, { draft: true }]) {
    await t.test(JSON.stringify(change), async (child) => {
      const f = fixture(child, { checks: true, changedAt: 3, ...change });
      await f.run();
      assert.equal(f.counts().posted, 0);
      assert.equal(f.counts().created, 2);
      const completions = f.checkWrites.filter((write) => write.body.status === 'completed');
      assert.equal(completions.length, 2);
      assert.ok(completions.every((write) => write.body.conclusion === 'cancelled'));
    });
  }
});

test('other bots are not edited and disabled Checks require no Checks API calls', async (t) => {
  const f = fixture(t, { otherBot: true });
  await f.run();
  assert.equal(f.counts().posted, 1);
  assert.equal(f.checkWrites.length, 0);
  assert.equal(f.counts().headReads, 3);
});

test('duplicate owned comments fail rather than updating an arbitrary comment', async (t) => {
  const f = fixture(t, { duplicate: true });
  await assert.rejects(f.run(), /Duplicate App-owned/);
  assert.equal(f.counts().posted, 0);
});

test('enabled code and a11y Checks are head-bound and neutral, including finding reports', async (t) => {
  const f = fixture(t, { checks: true });
  await f.run();
  assert.equal(f.counts().posted, 1);
  const starts = f.checkWrites.filter((write) => write.method === 'POST');
  assert.equal(starts.length, 2);
  assert.ok(starts.every((write) => write.body.head_sha === 'original-head'));
  const completions = f.checkWrites.filter((write) => write.body.status === 'completed');
  assert.equal(completions.length, 2);
  assert.ok(completions.every((write) => write.body.conclusion === 'neutral'));
  assert.match(JSON.stringify(completions), /AI: unavailable/);
});

test('repeated reviews reuse only exact App-owned check run IDs', async (t) => {
  const f = fixture(t, { checks: true, existingCheck: true });
  await f.run();
  assert.equal(f.counts().created, 0);
  assert.equal(f.checkWrites.filter((write) => write.body.status === 'in_progress').length, 2);
  assert.equal(f.checkWrites.filter((write) => write.body.conclusion === 'neutral').length, 2);
});

test('analysis errors explicitly fail the workflow and finalize checks as incomplete, never success', async (t) => {
  const f = fixture(t, { checks: true, badSource: true });
  await assert.rejects(f.run(), /Static analysis failed/);
  assert.equal(f.counts().posted, 0);
  const completed = f.checkWrites.filter((write) => write.body.status === 'completed');
  assert.equal(completed.length, 2);
  assert.ok(completed.every((write) => write.body.conclusion === 'neutral'));
  assert.match(JSON.stringify(completed), /review incomplete/);
});

test('Checks permission errors remain explicit and do not publish a success-shaped fallback', async (t) => {
  const f = fixture(t, { checks: true, failCheckStart: true });
  await assert.rejects(f.run(), /Checks permission required/);
  assert.equal(f.counts().posted, 0);
});
