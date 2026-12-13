// The learner session cookie, set the same way everywhere: valid for policies.json's
// sessionDays, httpOnly, sameSite lax, and secure whenever the site is served over HTTPS
// (the request came in over TLS, or the public origin is https behind a proxy).
import { rules } from './policy.js';

const httpsOrigin = () => /^https:/i.test(process.env.KIKI_PUBLIC_ORIGIN || '');
export const SESSION_COOKIES = ['kiki_mentor', 'kiki_session'];

export function sessionCookieOptions(req) {
  return { httpOnly: true, sameSite: 'lax', secure: Boolean(req.secure || httpsOrigin()), maxAge: rules.sessionMs, path: '/' };
}

export function setSessionCookie(res, req, name, value) {
  return res.cookie(name, value, sessionCookieOptions(req));
}

export function clearSessionCookies(res) {
  for (const name of SESSION_COOKIES) res.clearCookie(name, { path: '/' });
  return res;
}
