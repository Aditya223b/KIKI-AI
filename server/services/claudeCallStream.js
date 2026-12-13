// Assemble the normal response while handing the completed spoken field to TTS
// before the model finishes the private coaching/profile fields.
export async function readCallStream(body,onReply) {
  let pending='',text='',sent=false,complete=false,usage={};
  const decoder=new TextDecoder();
  function readLine(line){
    if(!line.startsWith('data:')) return;
    const event=JSON.parse(line.slice(5));
    if(event.type==='error') throw new Error(event.error?.type || 'Claude stream error');
    if(event.type==='message_start') usage=event.message.usage || {};
    if(event.type==='message_delta') Object.assign(usage,event.usage);
    if(event.type==='message_stop') complete=true;
    if(event.delta?.type!=='text_delta') return;
    text+=event.delta.text;
    if(sent) return;
    const field=text.match(/^\s*(?:```json\s*)?\{\s*"reply"\s*:\s*("(?:[^"\\]|\\.)*")/);
    if(field){sent=true;onReply(JSON.parse(field[1]));}
  }
  for await(const chunk of body){
    pending+=decoder.decode(chunk,{stream:true});
    const lines=pending.split('\n');
    pending=lines.pop();
    for(const line of lines) readLine(line);
  }
  readLine(pending+decoder.decode());
  if(!complete) throw new Error('Incomplete Claude stream');
  return {content:[{type:'text',text}],usage};
}
