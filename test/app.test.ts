import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Probot, ProbotOctokit } from 'probot';
import { reviewPR } from '../src/app';
import { APP_CONFIG } from '../src/config';

test('static fallback publishes and logs its reason after loading changed files', async (t) => {
  const names = [
    'LLM_PROVIDER',
    'LLM_API_KEY',
    'OPENAI_API_KEY',
    'ANTHROPIC_API_KEY',
    'GEMINI_API_KEY',
    'MISTRAL_API_KEY',
    'ENABLE_COPILOT_REVIEW',
  ];
  const previous = new Map(names.map((name) => [name, process.env[name]]));
  t.after(() => {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  for (const name of names) delete process.env[name];
  process.env.ENABLE_COPILOT_REVIEW = 'false';

  for (const existing of [false, true]) {
    await t.test(
      existing ? 'updates the existing bot comment' : 'creates a bot comment',
      async () => {
        const log = new Probot({ appId: 1, privateKey: 'fixture' }).log;
        const warning = t.mock.method(log, 'warn', () => {});
        t.mock.method(log, 'info', () => {});
        t.mock.method(log, 'error', () => {});
        let published: unknown;
        let publishMethod: string | undefined;
        const octokit = new ProbotOctokit({
          auth: 'fixture-token',
          request: {
            fetch: async (url: string, options?: RequestInit) => {
              const path = decodeURIComponent(new URL(String(url)).pathname);
              if (path === '/repos/fixture/repo/pulls/1') {
                return Response.json({
                  state: 'open',
                  draft: false,
                  head: {
                    sha: 'fixture-head',
                    repo: { fork: false, owner: { login: 'fixture' }, name: 'repo' },
                  },
                });
              }
              if (path.endsWith('/pulls/1/files')) {
                return Response.json([
                  { filename: 'src/a.js', status: 'added', patch: '@@ -0,0 +1 @@\n+if (true) {}' },
                ]);
              }
              if (path.endsWith('/contents/src/a.js')) {
                assert.equal(new URL(String(url)).searchParams.get('ref'), 'fixture-head');
                assert.equal(warning.mock.callCount(), 0);
                return Response.json({
                  type: 'file',
                  encoding: 'base64',
                  size: 12,
                  content: Buffer.from('if (true) {}').toString('base64'),
                });
              }
              if (path.endsWith('/issues/1/comments') && options?.method === 'GET') {
                return Response.json(
                  existing
                    ? [{ id: 123, body: APP_CONFIG.reviewCommentMarker, user: { type: 'Bot' } }]
                    : [],
                );
              }
              if (
                path.endsWith(existing ? '/issues/comments/123' : '/issues/1/comments') &&
                options?.method === (existing ? 'PATCH' : 'POST')
              ) {
                published = JSON.parse(String(options.body));
                publishMethod = options.method;
                return Response.json({ id: 123 });
              }
              throw new Error(`Unexpected fixture request: ${options?.method} ${path}`);
            },
          },
        });

        await reviewPR({ octokit, log }, 'fixture', 'repo', 1);

        assert.equal(publishMethod, existing ? 'PATCH' : 'POST');
        assert.ok(published && typeof published === 'object' && 'body' in published);
        assert.match(String(published.body), /Static Review/);
        assert.match(String(published.body), /Copilot SDK review is disabled by configuration/);
        assert.match(String(published.body), /src\/a\.js:1/);
        assert.equal(warning.mock.callCount(), 1);
        assert.match(JSON.stringify(warning.mock.calls[0].arguments), /Static fallback/);
      },
    );
  }
});
