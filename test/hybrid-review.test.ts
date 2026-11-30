import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reviewChanges, type ReviewOptions } from '../src/review';
import { loadReviewInstructions } from '../src/skills';

const patch = '@@ -0,0 +1,2 @@\n+if (true) {}\n+const image = <img />;';
const file = { filename: 'A.tsx', patch };
const defaults: ReviewOptions = {
  security: true,
  tests: true,
  maxDiffChars: 45000,
  maxFindings: 30,
  loadContent: async () => 'if (true) {}\nconst image = <img />;',
};

test('code then accessibility AI receive only their own approved profiles and record actual models', async () => {
  const stages: string[] = [];
  const instructions = await loadReviewInstructions();
  const result = await reviewChanges([file], {
    ...defaults,
    instructions,
    copilotReviewer: async (prompt) => {
      const accessibility = prompt.includes('STAGE: accessibility');
      stages.push(accessibility ? 'accessibility' : 'code');
      if (accessibility) {
        assert.match(prompt, /static-accessibility-review/);
        assert.doesNotMatch(prompt, /"name":"static-code-review"/);
        assert.match(prompt, /"ruleId":"jsx-a11y\/alt-text"/);
        assert.doesNotMatch(prompt, /"ruleId":"no-constant-condition"/);
      } else {
        assert.match(prompt, /"name":"static-code-review"/);
        assert.doesNotMatch(prompt, /"name":"static-accessibility-review"/);
        assert.match(prompt, /"ruleId":"no-constant-condition"/);
        assert.doesNotMatch(prompt, /"ruleId":"jsx-a11y\/alt-text"/);
      }
      const stage = accessibility ? 'accessibility' : 'code';
      const skill = instructions.find(
        (profile) => profile.kind === 'skill' && profile.stage === stage,
      )!;
      return {
        kind: 'review',
        model: `${stage}-model`,
        review: {
          summary: `${stage} complete`,
          testRecommendations: [],
          findings: [
            {
              path: 'A.tsx',
              line: accessibility ? 2 : 1,
              severity: 'high',
              category: accessibility ? 'accessibility' : 'bug',
              title: accessibility ? 'Missing image alternative' : 'Constant condition',
              explanation: 'Demonstrated in the added source',
              ruleId: accessibility ? 'jsx-a11y/alt-text' : 'no-constant-condition',
              skillIds: [skill.id, 'invented-skill'],
            },
          ],
        },
      };
    },
  });
  assert.deepEqual(stages, ['code', 'accessibility']);
  assert.equal(result.review.findings.length, 2);
  assert.equal(result.review.aiStages?.[0].model, 'code-model');
  assert.equal(result.review.aiStages?.[1].model, 'accessibility-model');
  for (const finding of result.review.findings) {
    assert.deepEqual(
      finding.evidence?.map((e) => e.source),
      ['static', 'ai'],
    );
    assert.equal(finding.evidence?.[1].skillIds?.length, 1);
    assert.ok(!finding.evidence?.[1].skillIds?.includes('invented-skill'));
  }
});

test('one unavailable AI stage preserves the completed stage and every static finding', async () => {
  let calls = 0;
  const result = await reviewChanges([file], {
    ...defaults,
    copilotReviewer: async () => {
      calls++;
      return calls === 1
        ? {
            kind: 'review',
            model: 'fixture',
            review: {
              summary: 'Code done',
              findings: [],
              testRecommendations: ['Test the form'],
            },
          }
        : { kind: 'unavailable', reason: 'Copilot quota denied' };
    },
  });
  assert.equal(result.mode, 'copilot');
  assert.equal(result.review.findings.length, 2);
  assert.deepEqual(
    result.review.aiStages?.map((stage) => stage.status),
    ['completed', 'unavailable'],
  );
  assert.match(result.fallbackReason || '', /accessibility.*quota/);
});

