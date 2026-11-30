import { mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CopilotClientOptions, ModelInfo, SessionConfig } from '@github/copilot-sdk';
import { parseLLMReview, REVIEW_SYSTEM_PROMPT } from './llm';

export type CopilotReviewResult =
  { kind: 'review'; review: unknown; model: string } | { kind: 'unavailable'; reason: string };

interface ReviewSession {
  rpc: { model: { getCurrent(): Promise<{ modelId?: string }> } };
  sendAndWait(
    options: { prompt: string },
    timeout?: number,
  ): Promise<{ data: { content: string } } | undefined>;
}

export interface ReviewCopilotClient {
  start(): Promise<void>;
  getAuthStatus(): Promise<{ isAuthenticated: boolean }>;
  listModels(): Promise<Array<Pick<ModelInfo, 'id' | 'policy'>>>;
  createSession(config: SessionConfig): Promise<ReviewSession>;
  forceStop(): Promise<void>;
}

type ClientFactory = (options: CopilotClientOptions) => Promise<ReviewCopilotClient>;
const createClient: ClientFactory = async (options) => {
  const { CopilotClient } = await import('@github/copilot-sdk');
  return new CopilotClient(options);
};

class CopilotUnavailableError extends Error {}

async function withTimeout<T>(operation: Promise<T>, milliseconds: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new CopilotUnavailableError('Copilot SDK request timed out')),
          milliseconds,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function unavailableReason(error: unknown): string | undefined {
  if (error instanceof CopilotUnavailableError) return error.message;
  if (
    error instanceof Error &&
    /^Timeout after \d+ms waiting for response completion$/.test(error.message)
  ) {
    return 'Copilot SDK response timed out';
  }
  if (!error || typeof error !== 'object') return undefined;
  const code = 'code' in error ? error.code : undefined;
  if (
    [
      'MODULE_NOT_FOUND',
      'ERR_MODULE_NOT_FOUND',
      'ENOENT',
      'ECONNREFUSED',
      'ECONNRESET',
      'ETIMEDOUT',
    ].includes(String(code))
  ) {
    return 'Copilot SDK/runtime or its connection is unavailable';
  }
  const status = 'status' in error ? error.status : undefined;
  const message = error instanceof Error ? error.message : '';
  if (
    [401, 402, 403, 429].includes(Number(status)) ||
    /\b(?:401|402|403|429)\b|no_account|not authenticated|not signed in|authentication required|unauthorized|copilot.*(?:subscription|quota|entitlement|policy)/i.test(
      message,
    )
  ) {
    return 'Copilot authentication, organization policy, or quota does not permit a review';
  }
  if (
    /Could not resolve @github\/copilot-sdk-|Unsupported Copilot CLI (?:architecture|platform)|runtime artifacts.*not found/i.test(
      message,
    )
  ) {
    return 'Copilot SDK runtime is unavailable on this host';
  }
  return undefined;
}

export async function reviewWithCopilot(
  prompt: string,
  env: NodeJS.ProcessEnv = process.env,
  factory: ClientFactory = createClient,
): Promise<CopilotReviewResult> {
  if (env.ENABLE_COPILOT_REVIEW === 'false') {
    return { kind: 'unavailable', reason: 'Copilot SDK review is disabled by configuration' };
  }
  const directory = await mkdtemp(join(tmpdir(), 'dev-pr-review-copilot-'));
  let client: ReviewCopilotClient | undefined;
  try {
    const token = env.COPILOT_GITHUB_TOKEN?.trim();
    const runtimeEnv = { ...env };
    // The model runtime must not inherit the App's private key or other service secrets.
    for (const name of Object.keys(runtimeEnv)) {
      if (/TOKEN|KEY|SECRET|PASSWORD/i.test(name)) delete runtimeEnv[name];
    }
    client = await factory({
      mode: 'empty',
      baseDirectory: env.COPILOT_HOME?.trim() || join(homedir(), '.copilot'),
      workingDirectory: directory,
      gitHubToken: token,
      useLoggedInUser: !token && env.GITHUB_ACTIONS !== 'true',
      env: {
        ...runtimeEnv,
        GH_PROMPT_DISABLED: '1',
        GIT_TERMINAL_PROMPT: '0',
        GCM_INTERACTIVE: 'Never',
      },
      logLevel: 'none',
    });
    await withTimeout(client.start(), 20000);
    const auth = await withTimeout(client.getAuthStatus(), 20000);
    if (!auth.isAuthenticated) {
      return {
        kind: 'unavailable',
        reason: 'No existing Copilot authentication is available; no login was requested',
      };
    }
    const models = (await withTimeout(client.listModels(), 20000)).filter(
      (model) => model.policy?.state !== 'disabled',
    );
    const model = env.COPILOT_MODEL?.trim();
    if (!models.length || (model && !models.some((candidate) => candidate.id === model))) {
      return {
        kind: 'unavailable',
        reason: 'No permitted Copilot model is available for this review',
      };
    }
    let usedModel: string | undefined;
    const session = await withTimeout(
      client.createSession({
        model,
        workingDirectory: directory,
        configDirectory: directory,
        enableConfigDiscovery: false,
        enableFileHooks: false,
        enableSkills: false,
        enableSessionStore: false,
        memory: { enabled: false },
        infiniteSessions: { enabled: false },
        tools: [],
        availableTools: [],
        excludedTools: ['builtin:*', 'mcp:*', 'custom:*'],
        onPermissionRequest: () => ({
          kind: 'reject',
          feedback: 'Tools are disabled for diff-only reviews',
        }),
        systemMessage: { mode: 'replace', content: REVIEW_SYSTEM_PROMPT },
        onEvent: (event) => {
          if (event.type === 'assistant.usage' && !event.agentId) usedModel = event.data.model;
        },
      }),
      20000,
    );
    const response = await withTimeout(session.sendAndWait({ prompt }, 90000), 95000);
    if (!response?.data.content?.trim()) throw new Error('Copilot returned no review content');
    const review = parseLLMReview(response.data.content, 'copilot');
    const actualModel =
      usedModel || (await withTimeout(session.rpc.model.getCurrent(), 5000)).modelId;
    if (!actualModel) throw new Error('Copilot completed the review without reporting its model');
    return {
      kind: 'review',
      review,
      model: actualModel,
    };
  } catch (error) {
    const reason = unavailableReason(error);
    if (!reason) throw error;
    return { kind: 'unavailable', reason };
  } finally {
    try {
      if (client) await withTimeout(client.forceStop(), 5000);
    } finally {
      await rm(directory, { recursive: true });
    }
  }
}
