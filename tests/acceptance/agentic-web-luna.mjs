// Exercise the real pinned-and-patched LlmClient with paid calls fully intercepted.
import assert from 'node:assert/strict';
import { LlmClient } from '../../.local/agentic-web/runtime/llm.js';
const calls = [];
let failure = false;
globalThis.fetch = async (url, options) => {
  const body = JSON.parse(options.body);
  calls.push({url, body, key:options.headers.Authorization});
  if (failure) return new Response('Invalid key', {status:401});
  const hasReceipt = body.messages.some(m => m.role === 'tool');
  const delta = hasReceipt || !body.tools ? {content:'Fixture report'} : {tool_calls:[{index:0,id:'call_read',type:'function', function:{name:'read_template',arguments:'{}'}}]};
  const chunks = [JSON.stringify({model:body.model,choices:[{delta,finish_reason:hasReceipt?'stop':'tool_calls'}]}),'[DONE]'];
  return new Response(chunks.map(s=>`data: ${s}\n\n`).join(''),{headers:{'Content-Type':'text/event-stream'}});
};
const tools = [{type:'function',function:{name:'read_template',description:'Read local fixture',parameters:{type:'object',properties:{}}}}];
const messages=[{role:'user',content:'A synthetic brief'}];
for (const [base,model,expected] of [
  ['https://api.openai.com/v1','gpt-6-luna',{reasoning_effort:'none'}],
  ['https://openrouter.ai/api/v1','openai/gpt-6-luna',{reasoning:{effort:'none'},provider:{only:['openai'],allow_fallbacks:false,require_parameters:true}}],
  ['https://provider.example/v1','fixture-model',{}],
  ['https://api.openai.com/v1','gpt-4.1-mini',{}],
  ['https://api.openai.com.evil.invalid/v1','gpt-6-luna',{}],
]) {
  const client = new LlmClient({baseUrl:base,apiKey:'fixture'});
  const first = await client.chat({model,messages,tools});
  assert.equal(first.toolCalls[0].function.name,'read_template');
  assert.equal(first.toolCalls[0].id,'call_read');
  const next = await client.chat({model,messages:[...messages,{role:'assistant',content:null,tool_calls:first.toolCalls},{role:'tool',tool_call_id:'call_read',content:'fixture'}],tools});
  assert.equal(next.content,'Fixture report');
  for (const call of calls.slice(-2)) {
    assert.equal(call.url,`${base}/chat/completions`);assert.equal(call.key,'Bearer fixture');
    assert.equal(call.body.model,model); assert.equal(call.body.stream,true);assert.equal(call.body.tool_choice,'auto');
    for(const key of ['reasoning_effort','reasoning','provider']) assert.deepEqual(call.body[key],expected[key]);
  }
}
const before=calls.length;
const mock=new LlmClient({baseUrl:'browser://mock',mock:true});await mock.chat({model:'gpt-6-luna',messages,tools});assert.equal(calls.length,before);
const client=new LlmClient({baseUrl:'https://api.openai.com/v1',apiKey:'fixture'});failure=true;
await assert.rejects(client.chat({model:'gpt-6-luna',messages,tools}),/key|401|Unauthorized/i);assert.equal(calls.length,before+1);
console.log(JSON.stringify({status:'PASS',captured_requests:calls.length,providers_tested:5,tool_round_trips:5,mock_network_calls:0,auth_error_retries:0,real_api_calls:0}));
