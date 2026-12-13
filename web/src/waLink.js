// Links Kiki sends on WhatsApp carry ?wa=<signed token>. Exchanging it signs this browser in
// as that learner (a session cookie); the token is then removed from the address bar.
export async function signInFromLink() {
  const params = new URLSearchParams(location.search);
  const token = params.get('wa');
  if (!token) return null;
  params.delete('wa');
  history.replaceState(null, '', location.pathname + (params.toString() ? '?' + params : '') + location.hash);
  const r = await fetch('/mentor-api/link', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
  if (!r.ok) throw Object.assign(Error('link_expired'), { linkExpired: true });
  return r.json();
}

export const expiredLink = 'This link has expired. Send “call” to Kiki on WhatsApp for a new one. / यह लिंक पुराना हो गया है। नया लिंक पाने के लिए WhatsApp पर Kiki को “call” लिखें।';
