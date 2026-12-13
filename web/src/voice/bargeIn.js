// Keep a short PCM pre-roll locally. Upload only after sustained near-end speech
// takes the floor, including the first syllable that triggered the detector.
export function listenDuringReply(mic, onSpeech) {
  if (!mic?.context?.createScriptProcessor || mic.stream.getAudioTracks()[0]?.getSettings?.().echoCancellation !== true) return null;
  const ctx=mic.context, processor=ctx.createScriptProcessor(2048,1,1);
  const silent=ctx.createGain();
  silent.gain.value=0;
  let chunks=[],active=false,closed=false,gap=0,loud=0,quiet=0,samples=0;
  let floor=.008, peak=0, trough=Infinity;
  let resolve;
  const done=new Promise(r=>{resolve=r;});
  function finish(aborted=false) {
    if(closed) return;
    closed=true;
    processor.onaudioprocess=null;
    mic.source.disconnect(processor); processor.disconnect(); silent.disconnect();
    if(aborted || !active) return resolve({aborted:true});
    const pcm=new Float32Array(samples);
    let offset=0;
    for(const c of chunks){pcm.set(c,offset);offset+=c.length;}
    const rate=16000, ratio=ctx.sampleRate/rate, n=Math.floor(samples/ratio);
    const buf=new ArrayBuffer(44+n*2), v=new DataView(buf);
    function ascii(pos,s){for(let i=0;i<s.length;i++)v.setUint8(pos+i,s.charCodeAt(i));}
    ascii(0,'RIFF');v.setUint32(4,36+n*2,true);ascii(8,'WAVEfmt ');v.setUint32(16,16,true);
    v.setUint16(20,1,true);v.setUint16(22,1,true);v.setUint32(24,rate,true);v.setUint32(28,rate*2,true);
    v.setUint16(32,2,true);v.setUint16(34,16,true);ascii(36,'data');v.setUint32(40,n*2,true);
    for(let i=0;i<n;i++)v.setInt16(44+i*2,Math.max(-1,Math.min(1,pcm[Math.floor(i*ratio)]))*32767,true);
    resolve({heardSpeech:true,interrupted:true,audioBlob:new Blob([buf],{type:'audio/wav'})});
    chunks=[];
  }
  processor.onaudioprocess=e=>{
    const frame=e.inputBuffer.getChannelData(0), seconds=frame.length/ctx.sampleRate;
    let sum=0, crossings=0;
    for(let i=0;i<frame.length;i++){
      sum+=frame[i]*frame[i];
      if(i && (frame[i]>0)!==(frame[i-1]>0)) crossings++;
    }
    const rms=Math.sqrt(sum/frame.length);
    const voiced=rms>Math.max(.025,floor*3);
    if(!active && !voiced) floor=.96*floor+.04*rms;
    chunks.push(frame.slice()); samples+=frame.length;
    if(!active){
      while(samples-frame.length>ctx.sampleRate*.80)samples-=chunks.shift().length;
      // A steady fan or a short tap can clear a volume threshold. Require a
      // changing speech envelope and reject high-frequency broadband noise.
      const frequency=crossings/(2*seconds);
      if(voiced && frequency>=65 && frequency<=3200){
        gap=0; loud+=seconds;
        peak=Math.max(peak,rms); trough=Math.min(trough,rms);
        if(loud>=.48 && peak>trough*1.45){active=true;onSpeech();}
      }else{
        // Keep evidence across short consonants and gaps between syllables.
        gap+=seconds;
        if(gap>.11){loud=0; peak=0; trough=Infinity;}
      }
    }else{
      quiet=voiced?0:quiet+seconds;
      if(quiet>=1.4 || samples>=ctx.sampleRate*26) finish();
    }
  };
  mic.source.connect(processor);processor.connect(silent);silent.connect(ctx.destination);
  return {done,heard:()=>active,abort:()=>finish(true),finishNow:()=>finish()};
}
