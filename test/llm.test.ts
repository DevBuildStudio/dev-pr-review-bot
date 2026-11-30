import {test} from 'node:test';
import assert from 'node:assert/strict';
import {askLLM, resolveLLMConfig, type ProviderId} from '../src/llm';

const review = {summary:'Checked changes', findings:[], testRecommendations:[]};

test('no keys selects static mode, including blank keys',()=>{
  assert.equal(resolveLLMConfig({}),undefined);
  assert.equal(resolveLLMConfig({OPENAI_API_KEY:' ',ANTHROPIC_API_KEY:''}),undefined);
});

test('requires an explicit provider when multiple keys exist',()=>{
  assert.throws(()=>resolveLLMConfig({OPENAI_API_KEY:'one',MISTRAL_API_KEY:'two'}),/Multiple.*LLM_PROVIDER/);
  assert.equal(resolveLLMConfig({OPENAI_API_KEY:'one',MISTRAL_API_KEY:'two',LLM_PROVIDER:'MISTRAL'})?.apiKey,'two');
  assert.throws(()=>resolveLLMConfig({LLM_API_KEY:'legacy',GEMINI_API_KEY:'two'}),/Multiple/);
});

test('rejects invalid provider selection and missing selected credentials',()=>{
  assert.throws(()=>resolveLLMConfig({LLM_PROVIDER:'typo'}),/Unknown LLM_PROVIDER/);
  assert.throws(()=>resolveLLMConfig({LLM_PROVIDER:'anthropic',OPENAI_API_KEY:'one'}),/requires ANTHROPIC_API_KEY/);
});

test('preserves legacy endpoints and allows model overrides',()=>{
  const config = resolveLLMConfig({LLM_API_KEY:'legacy',LLM_BASE_URL:'https://example.test/v1/',LLM_MODEL:'custom-model'});
  assert.equal(config?.provider.id,'openai');
  assert.equal(config?.baseUrl,'https://example.test/v1');
  assert.equal(config?.model,'custom-model');
  assert.equal(resolveLLMConfig({LLM_PROVIDER:'mistral',LLM_API_KEY:'legacy'})?.provider.id,'mistral');
  assert.throws(()=>resolveLLMConfig({OPENAI_API_KEY:'one',LLM_BASE_URL:'file:///tmp'}),/HTTP/);
});

const cases: Array<{id: ProviderId; key: string; url: string; header: string; auth: string; response: object}> = [
  {id:'openai',key:'OPENAI_API_KEY',url:'https://api.openai.com/v1/chat/completions',header:'Authorization',auth:'Bearer test-key',response:{choices:[{finish_reason:'stop',message:{content:JSON.stringify(review)}}]}},
  {id:'mistral',key:'MISTRAL_API_KEY',url:'https://api.mistral.ai/v1/chat/completions',header:'Authorization',auth:'Bearer test-key',response:{choices:[{finish_reason:'stop',message:{content:JSON.stringify(review)}}]}},
  {id:'anthropic',key:'ANTHROPIC_API_KEY',url:'https://api.anthropic.com/v1/messages',header:'x-api-key',auth:'test-key',response:{stop_reason:'end_turn',content:[{type:'text',text:JSON.stringify(review)}]}},
  {id:'gemini',key:'GEMINI_API_KEY',url:'https://generativelanguage.googleapis.com/v1beta/models/custom-model:generateContent',header:'x-goog-api-key',auth:'test-key',response:{candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify(review)}]}}]}},
];
for (const example of cases) {
  test(`routes ${example.id} using its API format and configured model`,async t=>{
    const config = resolveLLMConfig({[example.key]:'test-key',LLM_MODEL:'custom-model'});
    assert.ok(config);
    const fetchMock = t.mock.method(globalThis,'fetch',async (url: Parameters<typeof fetch>[0],init?: Parameters<typeof fetch>[1])=>{
      assert.equal(String(url),example.url);
      assert.equal(new Headers(init?.headers).get(example.header),example.auth);
      assert.equal(init?.method,'POST');
      const body = JSON.parse(String(init?.body));
      if (example.id === 'anthropic') {
        assert.equal(new Headers(init?.headers).get('anthropic-version'),'2023-06-01');
        assert.equal(body.max_tokens,4096);
        assert.equal(body.messages[0].content,'review this');
      } else if (example.id === 'gemini') {
        assert.equal(body.contents[0].parts[0].text,'review this');
        assert.equal(body.generationConfig.responseMimeType,'application/json');
      } else {
        assert.equal(body.messages[1].content,'review this');
        assert.equal(body.response_format.type,'json_object');
      }
      if (example.id !== 'gemini') assert.equal(body.model,'custom-model');
      return Response.json(example.response);
    });
    assert.deepEqual(await askLLM('review this',config),review);
    assert.equal(fetchMock.mock.callCount(),1);
  });
}

test('HTTP errors are explicit, do not expose credentials, and are not retried',async t=>{
  const config = resolveLLMConfig({OPENAI_API_KEY:'do-not-log-this'});
  assert.ok(config);
  const fetchMock = t.mock.method(globalThis,'fetch',async ()=>new Response('provider detail',{status:401}));
  await assert.rejects(askLLM('review',config),{message:'LLM request failed (openai): HTTP 401'});
  assert.equal(fetchMock.mock.callCount(),1);
});

test('rejects empty, malformed, incomplete and wrong-shaped model responses',async t=>{
  const config = resolveLLMConfig({OPENAI_API_KEY:'test-key'});
  assert.ok(config);
  const responses = [
    {choices:[]},
    {choices:[{message:{content:'not JSON'}}]},
    {choices:[{message:{content:'{}'}}]},
    {choices:[{finish_reason:'length',message:{content:JSON.stringify(review)}}]},
  ];
  t.mock.method(globalThis,'fetch',async ()=>Response.json(responses.shift()));
  await assert.rejects(askLLM('review',config),/no content/);
  await assert.rejects(askLLM('review',config),/invalid JSON/);
  await assert.rejects(askLLM('review',config),/invalid review structure/);
  await assert.rejects(askLLM('review',config),/incomplete or blocked/);
});

test('rejects blocked Gemini and truncated Anthropic output',async t=>{
  t.mock.method(globalThis,'fetch',async ()=>Response.json({candidates:[],stop_reason:'max_tokens'}));
  const gemini = resolveLLMConfig({GEMINI_API_KEY:'test-key'});
  const anthropic = resolveLLMConfig({ANTHROPIC_API_KEY:'test-key'});
  assert.ok(gemini);
  assert.ok(anthropic);
  await assert.rejects(askLLM('review',gemini),/incomplete or blocked/);
  await assert.rejects(askLLM('review',anthropic),/incomplete or blocked/);
});
