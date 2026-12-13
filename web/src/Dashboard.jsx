import React, { Component, useCallback, useEffect, useRef, useState } from 'react';
import { signInFromLink, expiredLink } from './waLink.js';
import { sayFor } from './mentorI18n.js';
import MemoryMap from './MemoryMap.jsx';
import './plan.css';
import './dashboard.css';

// The learner's private dashboard (/me). Every section renders from its own slice of
// /mentor-api/dashboard and has its own skeleton and fallback: one failing part never
// blanks the page.

const FALLBACK = 'We couldn’t load this right now. Your minutes and calls are safe.';
const IST = 'Asia/Kolkata';
const day = (value) =>
  value == null
    ? '—'
    : new Date(typeof value === 'string' && value.length === 10 ? value + 'T12:00:00+05:30' : value).toLocaleDateString('en-IN', {
        day: 'numeric',
        month: 'short',
        timeZone: IST,
      });
const clock = (value) => new Date(value).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: IST });
const rupees = (n) => '₹' + Number(n).toLocaleString('en-IN');
const dash = (v) => (v == null ? '—' : v);
const targets = { job: 'your interview', study: 'your exam', abroad: 'your move', personal: 'your goal' };
const weekdayOrDay = (date) => {
  const days = Math.round((Date.parse(date) - Date.parse(new Date(Date.now() + 19800000).toISOString().slice(0, 10))) / 86400000);
  const at = new Date(date + 'T12:00:00+05:30');
  return days >= 0 && days < 7 ? at.toLocaleDateString('en-IN', { weekday: 'long', timeZone: IST }) : day(date);
};

// ---- Building blocks ----

class Boundary extends Component {
  state = { broken: false };
  static getDerivedStateFromError() {
    return { broken: true };
  }
  componentDidCatch(error) {
    console.error('Dashboard section failed to render', error);
  }
  render() {
    return this.state.broken ? <Fallback /> : this.props.children;
  }
}

