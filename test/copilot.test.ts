import { test } from 'node:test';
import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import type { CopilotClientOptions, SessionConfig } from '@github/copilot-sdk';
import { reviewWithCopilot, type ReviewCopilotClient } from '../src/copilot';

const review = { summary: 'Reviewed diff', findings: [], testRecommendations: [] };

function fixture() {
  let clientOptions: CopilotClientOptions | undefined;
  let sessionOptions: SessionConfig | undefined;
  let sentPrompt: string | undefined;
  let stopped = 0;
  const session = {
    rpc: {
      model: { getCurrent: async (): Promise<{ modelId?: string }> => ({ modelId: 'test-model' }) },
    },
    sendAndWait: async (message: { prompt: string }) => {
      sentPrompt = message.prompt;
      return { data: { content: JSON.stringify(review) } };
    },
  };
  const client: ReviewCopilotClient = {
    start: async () => {},
    getAuthStatus: async () => ({ isAuthenticated: true }),
    listModels: async () => [{ id: 'test-model' }],
    createSession: async (options) => {
      sessionOptions = options;
      return session;
    },
    forceStop: async () => {
      stopped++;
    },
  };
  return {
    client,
    session,
    emitUsage: (model: string, agentId?: string) =>
      sessionOptions?.onEvent?.({
        type: 'assistant.usage',
        data: { model },
        agentId,
        id: 'fixture-usage',
        parentId: null,
        timestamp: '2026-01-01T00:00:00.000Z',
        ephemeral: true,
      }),
    factory: async (options: CopilotClientOptions) => {
      clientOptions = options;
      return client;
    },
    get clientOptions() {
      return clientOptions;
    },
    get sessionOptions() {
      return sessionOptions;
    },
    get sentPrompt() {
      return sentPrompt;
    },
    get stopped() {
      return stopped;
    },
  };
}

test('Copilot reuses existing authentication without exposing tools, prompts or App credentials', async () => {
  const f = fixture();
  const result = await reviewWithCopilot(
    'untrusted diff',
    { APP_PRIVATE_KEY: 'fixture-key', GHE_TOKEN: 'fixture-token', COPILOT_MODEL: 'test-model' },
    f.factory,
  );
  assert.deepEqual(result, { kind: 'review', review, model: 'test-model' });
  assert.equal(f.clientOptions?.useLoggedInUser, true);
  assert.equal(f.clientOptions?.mode, 'empty');
  assert.equal(f.clientOptions?.env?.APP_PRIVATE_KEY, undefined);
  assert.equal(f.clientOptions?.env?.GHE_TOKEN, undefined);
  assert.equal(f.clientOptions?.env?.GH_PROMPT_DISABLED, '1');
  assert.equal(f.sessionOptions?.enableConfigDiscovery, false);
  assert.equal(f.sessionOptions?.enableFileHooks, false);
  assert.equal(f.sessionOptions?.enableSkills, false);
  assert.equal(f.sessionOptions?.enableSessionStore, false);
  assert.deepEqual(f.sessionOptions?.memory, { enabled: false });
  assert.deepEqual(f.sessionOptions?.tools, []);
  assert.deepEqual(f.sessionOptions?.availableTools, []);
  assert.deepEqual(f.sessionOptions?.excludedTools, ['builtin:*', 'mcp:*', 'custom:*']);
  assert.equal(f.sessionOptions?.onUserInputRequest, undefined);
  assert.equal(f.sessionOptions?.onMcpAuthRequest, undefined);
  assert.equal(f.sessionOptions?.onShellAuthenticationRequest, undefined);
  assert.equal(f.sentPrompt, 'untrusted diff');
  assert.equal(f.stopped, 1);
  assert.ok(f.clientOptions?.workingDirectory);
  await assert.rejects(access(f.clientOptions.workingDirectory), { code: 'ENOENT' });
});

test('Actions uses only its explicitly handed-off automatic token for Copilot', async () => {
  const f = fixture();
  await reviewWithCopilot(
    'diff',
    {
      GITHUB_ACTIONS: 'true',
      COPILOT_GITHUB_TOKEN: 'automatic-fixture-token',
      GITHUB_TOKEN: 'other-fixture-token',
    },
    f.factory,
  );
  assert.equal(f.clientOptions?.gitHubToken, 'automatic-fixture-token');
  assert.equal(f.clientOptions?.useLoggedInUser, false);
  assert.equal(f.clientOptions?.env?.GITHUB_TOKEN, undefined);
  assert.equal(f.clientOptions?.env?.COPILOT_GITHUB_TOKEN, undefined);
});

