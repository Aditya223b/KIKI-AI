// Thin wrapper around the Express API. All paths are relative so the same build
// works behind Vite's dev proxy, in Docker, and on a deployed HTTPS link.

async function request(path, { method = 'GET', body } = {}) {
  const res = await fetch(location.pathname==='/mentor'?path.replace('/api/','/mentor-api/'):path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* empty body */
  }
  if (!res.ok) {
    const err = new Error(data?.error || `${method} ${path} failed: ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

export const api = {
  status: () => request('/api/status'),
  usage: () => request('/api/usage'),
  // Get-or-create the local user → { user, messages }
  user: (id) => request('/api/user', { method: 'POST', body: id ? { id } : {} }),
  reset: (id) => request('/api/user/reset', { method: 'POST', body: { id } }),
  settings: (id, body) => request('/api/user/settings', { method: 'POST', body: { id, ...body } }),
  nextDay: (id, scheduled = false) => request('/api/user/next-day', { method: 'POST', body: { id, scheduled } }),
  words: (userId) => request(`/api/words?userId=${encodeURIComponent(userId)}`),
  map: (userId) => request(`/api/map?userId=${encodeURIComponent(userId)}`),
  // One chat turn: { text, sttConfidence, sttLang, durationMs } or { pair } or { goal }
  // or { action: 'call_yes' | 'call_not_now', messageId }
  turn: (userId, body) => request('/api/turn', { method: 'POST', body: { userId, mode: 'chat', ...body } }),
  callStart: (userId) => request('/api/call/start', { method: 'POST', body: { userId } }),
  callTurn: (userId, callId, body) => request('/api/turn', { method: 'POST', body: { userId, callId, mode: 'call', ...body } }),
  callEnd: (userId, callId) => request('/api/call/end', { method: 'POST', body: { userId, callId } }),
  // Best-effort end when the tab is closed mid-call.
  callEndBeacon: (userId, callId) => {
    try {
      const blob = new Blob([JSON.stringify({ userId, callId })], { type: 'application/json' });
      navigator.sendBeacon?.(location.pathname==='/mentor'?'/mentor-api/call/end':'/api/call/end', blob);
    } catch {
      /* ignore */
    }
  },
};
