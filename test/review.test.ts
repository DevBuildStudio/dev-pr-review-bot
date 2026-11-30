import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseAddedLines,validateReview,buildPrompt,renderReview,reviewChanges, type ReviewOptions} from '../src/review';
import {resolveLLMConfig} from '../src/llm';
import {readFileSync} from 'node:fs';
const patch='@@ -4,2 +4,3 @@\n unchanged\n+new line\n-old line\n+another line\n context';
test('tracks only new-side added lines',()=>assert.deepEqual([...parseAddedLines(patch)],[5,6]));
test('rejects hallucinated paths and non-added lines',()=>{
 const out=validateReview({summary:'ok',findings:[{path:'a.ts',line:5,severity:'high',category:'bug',title:'bug',explanation:'detail'},{path:'a.ts',line:4,severity:'high',category:'bug',title:'wrong',explanation:'detail'},{path:'secret.ts',line:5,severity:'high',category:'bug',title:'wrong',explanation:'detail'}],testRecommendations:['test it']},[{filename:'a.ts',patch}]);
 assert.equal(out.findings.length,1); assert.equal(out.findings[0].line,5); assert.match(renderReview(out,0),/a.ts:5/);
});
test('limits prompt size',()=>assert.ok(buildPrompt([{filename:'a.ts',patch:'x'.repeat(5000)}],{security:true,tests:true,maxDiffChars:100}).length<1200));

test('counts added increment expressions instead of treating them as file headers',()=>{
 assert.deepEqual([...parseAddedLines('--- a.ts\n+++ a.ts\n@@ -1 +1,2 @@\n+++counter;\n+next();')],[1,2]);
});

const staticOptions: ReviewOptions = {
 security:true, tests:true, maxDiffChars:45000, maxFindings:8,
 copilotReviewer:async ()=>({kind:'unavailable',reason:'No existing Copilot access is available'}),
 loadContent:async ()=>'if (true) {}\nif (false) {}\n',
};
const staticFile = {filename:'src/a.ts',patch:'@@ -1 +1,2 @@\n if (true) {}\n+if (false) {}',status:'modified'};

test('no-key mode runs real ESLint and reports only changed lines without an LLM request',async t=>{
 const request = t.mock.method(globalThis,'fetch',async ()=>{throw new Error('No network expected');});
 const result = await reviewChanges([staticFile],{...staticOptions,llm:resolveLLMConfig({})});
 assert.equal(result.mode,'static');
 assert.equal(result.review.findings.length,1);
 assert.equal(result.review.findings[0].path,'src/a.ts');
 assert.equal(result.review.findings[0].line,2);
 assert.match(result.review.findings[0].title,/no-constant-condition/);
 assert.equal(request.mock.callCount(),0);
 const body = renderReview(result.review,result.skipped,result.mode);
 assert.match(body,/Static Review/);
 assert.doesNotMatch(body,/AI Review|AI suggestions/);
});

test('static mode supports TSX and reports a clean supported file accurately',async ()=>{
 const file = {filename:'component.tsx',patch:'@@ -0,0 +1 @@\n+const el: JSX.Element = <div />;'};
 const result = await reviewChanges([file],{...staticOptions,loadContent:async ()=>'const el: JSX.Element = <div />;'});
 assert.equal(result.review.findings.length,0);
 assert.equal(result.skipped,0);
 assert.match(result.review.summary,/Analyzed 1/);
});

test('static mode skips unsupported, deleted and dependency files without fetching them',async ()=>{
 const files = ['README.md','node_modules/lib/a.js','dist/a.js','a.min.js'].map(filename=>({...staticFile,filename}));
 files.push({...staticFile,status:'removed'});
 const result = await reviewChanges(files,{...staticOptions,loadContent:async ()=>{throw new Error('Must not load skipped files');}});
 assert.equal(result.skipped,5);
 assert.match(result.review.summary,/Analyzed 0/);
});

test('static parsing failures are errors rather than clean reviews',async ()=>{
 await assert.rejects(reviewChanges([staticFile],{...staticOptions,loadContent:async ()=>'const = ;'}),/Static analysis failed for src\/a.ts/);
});

test('PR inline ESLint directives cannot disable bot-owned rules',async ()=>{
 const file = {...staticFile,patch:'@@ -0,0 +1,2 @@\n+/* eslint-disable */\n+if (true) {}'};
 const result = await reviewChanges([file],{...staticOptions,loadContent:async ()=>'/* eslint-disable */\nif (true) {}'});
 assert.equal(result.review.findings.length,1);
 assert.equal(result.review.findings[0].line,2);
 assert.match(result.review.findings[0].title,/no-constant-condition/);
});

