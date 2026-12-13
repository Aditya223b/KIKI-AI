import MemoryGraph from './MemoryGraph.jsx';
import React, { useCallback, useEffect, useState } from 'react';

// "13 Dec" from a YYYY-MM-DD day in India time.
const shortDay = (day) =>
  day
    ? new Date(day + 'T12:00:00+05:30').toLocaleDateString('en-IN', {
        day: 'numeric',
        month: 'short',
        timeZone: 'Asia/Kolkata',
      })
    : null;
const times = (n) => (n === 1 ? 'once' : n === 2 ? 'twice' : n + ' times');

function Item({ children, day, onDelete, onEdit, label }) {
  return (
    <li className="memory-item">
      <div>
        {children}
        {day && <small>from your call on {shortDay(day)}</small>}
      </div>
      <span className="memory-actions">
        {onEdit && (
          <button type="button" onClick={onEdit} aria-label={'Edit ' + label}>
            Edit
          </button>
        )}
        <button type="button" onClick={onDelete} aria-label={'Delete ' + label}>
          ✕
        </button>
      </span>
    </li>
  );
}

function FactItem({ fact, onDelete, onSave }) {
  const [draft, setDraft] = useState(null);
  const [error, setError] = useState('');
  if (draft === null)
    return (
      <Item day={fact.fromCall} label={fact.fact} onDelete={onDelete} onEdit={() => setDraft(fact.fact)}>
        {fact.fact}
      </Item>
    );
  const save = async (e) => {
    e.preventDefault();
    const ok = await onSave(draft.trim());
    if (ok) setDraft(null);
    else setError('Couldn’t save that. Keep it short (up to 160 characters).');
  };
  return (
    <li className="memory-item">
      <form className="memory-edit" onSubmit={save}>
        <input value={draft} maxLength={160} onChange={(e) => setDraft(e.target.value)} aria-label="Edit fact" autoFocus />
        <button type="submit" disabled={!draft.trim()}>
          Save
        </button>
        <button type="button" onClick={() => (setDraft(null), setError(''))}>
          Cancel
        </button>
        {error && <small role="alert">{error}</small>}
      </form>
    </li>
  );
}

function Card({ title, empty, children, hasItems }) {
  return (
    <section className="memory-card">
      <h3>{title}</h3>
      {hasItems ? <ul>{children}</ul> : <p>{empty}</p>}
    </section>
  );
}

// Optional props for the dashboard: `initial` (data it already has), `loading` and
// `fallback` (shown while nothing has loaded / if loading failed). Without them the
// component renders nothing until the map arrives, as on the plan page.
export default function MemoryMap({ initial = null, loading = null, fallback = null }) {
  const [map, setMap] = useState(initial);
  const [hidden, setHidden] = useState(false);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/mentor-api/memory', { cache: 'no-store' });
      if (res.status === 401 || res.status === 403) return setHidden(true);
      if (res.ok) {
        setMap(await res.json());
        setFailed(false);
      } else setFailed(true);
    } catch {
      setFailed(true); /* keep what is shown; the next refresh tries again */
    }
  }, []);

  // Kiki files a call a few seconds after hang-up: refresh while the page is visible.
  useEffect(() => {
    load();
    const timer = setInterval(() => document.visibilityState === 'visible' && load(), 15000);
    window.addEventListener('focus', load);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', load);
    };
  }, [load]);

  const remove = async (kind, id, label) => {
    if (!window.confirm('Delete “' + label + '”? Kiki will forget it for good.')) return;
    const res = await fetch('/mentor-api/memory/' + kind + '/' + id, { method: 'DELETE' });
    if (res.ok || res.status === 404) load();
  };
  const saveFact = async (id, text) => {
    const res = await fetch('/mentor-api/memory/fact/' + id, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    if (res.ok) load();
    return res.ok;
  };

  if (hidden) return null;
  if (!map) return failed ? fallback : loading;
  const { goal } = map;
  const learned = map.world.length + map.learning.length + map.owned.length + map.patterns.length + map.topics.length;
  const daysLeft =
    goal.daysLeft == null ? null : goal.daysLeft > 0 ? goal.daysLeft + ' days to go' : goal.daysLeft === 0 ? 'Today' : 'Date passed';

  return (
    <section className="memory-map" aria-labelledby="memory-map-title">
      <div className="memory-map-heading">
        <h2 id="memory-map-title">Memory map</h2>
        {learned > 0 && (
          <a href="/mentor-api/memory/export" download="kiki-memory.json">
            Download
          </a>
        )}
      </div>
      <p>Select a point to explore a memory and its connections.</p>
      <MemoryGraph map={map}/>
      <details className="memory-records"><summary>View and manage memories</summary>

      <section className="memory-card memory-goal">
        <h3>Goal and moment</h3>
        {goal.text || goal.moment ? (
          <>
            {goal.moment && <p className="memory-moment">{goal.moment}</p>}
            {goal.text && <p>{goal.text}</p>}
            {goal.deadline && (
              <small>
                {shortDay(goal.deadline)}
                {daysLeft && ' · ' + daysLeft}
              </small>
            )}
          </>
        ) : (
          <p>Kiki fills this in after your first call.</p>
        )}
      </section>

      {learned === 0 ? (
        <p className="memory-empty">Kiki fills this in after your first call.</p>
      ) : (
        <>
          <Card title="My world" empty="Nothing yet." hasItems={map.world.length > 0}>
            {map.world.map((f) => (
              <FactItem key={f.id} fact={f} onDelete={() => remove('fact', f.id, f.fact)} onSave={(text) => saveFact(f.id, text)} />
            ))}
          </Card>
          <Card title="Phrases I’m learning" empty="Nothing yet." hasItems={map.learning.length > 0}>
            {map.learning.map((p) => (
              <Item key={p.id} day={p.fromCall} label={p.phrase} onDelete={() => remove('phrase', p.id, p.phrase)}>
                <q>{p.phrase}</q>
                <em>{p.uses ? 'used ' + times(p.uses) : 'introduced'}</em>
              </Item>
            ))}
          </Card>
          <Card title="Phrases I own" empty="Say a phrase 3 times on 2 different days to own it." hasItems={map.owned.length > 0}>
            {map.owned.map((p) => (
              <Item key={p.id} day={p.fromCall} label={p.phrase} onDelete={() => remove('phrase', p.id, p.phrase)}>
                <q>{p.phrase}</q> <span className="memory-badge">Owned</span>
                <em>
                  {p.uses} uses on {p.days} days
                </em>
              </Item>
            ))}
          </Card>
          <Card title="Patterns to fix" empty="Nothing yet." hasItems={map.patterns.length > 0}>
            {map.patterns.map((p) => (
              <Item key={p.id} day={p.fromCall} label={p.better} onDelete={() => remove('pattern', p.id, p.better)}>
                <s>{p.said}</s>
                <span className="memory-better">→ {p.better}</span>
                {p.count > 1 && <em>heard {times(p.count)}</em>}
              </Item>
            ))}
          </Card>
          <Card title="Topics I enjoy" empty="Nothing yet." hasItems={map.topics.length > 0}>
            {map.topics.map((t) => (
              <Item key={t.id} day={t.fromCall} label={t.fact} onDelete={() => remove('fact', t.id, t.fact)}>
                {t.fact}
              </Item>
            ))}
          </Card>
        </>
      )}
      </details>
    </section>
  );
}
