import assert from 'node:assert/strict';
import test from 'node:test';
import {estimateCoverUsage,identifyCover,isCoverPhoto,parseCoverSuggestion} from '../backend/cover-ai.js';

const sample = 'data:image/jpeg;base64,'+Buffer.from([255,216,255,224,255,217]).toString('base64');

test('AI cover validation only accepts bounded, canonically encoded JPEG data', () => {
  assert.ok(isCoverPhoto(sample));
  assert.equal(isCoverPhoto('https://example.com/cover.jpg'),false);
  assert.equal(isCoverPhoto(sample+'='),false);
  assert.equal(isCoverPhoto(sample.replace('jpeg','png')),false);
  assert.equal(isCoverPhoto('data:image/jpeg;base64,QUJD'),false);
  assert.equal(isCoverPhoto(sample+'A'.repeat(500000)),false);
});

test('AI suggestions preserve Greek text and omit uncertain or invalid fields', () => {
  const result = parseCoverSuggestion('```json\n{"title":" Ελληνικός τίτλος ","author":null,"publisher":"x\\u0000y","isbn":123}\n```');
  assert.deepEqual(result,{title:'Ελληνικός τίτλος',author:null,publisher:null});
  assert.throws(() => parseCoverSuggestion('This looks like a book.'));
  assert.throws(() => parseCoverSuggestion('[]'));
  assert.deepEqual(parseCoverSuggestion({title:'Ελληνικά',author:null,publisher:null}),{title:'Ελληνικά',author:null,publisher:null});
});

test('Workers AI receives only the cover and fixed prompt and can refuse at its quota', async () => {
  let usage;
  const result = await identifyCover(sample,async (url,options) => {
    assert.match(url,/^https:\/\/api\.cloudflare\.com\/client\/v4\/accounts\/[^/]+\/ai\/run\/@cf\/google\/gemma-4-26b-a4b-it$/);
    const body = JSON.parse(options.body);
    assert.equal(options.method,'POST');
    assert.equal(body.store,false);
    assert.deepEqual(body.response_format,{type:'json_object'});
    assert.equal(body.chat_template_kwargs.enable_thinking,false);
    assert.equal(body.messages[0].content.length,2);
    assert.deepEqual(body.messages[0].content[1],{type:'image_url',image_url:{url:sample}});
    return Response.json({success:true,result:{usage:{prompt_tokens:1200,completion_tokens:100},choices:[{message:{content:JSON.stringify({title:'Ο Χάρι Πότερ'})}}]}});
  },value => { usage = value; });
  assert.equal(usage,13636500);
  assert.equal(estimateCoverUsage(undefined),0);
  assert.deepEqual(result,{title:'Ο Χάρι Πότερ',author:null,publisher:null});
  assert.equal(await identifyCover(sample,async () => new Response(null,{status:429})),null);
});