test('invalid locations, wrong-stage categories and non-disclosed lines are rejected with counts', async () => {
  const files = [
    { filename: 'a.ts', patch: '@@ -0,0 +1 @@\n+const value = 1;' },
    { filename: 'hidden.ts', patch: '@@ -0,0 +1 @@\n+const hidden = 1;' },
  ];
  const result = await reviewChanges(files, {
    ...defaults,
    maxDiffChars: 70,
    loadContent: async () => 'const value = 1;',
    copilotReviewer: async (prompt) => ({
      kind: 'review',
      model: 'fixture',
      review: {
        summary: 'Reviewed',
        testRecommendations: [],
        findings: [
          {
            path: 'hidden.ts',
            line: 1,
            severity: 'high',
            category: 'bug',
            title: 'Hidden',
            explanation: 'Not disclosed',
          },
          {
            path: 'a.ts',
            line: 1,
            severity: ['high'],
            category: 'bug',
            title: 'Bad type',
            explanation: 'Bad type',
          },
          {
            path: 'a.ts',
            line: 1,
            severity: 'high',
            category: prompt.includes('STAGE: code') ? 'accessibility' : 'bug',
            title: 'Wrong stage',
            explanation: 'Wrong stage',
          },
        ],
      },
    }),
  });
  assert.equal(result.review.findings.length, 0);
  assert.ok(result.review.aiStages?.every((stage) => stage.rejected === 3));
  assert.ok(result.review.limitations?.some((note) => note.includes('6 AI finding(s) rejected')));
  assert.ok(result.review.limitations?.some((note) => note.includes('context was truncated')));
});

test('a secret crossing the prompt budget is redacted before truncation and diff line numbers survive PEMs', async () => {
  const secret = `ghp_${'a'.repeat(36)}`;
  const content = `const token="${secret}";\nconst key=\`-----BEGIN PRIVATE KEY-----\nfixture-key\n-----END PRIVATE KEY-----\`;\nif (true) {}`;
  const lines = content.split('\n');
  const files = [
    {
      filename: 'a.ts',
      patch: `@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => `+${line}`).join('\n')}`,
    },
  ];
  await reviewChanges(files, {
    ...defaults,
    maxDiffChars: 100,
    loadContent: async () => content,
    copilotReviewer: async (prompt) => {
      assert.ok(!prompt.includes(secret));
      assert.ok(!prompt.includes('ghp_'));
      assert.ok(!prompt.includes('fixture-key'));
      return {
        kind: 'review',
        model: 'fixture',
        review: { summary: 'Reviewed', findings: [], testRecommendations: [] },
      };
    },
  });
});

test('incomplete GitHub patches are explicitly partial even when no rule reports a finding', async () => {
  const result = await reviewChanges(
    [{ filename: 'a.ts', patch: '@@ -0,0 +1 @@\n+const x = 1;', additions: 4, deletions: 0 }],
    {
      ...defaults,
      allowAI: false,
      loadContent: async () => 'const x = 1;',
    },
  );

  assert.ok(result.review.limitations?.some((note) => note.includes('Incomplete GitHub patch')));
});

test('HTML, Vue and Svelte enter only the template a11y stage and retain added-line filtering', async () => {
  const content = {
    'page.html': '<img src="existing.png">\n<img src="added.png">',
    'View.vue': '<template>\n<img src="existing.png">\n<img src="added.png">\n</template>',
    'View.svelte': '<img src="existing.png">\n<img src="added.png">',
  };
  const files = Object.entries(content).map(([filename, value]) => {
    const lines = value.split('\n');
    return {
      filename,
      patch: `@@ -1,${lines.length - 1} +1,${lines.length} @@\n${lines.map((line) => `${line.includes('added.png') ? '+' : ' '}${line}`).join('\n')}`,
    };
  });
  let loads = 0;
  const result = await reviewChanges(files, {
    ...defaults,
    allowAI: false,
    loadContent: async (file) => {
      loads++;
      return content[file.filename as keyof typeof content];
    },
  });
  assert.equal(loads, 3);
  assert.equal(result.review.staticStages?.[0].analyzed, 0);
  assert.equal(result.review.staticStages?.[1].analyzed, 3);
  assert.equal(result.review.findings.length, 3);
  assert.ok(result.review.findings.every((finding) => finding.category === 'accessibility'));
  assert.deepEqual(
    result.review.findings.map((finding) => finding.line),
    [2, 3, 2],
  );
});
