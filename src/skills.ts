import { readdir, readFile, stat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDocument } from 'yaml';

export type ReviewStage = 'code' | 'accessibility';
export type ReviewInstruction = {
  id: string;
  name: string;
  kind: 'skill' | 'agent' | 'instructions';
  stage: ReviewStage;
  path: string;
  source: string;
  body: string;
};
export type PluginSource = {
  repository: string;
  ref: string;
  stage: ReviewStage;
  root: string;
};
export type PluginTree = {
  truncated?: boolean;
  tree: Array<{ path?: string; type?: string; mode?: string; size?: number }>;
};
export type PluginReader = {
  tree(source: PluginSource): Promise<PluginTree>;
  read(source: PluginSource, path: string): Promise<string>;
};

const MAX_FILE_BYTES = 32 * 1024;
const MAX_TOTAL_BYTES = 128 * 1024;
const MAX_PROFILES = 20;
const MAX_TREE_ENTRIES = 10000;

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function reviewStage(value: unknown): value is ReviewStage {
  return value === 'code' || value === 'accessibility';
}

function safePath(path: string): boolean {
  return (
    path.length <= 1000 &&
    !/^[\/\\]|[\\\x00-\x1f\x7f]/.test(path) &&
    path.split('/').every((part) => part !== '..' && part !== '.' && part !== '')
  );
}

export function parsePluginSources(value: string | undefined): PluginSource[] {
  if (!value?.trim()) return [];
  let sources: unknown;
  try {
    sources = JSON.parse(value);
  } catch {
    throw new Error('REVIEW_PLUGINS must be a JSON array');
  }
  return validateSources(sources);
}

function validateSources(sources: unknown): PluginSource[] {
  if (!Array.isArray(sources) || sources.length > 4) {
    throw new Error('REVIEW_PLUGINS must contain at most four sources');
  }
  return sources.map((source) => {
    if (
      !record(source) ||
      Object.keys(source).some((key) => !['repository', 'ref', 'stage', 'root'].includes(key)) ||
      typeof source.repository !== 'string' ||
      !/^[\w.-]+\/[\w.-]+$/.test(source.repository) ||
      source.repository.length > 140 ||
      source.repository.split('/').some((part) => part === '.' || part === '..') ||
      typeof source.ref !== 'string' ||
      !/^[a-f0-9]{40}$/i.test(source.ref) ||
      !reviewStage(source.stage) ||
      (source.root !== undefined &&
        (typeof source.root !== 'string' || (source.root !== '' && !safePath(source.root))))
    ) {
      throw new Error(
        'Each REVIEW_PLUGINS source requires repository owner/repo, a full commit SHA, stage code/accessibility, and an optional safe root',
      );
    }
    return {
      repository: source.repository,
      ref: source.ref,
      stage: source.stage,
      root: typeof source.root === 'string' ? source.root : '',
    };
  });
}

function instructionKind(path: string): ReviewInstruction['kind'] | undefined {
  if (/(^|\/)SKILL\.md$/.test(path)) return 'skill';
  if (/(^|\/)AGENTS\.md$/.test(path)) return 'instructions';
  if (/\.agent\.md$/i.test(path) || /(^|\/)agents\/(?!README\.md$)[^/]+\.md$/i.test(path)) {
    return 'agent';
  }
  return undefined;
}

function parseInstruction(
  content: string,
  path: string,
  source: string,
  defaultStage: ReviewStage,
  external: boolean,
): ReviewInstruction {
  const kind = instructionKind(path);
  if (!kind || Buffer.byteLength(content) > MAX_FILE_BYTES) {
    throw new Error(`Unsupported or oversized instruction file: ${path} (limit 32 KiB)`);
  }
  const frontmatter = /^(?:\uFEFF)?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content);
  let metadata: unknown = {};
  if (frontmatter) {
    try {
      const document = parseDocument(frontmatter[1], { uniqueKeys: true, schema: 'core' });
      if (document.errors.length || document.warnings.length) throw new Error('Invalid metadata');
      metadata = document.toJS({ maxAliasCount: 0 });
    } catch {
      throw new Error(`Invalid YAML frontmatter in ${path}`);
    }
  } else if (kind !== 'instructions') {
    throw new Error(`Missing YAML frontmatter in ${path}`);
  }
  if (!record(metadata)) throw new Error(`Expected mapping frontmatter in ${path}`);
  const body = content.slice(frontmatter?.[0].length || 0).trim();
  if (
    !body ||
    (metadata.name !== undefined && (typeof metadata.name !== 'string' || !metadata.name.trim())) ||
    (metadata.description !== undefined && typeof metadata.description !== 'string') ||
    (kind === 'skill' &&
      (typeof metadata.name !== 'string' ||
        !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(metadata.name) ||
        metadata.name.length > 64 ||
        typeof metadata.description !== 'string' ||
        !metadata.description.trim()))
  ) {
    throw new Error(`Invalid instruction metadata or empty body in ${path}`);
  }
  const stage =
    !external && record(metadata.metadata) && metadata.metadata.stage !== undefined
      ? metadata.metadata.stage
      : defaultStage;
  if (!reviewStage(stage)) {
    throw new Error(`Invalid review stage in ${path}`);
  }
  return {
    id: `${source}:${path}`,
    name: typeof metadata.name === 'string' ? metadata.name : path.split('/').pop()!,
    kind,
    stage,
    path,
    source,
    body,
  };
}

