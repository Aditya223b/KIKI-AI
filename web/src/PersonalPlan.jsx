import React, { useEffect, useState } from 'react';
import { signInFromLink } from './waLink.js';
import './plan.css';
import MemoryMap from './MemoryMap.jsx';

const categories = {
  job: 'Work & interviews',
  study: 'Studies & exams',
  abroad: 'Moving abroad',
  personal: 'Everyday English',
};
const duration = (seconds) =>
  seconds < 60
    ? seconds + ' sec'
    : Math.floor(seconds / 60) +
      ' min' +
      (seconds % 60 ? ' ' + (seconds % 60) + ' sec' : '');
export function Allowance({bank,say=en=>en}) {
  if(!bank) return null;
  const date=value=>new Date(value).toLocaleString('en-IN',{timeZone:'Asia/Kolkata',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})+' IST';
  const reasons={
    daily_cap:say('Daily practice opens again at ','अगला अभ्यास शुरू होगा ')+date(bank.resetAt),
    trial_used:say('You’ve used your trial calls.','आपकी ट्रायल कॉल पूरी हो गई हैं।'),
    trial_expired:say('Your trial has ended.','आपका ट्रायल समाप्त हो गया है।'),
    plan_expired:say('Your plan has ended.','आपकी योजना समाप्त हो गई है।'),
    balance_empty:say('You’ve used all your minutes.','आपके मिनट पूरे हो गए हैं।')
  };
  return <section className="practice-card"><h2>{bank.mode==='trial'?say('Free trial','मुफ़्त ट्रायल'):say('Minutes bank','अभ्यास के मिनट')}</h2>
    <p>{bank.mode==='trial'?say(bank.trialCallsLeft+' trial calls left · up to '+duration(bank.trialSeconds)+' each',bank.trialCallsLeft+' ट्रायल कॉल शेष · हर कॉल '+duration(bank.trialSeconds)+' तक'):say('Remaining time','शेष समय')+' · '+duration(bank.balanceSeconds)}</p>
    <p>{say('Practised today','आज का अभ्यास')} · {duration(bank.todaySeconds)} / {duration(bank.dailyLimitSeconds)}</p>
    {bank.expiresAt && <p>{say('Ends','समाप्ति')} · {date(bank.expiresAt)}</p>}
    {bank.reason && <p role="status">{reasons[bank.reason]}</p>}
  </section>;
}
export function ProgressCard({ card, say = (en) => en }) {
  return (
    <section className="practice-card">
      <div className="practice-card-heading">
        <h2>{say('Your call', 'आपकी कॉल')}</h2>
        <span>{duration(card.seconds)}</span>
      </div>
      {card.phrases.length > 0 ? (
        <>
          <p>{say('You said', 'आपने कहा')}</p>
          {card.phrases.map((p) => (
            <blockquote key={p}>{p}</blockquote>
          ))}
        </>
      ) : (
        <p>
          {say(
            'No spoken phrase was recorded this time.',
            'इस बार कोई बोला हुआ वाक्य दर्ज नहीं हुआ।',
          )}
        </p>
      )}
      {card.newPhrase && (
        <p>
          {say('Added to your phrase list', 'आपकी सूची में नया वाक्य')} ·{' '}
          {card.newPhrase}
        </p>
      )}
      {card.dial && (
        <p>
          {say('English dial', 'अंग्रेज़ी का स्तर')} · {card.dial.before}%
          {card.dial.before !== card.dial.after &&
            ' → ' + card.dial.after + '%'}
        </p>
      )}
      {card.planUrl && (
        <a className="plan-link" href={card.planUrl}>
          {say('View my plan', 'मेरी योजना देखें')} ↗
        </a>
      )}
    </section>
  );
}

export default function PersonalPlan({ token }) {
  const [data, setData] = useState(null),
    [error, setError] = useState(''),
    [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    // A WhatsApp plan link signs this browser in first, so "Start practice" and checkout work.
    const linked = signInFromLink().catch(() => null);
    async function load() {
      try {
        await linked;
        const res = await fetch(
          '/mentor-api/plans/' + encodeURIComponent(token),
          { signal: controller.signal, cache: 'no-store' },
        );
        if (!res.ok)
          throw new Error(res.status === 404 ? 'missing' : 'offline');
        const plan = await res.json();
        // The plan's owner gets the full dashboard; anyone else sees only the plan.
        if (plan.canPractise) return location.replace('/me');
        setData(plan);
        setError('');
      } catch (e) {
        if (!controller.signal.aborted)
          setError(e.message === 'missing' ? 'missing' : 'offline');
      }
    }
    load();
    window.addEventListener('focus', load);
    return () => {
      controller.abort();
      window.removeEventListener('focus', load);
    };
  }, [token, attempt]);
  return (
    <main className="learning-plan">
      <header>
        <b>
          Kiki<span>.</span>
        </b>
        Personal practice plan
      </header>
      {!data ? (
        <article aria-live="polite">
          <h1>
            {error === 'missing'
              ? 'Plan unavailable'
              : error
                ? 'Couldn’t load your plan'
                : 'Opening your plan…'}
          </h1>
          {error === 'missing' ? (
            <p>Open the plan link from your latest Kiki call.</p>
          ) : (
            error && (
              <button onClick={() => setAttempt((n) => n + 1)}>
                Try again
              </button>
            )
          )}
        </article>
      ) : (
        <article>
          <div className="goal-panel">
            <small>{categories[data.category]}</small>
            <h1>Your practice plan</h1>
            <blockquote>{data.goal}</blockquote>
            {data.plan.summary !== data.goal && <p>{data.plan.summary}</p>}
            <p>
              {data.deadline
                ? data.deadline +
                  ' · ' +
                  (data.daysLeft > 0
                    ? data.daysLeft + ' days to go'
                    : data.daysLeft === 0
                      ? 'Due today'
                      : 'Deadline passed')
                : data.plan.milestones.at(-1).day + '-day practice plan'}
            </p>
          </div>
          <section>
            <Allowance bank={data.allowance}/>
            {data.canPractise && !data.allowance.reason && <a className="plan-link" href="/call">Start practice</a>}
            <p>Free trial: {data.allowance.trialLimit} calls up to {duration(data.allowance.trialSeconds)} each. Paid plans include a balance of practice minutes through the plan end date.</p>
            {data.canPractise && <a className="plan-link" href={'/u/'+token+'/pay'}>Choose a plan or top up</a>}
            <h2>Your progress</h2>
            <dl>
              {[
                ['Calls completed', data.calls],
                ['Time practised', duration(data.seconds)],
                ['English dial', data.dial + '%'],
              ].map(([label, value]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          </section>
          <section>
            <h2>Your timeline</h2>
            <p>
              Aim for {data.plan.recommendedMinutes} minutes per practice day.
            </p>
            <ol>
              {data.plan.milestones.map((m) => (
                <li key={m.day}>
                  <b>Day {m.day}</b>
                  <div>
                    {m.title}
                    {m.practised && <small>✓ Speaking practice recorded</small>}
                  </div>
                </li>
              ))}
            </ol>
          </section>
          {data.canPractise && <MemoryMap />}
          <section>
            <h2>Words & phrases I can say</h2>
            {data.words.length ? (
              <ul>
                {data.words.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            ) : (
              <p>Your first verified spoken phrase will appear here.</p>
            )}
          </section>
          <section>
            <h2>Call history</h2>
            {data.history.map((c, i) => (
              <details key={i}>
                <summary>
                  {c.date} · Call {data.calls - i}
                </summary>
                <ProgressCard card={c} />
              </details>
            ))}
          </section>
        </article>
      )}
    </main>
  );
}