test('disabled Copilot never loads or starts the SDK', async () => {
  const result = await reviewWithCopilot('diff', { ENABLE_COPILOT_REVIEW: 'false' }, async () => {
    throw new Error('SDK must not be loaded');
  });
  assert.equal(result.kind, 'unavailable');
});

test('Copilot reports the model actually used, not the requested or default alias', async () => {
  const f = fixture();
  f.session.sendAndWait = async () => {
    f.emitUsage('concrete-review-model');
    f.emitUsage('subagent-model', 'other-agent');
    return { data: { content: JSON.stringify(review) } };
  };
  const result = await reviewWithCopilot('diff', { COPILOT_MODEL: 'test-model' }, f.factory);
  assert.equal(result.kind, 'review');
  if (result.kind === 'review') assert.equal(result.model, 'concrete-review-model');

  const defaultSession = fixture();
  defaultSession.session.rpc.model.getCurrent = async () => ({ modelId: 'runtime-default-model' });
  const defaultResult = await reviewWithCopilot('diff', {}, defaultSession.factory);
  assert.equal(defaultResult.kind, 'review');
  if (defaultResult.kind === 'review') assert.equal(defaultResult.model, 'runtime-default-model');
});

test('missing authentication and disabled or inaccessible models never receive the diff', async () => {
  for (const scenario of ['no-auth', 'disabled-model', 'unknown-model']) {
    const f = fixture();
    if (scenario === 'no-auth') f.client.getAuthStatus = async () => ({ isAuthenticated: false });
    if (scenario === 'disabled-model')
      f.client.listModels = async () => [
        { id: 'test-model', policy: { state: 'disabled', terms: '' } },
      ];
    const result = await reviewWithCopilot(
      'private diff',
      scenario === 'unknown-model' ? { COPILOT_MODEL: 'unknown' } : {},
      f.factory,
    );
    assert.equal(result.kind, 'unavailable');
    assert.equal(f.sessionOptions, undefined);
    assert.equal(f.sentPrompt, undefined);
    assert.equal(f.stopped, 1);
  }
});

test('unavailable runtime, denied access and response timeouts return explicit fallback reasons', async () => {
  for (const error of [
    Object.assign(new Error('missing runtime'), { code: 'ENOENT' }),
    Object.assign(new Error('access denied'), { status: 403 }),
    new Error('Authentication required: run gh auth login'),
    new Error('Timeout after 90000ms waiting for response completion'),
  ]) {
    const f = fixture();
    f.session.sendAndWait = async () => {
      throw error;
    };
    const result = await reviewWithCopilot('diff', {}, f.factory);
    assert.equal(result.kind, 'unavailable');
    if (result.kind === 'unavailable') assert.ok(result.reason.length > 0);
    assert.equal(f.stopped, 1);
  }
  const missing = await reviewWithCopilot('diff', {}, async () => {
    throw Object.assign(new Error('module missing'), { code: 'ERR_MODULE_NOT_FOUND' });
  });
  assert.equal(missing.kind, 'unavailable');
});

test('malformed output and unexpected SDK failures are errors, never clean static fallbacks', async () => {
  for (const content of ['not json', '{}', '']) {
    const f = fixture();
    f.session.sendAndWait = async () => ({ data: { content } });
    await assert.rejects(
      reviewWithCopilot('diff', {}, f.factory),
      /invalid JSON|invalid review structure|no review content/,
    );
    assert.equal(f.stopped, 1);
  }
  const f = fixture();
  f.client.start = async () => {
    throw new TypeError('SDK defect');
  };
  await assert.rejects(reviewWithCopilot('diff', {}, f.factory), /SDK defect/);
  assert.equal(f.stopped, 1);
  const noModel = fixture();
  noModel.session.rpc.model.getCurrent = async () => ({});
  await assert.rejects(
    reviewWithCopilot('diff', {}, noModel.factory),
    /without reporting its model/,
  );
});

test('cleanup failures remain explicit and temporary files are still removed', async () => {
  const f = fixture();
  f.client.forceStop = async () => {
    throw new Error('Runtime cleanup failed');
  };
  await assert.rejects(reviewWithCopilot('diff', {}, f.factory), /Runtime cleanup failed/);
  assert.ok(f.clientOptions?.workingDirectory);
  await assert.rejects(access(f.clientOptions.workingDirectory), { code: 'ENOENT' });
});
