import React, { useEffect, useRef, useState } from 'react';
import { signInFromLink } from './waLink.js';
import './plan.css';

async function api(url, body) {
  const response = await fetch(url, {
    method: body ? 'POST' : 'GET',
    cache: 'no-store',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(12000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok)
    throw Error(
      data.error ||
        (response.status === 403 || response.status === 401
          ? 'Open checkout in the browser where you practised.'
          : 'Checkout unavailable. Try again.'),
    );
  return data;
}
const rupees = (amount) =>
  new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(amount / 100);
const date = (value) =>
  new Date(value).toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'Asia/Kolkata',
  }) + ' IST';
async function loadGateway() {
  if (window.Razorpay) return;
  await new Promise((resolve, reject) => {
    const script = document.createElement('script');
    const fail = () => {
      clearTimeout(timer);
      script.remove();
      reject(Error('Could not load test checkout. Try again.'));
    };
    const timer = setTimeout(fail, 7000);
    script.onload = () => {
      clearTimeout(timer);
      resolve();
    };
    script.onerror = fail;
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    document.head.append(script);
  });
}
export default function Checkout({ token }) {
  const base = '/mentor-api/plans/' + encodeURIComponent(token) + '/checkout';
  const plan = '/u/' + encodeURIComponent(token),
    storage = 'kiki-checkout:' + token;
  const [menu, setMenu] = useState(null),
    [option, setOption] = useState(''),
    [order, setOrder] = useState(null);
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const lock = useRef(false);
  function saved() {
    return JSON.parse(sessionStorage.getItem(storage) || 'null');
  }
  function remember(id, option) {
    sessionStorage.setItem(storage, JSON.stringify({ id, option }));
  }
  function accept(result) {
    if (['failed', 'cancelled'].includes(result.status)) {
      sessionStorage.removeItem(storage);
      setOrder(null);
      setError(
        result.status === 'failed'
          ? 'The test order could not be created. Please try again.'
          : 'Order cancelled.',
      );
    } else setOrder(result);
  }
  async function restore() {
    await signInFromLink().catch(() => {});
    const menu = await api(base);
    setMenu(menu);
    const pending = saved();
    // The dashboard's Buy buttons open /u/:token/pay?option=<pack>.
    const asked = new URLSearchParams(location.search).get('option');
    setOption(
      pending?.option ||
        (menu.offers.some((x) => x.id === asked) ? asked : null) ||
        menu.offers.find((x) => x.recommended)?.id ||
        menu.offers[0].id,
    );
    if (pending) {
      const result = await api(base + '/orders', pending);
      accept(
        ['pending', 'creating'].includes(result.status)
          ? await api(base + '/orders/' + result.id + '/status', {})
          : result,
      );
    }
  }
  useEffect(() => {
    restore().catch((e) => setError(e.message));
  }, [token]);
  async function act(fn) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(e.message || 'Connection interrupted. Try again.');
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function review() {
    const intent = saved() || { id: crypto.randomUUID(), option };
    remember(intent.id, intent.option);
    accept(await api(base + '/orders', intent));
  }
  async function pay() {
    const path = base + '/orders/' + order.id;
    if (order.mode === 'demo') {
      accept(await api(path + '/confirm', {}));
      return;
    }
    await loadGateway();
    const proof = await new Promise((resolve) =>
      new window.Razorpay({
        key: order.key,
        order_id: order.providerOrder,
        amount: order.amount,
        currency: 'INR',
        name: 'Kiki practice · test',
        handler: resolve,
        modal: { ondismiss: () => resolve(null) },
      }).open(),
    );
    const result = await api(path + (proof ? '/confirm' : '/status'), proof || {});
    accept(result);
    if (result.status === 'pending' && result.captured) await waitForCredit(path);
  }
  // The gateway has the money, but minutes are added only when its signed webhook arrives.
  async function waitForCredit(path) {
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 3000));
      const latest = await api(path + '/status', {});
      accept(latest);
      if (latest.status !== 'pending') return;
    }
  }
  async function cancel() {
    if (order) {
      const result = await api(base + '/orders/' + order.id + '/cancel', {});
      if (result.status !== 'cancelled' && result.status !== 'failed') {
        accept(result);
        return;
      }
    }
    sessionStorage.removeItem(storage);
    location.assign(plan);
  }
  const selected = menu?.offers.find((item) => item.id === option);
  return (
    <main className="learning-plan">
      <header>
        <b>
          Kiki<span>.</span>
        </b>
        Test checkout
      </header>
      <article>
        {error && (
          <p role="alert">
            {error}{' '}
            <button disabled={busy} onClick={() => act(restore)}>
              Retry
            </button>
          </p>
        )}
        {order?.status === 'paid' ? (
          <section className="goal-panel">
            <h1>Minutes added</h1>
            <p>
              {order.minutes} practice minutes added to your balance. Your plan
              ends {date(order.endsAt)}.
            </p>
            <a
              className="plan-link"
              href={plan}
              onClick={() => sessionStorage.removeItem(storage)}
            >
              View updated plan
            </a>
          </section>
        ) : (
          <>
            <h1>{order ? 'Review your order' : 'Choose your practice plan'}</h1>
            <p>Placeholder prices · Test mode · No real money is charged.</p>
            {menu && !order && (
              <fieldset disabled={busy}>
                <legend>Practice options</legend>
                {menu.offers.map((item) => (
                  <label className="checkout-option" key={item.id}>
                    <input
                      type="radio"
                      name="plan"
                      checked={option === item.id}
                      onChange={() => setOption(item.id)}
                    />
                    <span>
                      <strong>{item.label}</strong>
                      {item.recommended ? ' · Recommended' : ''}
                      <br />
                      {item.minutes} minutes · expires {date(item.endsAt)}
                    </span>
                    <b>{rupees(item.amount)}</b>
                  </label>
                ))}
              </fieldset>
            )}
            {order && (
              <div className="practice-card">
                <h2>{selected?.label || 'Practice minutes'}</h2>
                <p>
                  {rupees(order.amount)} · {order.minutes} minutes
                </p>
                <p>Expires {date(order.endsAt)}</p>
              </div>
            )}
            {order?.status === 'pending' && order.captured && (
              <p role="status">Payment received. Adding your minutes… this page updates by itself.</p>
            )}
            <p>
              No auto-renewal. Reply STOP anytime. <a href="/policies#refunds">Refund policy</a>
            </p>
            {menu && (
              <button
                disabled={busy}
                onClick={() =>
                  act(
                    order
                      ? order.status === 'creating'
                        ? restore
                        : pay
                      : review,
                  )
                }
              >
                {busy
                  ? 'Please wait…'
                  : !order
                    ? 'Review order'
                    : order.status === 'creating'
                      ? 'Check order status'
                      : order.mode === 'demo'
                        ? 'Demo payment'
                        : 'Pay with Razorpay test'}
              </button>
            )}
            {order?.mode === 'razorpay' && (
              <button disabled={busy} onClick={() => act(restore)}>
                Check payment status
              </button>
            )}
            <button disabled={busy} onClick={() => act(cancel)}>
              Cancel
            </button>
          </>
        )}
      </article>
    </main>
  );
}
