import { createHash } from 'node:crypto';
import { api, opus, sendReplies } from './bridge.js';

function workerRequest(key) {
  const base = process.env.KIKI_API_URL || 'http://127.0.0.1:3000';
  return async function request(path, body) {
    const r = await fetch(base+'/internal/enrollment/'+path, {
      method:'POST', headers:{'Content-Type':'application/json', Authorization:'Bearer '+key},
      body:JSON.stringify(body), signal:AbortSignal.timeout(8000),
    });
    if (!r.ok) throw Error('Enrollment API HTTP '+r.status);
    return r.status === 204 ? {} : r.json();
  };
}

export function deliverSignups(sock, resolveLearner) {
  const key = process.env.KIKI_WORKER_TOKEN;
  if (!key) return () => {};
  const request = workerRequest(key);
  let active = true, timer;
  async function poll() {
    let delay = 2000;
    try {
      // The linked account's phone JID can include a device suffix.
      const sender=/^([1-9]\d{7,14})(?::\d+)?@s\.whatsapp\.net$/.exec(sock.user?.id || '')?.[1];
      const {job} = await request('claim',{sender});
      if (job && active) {
        const [account] = await sock.onWhatsApp(job.phone.slice(1)+'@s.whatsapp.net') || [];
        if (!account?.exists) throw Error('Number unavailable');
        const learner = await resolveLearner(account.jid);
        let content = {text:job.payload};
        if(job.image) content={image:Buffer.from(job.image,'base64'),caption:job.payload};
        if (job.type === 'code') {
          content = {text:`Your Kiki sign-in code is ${job.payload}. ${job.validMinutes ? `It expires in ${job.validMinutes} minutes.` : 'It expires soon.'} Only enter it on the Kiki page you opened.`};
        } else if (job.type === 'voice') {
          try {
            content = {audio:await opus(await api('tts',{text:job.payload})),ptt:true,mimetype:'audio/ogg; codecs=opus'};
          } catch { console.warn('Welcome voice unavailable; sending the introduction as text.'); }
        }
        // Preserve the provider message ID across retries after an uncertain acknowledgement.
        const messageId = createHash('sha256').update([learner,job.type,job.id,job.expires].join(':')).digest('hex').slice(0,32).toUpperCase();
        if (!active) return;
        await sock.sendMessage(account.jid,content,{messageId});
        await request('delivered',{id:job.id,lease:job.lease,learner});
        delay=50;
      }
    } catch { console.warn('Enrollment delivery delayed; queued messages will retry.'); }
    finally { if (active) timer=setTimeout(poll,delay); }
  }
  poll();
  return () => {active=false; clearTimeout(timer);};
}

// One step of post-call delivery: claim the next queued WhatsApp message (progress card,
// plan link, payment link, call link), send it to the learner's chat, then acknowledge it.
// Returns false when nothing is queued. A learner with no known chat is left to expire.
export async function deliverOutboxOnce({ request, send, jidFor }) {
  const { job } = await request('outbox/claim', {});
  if (!job) return false;
  const jid = jidFor(job.learner);
  if (!jid) throw Error('No WhatsApp chat for this learner yet');
  await sendReplies(payload => send(jid, payload), [job.reply]);
  await request('outbox/delivered', { id: job.id, lease: job.lease });
  return true;
}

export function deliverOutbox(sock, jidFor) {
  const key = process.env.KIKI_WORKER_TOKEN;
  if (!key) return () => {};
  const request = workerRequest(key);
  let active = true, timer;
  async function poll() {
    let delay = 3000;
    try {
      if (active && await deliverOutboxOnce({ request, jidFor, send: (jid, payload) => sock.sendMessage(jid, payload) })) delay = 300;
    } catch { console.warn('Call follow-up delayed; queued messages will retry.'); }
    finally { if (active) timer = setTimeout(poll, delay); }
  }
  poll();
  return () => { active = false; clearTimeout(timer); };
}

// "Delete my data" on the worker: claim a deleted learner's id, wipe this worker's rows for
// it (the chat it last wrote from, its phone alias, the message ids already handled), confirm.
export async function forgetOnce({ request, forget }) {
  const { job } = await request('forget/claim', {});
  if (!job) return false;
  forget(job.learner);
  await request('forget/done', { id: job.id, lease: job.lease });
  return true;
}

export function forgetLearners(forget) {
  const key = process.env.KIKI_WORKER_TOKEN;
  if (!key) return () => {};
  const request = workerRequest(key);
  let active = true, timer;
  async function poll() {
    let delay = 10000;
    try { if (active && await forgetOnce({ request, forget })) delay = 200; }
    catch { console.warn('Data deletion delayed; it will retry.'); }
    finally { if (active) timer = setTimeout(poll, delay); }
  }
  poll();
  return () => { active = false; clearTimeout(timer); };
}

// The worker's own rows about one learner.
export function forgetIn(db, learner) {
  db.exec('CREATE TABLE IF NOT EXISTS peer_alias (phone TEXT PRIMARY KEY, learner TEXT NOT NULL)');
  for (const sql of ['DELETE FROM learner_chat WHERE learner=?', 'DELETE FROM peer_alias WHERE learner=?', 'DELETE FROM handled WHERE peer=?'])
    db.prepare(sql).run(learner);
}
