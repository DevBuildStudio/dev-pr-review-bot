import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeTemplate, isTemplateFile } from '../src/template-a11y';

test('recognizes only supported template extensions', () => {
  for (const filename of ['index.html', 'index.HTM', 'src\\Card.VUE', 'Card.svelte']) {
    assert.equal(isTemplateFile(filename), true);
  }
  for (const filename of ['Card.tsx', 'Card.vue.ts', 'index.html.md', 'svelte.config.js']) {
    assert.equal(isTemplateFile(filename), false);
  }
  assert.throws(() => analyzeTemplate('<img>', 'file.ts'), /Unsupported template/);
});

for (const format of ['html', 'vue', 'svelte']) {
  const wrap = (source: string): string =>
    format === 'vue' ? `<template>${source}</template>` : source;

  test(`${format}: reports whole-file static native images with true multiline source positions`, () => {
    const source = wrap('\r\n<div>\r\n<img\r\n src="one.png">\r\n<img src="two.png">\r\n</div>');
    const result = analyzeTemplate(source, `Card.${format}`);
    assert.deepEqual(
      result.findings.map(({ line, ruleId }) => ({ line, ruleId })),
      [
        { line: 3, ruleId: 'template-a11y/img-alt' },
        { line: 5, ruleId: 'template-a11y/img-alt' },
      ],
    );
    assert.ok(result.findings.every((finding) => finding.message.includes('alt')));
    assert.ok(result.limitations.some((limit) => limit.includes('source-only')));
  });

  test(`${format}: accepts decorative and named images without evaluating label quality`, () => {
    const source = wrap(
      [
        '<img alt="">',
        '<img alt="A useful description">',
        '<img ALT="uppercase native attribute">',
        '<img aria-label="Picture">',
        '<img aria-labelledby="external-label">',
        '<img title="Picture">',
        '<img role="presentation">',
        '<img role="none">',
        '<img hidden>',
        '<div aria-hidden="true"><img></div>',
        '<div hidden><img></div>',
      ].join('\n'),
    );
    assert.deepEqual(analyzeTemplate(source, `Card.${format}`).findings, []);
  });

  test(`${format}: ignores comments and inert script/style text, never executes source`, () => {
    const marker = '__qantraTemplateExecuted';
    const script = `import "nonexistent-pr-module"; globalThis.${marker} = true; throw new Error("executed");`;
    const source =
      format === 'vue'
        ? `<script>${script}</script>\n<style>.image { content: "<img>"; }</style>\n<template><!-- <img> -->\n<img></template>`
        : `<script>${script}</script>\n<style>.image { content: "<img>"; }</style>\n<!-- <img> -->\n<img>`;
    assert.equal(Reflect.has(globalThis, marker), false);
    const result = analyzeTemplate(source, `Card.${format}`);
    assert.equal(Reflect.has(globalThis, marker), false);
    assert.deepEqual(
      result.findings.map((finding) => finding.line),
      [4],
    );
  });

  test(`${format}: skips custom-element subtrees and foreign content`, () => {
    const source = wrap('<my-widget><img></my-widget><svg><image /></svg>');
    assert.deepEqual(analyzeTemplate(source, `Card.${format}`).findings, []);
  });

  test(`${format}: throws explicitly on malformed source rather than returning clean`, () => {
    for (const source of ['<img src="unterminated>', '<div>', '</div>']) {
      assert.throws(
        () => analyzeTemplate(wrap(source), `broken.${format}`),
        /Template parse failed for broken\./,
      );
    }
  });
}

test('HTML: validates syntax recovery but permits standard optional closing tags', () => {
  assert.deepEqual(
    analyzeTemplate(
      '<!doctype html><html><head><title>Page</title></head><body><ul><li><img><li>Second</ul>',
      'index.html',
    ).findings.map((finding) => finding.line),
    [1],
  );
  assert.throws(() => analyzeTemplate('<div>', 'index.html'), /Template parse failed/);
  assert.throws(() => analyzeTemplate('<div><span></div>', 'index.html'), /Template parse failed/);
  assert.throws(
    () => analyzeTemplate('<img alt="a" alt="b">', 'index.html'),
    /duplicate-attribute/,
  );
});

