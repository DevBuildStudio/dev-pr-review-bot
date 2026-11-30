import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {Probot} from 'probot';
import {reviewPR} from './app';

export function getReviewTarget(env: NodeJS.ProcessEnv, event: unknown): {owner: string; repo: string; number: number} {
  if (!env.GITHUB_REPOSITORY || !/^[\w.-]+\/[\w.-]+$/.test(env.GITHUB_REPOSITORY)) {
    throw new Error('GITHUB_REPOSITORY must identify the target owner/repository');
  }
  const [owner,repo] = env.GITHUB_REPOSITORY.split('/');
  let number: unknown;
  if (env.GITHUB_EVENT_NAME === 'pull_request_target') {
    number = event && typeof event === 'object' && 'number' in event ? event.number : undefined;
  } else if (env.GITHUB_EVENT_NAME === 'workflow_dispatch') {
    number = Number(env.REVIEW_PR_NUMBER);
  } else {
    throw new Error('Only trusted pull_request_target or workflow_dispatch events are supported');
  }
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number <= 0) {
    throw new Error('A positive integer pull request number is required');
  }
  return {owner,repo,number};
}

export async function runAction(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  if (!env.GITHUB_EVENT_PATH) throw new Error('GITHUB_EVENT_PATH is required');
  const event: unknown = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH,'utf8'));
  const {owner,repo,number} = getReviewTarget(env,event);
  const appId = Number(env.APP_ID);
  if (!Number.isSafeInteger(appId) || appId <= 0) throw new Error('A valid APP_ID is required');
  const privateKey = env.PRIVATE_KEY?.trim().replace(/\\n/g,'\n');
  if (!privateKey) throw new Error('Set the APP_PRIVATE_KEY Actions secret to the GitHub App private key');
  const probot = new Probot({appId,privateKey});
  const appOctokit = await probot.auth();
  const {data:installation} = await appOctokit.apps.getRepoInstallation({owner,repo});
  const octokit = await probot.auth(installation.id);
  await reviewPR({octokit,log:probot.log},owner,repo,number);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try { await runAction(); }
  catch (error) {
    console.error(`[ERROR] Review action failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
    process.exitCode = 1;
  }
}
