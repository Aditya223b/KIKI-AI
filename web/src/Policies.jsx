import React, { useEffect, useState } from 'react';
import './plan.css';
import './dashboard.css';

// Public policies page, rendered from server/config/policies.json via /mentor-api/policies.
export default function Policies() {
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    fetch('/mentor-api/policies')
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then(setData)
      .catch(() => setFailed(true));
  }, []);
  return (
    <main className="learning-plan dashboard">
      <header>
        <b>
          Kiki<span>.</span>
        </b>
        Policies
      </header>
      <article className="dash-policies">
        <h1>How Kiki works</h1>
        {failed && <p role="status">We couldn’t load the policies right now. Please try again in a moment.</p>}
        {!data && !failed && <p aria-live="polite">Loading…</p>}
        {data && (
          <>
            <p>
              Last updated {new Date(data.updated + 'T12:00:00+05:30').toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })}.
              Items marked <span className="dash-tag">being finalised</span> may still change.
            </p>
            {data.sections.map((s) => (
              <section key={s.id} id={s.id}>
                <h2>{s.title}</h2>
                <ul>
                  {s.items.map((item, i) => (
                    <li key={i}>
                      {item.text}
                      {item.draft && <span className="dash-tag">being finalised</span>}
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </>
        )}
        <p>
          <a href="/me">Back to your dashboard</a>
        </p>
      </article>
    </main>
  );
}