function Fallback({ onRetry }) {
  return (
    <div className="dash-fallback" role="status">
      <p>{FALLBACK}</p>
      {onRetry && (
        <button type="button" className="dash-secondary" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}

function Skeleton({ lines = 3 }) {
  return (
    <div className="dash-skeleton" aria-hidden="true">
      {Array.from({ length: lines }, (_, i) => (
        <span key={i} style={{ width: 90 - i * 15 + '%' }} />
      ))}
    </div>
  );
}

// One card: skeleton until its slice arrives, fallback if the slice failed.
function Card({ id, title, slice, retry, lines, wide, children }) {
  return (
    <section className={'dash-card' + (wide ? ' dash-wide' : '')} aria-labelledby={id + '-title'} id={id}>
      <h2 id={id + '-title'}>{title}</h2>
      <Boundary>
        {slice === undefined ? <Skeleton lines={lines} /> : !slice.ok ? <Fallback onRetry={retry} /> : children(slice.data)}
      </Boundary>
    </section>
  );
}

// ---- Sections ----

function Header({ status, minutes, payments, say }) {
  const s = status?.ok ? status.data : null;
  const m = minutes?.ok ? minutes.data : null;
  const pay = payments?.ok ? payments.data : null;
  const topup = pay?.checkoutUrl && pay.topup.allowed ? pay.checkoutUrl + '?option=' + pay.topup.id : null;
  let action = (
    <a className="dash-primary" href="/call">
      Practise now
    </a>
  );
  if (m && !m.canPractise) {
    action = topup ? (
      <a className="dash-primary" href={topup}>
        Top up to keep practising
      </a>
    ) : m.reason === 'daily_cap' ? (
      <span className="dash-primary dash-disabled" aria-disabled="true">
        {say('Daily practice opens again at ', 'अगला अभ्यास शुरू होगा ') + clock(m.resetAt)}
      </span>
    ) : (
      <a className="dash-primary" href="#plans">
        See plans to keep practising
      </a>
    );
  }
  const days = s?.daysLeft;
  const target = targets[s?.goalCategory] || 'your goal';
  return (
    <section className="dash-hero dash-wide" aria-label="Your goal">
      {status === undefined ? (
        <Skeleton lines={2} />
      ) : (
        <>
          {s?.name && <p>Hi {s.name} 👋</p>}
          {s?.moment && <p className="dash-moment">{s.moment}</p>}
          {s?.goal && <p>{s.goal}</p>}
          {days != null && days >= 0 && (
            <p className="dash-countdown">
              {days === 0 ? 'Today is the day. You’ve got this!' : days + (days === 1 ? ' day' : ' days') + ' to ' + target}
            </p>
          )}
          {!s && <p>{FALLBACK}</p>}
        </>
      )}
      {action}
    </section>
  );
}

function Ring({ used, cap }) {
  const r = 34,
    c = 2 * Math.PI * r,
    share = cap ? Math.min(1, used / cap) : 0;
  return (
    <svg className="dash-ring" viewBox="0 0 84 84" role="img" aria-label={used + ' of ' + cap + ' minutes used today'}>
      <circle cx="42" cy="42" r={r} className="dash-ring-track" />
      {share > 0 && (
        <circle cx="42" cy="42" r={r} className="dash-ring-value" strokeDasharray={share * c + ' ' + c} transform="rotate(-90 42 42)" />
      )}
      <text x="42" y="40" textAnchor="middle" className="dash-ring-number">
        {used}
      </text>
      <text x="42" y="55" textAnchor="middle" className="dash-ring-unit">
        of {cap} min
      </text>
    </svg>
  );
}

function Minutes({ m, say }) {
  const reasons = {
    trial_used: say('You’ve used your trial calls.', 'आपकी ट्रायल कॉल पूरी हो गई हैं।'),
    trial_expired: say('Your trial has ended.', 'आपका ट्रायल समाप्त हो गया है।'),
    plan_expired: say('Your plan has ended.', 'आपकी योजना समाप्त हो गई है।'),
    balance_empty: say('You’ve used all your minutes.', 'आपके मिनट पूरे हो गए हैं।'),
    daily_cap: say('Daily practice opens again at ', 'अगला अभ्यास शुरू होगा ') + clock(m.resetAt),
  };
  const rows = m.trial
    ? [
        ['Trial calls left', m.trial.callsLeft],
        ['Trial minutes left', m.trial.minutesLeft + ' min'],
        ['Trial ends', m.trial.endsAt ? day(m.trial.endsAt) : 'After your first call + 7 days'],
      ]
    : [
        ['Minutes left', m.left + ' min'],
        ['Minutes per day', m.dailyCap + ' min'],
        ['Rolled over', m.rolledOver == null ? '—' : m.rolledOver + ' min'],
        ['Top-up minutes', m.topupLeft ? m.topupLeft + ' min' : '—'],
        [say('Ends', 'समाप्ति'), m.packExpiresAt ? day(m.packExpiresAt - 1) : '—'],
      ];
  return (
    <>
      <div className="dash-minutes">
        <div>
          <Ring used={m.usedToday} cap={m.dailyCap} />
          <small>{say('Practised today', 'आज का अभ्यास')}</small>
        </div>
        <dl>
          {[...rows, ['Calls taken', m.callsTaken], ['Practised in total', m.usedTotal + ' min']].map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{dash(v)}</dd>
            </div>
          ))}
        </dl>
      </div>
      {m.reason && <p role="status">{reasons[m.reason]}</p>}
    </>
  );
}

function Plan({ p }) {
  if (!p) return <p>Your plan appears here after your first call with Kiki.</p>;
  return (
    <>
      {p.steps && <><p><b>Next stop</b> · {p.next}</p><ol className="dash-weeks">{p.steps.map(step=><li key={step.title}>{step.title}{step.passed && <span className="dash-done" aria-label="Passed"> ✓</span>}</li>)}</ol></>}
      {p.summary && <p>{p.summary}</p>}
      {p.recommendedMinutes && <p>Aim for {p.recommendedMinutes} minutes on each practice day.</p>}
      <ol className="dash-weeks">
        {p.weeks?.map((w) => (
          <li key={w.week} className={w.current ? 'dash-current' : ''} aria-current={w.current ? 'step' : undefined}>
            <b>
              Week {w.week}
              {w.current && <span className="dash-tag">This week</span>}
            </b>
            <ul>
              {w.missions.map((m) => (
                <li key={m.day}>
                  <span>Day {m.day}</span> {m.title}
                  {m.practised && <span className="dash-done"> ✓</span>}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ol>
      {p.byDeadline && (
        <p>
          <b>By your date:</b> {p.byDeadline}
        </p>
      )}
    </>
  );
}

const SCORES = [
  ['fluency', 'Fluency'],
  ['grammar', 'Grammar'],
  ['vocabulary', 'Vocabulary'],
  ['pronunciation', 'Pronunciation'],
  ['confidence', 'Confidence'],
];

function Meter({ label, value, tag }) {
  return (
    <div className="dash-score">
      <span>
        {label}
        {tag && <span className="dash-tag">{tag}</span>}
      </span>
      <span className="dash-meter" role="meter" aria-label={label} aria-valuemin={1} aria-valuemax={5} aria-valuenow={value ?? undefined}>
        {[1, 2, 3, 4, 5].map((n) => (
          <i key={n} className={value != null && n <= value ? 'on' : ''} />
        ))}
      </span>
      <b>{value == null ? '—' : value + '/5'}</b>
    </div>
  );
}

// Average of the measured scores per call, as one line once there are two or more calls.
function Trend({ history }) {
  const [hover, setHover] = useState(null);
  const points = history
    .map((h) => {
      const vals = SCORES.map(([k]) => h[k]).filter((v) => v != null);
      return vals.length ? { date: h.date, avg: Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10 } : null;
    })
    .filter(Boolean);
  if (points.length < 2) return null;
  const W = 300,
    H = 90,
    L = 18,
    T = 8,
    B = 18;
  const x = (i) => L + (i * (W - L - 6)) / (points.length - 1);
  const y = (v) => T + ((5 - v) * (H - T - B)) / 4;
  return (
    <figure className="dash-trend">
      <figcaption>Average score over your calls</figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Average score per call" onMouseLeave={() => setHover(null)}>
        {[1, 3, 5].map((v) => (
          <g key={v}>
            <line x1={L} x2={W - 6} y1={y(v)} y2={y(v)} className="dash-grid-line" />
            <text x={L - 6} y={y(v) + 3} textAnchor="end" className="dash-axis">
              {v}
            </text>
          </g>
        ))}
        <polyline points={points.map((p, i) => x(i) + ',' + y(p.avg)).join(' ')} className="dash-line" />
        {points.map((p, i) => (
          <g key={i} onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} tabIndex={0}>
            <circle cx={x(i)} cy={y(p.avg)} r="12" className="dash-hit" />
            <circle cx={x(i)} cy={y(p.avg)} r="4" className="dash-dot" />
          </g>
        ))}
        <text x={L} y={H - 3} className="dash-axis">
          {day(points[0].date)}
        </text>
        <text x={W - 6} y={H - 3} textAnchor="end" className="dash-axis">
          {day(points.at(-1).date)}
        </text>
        {hover != null && (
          <text x={Math.min(Math.max(x(hover), 40), W - 40)} y={Math.max(y(points[hover].avg) - 10, 10)} textAnchor="middle" className="dash-tip">
            {day(points[hover].date) + ' · ' + points[hover].avg}
          </text>
        )}
      </svg>
      <details>
        <summary>Show as a table</summary>
        <table>
          <thead>
            <tr>
              <th>Date</th>
              {SCORES.map(([, l]) => (
                <th key={l}>{l}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {history.map((h, i) => (
              <tr key={i}>
                <td>{day(h.date)}</td>
                {SCORES.map(([k]) => (
                  <td key={k}>{dash(h[k])}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}

function Progress({ p }) {
  if (!p.scores && !p.calls.length) return <p>Your scores appear here after your first call. Kiki scores each call a few seconds after it ends.</p>;
  return (
    <>
      {p.scores ? (
        <div className="dash-scores">
          {SCORES.map(([k, label]) => (
            <Meter
              key={k}
              label={label}
              value={p.scores[k]}
              tag={k === 'pronunciation' ? (p.scores[k] == null ? 'Not measured yet' : 'Early estimate') : null}
            />
          ))}
        </div>
      ) : (
        <p>No scores yet. Kiki scores each call a few seconds after it ends.</p>
      )}
      <Trend history={p.scoreHistory} />
      {p.calls.length > 0 && (
        <>
          <h3>Recent calls</h3>
          <ul className="dash-calls">
            {p.calls.map((c, i) => (
              <li key={i}>
                <small>
                  {day(c.date)} · {c.minutes} min
                </small>
                {c.win && <blockquote>{c.win}</blockquote>}
                {c.newPhrase && <span>New phrase: “{c.newPhrase}”</span>}
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

function OfferCard({ plan, href, big, title }) {
  return (
    <div className={big ? 'dash-offer' : 'dash-offer dash-offer-small'}>
      <b className="dash-offer-title">{title}</b>
      <span>
        {plan.days} days · {plan.minutesPerDay} min a day
      </span>
      <b className="dash-price">{rupees(plan.priceInr)}</b>
      <small>{rupees(plan.perDayInr)} a day · one-time payment, no autopay</small>
      {href && (
        <a className={big ? 'dash-primary' : 'dash-secondary'} href={href}>
          {big ? 'Start my plan' : 'Choose this plan'}
        </a>
      )}
    </div>
  );
}

function Payments({ p, settings, lead, onStop }) {
  const buy = (id) => (p.checkoutUrl ? p.checkoutUrl + '?option=' + encodeURIComponent(id) : null);
  const reminders = settings?.ok && settings.data.reminders;
  const target = targets[p.goalCategory] || 'your date';
  const title = (plan) =>
    p.deadline
      ? plan.id === 'intensive'
        ? 'Intensive practice until ' + target + ' on ' + day(p.deadline)
        : 'Practise every day until ' + target + ' on ' + day(p.deadline)
      : plan.id === 'intensive'
        ? 'Intensive practice for ' + plan.days + ' days'
        : 'Practise every day for ' + plan.days + ' days';
  return (
    <>
      {p.trial && <p className="dash-trial">Free trial: {p.trial.callsLeft} {p.trial.callsLeft === 1 ? 'call' : 'calls'} left</p>}
      {p.active && (
        <div className="dash-active">
          <small>Your plan</small>
          <b>{p.active.plan}</b>
          <span>
            {p.active.minutesLeft} min left · {p.active.minutesPerDay ?? '—'} min a day · ends on {day(p.active.endsOn)}
          </span>
          {p.active.topupMinutesLeft > 0 && <span>Includes {p.active.topupMinutesLeft} top-up minutes</span>}
        </div>
      )}
      <div id="plans">
        {!p.firstCallDone ? (
          <p>Plans appear here after your first call.</p>
        ) : (
          p.recommended && (
            <>
              {lead && (
                <h3 className="dash-lead">
                  {p.deadline ? 'Here’s how you’ll be ready by ' + weekdayOrDay(p.deadline) : 'Here’s how to keep practising every day'}
                </h3>
              )}
              <OfferCard plan={p.recommended} href={buy(p.recommended.id)} big title={title(p.recommended)} />
              {p.other && <OfferCard plan={p.other} href={buy(p.other.id)} title={title(p.other)} />}
              {!p.checkoutUrl && <p>Plans open once your first call has been saved. Refresh in a moment.</p>}
            </>
          )
        )}
      </div>
      {p.topup.show && buy(p.topup.id) && (
        <p className="dash-topup">
          <span>
            Need one more run? {p.topup.minutes} minutes for {rupees(p.topup.priceInr)}
          </span>
          <a className="dash-secondary" href={buy(p.topup.id)}>
            Top up
          </a>
        </p>
      )}
      <h3>Receipts</h3>
      {p.receipts.length ? (
        <table className="dash-receipts">
          <thead>
            <tr>
              <th>Date</th>
              <th>Plan</th>
              <th>Amount</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {p.receipts.map((r) => (
              <tr key={r.paymentId}>
                <td>{day(r.date)}</td>
                <td>
                  {r.pack}
                  <small>{r.paymentId}</small>
                </td>
                <td>{rupees(r.amountInr)}</td>
                <td>{r.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p>No payments yet.</p>
      )}
      {reminders && !settings.data.paused && (
        <p className="dash-stop">
          <button type="button" className="dash-secondary" onClick={onStop}>
            Stop reminders
          </button>{' '}
          Stops practice, renewal and payment reminders. Your paid minutes stay.
        </p>
      )}
    </>
  );
}

const LANGUAGES = ['English', 'Hindi', 'Tamil', 'Telugu', 'Other'];
const FIELD_ERRORS = {
  dailyCallTime: 'Choose a call time, like 07:30.',
  quietStart: 'Choose when quiet hours start.',
  quietEnd: 'Choose when quiet hours end.',
  comfortLanguage: 'Choose a language from the list.',
};

async function patchSettings(body) {
  const res = await fetch('/mentor-api/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Error(FIELD_ERRORS[data.field] || 'Couldn’t save. Please try again.');
  return data;
}

function Settings({ s, onSaved }) {
  const [form, setForm] = useState({
    dailyCallTime: s.dailyCallTime || '',
    quietStart: s.quietStart || '21:30',
    quietEnd: s.quietEnd || '08:00',
    paused: Boolean(s.paused),
    comfortLanguage: s.comfortLanguage || 'English',
  });
  const [note, setNote] = useState(null);
  const [warn, setWarn] = useState(false);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const save = async (body) => {
    setNote(null);
    try {
      const saved = await patchSettings(body);
      onSaved(saved);
      setWarn(saved.insideQuietHours);
      setNote({ ok: true, text: 'Saved ✓' });
    } catch (e) {
      setNote({ ok: false, text: e.message });
    }
  };
  const submit = (e) => {
    e.preventDefault();
    const body = { comfortLanguage: form.comfortLanguage };
    if (form.dailyCallTime) body.dailyCallTime = form.dailyCallTime;
    if (s.reminders) Object.assign(body, { quietStart: form.quietStart, quietEnd: form.quietEnd, paused: form.paused });
    save(body);
  };
  return (
    <form className="dash-settings" onSubmit={submit}>
      <label>
        Daily call time <small>(India time)</small>
        <input type="time" value={form.dailyCallTime} onChange={set('dailyCallTime')} />
      </label>
      {s.reminders ? (
        <>
          <fieldset>
            <legend>Quiet hours: Kiki won’t message you unprompted</legend>
            <label>
              From
              <input type="time" value={form.quietStart} onChange={set('quietStart')} required />
            </label>
            <label>
              To
              <input type="time" value={form.quietEnd} onChange={set('quietEnd')} required />
            </label>
          </fieldset>
          <label className="dash-check">
            <input type="checkbox" checked={form.paused} onChange={set('paused')} />
            Pause reminders
          </label>
        </>
      ) : (
        <p>Reminders run on WhatsApp. Say hi to Kiki on WhatsApp to turn them on.</p>
      )}
      <label>
        Language I’m most comfortable in
        <select value={form.comfortLanguage} onChange={set('comfortLanguage')}>
          {LANGUAGES.map((l) => (
            <option key={l}>{l}</option>
          ))}
        </select>
      </label>
      <button type="submit" className="dash-primary">
        Save settings
      </button>
      {note && (
        <p role="status" className={note.ok ? 'dash-ok' : 'dash-error'}>
          {note.text}
        </p>
      )}
      {warn && (
        <p className="dash-warn" role="status">
          {form.dailyCallTime} is inside your quiet hours, so Kiki won’t send a reminder then.{' '}
          <button
            type="button"
            className="dash-secondary"
            onClick={() => {
              setForm({ ...form, quietEnd: form.dailyCallTime });
              save({ quietEnd: form.dailyCallTime });
            }}
          >
            End quiet hours at {form.dailyCallTime}
          </button>
        </p>
      )}
    </form>
  );
}

function DeleteData() {
  const dialog = useRef(null);
  const [state, setState] = useState('');
  const remove = async () => {
    setState('busy');
    try {
      const res = await fetch('/mentor-api/me', { method: 'DELETE' });
      if (!res.ok && res.status !== 401) throw Error();
      setState('done');
      dialog.current?.close();
    } catch {
      setState('failed');
    }
  };
  if (state === 'done')
    return (
      <p role="status">
        Your data has been deleted. Thank you for practising with Kiki.
      </p>
    );
  return (
    <>
      <button type="button" className="dash-danger" onClick={() => dialog.current?.showModal()}>
        Delete my data
      </button>
      <dialog ref={dialog} className="dash-dialog" aria-labelledby="delete-title">
        <h2 id="delete-title">Delete all your data?</h2>
        <p>
          This removes your account, calls, scores, memory map and settings for good. Any minutes left are lost. Payments are kept only as
          anonymous records (amount, date and payment ID).
        </p>
        {state === 'failed' && <p className="dash-error">Couldn’t delete right now. Please try again.</p>}
        <div>
          <button type="button" className="dash-secondary" onClick={() => dialog.current?.close()}>
            Cancel
          </button>
          <button type="button" className="dash-danger" onClick={remove} disabled={state === 'busy'}>
            {state === 'busy' ? 'Deleting…' : 'Delete everything'}
          </button>
        </div>
      </dialog>
    </>
  );
}

function LogOut() {
  const [busy, setBusy] = useState(false);
  const out = async () => {
    setBusy(true);
    try {
      await fetch('/mentor-api/logout', { method: 'POST' });
    } finally {
      location.replace('/me');
    }
  };
  return (
    <button type="button" className="dash-secondary" onClick={out} disabled={busy}>
      Log out
    </button>
  );
}

function SignedOut({ expired }) {
  const [phone, setPhone] = useState('');
  const [reply, setReply] = useState(null);
  const send = async (e) => {
    e.preventDefault();
    try {
      const res = await fetch('/mentor-api/login-link', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone }) });
      const data = await res.json().catch(() => ({}));
      setReply({ ok: res.ok, text: data.message || data.error || 'Couldn’t send right now. Please try again.' });
    } catch {
      setReply({ ok: false, text: 'Couldn’t send right now. Please try again.' });
    }
  };
  return (
    <section className="dash-card dash-signin">
      <h1>Open your dashboard from Kiki’s WhatsApp link</h1>
      {expired && <p role="alert">{expiredLink}</p>}
      <p>After each call, Kiki sends you a private link on WhatsApp. Tap it to open this page.</p>
      <form onSubmit={send}>
        <label>
          Your WhatsApp number
          <input type="tel" inputMode="tel" autoComplete="tel" placeholder="+91 98765 43210" value={phone} onChange={(e) => setPhone(e.target.value)} required />
        </label>
        <button type="submit" className="dash-primary">
          Send me a link on WhatsApp
        </button>
      </form>
      {reply && (
        <p role="status" className={reply.ok ? 'dash-ok' : 'dash-error'}>
          {reply.text}
        </p>
      )}
    </section>
  );
}

// ---- Page ----

const FAST = ['status', 'minutes', 'progress', 'payments', 'settings', 'memory'];

const destinations = [
  ['home','Home'], ['progress','Your progress'], ['memory','Memory map'],
  ['plans','Your practice plan'], ['settings','Your call settings'], ['data','Data and policies'],
];
function currentView() {
  const hash=location.hash.slice(1);
  if(['payments','plan'].includes(hash)) return 'plans';
  return destinations.some(([key])=>key===hash) ? hash : 'home';
}

export default function Dashboard() {
  const [phase, setPhase] = useState('loading'); // loading | in | out
  const [view,setView]=useState(currentView);
  const menu=useRef(null);
  const menuButton=useRef(null);
  useEffect(()=>{
    const navigate=()=>{setView(currentView());window.scrollTo(0,0);};
    window.addEventListener('hashchange',navigate);
    return ()=>window.removeEventListener('hashchange',navigate);
  },[]);
  const [expired, setExpired] = useState(false);
  const [d, setD] = useState({});

  const load = useCallback(async () => {
    const get = async (query, names) => {
      let result = null;
      try {
        const res = await fetch('/mentor-api/dashboard?' + query, { cache: 'no-store' });
        if (res.status === 401) return setPhase('out');
        if (res.ok) result = await res.json();
      } catch {
        /* offline: the sections below show their fallback */
      }
      setPhase('in');
      // Keep sections that loaded before; mark the rest of this request as failed.
      setD((prev) => {
        const next = { ...prev };
        for (const n of names) next[n] = result?.[n] ?? (prev[n]?.ok ? prev[n] : { ok: false });
        return next;
      });
    };
    await Promise.all([get('skip=plan', FAST), ...(currentView()==='plans' ? [get('only=plan',['plan'])] : [])]);
  }, []);

  useEffect(() => {
    let live = true;
    signInFromLink()
      .catch(() => live && setExpired(true))
      .finally(() => live && load());
    // Scores arrive a few seconds after a call: refresh on return and while visible.
    const timer = setInterval(() => document.visibilityState === 'visible' && load(), 30000);
    window.addEventListener('focus', load);
    return () => {
      live = false;
      clearInterval(timer);
      window.removeEventListener('focus', load);
    };
  }, [load]);

  useEffect(()=>{
    if(view==='plans' && !d.plan && phase==='in') load();
  },[view,d.plan,phase,load]);
  const say = sayFor(d.status?.ok ? d.status.data.comfortLanguage || 'English' : 'English');
  const updateSettings = (s) =>
    setD((prev) => ({ ...prev, settings: { ok: true, data: { ...prev.settings?.data, ...s } }, status: prev.status }));
  const stop = async () => {
    try {
      updateSettings(await patchSettings({ paused: true }));
    } catch {
      alert('Couldn’t stop reminders right now. Reply “stop” to Kiki on WhatsApp instead.');
    }
  };

  const m = d.minutes?.ok ? d.minutes.data : null;
  const lead = Boolean(m && m.callsTaken === 1 && m.trial);
  const sections = {
    minutes: (
      <Card key="minutes" id="minutes" title={say('My minutes bank', 'मेरे अभ्यास के मिनट')} slice={d.minutes} retry={load}>
        {(data) => <Minutes m={data} say={say} />}
      </Card>
    ),
    plan: (
      <Card key="plan" id="plan" title="Practice timeline" slice={d.plan} retry={load} lines={5}>
        {(p) => <Plan p={p} />}
      </Card>
    ),
    progress: (
      <Card key="progress" id="progress" title="Your progress" slice={d.progress} retry={load} lines={5}>
        {(p) => <Progress p={p} />}
      </Card>
    ),
    memory: (
      <section key="memory" className="dash-card" aria-label="Memory map">
        <Boundary>
          {phase === 'in' ? (
            <MemoryMap
              loading={<Skeleton lines={4} />}
              fallback={
                <>
                  <h2>Memory map</h2>
                  <Fallback />
                </>
              }
            />
          ) : (
            <Skeleton lines={4} />
          )}
        </Boundary>
      </section>
    ),
    payments: (
      <Card key="payments" id="payments" title="Your practice plan" slice={d.payments} retry={load} lines={5}>
        {(p) => <Payments p={p} settings={d.settings} lead={lead} onStop={stop} />}
      </Card>
    ),
    settings: (
      <Card key="settings" id="settings" title="Your call settings" slice={d.settings} retry={load} lines={4}>
        {(s) => <Settings s={s} onSaved={updateSettings} />}
      </Card>
    ),
  };

  return (
    <main className="learning-plan dashboard learner-dashboard">
      <header>
        <a className="dash-brand" href="#home">Kiki</a>
        <span className="dash-page-label">Your dashboard</span>
        {phase==='in' && <>
          <button ref={menuButton} className="dash-menu-button" aria-label="Dashboard menu" popovertarget="dashboard-nav" aria-controls="dashboard-nav">
            <span aria-hidden="true">☰</span>
          </button>
          <nav id="dashboard-nav" ref={menu} popover="auto" aria-label="Dashboard sections">
            {destinations.map(([key,label])=><a href={'#'+key} key={key} aria-current={view===key?'page':undefined}
              onClick={()=>{menu.current.hidePopover();menuButton.current.focus();}}>{label}</a>)}
          </nav>
        </>}
      </header>
      <article>
        {phase === 'out' ? (
          <SignedOut expired={expired} />
        ) : (
          <div className="dash-grid">
            {view==='home' && <>
            <h1 className="dash-journey-title">You are finding your voice</h1>
            {d.status?.data?.journey && <img className="journey-card" src={d.status.data.journey.image} alt={d.status.data.journey.description}/>}
            <Header status={d.status} minutes={d.minutes} payments={d.payments} say={say} />
            {sections.minutes}
            </>}
            {['progress','memory','settings'].includes(view) && sections[view]}
            {view==='plans' && <>{sections.payments}{sections.plan}</>}
            {view==='data' && <>
            <h1>Data and policies</h1>
            <footer className="dash-card dash-wide dash-footer">
              <a href="/policies">Policies: trial, minutes, refunds and your data</a>
              <a href="/mentor-api/me/export" download="kiki-my-data.json">Download my data</a>
              <LogOut />
              <DeleteData />
            </footer></>}
          </div>
        )}
      </article>
    </main>
  );
}
