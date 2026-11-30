import {readFileSync} from 'node:fs';

const metadata: unknown = JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8'));
if (!metadata || typeof metadata !== 'object' ||
    !('name' in metadata) || typeof metadata.name !== 'string' || !metadata.name.trim() ||
    !('version' in metadata) || typeof metadata.version !== 'string' || !metadata.version.trim()) {
  throw new Error('package.json must define a non-empty app name and version');
}

const iconBaseUrl = 'https://raw.githubusercontent.com/primer/octicons/main/icons';

export const APP_CONFIG = Object.freeze({
  name:metadata.name,
  version:metadata.version,
  githubOrganization:'DevBuildStudio',
  // Keep the existing marker so deployed bots update their earlier comments.
  reviewCommentMarker:'<!-- dev-pr-review-bot-ai-review -->',
  maxFiles:80,
  maxStaticFileBytes:1024*1024,
  icons:Object.freeze({
    info:`${iconBaseUrl}/info-16.svg`,
    warning:`${iconBaseUrl}/alert-16.svg`,
    error:`${iconBaseUrl}/x-circle-16.svg`,
    success:`${iconBaseUrl}/check-circle-16.svg`,
    review:`${iconBaseUrl}/code-review-16.svg`,
    staticReview:`${iconBaseUrl}/search-16.svg`,
  }),
});