test('HTML: skips templating attributes and inert template contents', () => {
  const result = analyzeTemplate(
    [
      '<img :alt="description">',
      '<img [alt]="description">',
      '<img src="{{image}}">',
      '<img x-bind:alt="description">',
      '<div x-data="behavior"><img></div>',
      '<template><img></template>',
      '<img is="enhanced-image">',
    ].join('\n'),
    'index.html',
  );
  assert.deepEqual(result.findings, []);
});

test('Vue: uses SFC content offsets, not template-relative lines', () => {
  const result = analyzeTemplate(
    '<script setup lang="ts">\nconst unused: string = "not evaluated";\n</script>\n\n<template>\n  <div>\n    <img\n      src="image.png">\n  </div>\n</template>',
    'Card.vue',
  );
  assert.deepEqual(
    result.findings.map((finding) => finding.line),
    [7],
  );
});

test('Vue: skips all bindings, directives, components and uncertain subtrees', () => {
  const result = analyzeTemplate(
    `<template>
    <img :alt="description">
    <img .alt="description">
    <img v-bind="attributes">
    <img v-bind:[attribute]="value">
    <img :src="url">
    <img v-custom>
    <div v-html="html"><img></div>
    <Widget><img></Widget>
    <component :is="kind"><img></component>
    <img @load="(() => { throw new Error('not executed'); })()">
  </template>`,
    'Card.vue',
  );
  assert.deepEqual(result.findings, []);
  assert.ok(result.limitations.some((limit) => limit.includes('directives')));
});

test('Vue: explicitly describes external and preprocessed templates as skipped', () => {
  for (const source of [
    '<template src="./external.html"></template>',
    '<template lang="pug">img(src="image.png")</template>',
  ]) {
    const result = analyzeTemplate(source, 'Card.vue');
    assert.deepEqual(result.findings, []);
    assert.ok(result.limitations.includes('Skipped external or non-HTML Vue template.'));
  }
  assert.throws(
    () => analyzeTemplate('<template><img></template><template><img></template>', 'Card.vue'),
    /Template parse failed/,
  );
});

test('Svelte: skips expressions, shorthand, spreads, directives, attachments and components', () => {
  const result = analyzeTemplate(
    `
    <img alt={description}>
    <img {alt}>
    <img {...attributes}>
    <img src={url}>
    <img use:enhance>
    <img bind:this={element}>
    <img class:active={active}>
    <img {@attach enhance}>
    <div use:enhance><img></div>
    <Widget><img></Widget>
    <svelte:element this={kind}><img></svelte:element>
    <img onload={() => { throw new Error('not executed'); }}>
  `,
    'Card.svelte',
  );
  assert.deepEqual(result.findings, []);
});

test('Svelte: inspects native elements in control-flow branches without evaluating them', () => {
  const source = `{#if visible}
<img>
{:else}
<img alt="">
{/if}
{#each items as item}
<img>
{/each}
{#snippet picture()}<img>{/snippet}`;
  const result = analyzeTemplate(source, 'Card.svelte');
  assert.deepEqual(
    result.findings.map((finding) => finding.line),
    [2, 7],
  );
  assert.ok(result.limitations.some((limit) => limit.toLowerCase().includes('snippet')));
});

test('Svelte: rejects invalid script syntax without running or resolving scripts', () => {
  assert.throws(
    () => analyzeTemplate('<script>const = ;</script><img>', 'Card.svelte'),
    /Template parse failed/,
  );
});

test('Svelte: foreign namespaces and custom renderers are explicitly skipped', () => {
  for (const options of [
    'namespace="svg"',
    'namespace="mathml"',
    'customRenderer="external-renderer"',
  ]) {
    const result = analyzeTemplate(`<svelte:options ${options}/><img>`, 'Card.svelte');
    assert.deepEqual(result.findings, []);
    assert.ok(result.limitations.some((limit) => limit.includes('Skipped Svelte')));
  }
});

test('Svelte: accepts parser-supported implicit closing without executing or compiling it', () => {
  assert.equal(analyzeTemplate('<div><span><img></div>', 'Card.svelte').findings.length, 1);
});
