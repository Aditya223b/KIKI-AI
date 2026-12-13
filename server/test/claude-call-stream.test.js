import test from 'node:test';
import assert from 'node:assert/strict';
import {readCallStream} from '../services/claudeCallStream.js';
test('warm the actual spoken reply before trailing metadata arrives',async()=>{
  const line=e=>Buffer.from('data: '+JSON.stringify(e)+'\r\n\r\n');
  let warmed=[];
  async function* chunks(){
    const delta=text=>line({delta:{type:'text_delta',text}});
    const b=delta('{"reply":"What made you say \\"yes\\"?"');
    yield b.subarray(0,24);yield b.subarray(24);
    assert.deepEqual(warmed,['What made you say "yes"?']);
    yield delta(',"goal":"work"}');yield line({type:'message_stop'});
  }
  const result=await readCallStream(chunks(),text=>warmed.push(text));
  assert.equal(JSON.parse(result.content[0].text).goal,'work');
  await assert.rejects(readCallStream([],()=>{}),/Incomplete/);
});
