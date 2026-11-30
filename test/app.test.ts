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
    'REVIEW_PLUGINS',
    'ALLOW_FORK_REVIEWS',
    'ENABLE_CHECK_RUNS',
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
  const pluginRef = 'a'.repeat(40);
  const pluginBody =
    '---\nname: plugin-a11y\ndescription: Check accessibility\n---\nInspect the supplied JSX source.';
  process.env.REVIEW_PLUGINS = JSON.stringify([
    {
      repository: 'fixture/plugin',
      ref: pluginRef,
      stage: 'accessibility',
      root: 'skills',
    },
  ]);

  for (const existing of [false, true]) {
    if (existing) process.env.OPENAI_API_KEY = 'fixture-provider-must-not-receive-fork-code';
    else delete process.env.OPENAI_API_KEY;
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
              if (path === '/app') return Response.json({ id: 42, slug: 'fixture-bot' });
              if (path === '/repos/fixture/repo/pulls/1') {
                return Response.json({
                  state: 'open',
                  draft: false,
                  head: {
                    sha: 'fixture-head',
                    repo: { fork: existing, owner: { login: 'fixture' }, name: 'repo' },
                  },
                });
              }
              if (path.endsWith('/pulls/1/files')) {
                return Response.json([
                  {
                    filename: 'src/a.tsx',
                    status: 'added',
                    patch:
                      '@@ -0,0 +1,2 @@\n+if (true) {}\n+const image = <img src="photo.png" />;',
                  },
                ]);
              }
              if (path === `/repos/fixture/plugin/git/trees/${pluginRef}`) {
                assert.equal(new URL(String(url)).searchParams.get('recursive'), '1');
                return Response.json({
                  truncated: false,
                  tree: [
                    {
                      path: 'skills/a11y/SKILL.md',
                      type: 'blob',
                      mode: '100644',
                      size: Buffer.byteLength(pluginBody),
                    },
                  ],
                });
              }
              if (path === '/repos/fixture/plugin/contents/skills/a11y/SKILL.md') {
                assert.equal(new URL(String(url)).searchParams.get('ref'), pluginRef);
                return Response.json({
                  type: 'file',
                  encoding: 'base64',
                  size: Buffer.byteLength(pluginBody),
                  content: Buffer.from(pluginBody).toString('base64'),
                });
              }
              if (path.endsWith('/contents/src/a.tsx')) {
                assert.equal(new URL(String(url)).searchParams.get('ref'), 'fixture-head');
                assert.equal(warning.mock.callCount(), 0);
                return Response.json({
                  type: 'file',
                  encoding: 'base64',
                  size: 60,
                  content: Buffer.from(
                    'if (true) {}\nconst image = <img src="photo.png" />;',
                  ).toString('base64'),
                });
              }
              if (path.endsWith('/issues/1/comments') && options?.method === 'GET') {
                return Response.json(
                  existing
                    ? [
                        {
                          id: 123,
                          body: APP_CONFIG.reviewCommentMarker,
                          user: { type: 'Bot', login: 'fixture-bot[bot]' },
                        },
                      ]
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
        assert.match(
          String(published.body),
          existing ? /untrusted fork PRs/ : /Copilot SDK review is disabled by configuration/,
        );
        assert.match(String(published.body), /src\/a\.tsx:1/);
        assert.match(String(published.body), /src\/a\.tsx:2/);
        assert.match(String(published.body), /jsx-a11y\/alt-text/);
        assert.match(String(published.body), /plugin-a11y/);
        assert.ok(String(published.body).includes(pluginRef));
        assert.match(String(published.body), /AI guidance not run/);
        assert.equal(warning.mock.callCount(), 1);
        assert.match(JSON.stringify(warning.mock.calls[0].arguments), /Static fallback/);
      },
    );
  }
});