export async function loadReviewInstructions(
  options: {
    sources?: PluginSource[];
    reader?: PluginReader;
  } = {},
): Promise<ReviewInstruction[]> {
  const sources = validateSources(options.sources || []);
  const instructions: ReviewInstruction[] = [];
  let bytes = 0;
  const add = (
    content: string,
    path: string,
    source: string,
    stage: ReviewStage,
    external: boolean,
  ) => {
    const id = `${source}:${path}`;
    if (instructions.some((instruction) => instruction.id === id && instruction.stage === stage)) {
      throw new Error(`Duplicate review instruction: ${path}`);
    }
    bytes += Buffer.byteLength(content);
    if (instructions.length >= MAX_PROFILES || bytes > MAX_TOTAL_BYTES) {
      throw new Error('Review instructions exceed 20 profiles or 128 KiB total');
    }
    instructions.push(parseInstruction(content, path, source, stage, external));
  };
  const root = fileURLToPath(new URL('../.github/', import.meta.url));
  let entries = 0;
  const walk = async (directory: string): Promise<void> => {
    for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name, 'en'),
    )) {
      if (++entries > MAX_TREE_ENTRIES) throw new Error('Bundled instruction tree is too large');
      const path = join(directory, entry.name);
      const name = relative(root, path).split(sep).join('/');
      if (entry.isSymbolicLink())
        throw new Error(`Symbolic links are not allowed in bundled profiles: ${name}`);
      if (entry.isDirectory()) await walk(path);
      else if (instructionKind(name)) {
        if ((await stat(path)).size > MAX_FILE_BYTES) {
          throw new Error(`Oversized instruction file: ${name} (limit 32 KiB)`);
        }
        add(await readFile(path, 'utf8'), name, 'bundled', 'code', false);
      }
    }
  };
  await walk(root);
  if (
    !instructions.some(
      (instruction) => instruction.kind === 'skill' && instruction.stage === 'code',
    ) ||
    !instructions.some(
      (instruction) => instruction.kind === 'skill' && instruction.stage === 'accessibility',
    )
  ) {
    throw new Error('Bundled code and accessibility skills are required');
  }
  for (const source of sources) {
    if (!options.reader) throw new Error('A GitHub reader is required for external review plugins');
    const listing = await options.reader.tree(source);
    if (listing.truncated || listing.tree.length > MAX_TREE_ENTRIES) {
      throw new Error(`Incomplete or oversized instruction tree: ${source.repository}`);
    }
    const files = listing.tree
      .filter((entry) => {
        const path = entry.path;
        return (
          path && (!source.root || path.startsWith(`${source.root}/`)) && instructionKind(path)
        );
      })
      .sort((a, b) => a.path!.localeCompare(b.path!, 'en'));
    if (!files.length) throw new Error(`No supported review instructions in ${source.repository}`);
    for (const file of files) {
      const path = file.path!;
      if (
        !safePath(path) ||
        file.type !== 'blob' ||
        !['100644', '100755'].includes(file.mode || '') ||
        typeof file.size !== 'number' ||
        file.size < 0 ||
        file.size > MAX_FILE_BYTES
      ) {
        throw new Error(`Unsafe or oversized plugin instruction: ${path}`);
      }
      add(
        await options.reader.read(source, path),
        path,
        `${source.repository}@${source.ref}`,
        source.stage,
        true,
      );
    }
  }
  return instructions.sort((a, b) =>
    a.stage === b.stage ? a.id.localeCompare(b.id, 'en') : a.stage === 'code' ? -1 : 1,
  );
}
