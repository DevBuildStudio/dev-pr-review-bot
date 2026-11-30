import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redact, markdownText } from '../src/security';
import { buildPrompt, renderReview, validateReview } from '../src/review';

const github = `ghp_${'a'.repeat(36)}`;
const api = `sk-proj-${'x'.repeat(32)}`;
const aws = `AKIA${'A'.repeat(16)}`;
const pem = '-----BEGIN RSA PRIVATE KEY-----\nfixture-key-data\n-----END RSA PRIVATE KEY-----';

test('redacts known credential formats and assignments without changing source line numbers', () => {
  const source = `${github}\n${api}\n${aws}\n${pem}\npassword="fixture-password"\n"api_key": "fixture-api"\nAuthorization: Bearer fixture-bearer`;
  const result = redact(source);
  for (const secret of [
    github,
    api,
    aws,
    'fixture-key-data',
    'fixture-password',
    'fixture-api',
    'fixture-bearer',
  ]) {
    assert.ok(!result.includes(secret));
  }
  assert.equal(result.split('\n').length, source.split('\n').length);
});

test('redacts both instruction text and diff text before AI transmission', () => {
  const prompt = buildPrompt(
    [{ filename: 'a.ts', patch: `@@ -0,0 +1 @@\n+const token="${github}";` }],
    {
      security: true,
      tests: true,
      maxDiffChars: 1000,
    },
    [
      {
        id: 'fixture',
        kind: 'skill',
        stage: 'code',
        source: 'bundled',
        path: 'SKILL.md',
        name: 'test',
        body: `Example key: ${api}`,
      },
    ],
    'code',
  );
  assert.ok(!prompt.includes(github));
  assert.ok(!prompt.includes(api));
  assert.match(prompt, /STAGE: code/);
  assert.match(prompt, /REDACTED/);
});

test('untrusted report fields are redacted and cannot inject Markdown or active mentions', () => {
  const body = renderReview(
    {
      summary: `@everyone secret ${github}`,
      provider: '@organization',
      model: api,
      findings: [
        {
          path: 'a.ts',
          line: 1,
          severity: 'high',
          category: 'security',
          title: `[link](https://bad.example) ${github}`,
          explanation: `<img src=x> | @team ${api}`,
          suggestion: `password='fixture-password'`,
        },
      ],
      testRecommendations: [`Use ${aws}`],
    },
    0,
    'llm',
  );
  for (const secret of [github, api, aws, 'fixture-password']) assert.ok(!body.includes(secret));
  assert.ok(!body.includes('@everyone'));
  assert.ok(!body.includes('<img'));
  assert.match(body, /Suggestion:/);
  assert.ok(markdownText('| @team').includes('@\u200bteam'));
});

test('publication budget never creates an oversized GitHub comment or hides truncation', () => {
  const body = renderReview(
    {
      summary: 'Review',
      findings: Array.from({ length: 30 }, (_, i) => ({
        path: 'a.ts',
        line: i + 1,
        severity: 'medium',
        category: 'bug',
        title: 'Issue',
        explanation: 'x'.repeat(3000),
      })),
      testRecommendations: [],
    },
    0,
    'static',
  );
  assert.ok(body.length <= 60000);
  assert.match(body, /Partial report/);
});

test('AI fields are redacted before field limits can truncate recognizable credentials', () => {
  const raw = {
    summary: `${' '.repeat(2480)}${pem}`,
    findings: [
      {
        path: 'a.ts',
        line: 1,
        severity: 'high',
        category: 'security',
        title: `${' '.repeat(160)}${github}`,
        explanation: `${' '.repeat(1180)}${github}`,
        suggestion: `${' '.repeat(1180)}${pem}`,
      },
    ],
    testRecommendations: [`${' '.repeat(280)}${github}`],
  };
  const review = validateReview(raw, [{ filename: 'a.ts', patch: '@@ -0,0 +1 @@\n+const x = 1;' }]);
  const serialized = JSON.stringify(review);
  assert.ok(!serialized.includes('ghp_'));
  assert.ok(!serialized.includes('fixture-key-data'));
  assert.ok(!serialized.includes('BEGIN RSA'));
  assert.match(serialized, /REDACTED/);
});
