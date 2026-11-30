import type { Context, Probot } from 'probot';
import {renderReview, reviewChanges, type ChangedFile} from './review';
import {resolveLLMConfig} from './llm';
import {APP_CONFIG} from './config';

const inFlight = new Set<string>();
const enabled = (name: string) => process.env[name] !== 'false';

export async function reviewPR(context: Pick<Context,'octokit'|'log'>, owner: string, repo: string, number: number) {
    const key = `${owner}/${repo}#${number}`;
    if (inFlight.has(key)) return;
    inFlight.add(key);
    try {
      const {data: pr} = await context.octokit.pulls.get({owner,repo,pull_number:number});
      if (pr.state !== 'open' || pr.draft) return;
      const headRepo = pr.head.repo;
      if (!headRepo) throw new Error('The PR head repository is unavailable');
      const llm = resolveLLMConfig();
      // Avoid sending forked/untrusted PR code to third-party LLMs unless explicitly configured.
      if (llm && pr.head.repo?.fork && process.env.ALLOW_FORK_REVIEWS !== 'true') {
        context.log.info({key}, '[WARN] Skipping fork PR (set ALLOW_FORK_REVIEWS=true to enable)');
        return;
      }
      const files = await context.octokit.paginate(context.octokit.pulls.listFiles,{owner,repo,pull_number:number,per_page:100});
      const eligible: ChangedFile[] = files.slice(0,APP_CONFIG.maxFiles).filter((f:any)=> f.patch && !/\.(lock|svg|png|jpg|jpeg|gif|pdf|snap)$/i.test(f.filename)).map((f:any)=>({filename:f.filename,patch:f.patch,status:f.status}));
      if (!eligible.length) return;
      const maxDiffChars = Math.min(Math.max(Number(process.env.MAX_DIFF_CHARS)||45000,1000),100000);
      const {review,mode,skipped,fallbackReason} = await reviewChanges(eligible,{
        llm, security:enabled('ENABLE_SECURITY_REVIEW'), tests:enabled('ENABLE_TEST_REVIEW'), maxDiffChars,
        allowCopilot:!headRepo.fork || process.env.ALLOW_FORK_REVIEWS === 'true',
        maxFindings:Math.min(Math.max(Number(process.env.MAX_FINDINGS)||8,1),30),
        loadContent:async file=>{
          const {data} = await context.octokit.repos.getContent({
            owner:headRepo.owner.login, repo:headRepo.name, path:file.filename, ref:pr.head.sha,
          });
          if (fallbackReason) context.log.warn({key},`[WARN] Static fallback: ${fallbackReason}`);
          if (Array.isArray(data) || data.type !== 'file' || data.encoding !== 'base64' ||
              typeof data.content !== 'string' || data.size > APP_CONFIG.maxStaticFileBytes) {
            throw new Error(`Cannot statically analyze ${file.filename}: expected a text file of at most 1 MiB`);
          }
          return Buffer.from(data.content,'base64').toString('utf8');
        },
      });
      const body = renderReview(review,files.length-eligible.length+skipped,mode);
      // Reuse existing bot comment instead of spamming a new comment on each synchronize event.
      const comments = await context.octokit.paginate(context.octokit.issues.listComments,{owner,repo,issue_number:number,per_page:100});
      const previous = comments.find((c:any)=>c.body?.includes(APP_CONFIG.reviewCommentMarker) && c.user?.type === 'Bot');
      if (previous) await context.octokit.issues.updateComment({owner,repo,comment_id:previous.id,body});
      else await context.octokit.issues.createComment({owner,repo,issue_number:number,body});
      context.log.info({key,mode,provider:llm?.provider.id,model:llm?.model,findings:review.findings.length},'[OK] Review published');
    } catch (error) { context.log.error({error,key},'[ERROR] Review failed'); throw error; }
    finally { inFlight.delete(key); }
  }

export default function app(probot: Probot) {
  probot.on(['pull_request.opened','pull_request.synchronize','pull_request.reopened','pull_request.ready_for_review'],async context=>{
    const {owner,repo} = context.repo();
    await reviewPR(context,owner,repo,context.payload.pull_request.number);
  });
  probot.on('issue_comment.created',async context=>{
    if (!context.payload.issue.pull_request || !/^\/(ai-review|qantra-review)\s*$/i.test(context.payload.comment.body.trim())) return;
    const {owner,repo} = context.repo();
    // Restrict commands to collaborators with write or higher permission.
    const username = context.payload.comment.user.login;
    const permission = await context.octokit.repos.getCollaboratorPermissionLevel({owner,repo,username});
    if (!['admin','maintain','write'].includes(permission.data.permission)) return;
    await reviewPR(context,owner,repo,context.payload.issue.number);
  });
}
