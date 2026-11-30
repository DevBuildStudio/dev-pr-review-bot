import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadReviewInstructions, parsePluginSources, type PluginReader } from '../src/skills';

const ref = 'a'.repeat(40);
const source = {
  repository: 'fixture/plugin',
  ref,
  root: 'plugins/a11y',
  stage: 'accessibility' as const,
};
const skill =
  '---\nname: plugin-a11y\ndescription: Check source accessibility\n---\nInspect the supplied JSX.';
const entry = (path = 'plugins/a11y/skills/example/SKILL.md') => ({
  path,
  type: 'blob',
  mode: '100644',
  size: Buffer.byteLength(skill),
});
const reader: PluginReader = {
  tree: async () => ({ tree: [entry()] }),
  read: async () => skill,
};

test('discovers bundled code/a11y skills and the Copilot custom-agent profile', async () => {
  const profiles = await loadReviewInstructions();
  assert.ok(profiles.some((p) => p.kind === 'skill' && p.stage === 'code'));
  assert.ok(profiles.some((p) => p.kind === 'skill' && p.stage === 'accessibility'));
  assert.ok(profiles.some((p) => p.kind === 'agent' && p.path.endsWith('.agent.md')));
});

test('external sources must be pinned and cannot escape configured roots', () => {
  assert.deepEqual(parsePluginSources(JSON.stringify([source])), [source]);
  for (const change of [
    { ref: 'main' },
    { root: '../private' },
    { root: 'C:\\private' },
    { repository: 'https://example.com/repo' },
    { stage: 'runtime' },
    { stage: ['accessibility'] },
    { typo: true },
  ]) {
    assert.throws(
      () => parsePluginSources(JSON.stringify([{ ...source, ...change }])),
      /Each REVIEW_PLUGINS/,
    );
  }
  assert.throws(() => parsePluginSources('{'), /JSON array/);
  assert.throws(() => parsePluginSources(JSON.stringify(Array(5).fill(source))), /four sources/);
});

test('external discovery respects root boundaries and records pinned source attribution', async () => {
  const readPaths: string[] = [];
  const profiles = await loadReviewInstructions({
    sources: [source],
    reader: {
      tree: async () => ({
        tree: [entry(), entry('plugins/a11y-other/SKILL.md'), entry('plugins/a11y/README.md')],
      }),
      read: async (actual, path) => {
        assert.equal(actual.ref, ref);
        readPaths.push(path);
        return skill;
      },
    },
  });
  assert.deepEqual(readPaths, [entry().path]);
  const external = profiles.find((p) => p.source !== 'bundled');
  assert.equal(external?.source, `fixture/plugin@${ref}`);
  assert.equal(external?.stage, 'accessibility');
  assert.equal(external?.body, 'Inspect the supplied JSX.');
});

test('agent files are instruction-only and cannot override the configured stage', async () => {
  const profiles = await loadReviewInstructions({
    sources: [source],
    reader: {
      tree: async () => ({
        tree: [entry('plugins/a11y/agents/reviewer.agent.md'), entry('plugins/a11y/AGENTS.md')],
      }),
      read: async (_, path) =>
        path.endsWith('AGENTS.md')
          ? 'Source-only repository guidance.'
          : '---\nname: Source reviewer\ntools: [shell]\nmetadata:\n  stage: code\n---\nRead the changed source.',
    },
  });
  const external = profiles.filter((p) => p.source !== 'bundled');
  assert.equal(external.length, 2);
  assert.ok(external.every((p) => p.stage === 'accessibility'));
  assert.ok(external.every((p) => !p.body.includes('tools:')));
});

test('incomplete trees, symlinks, traversal and oversized profiles fail explicitly', async () => {
  for (const listing of [
    { truncated: true, tree: [entry()] },
    { tree: Array.from({ length: 10001 }, (_, i) => entry(`ignored/${i}.txt`)) },
    { tree: [{ ...entry(), mode: '120000' }] },
    { tree: [entry('plugins/a11y/../SKILL.md')] },
    { tree: [{ ...entry(), size: 32769 }] },
    { tree: [] },
  ]) {
    await assert.rejects(
      loadReviewInstructions({
        sources: [source],
        reader: {
          ...reader,
          tree: async () => listing,
          read: async () => {
            throw new Error('Must not fetch');
          },
        },
      }),
      /Incomplete|Unsafe|No supported/,
    );
  }
  await assert.rejects(
    loadReviewInstructions({
      sources: [source],
      reader: { ...reader, read: async () => skill + 'x'.repeat(32768) },
    }),
    /oversized/,
  );
});

test('invalid frontmatter and YAML alias expansion cannot become review instructions', async () => {
  for (const content of [
    'No frontmatter',
    '---\nname: [broken\n---\nBody',
    '---\nname: x\ndescription: !untrusted value\n---\nBody',
    '---\nname: x\ndescription: &d description\nmetadata: *d\n---\nBody',
    '---\nname: x\ndescription: d\n---\n',
  ]) {
    await assert.rejects(
      loadReviewInstructions({
        sources: [source],
        reader: { ...reader, read: async () => content },
      }),
      /frontmatter|metadata|empty body/,
    );
  }
});

test('direct loader calls cannot bypass immutable-ref validation or hide reader failures', async () => {
  await assert.rejects(
    loadReviewInstructions({ sources: [{ ...source, ref: 'main' }], reader }),
    /full commit SHA/,
  );
  await assert.rejects(
    loadReviewInstructions({
      sources: [source],
      reader: {
        ...reader,
        read: async () => {
          throw new Error('HTTP 403: plugin unavailable');
        },
      },
    }),
    /HTTP 403/,
  );
});

test('profile count and combined instruction budgets do not silently truncate skills', async () => {
  await assert.rejects(
    loadReviewInstructions({
      sources: [source],
      reader: {
        ...reader,
        tree: async () => ({
          tree: Array.from({ length: 20 }, (_, i) => entry(`plugins/a11y/${i}/SKILL.md`)),
        }),
      },
    }),
    /20 profiles/,
  );
  await assert.rejects(
    loadReviewInstructions({
      sources: [source],
      reader: {
        tree: async () => ({
          tree: Array.from({ length: 5 }, (_, i) => ({
            ...entry(`plugins/a11y/${i}/SKILL.md`),
            size: 32000,
          })),
        }),
        read: async () => skill + 'x'.repeat(31000),
      },
    }),
    /128 KiB/,
  );
});
