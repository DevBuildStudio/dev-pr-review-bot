import { parse as parseHTML, type DefaultTreeAdapterMap } from 'parse5';
import {
  parse as parseVueTemplate,
  NodeTypes,
  ElementTypes,
  ErrorCodes,
  type CompilerError,
  type TemplateChildNode,
} from '@vue/compiler-dom';
import { parse as parseSFC } from '@vue/compiler-sfc';
import { parse as parseSvelte, type AST } from 'svelte/compiler';

type Finding = { line: number; ruleId: string; message: string };
type Result = { findings: Finding[]; limitations: string[] };
type Attributes = Map<string, string>;

const optionalHTMLEndTags = new Set([
  'html',
  'head',
  'body',
  'li',
  'dt',
  'dd',
  'p',
  'rt',
  'rp',
  'optgroup',
  'option',
  'colgroup',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'td',
  'th',
]);

export function isTemplateFile(filename: string): boolean {
  return ['.html', '.htm', '.vue', '.svelte'].some((ext) => filename.toLowerCase().endsWith(ext));
}

/**
 * Parses source only. Findings cover the whole file, not just changed lines.
 * A parser failure throws; an empty findings array is never a parse-error fallback.
 */
export function analyzeTemplate(content: string, filename: string): Result {
  if (!isTemplateFile(filename)) {
    throw new Error(`Unsupported template file: ${filename}`);
  }
  const findings: Finding[] = [];
  const limitations = new Set([
    'Bounded source-only check: reports only native HTML img elements missing a static text alternative; empty alt is accepted. No full WCAG compliance claim.',
    'No scripts, expressions, compiler output, project configuration, imports, or preprocessors are executed. CSS visibility, runtime DOM, referenced labels, and alternative-text quality are not verified.',
    'Components/custom elements, foreign namespaces, inert templates, dynamic attributes, bindings, spreads, directives, and their uncertain subtrees are skipped, not passed.',
  ]);
  const lineStarts = [0];
  for (let i = 0; i < content.length; i++) {
    if (content[i] === '\r') {
      if (content[i + 1] === '\n') i++;
      lineStarts.push(i + 1);
    } else if (content[i] === '\n') {
      lineStarts.push(i + 1);
    }
  }
  const lineAt = (offset: number): number => {
    let low = 0;
    let high = lineStarts.length;
    while (low + 1 < high) {
      const middle = (low + high) >>> 1;
      if (lineStarts[middle] <= offset) low = middle;
      else high = middle;
    }
    return low + 1;
  };
  const hidden = (attrs: Attributes): boolean =>
    attrs.has('hidden') || attrs.get('aria-hidden')?.toLowerCase() === 'true';
  const check = (tag: string, attrs: Attributes, offset: number): void => {
    if (tag !== 'img' || attrs.has('alt')) return;
    if (['aria-label', 'aria-labelledby', 'title'].some((a) => attrs.get(a)?.trim())) {
      return;
    }
    const roles = (attrs.get('role') ?? '').toLowerCase().split(/\s+/);
    if (roles.includes('none') || roles.includes('presentation')) return;
    findings.push({
      line: lineAt(offset),
      ruleId: 'template-a11y/img-alt',
      message:
        'Native img has no text alternative. Add meaningful alt text, or alt="" if decorative.',
    });
  };
  const uncertainAttribute = (name: string, value: string): boolean =>
    name === 'is' ||
    ['v-', 'x-', ':', '@', '#', '[', '(', '*', '{'].some((prefix) => name.startsWith(prefix)) ||
    ['{{', '{%', '<%', '${'].some((marker) => value.includes(marker));
  const excludedTag = (tag: string): boolean =>
    ['script', 'style', 'svg', 'math', 'template', 'slot'].includes(tag) ||
    tag.includes('-') ||
    tag.includes(':');

  try {
    if (filename.toLowerCase().endsWith('.vue')) {
      limitations.add(
        'Vue SFC template syntax only; directive expressions and script/style/custom blocks are not semantically validated. External or non-HTML templates require a preprocessor and are not analyzed.',
      );
      const { descriptor, errors } = parseSFC(content, { filename, sourceMap: false });
      if (errors.length) throw errors[0];
      const template = descriptor.template;
      if (!template) {
        limitations.add('No inline Vue template was available to analyze.');
      } else if (template.src || (template.lang && template.lang !== 'html')) {
        limitations.add('Skipped external or non-HTML Vue template.');
      } else {
        const root = parseVueTemplate(template.content);
        const visit = (node: TemplateChildNode): void => {
          if (node.type !== NodeTypes.ELEMENT) return;
          if (
            node.ns !== 0 ||
            node.tagType !== ElementTypes.ELEMENT ||
            excludedTag(node.tag) ||
            node.props.some((prop) => prop.type !== NodeTypes.ATTRIBUTE)
          )
            return;
          const attrs: Attributes = new Map();
          for (const prop of node.props) {
            if (prop.type !== NodeTypes.ATTRIBUTE) continue;
            const value = prop.value?.content ?? '';
            if (uncertainAttribute(prop.name.toLowerCase(), value)) return;
            attrs.set(prop.name.toLowerCase(), value);
          }
          if (hidden(attrs)) return;
          check(node.tag, attrs, template.loc.start.offset + node.loc.start.offset);
          node.children.forEach(visit);
        };
        root.children.forEach(visit);
      }
    } else if (filename.toLowerCase().endsWith('.svelte')) {
      limitations.add(
        'Svelte parse-only mode; parser-supported implicit element closing is accepted. Snippet definitions, special Svelte elements, and nonliteral attributes are skipped. No component compilation or preprocessing is performed.',
      );
      const root = parseSvelte(content, { modern: true, filename });
      const visitFragment = (fragment: AST.Fragment | null | undefined): void => {
        fragment?.nodes.forEach(visit);
      };
      const visit = (node: AST.Fragment['nodes'][number]): void => {
        switch (node.type) {
          case 'RegularElement': {
            if (excludedTag(node.name)) return;
            const attrs: Attributes = new Map();
            for (const attr of node.attributes) {
              if (attr.type !== 'Attribute') return;
              if (
                attr.value !== true &&
                (!Array.isArray(attr.value) || attr.value.some((v) => v.type !== 'Text'))
              ) {
                return;
              }
              const value =
                attr.value === true
                  ? ''
                  : attr.value.map((v) => (v.type === 'Text' ? v.data : '')).join('');
              if (uncertainAttribute(attr.name.toLowerCase(), value)) return;
              attrs.set(attr.name.toLowerCase(), value);
            }
            if (hidden(attrs)) return;
            check(node.name, attrs, node.start);
            visitFragment(node.fragment);
            break;
          }
          case 'IfBlock':
            visitFragment(node.consequent);
            visitFragment(node.alternate);
            break;
          case 'EachBlock':
            visitFragment(node.body);
            visitFragment(node.fallback);
            break;
          case 'AwaitBlock':
            visitFragment(node.pending);
            visitFragment(node.then);
            visitFragment(node.catch);
            break;
          case 'KeyBlock':
            visitFragment(node.fragment);
            break;
        }
      };
      if (
        (root.options?.namespace && root.options.namespace !== 'html') ||
        root.options?.customRenderer
      ) {
        limitations.add('Skipped Svelte source using a foreign namespace or custom renderer.');
      } else {
        visitFragment(root.fragment);
      }
    } else {
      limitations.add(
        'HTML uses parse5 source locations with strict structural validation. Browser error recovery is not treated as a successful review; standard optional end tags are allowed. Embedded script/style languages are not validated.',
      );
      const root = parseHTML(content, {
        sourceCodeLocationInfo: true,
        onParseError(error) {
          if (error.code !== 'missing-doctype') {
            throw new SyntaxError(`${error.code} at line ${error.startLine}`);
          }
        },
      });
      // parse5 intentionally repairs unclosed elements and stray end tags. A
      // second syntax parse rejects those repairs without parsing interpolation.
      const structuralErrors: CompilerError[] = [];
      const syntax = parseVueTemplate(content, {
        parseMode: 'html',
        delimiters: ['\0{', '}\0'],
        onError: (error) => structuralErrors.push(error),
      });
      const optionalOffsets = new Set<number>();
      const collectOptional = (node: TemplateChildNode): void => {
        if (node.type !== NodeTypes.ELEMENT) return;
        if (optionalHTMLEndTags.has(node.tag)) optionalOffsets.add(node.loc.start.offset);
        node.children.forEach(collectOptional);
      };
      syntax.children.forEach(collectOptional);
      for (const error of structuralErrors) {
        if (
          error.code !== ErrorCodes.X_MISSING_END_TAG ||
          !optionalOffsets.has(error.loc?.start.offset ?? -1)
        ) {
          throw error;
        }
      }
      const visit = (node: DefaultTreeAdapterMap['node']): void => {
        if ('tagName' in node) {
          if (node.namespaceURI !== 'http://www.w3.org/1999/xhtml' || excludedTag(node.tagName))
            return;
          const attrs: Attributes = new Map();
          for (const attr of node.attrs) {
            if (uncertainAttribute(attr.name, attr.value)) return;
            attrs.set(attr.name, attr.value);
          }
          if (hidden(attrs)) return;
          if (node.sourceCodeLocation) {
            check(node.tagName, attrs, node.sourceCodeLocation.startOffset);
          }
        }
        if ('childNodes' in node) node.childNodes.forEach(visit);
      };
      visit(root);
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new SyntaxError(`Template parse failed for ${filename}: ${detail}`);
  }
  findings.sort((a, b) => a.line - b.line);
  return { findings, limitations: [...limitations] };
}
