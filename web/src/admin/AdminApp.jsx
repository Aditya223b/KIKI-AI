// KIKI admin dashboard (/admin): credits, system health, users, calls, safety and live activity.
// A separate page for the team; learners never see or link to it.
import { useCallback, useEffect, useState } from 'react';

const KEY = 'kiki_admin_key';
const getKey = () => {
  try {
    return sessionStorage.getItem(KEY) || '';
  } catch {
    return '';
  }
};

async function adminGet(path) {
  const res = await fetch(`/api/admin${path}`, { headers: { 'x-admin-key': getKey() } });
  if (res.status === 401) {
    const err = new Error('auth');
    err.auth = true;
    throw err;
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function adminPost(path) {
  const res = await fetch(`/api/admin${path}`, { method: 'POST', headers: { 'x-admin-key': getKey() } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
  return body;
}

const refundWhy = {
  too_late: 'Past the refund window',
  too_much_used: 'Too many minutes used',
  already_refunded: 'Refunded',
  not_paid: 'Not paid',
};

// Payments, newest first, with a Refund button where the refund rule allows one.
function Payments() {
  const [rows, setRows] = useState(null);
  const [busy, setBusy] = useState(null);
  const [note, setNote] = useState('');
  const load = useCallback(() => {
    adminGet('/payments')
      .then((d) => setRows(d.payments))
      .catch((e) => setNote(e.message));
  }, []);
  useEffect(load, [load]);
  async function refund(p) {
    if (!window.confirm(`Refund ₹${fmt(p.amount / 100)} to ${p.name || 'this learner'}? Their unused minutes from it are removed.`)) return;
    setBusy(p.id);
    setNote('');
    try {
      const r = await adminPost(`/payments/${p.id}/refund`);
      setNote(`Refunded (${r.providerRef}). ${Math.round(r.removedSeconds / 60)} min removed.`);
    } catch (e) {
      setNote(`Refund refused: ${refundWhy[e.message] || e.message}`);
    }
    setBusy(null);
    load();
  }
  return (
    <Card title={`Payments${rows ? ` (${rows.length})` : ''}`} right={note && <span className="text-xs text-slate-500">{note}</span>}>
      <div className="-mx-4 overflow-x-auto">
        <table className="w-full min-w-[640px] text-left text-sm">
          <thead className="text-xs uppercase tracking-wide text-slate-400">
            <tr>
              {['Learner', 'Plan', 'Amount', 'Mode', 'Status', 'Paid', 'Used', ''].map((h) => (
                <th key={h} className="px-4 py-2 font-medium">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {(rows || []).map((p) => (
              <tr key={p.id} className="border-t border-slate-100">
                <td className="px-4 py-2">{p.name || <span className="text-slate-400">Unnamed</span>}</td>
                <td className="px-4 py-2">
                  {p.option} · {p.minutes} min
                </td>
                <td className="px-4 py-2 tabular-nums">₹{fmt(p.amount / 100)}</td>
                <td className="px-4 py-2">{p.mode}</td>
                <td className="px-4 py-2">{p.status}</td>
                <td className="whitespace-nowrap px-4 py-2 text-slate-500">{p.paidAt ? new Date(p.paidAt).toLocaleDateString('en-IN') : '—'}</td>
                <td className="px-4 py-2 tabular-nums">{p.refund ? `${p.refund.usedPercent}%` : '—'}</td>
                <td className="px-4 py-2 text-right">
                  {p.refund?.ok ? (
                    <button
                      type="button"
                      disabled={busy === p.id}
                      onClick={() => refund(p)}
                      className="rounded-lg bg-rose-600 px-3 py-1 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
                    >
                      {busy === p.id ? 'Refunding…' : 'Refund'}
                    </button>
                  ) : (
                    <span className="text-xs text-slate-400">{p.refund ? refundWhy[p.refund.reason] || '' : ''}</span>
                  )}
                </td>
              </tr>
            ))}
            {rows && !rows.length && (
              <tr>
                <td colSpan={8} className="px-4 py-2 text-slate-400">
                  No payments yet
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

const fmt = (n) => (n ?? 0).toLocaleString('en-IN');
const ago = (iso) => {
  if (!iso) return '—';
  const s = Math.max(0, (Date.now() - new Date(iso)) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
};
const bytes = (b) => (b > 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.round(b / 1e3)} KB`);
const uptime = (s) => (s > 3600 ? `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min` : `${Math.floor(s / 60)} min`);

function Card({ title, right, children, className = '' }) {
  return (
    <section className={`rounded-2xl border border-slate-200 bg-white p-4 shadow-sm ${className}`}>
      {(title || right) && (
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className="text-[13px] font-semibold uppercase tracking-wide text-slate-500">{title}</h2>
          {right}
        </div>
      )}
      {children}
    </section>
  );
}

function Meter({ value, max, color = 'bg-indigo-500' }) {
  const pct = max ? Math.min(100, (value / max) * 100) : 0;
  return (
    <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100" role="meter" aria-valuenow={value} aria-valuemax={max}>
      <div className={`h-full rounded-full ${pct > 85 ? 'bg-rose-500' : color} transition-all`} style={{ width: `${pct}%` }} />
    </div>
  );
}

function Bars({ data, field, color }) {
  const max = Math.max(1, ...data.map((d) => d[field]));
  return (
    <div className="flex h-12 items-end gap-1" aria-label="Last 7 days">
      {data.map((d) => (
        <div key={d.day} className="flex flex-1 flex-col items-center gap-1" title={`${d.day}: ${fmt(d[field])}`}>
          <div className={`w-full rounded-t ${color}`} style={{ height: `${Math.max(3, (d[field] / max) * 40)}px`, opacity: d[field] ? 1 : 0.25 }} />
          <span className="text-[9px] text-slate-400">{d.day.slice(8)}</span>
        </div>
      ))}
    </div>
  );
}

function Dot({ ok }) {
  return <span className={`inline-block h-2 w-2 rounded-full ${ok ? 'bg-emerald-500' : 'bg-slate-300'}`} />;
}

// ---- The credits bar: what the AI and voice APIs have used ----
function CreditsBar({ credits }) {
  const { llm, tts } = credits;
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <Card
        title="LLM credits"
        right={<span className="rounded-full bg-indigo-50 px-2 py-0.5 text-xs font-medium text-indigo-700">{llm.provider ? `${llm.provider} · ${llm.model}` : 'not configured'}</span>}
      >
        <div className="flex items-end justify-between">
          <div>
            <div className="text-3xl font-bold tabular-nums text-slate-900">
              {fmt(llm.today.requests)}
              <span className="text-base font-medium text-slate-400"> / {llm.dailyLimit ? fmt(llm.dailyLimit) : '∞'} today</span>
            </div>
            <div className="text-xs text-slate-500">
              {fmt(llm.today.inputTokens)} tokens in · {fmt(llm.today.outputTokens)} out · {llm.today.failures} failed · {llm.today.rateLimited} rate-limited
            </div>
          </div>
          <div className="w-32">
            <Bars data={llm.days} field="requests" color="bg-indigo-400" />
          </div>
        </div>
        <div className="mt-3">
          <Meter value={llm.today.requests} max={llm.dailyLimit || Math.max(llm.today.requests, 1) * 1.25} />
        </div>
        <p className="mt-2 text-[11.5px] text-slate-500">
          All time: {fmt(llm.total.requests)} requests, {fmt(llm.total.inputTokens + llm.total.outputTokens)} tokens. Days reset at midnight Pacific
          (1:30 pm IST). {llm.dailyLimit ? 'At the limit Kiki switches to the demo script.' : 'Set LLM_DAILY_LIMIT to cap it.'}
        </p>
      </Card>

      <Card
        title="Sarvam AI voice credits"
        right={<span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700">{tts.provider ? `${tts.provider} · ${tts.model} · ${tts.voice}` : 'browser voice (no key)'}</span>}
      >
        <div className="flex items-end justify-between">
          <div>
            <div className="text-3xl font-bold tabular-nums text-slate-900">
              ₹{tts.sarvam.spentInr.toFixed(2)}
              <span className="text-base font-medium text-slate-400"> / ₹{tts.sarvam.freeCreditInr} free credit</span>
            </div>
            <div className="text-xs text-slate-500">
              Today: {fmt(tts.today.chars)} chars in {fmt(tts.today.requests)} lines · {fmt(tts.today.cacheHits)} served free from cache · {tts.today.failures} failed
            </div>
          </div>
          <div className="w-32">
            <Bars data={tts.days} field="chars" color="bg-amber-400" />
          </div>
        </div>
        <div className="mt-3">
          <Meter value={tts.sarvam.spentInr} max={tts.sarvam.freeCreditInr} color="bg-amber-500" />
        </div>
        <p className="mt-2 text-[11.5px] text-slate-500">
          Estimate: {fmt(tts.sarvam.chars)} characters × ₹{tts.sarvam.inrPer1kChars} per 1,000 (Bulbul v4 Flash list price). Check the Sarvam dashboard for
          the exact balance.{tts.paused ? ' Voice paused (quota) until the daily reset.' : ''}
        </p>
      </Card>
    </div>
  );
}

function UserDrawer({ id, onClose }) {
  const [data, setData] = useState(null);
  useEffect(() => {
    adminGet(`/user/${id}`).then(setData).catch(() => setData({ error: true }));
  }, [id]);
  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-slate-900/40" onClick={onClose}>
      <div className="flex h-full w-full max-w-xl flex-col bg-white shadow-2xl" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="User details">
        <header className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div>
            <div className="text-lg font-semibold text-slate-900">{data?.user?.name || 'Unnamed learner'}</div>
            <div className="text-xs text-slate-500">
              {data?.user?.pair || 'no language yet'} · {data?.user?.goal || 'no goal'} · step: {data?.user?.step}
            </div>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100">
            Close
          </button>
        </header>
        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {!data && <p className="text-sm text-slate-500">Loading…</p>}
          {data?.error && <p className="text-sm text-rose-600">Couldn’t load this user.</p>}
          {data?.facts && (
            <div>
              <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">Memory ({data.facts.length})</h3>
              <ul className="space-y-1 text-sm text-slate-800">
                {data.facts.map((f) => (
                  <li key={f.id}>
                    • {f.fact} <span className="text-xs text-slate-400">{[f.category, f.about].filter(Boolean).join(' · ')}</span>
                  </li>
                ))}
                {!data.facts.length && <li className="text-slate-400">Nothing yet</li>}
              </ul>
            </div>
          )}
          {data?.words && (
            <div>
              <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">Words ({data.words.length})</h3>
              <div className="flex flex-wrap gap-1.5">
                {data.words.map((w) => (
                  <span key={w.word} className={`rounded-full px-2 py-0.5 text-xs ${w.status === 'can_say' ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}>
                    {w.word} ×{w.correct_uses}
                  </span>
                ))}
              </div>
            </div>
          )}
          {data?.messages && (
            <div>
              <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">Conversation (latest {data.messages.length})</h3>
              <div className="space-y-1.5">
                {data.messages.map((m) => (
                  <div key={m.id} className={`flex ${m.role === 'user' ? 'justify-end' : ''}`}>
                    <div
                      className={`max-w-[85%] rounded-xl px-3 py-1.5 text-[13.5px] ${
                        m.special ? 'bg-rose-50 text-rose-800' : m.role === 'user' ? 'bg-indigo-50 text-slate-800' : 'bg-slate-100 text-slate-800'
                      }`}
                    >
                      <div className="mb-0.5 text-[10.5px] uppercase tracking-wide text-slate-400">
                        {m.role} · {m.kind}
                        {m.callId ? ` #${m.callId}` : ''}
                        {m.typed ? ' · typed' : ''}
                        {m.special ? ` · ${m.special}` : ''} · {new Date(m.at).toLocaleString('en-IN')}
                      </div>
                      {m.text}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function Login({ onDone, failed }) {
  const [value, setValue] = useState('');
  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-100 p-4">
      <form
        className="w-full max-w-sm rounded-2xl bg-white p-6 shadow"
        onSubmit={(e) => {
          e.preventDefault();
          try {
            sessionStorage.setItem(KEY, value);
          } catch {
            /* ignore */
          }
          onDone();
        }}
      >
        <div className="text-lg font-semibold text-slate-900">KIKI Admin</div>
        <p className="mb-4 text-sm text-slate-500">Enter the admin password (ADMIN_PASSWORD).</p>
        <input type="password" value={value} onChange={(e) => setValue(e.target.value)} autoFocus className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-indigo-500" aria-label="Admin password" />
        {failed && <p className="mt-2 text-sm text-rose-600">Wrong password.</p>}
        <button type="submit" className="mt-4 w-full rounded-lg bg-indigo-600 py-2 text-sm font-semibold text-white hover:bg-indigo-700">
          Sign in
        </button>
      </form>
    </div>
  );
}

export default function AdminApp() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [needAuth, setNeedAuth] = useState(false);
  const [tried, setTried] = useState(false);
  const [userId, setUserId] = useState(null);
  const [updated, setUpdated] = useState(null);

  const load = useCallback(() => {
    adminGet('/overview')
      .then((d) => {
        setData(d);
        setError(null);
        setNeedAuth(false);
        setUpdated(new Date());
      })
      .catch((e) => (e.auth ? setNeedAuth(true) : setError(e.message)));
  }, []);
  useEffect(() => {
    document.title = 'KIKI Admin';
    load();
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, [load]);

  if (needAuth)
    return (
      <Login
        failed={tried}
        onDone={() => {
          setTried(true);
          load();
        }}
      />
    );

  const s = data?.system;
  return (
    <div className="min-h-screen bg-slate-100 text-slate-800">
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-slate-900 text-white">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-500 font-bold">K</div>
            <div>
              <div className="font-semibold leading-tight">KIKI Admin</div>
              <div className="text-[11px] text-slate-400">System dashboard · not visible to learners</div>
            </div>
          </div>
          <div className="flex items-center gap-2 text-xs">
            {updated && <span className="hidden text-slate-400 sm:inline">Updated {updated.toLocaleTimeString('en-IN')} · auto-refresh 15 s</span>}
            <button type="button" onClick={load} className="rounded-lg bg-white/10 px-3 py-1.5 hover:bg-white/20">
              Refresh
            </button>
            <a href="/" className="rounded-lg bg-indigo-500 px-3 py-1.5 font-semibold hover:bg-indigo-400">
              Open app ↗
            </a>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-4 p-4">
        {data && !data.adminProtected && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-800">
            This dashboard is open to anyone with the link. Set <code className="font-mono">ADMIN_PASSWORD</code> in .env before sharing a live link.
          </div>
        )}
        {error && <div className="rounded-xl bg-rose-50 px-4 py-2.5 text-sm text-rose-700">Couldn’t load the dashboard ({error}). Is the server running?</div>}
        {!data && !error && <p className="p-8 text-center text-slate-500">Loading…</p>}

        {data && (
          <>
            <CreditsBar credits={data.credits} />

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
              {[
                ['Learners', data.counts.users],
                ['Messages', data.counts.messages],
                ['Calls', data.counts.calls],
                ['Facts remembered', data.counts.memory_facts],
                ['Words tracked', data.counts.words],
                ['Safety events', data.safety.length],
              ].map(([label, value]) => (
                <div key={label} className="rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
                  <div className="text-2xl font-bold tabular-nums text-slate-900">{typeof value === 'number' ? fmt(value) : value}</div>
                  <div className="text-xs text-slate-500">{label}</div>
                </div>
              ))}
            </div>

            <div className="grid gap-4 lg:grid-cols-3">
              <Card title="System" className="lg:col-span-1">
                <dl className="space-y-1.5 text-sm">
                  {[
                    ['Mode', s.status.demoMode ? 'Demo script (no AI)' : 'Live AI'],
                    ['LLM', s.status.llm === 'not_set' ? 'not set' : `${s.status.llm} · ${s.status.llmModel}`],
                    ['Voice', s.status.tts === 'browser' ? 'Browser voice' : `${s.status.tts} · ${s.status.ttsVoice}`],
                    ['Speech recognition', 'Browser (Chrome)'],
                    ['Turn ends after', `${s.status.behaviour.silenceEndMs} ms silence`],
                    ['Min. confidence', s.status.behaviour.sttMinConfidence],
                    ['Max call length', `${Math.round(s.status.behaviour.maxCallSeconds / 60)} min`],
                    ['Uptime', uptime(s.uptimeSec)],
                    ['Database', bytes(s.db.bytes)],
                    ['Voice cache', `${s.ttsCache.files} lines · ${bytes(s.ttsCache.bytes)}`],
                    ['Node', s.node],
                  ].map(([k, v]) => (
                    <div key={k} className="flex justify-between gap-3">
                      <dt className="text-slate-500">{k}</dt>
                      <dd className="text-right font-medium text-slate-800">{v}</dd>
                    </div>
                  ))}
                </dl>
                <div className="mt-3 flex flex-wrap gap-3 border-t border-slate-100 pt-3 text-xs text-slate-600">
                  {Object.entries(s.keys).map(([k, ok]) => (
                    <span key={k} className="flex items-center gap-1.5">
                      <Dot ok={ok} /> {k} key
                    </span>
                  ))}
                  <span className="flex items-center gap-1.5">
                    <Dot ok={data.adminProtected} /> admin password
                  </span>
                </div>
              </Card>

              <Card title={`Learners (${data.users.length})`} className="overflow-hidden lg:col-span-2">
                <div className="-mx-4 overflow-x-auto">
                  <table className="w-full min-w-[640px] text-left text-sm">
                    <thead className="text-xs uppercase tracking-wide text-slate-400">
                      <tr>
                        {['Name', 'Language', 'Goal', 'Step', 'Dial', 'Msgs', 'Calls', 'Facts', 'Words', 'Last active'].map((h) => (
                          <th key={h} className="px-4 py-2 font-medium">
                            {h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {data.users.map((u) => (
                        <tr key={u.id} onClick={() => setUserId(u.id)} className="cursor-pointer border-t border-slate-100 hover:bg-indigo-50/50">
                          <td className="px-4 py-2 font-medium text-slate-900">{u.name || <span className="text-slate-400">Unnamed</span>}</td>
                          <td className="px-4 py-2">{u.pair || '—'}</td>
                          <td className="max-w-[160px] truncate px-4 py-2" title={u.goal || ''}>
                            {u.goal || '—'}
                          </td>
                          <td className="px-4 py-2">
                            <span className={`rounded-full px-2 py-0.5 text-xs ${u.step === 'ready' ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>{u.step}</span>
                          </td>
                          <td className="px-4 py-2 tabular-nums">{u.dial}%</td>
                          <td className="px-4 py-2 tabular-nums">{u.messages}</td>
                          <td className="px-4 py-2 tabular-nums">{u.calls}</td>
                          <td className="px-4 py-2 tabular-nums">{u.facts}</td>
                          <td className="px-4 py-2 tabular-nums">{u.words}</td>
                          <td className="whitespace-nowrap px-4 py-2 text-slate-500">{ago(u.lastActive)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>
            </div>

            <Payments />

            <div className="grid gap-4 lg:grid-cols-3">
              <Card title="Recent calls">
                <ul className="divide-y divide-slate-100 text-sm">
                  {data.recentCalls.map((c) => (
                    <li key={c.id} className="flex cursor-pointer justify-between gap-2 py-2 hover:text-indigo-700" onClick={() => setUserId(c.userId)}>
                      <span>
                        <span className="font-medium">{c.user}</span> <span className="text-xs text-slate-500">{c.pair}</span>
                        <br />
                        <span className="text-xs text-slate-500">
                          {c.lines} turns · {c.targetWords} target words{c.noiseFailures ? ` · ${c.noiseFailures} noisy` : ''}
                        </span>
                      </span>
                      <span className="text-right text-xs text-slate-500">
                        {c.minutes ? `${c.minutes} min` : 'open'}
                        <br />
                        {ago(c.startedAt)}
                      </span>
                    </li>
                  ))}
                  {!data.recentCalls.length && <li className="py-2 text-slate-400">No calls yet</li>}
                </ul>
              </Card>

              <Card title="Safety events">
                <ul className="divide-y divide-slate-100 text-sm">
                  {data.safety.map((e) => (
                    <li key={e.id} className="cursor-pointer py-2" onClick={() => setUserId(e.userId)}>
                      <div className="flex items-center justify-between gap-2">
                        <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${e.type === 'crisis' ? 'bg-rose-100 text-rose-700' : 'bg-slate-100 text-slate-600'}`}>
                          {e.type === 'crisis' ? 'Crisis → helpline' : `Blocked: ${e.topic || 'topic'}`}
                        </span>
                        <span className="text-xs text-slate-400">{ago(e.at)}</span>
                      </div>
                      <div className="mt-1 truncate text-slate-700" title={e.said}>
                        <span className="font-medium">{e.user}:</span> “{e.said}”
                      </div>
                      <div className="text-[11px] text-slate-400">caught by {e.by}</div>
                    </li>
                  ))}
                  {!data.safety.length && <li className="py-2 text-slate-400">None. Crisis words and blocked topics show up here.</li>}
                </ul>
              </Card>

              <Card title="Live activity">
                <ul className="space-y-1.5 text-sm">
                  {data.activity.map((m) => (
                    <li key={m.id} className="cursor-pointer truncate" onClick={() => setUserId(m.userId)} title={m.text}>
                      <span className="mr-1.5 inline-block w-14 text-xs text-slate-400">{ago(m.at).replace(' ago', '')}</span>
                      <span className={m.role === 'user' ? 'font-medium text-indigo-700' : 'text-slate-500'}>{m.role === 'user' ? m.user : 'Kiki'}</span>
                      <span className="text-slate-400"> {m.kind === 'call' ? '📞' : m.typed ? '⌨️' : '🎤'} </span>
                      <span className="text-slate-700">{m.text}</span>
                    </li>
                  ))}
                </ul>
              </Card>
            </div>
          </>
        )}
      </main>
      {userId && <UserDrawer id={userId} onClose={() => setUserId(null)} />}
    </div>
  );
}
