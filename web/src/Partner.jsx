import React, { useEffect, useState } from 'react';
import './mentor.css';

// Public landing page for a partner code: /partner/NIT2026. It shows the partner's name and
// aggregate numbers only, and sends learners into the mentor flow tagged with the code.
const kinds = { college: 'College partner · कॉलेज पार्टनर', coaching: 'Coaching partner · कोचिंग पार्टनर' };

export default function Partner({ code }) {
  const [partner, setPartner] = useState(null);
  const [state, setState] = useState('loading');
  useEffect(() => {
    fetch('/mentor-api/partners/' + encodeURIComponent(code))
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((p) => { setPartner(p); setState('ready'); })
      .catch((status) => setState(status === 404 ? 'missing' : 'error'));
  }, [code]);
  const start = '/?code=' + encodeURIComponent(partner?.code || code);
  return (
    <main className="mentor">
      <header><strong>Kiki<span>.</span></strong><span>Speaking practice · बोलने का अभ्यास</span></header>
      <article>
        {state === 'loading' && <p>Loading…</p>}
        {state === 'error' && <><h1>Kiki</h1><p>Couldn’t load this page. / पेज नहीं खुल पाया।</p><button onClick={() => location.reload()}>Retry / फिर कोशिश करें</button></>}
        {state === 'missing' && <><h1>Kiki</h1><p>This partner code isn’t active. You can still start practising.</p><p>यह पार्टनर कोड सक्रिय नहीं है। आप फिर भी अभ्यास शुरू कर सकते हैं।</p><a className="mentor-cta" href="/">Start / शुरू करें</a></>}
        {state === 'ready' && <>
          <small>{kinds[partner.type] || 'Partner · पार्टनर'}</small>
          <h1>{partner.name} × Kiki</h1>
          <p>Practise speaking English with Kiki, your AI practice companion. Five-minute calls, in Hindi and English, with no judging.</p>
          <p>Kiki के साथ अंग्रेज़ी बोलने का अभ्यास करें। पाँच मिनट की कॉल, हिंदी और अंग्रेज़ी में, बिना किसी जज के।</p>
          <ol className="partner-steps">
            <li>Verify your number and send Kiki a voice note on WhatsApp. / अपना नंबर सत्यापित करें और WhatsApp पर वॉइस नोट भेजें।</li>
            <li>Take a free five-minute practice call. / पाँच मिनट की मुफ़्त कॉल करें।</li>
            <li>Get your personal practice plan. / अपनी योजना पाएँ।</li>
          </ol>
          <a className="mentor-cta" href={start}>Start practising / अभ्यास शुरू करें</a>
          <p className="partner-note">For learners aged 18+. Free trial: 2 calls of up to 5 minutes. Code: <b>{partner.code}</b></p>
          <dl className="partner-stats">
            <div><dt>Learners joined</dt><dd>{partner.learners}</dd></div>
            <div><dt>Finished onboarding</dt><dd>{partner.onboarded}</dd></div>
            <div><dt>Practice calls</dt><dd>{partner.calls}</dd></div>
          </dl>
        </>}
      </article>
    </main>
  );
}