test('caps static findings while still analyzing remaining files',async t=>{
 const loadContent = t.mock.fn(staticOptions.loadContent);
 const result = await reviewChanges([staticFile,{...staticFile,filename:'b.js'}],{...staticOptions,maxFindings:1,loadContent});
 assert.equal(result.review.findings.length,1);
 assert.equal(loadContent.mock.callCount(),2);
});

test('configured-key mode calls the model and does not fetch full source files',async t=>{
 const finding = {path:'src/a.ts',line:2,severity:'high',category:'bug',title:'Issue',explanation:'Details'};
 const request = t.mock.method(globalThis,'fetch',async ()=>Response.json({choices:[{message:{content:JSON.stringify({summary:'AI result',findings:[finding,{...finding,line:1}],testRecommendations:[]})}}]}));
 const llm = resolveLLMConfig({MISTRAL_API_KEY:'test-key'});
 assert.ok(llm);
 const result = await reviewChanges([staticFile],{...staticOptions,llm,copilotReviewer:async ()=>{throw new Error('Provider key must bypass Copilot');},loadContent:async ()=>{throw new Error('AI mode uses diffs');}});
 assert.equal(result.mode,'llm');
 assert.equal(result.review.model,llm.model);
 assert.match(renderReview(result.review,0,result.mode),new RegExp(`Model used:\\*\\* \\x60${llm.model}\\x60`));
 assert.equal(result.review.findings.length,1);
 assert.equal(request.mock.callCount(),1);
});

test('Copilot reviews use diffs and retain changed-line validation',async ()=>{
 const finding = {path:'src/a.ts',line:2,severity:'high',category:'bug',title:'Issue',explanation:'Details'};
 const result = await reviewChanges([staticFile],{
  ...staticOptions,
  copilotReviewer:async ()=>({kind:'review',model:'test-model',review:{summary:'Reviewed',findings:[finding,{...finding,line:1}],testRecommendations:[]}}),
  loadContent:async ()=>{throw new Error('Copilot mode must not fetch full source');},
 });
 assert.equal(result.mode,'copilot');
 assert.equal(result.review.findings.length,1);
 assert.equal(result.review.model,'test-model');
 assert.equal(result.review.provider,'GitHub Copilot SDK');
 assert.match(renderReview(result.review,0,result.mode),/Copilot AI Review/);
 assert.match(renderReview(result.review,0,result.mode),/Model used:\*\* `test-model`/);
});

test('fork privacy gate prevents any Copilot request while allowing static analysis',async ()=>{
 const result = await reviewChanges([staticFile],{
  ...staticOptions,allowCopilot:false,
  copilotReviewer:async ()=>{throw new Error('Fork code must not reach Copilot');},
 });
 assert.equal(result.mode,'static');
 assert.match(result.fallbackReason || '',/untrusted fork/);
 assert.equal(result.review.findings.length,1);
});

test('static fallback explains unavailable Copilot access in the report',async ()=>{
 const result = await reviewChanges([staticFile],staticOptions);
 assert.match(result.review.summary,/No existing Copilot access is available/);
 assert.equal(result.fallbackReason,'No existing Copilot access is available');
 assert.match(renderReview(result.review,0,result.mode),/Model used:\*\* None \(static analysis only\)/);
});

test('provider failures do not silently fall back to static analysis',async t=>{
 t.mock.method(globalThis,'fetch',async ()=>new Response(null,{status:429}));
 const loadContent = t.mock.fn(staticOptions.loadContent);
 const llm = resolveLLMConfig({OPENAI_API_KEY:'test-key'});
 assert.ok(llm);
 await assert.rejects(reviewChanges([staticFile],{...staticOptions,llm,loadContent}),/HTTP 429/);
 assert.equal(loadContent.mock.callCount(),0);
});

test('comments use package branding, SVG status images and readable severity labels',()=>{
 const metadata = JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8'));
 const body = renderReview({summary:'Checked changes',findings:[{path:'a.ts',line:1,severity:'high',category:'bug',title:'Issue',explanation:'Details'}],testRecommendations:[]},1,'static');
 assert.ok(body.includes(`${metadata.name} Static Review`));
 assert.ok(body.includes(`${metadata.name} v${metadata.version}`));
 assert.match(body,/!\[error\]\(https:\/\/raw\.githubusercontent\.com\/primer\/octicons\/main\/icons\/x-circle-16\.svg\) HIGH/);
 assert.match(body,/!\[warning\]\([^)]+\.svg\)/);
 assert.match(body,/!\[success\]\([^)]+\.svg\)/);
});
