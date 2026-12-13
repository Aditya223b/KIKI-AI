// Guards for the private app's /api routes, which take a learner id from the request.
// Render serves this app straight to the internet, so none of them may trust that id:
//  - learner routes (/api/user, /api/turn, /api/call, /api/words) need a learner session, and
//    the session's learner replaces any id in the body or query;
//  - /api/whatsapp needs the WhatsApp worker's token;
//  - /api/admin needs ADMIN_PASSWORD, and is closed when no password is set.
import { createHash, timingSafeEqual } from 'node:crypto';
import { currentLearner } from './learnerSession.js';

export const LEARNER_ROUTES = ['/api/user', '/api/turn', '/api/call', '/api/words'];
const hash = (v) => createHash('sha256').update(String(v)).digest();
const same = (a, b) => timingSafeEqual(hash(a), hash(b));

export function learnerOnly(req, res, next) {
  const learner = currentLearner(req);
  if (!learner) return res.status(401).json({ error: 'sign_in_required' });
  if (req.body && typeof req.body === 'object') req.body = { ...req.body, id: learner.id, userId: learner.id };
  const url = new URL(req.url, 'http://localhost');
  if (url.searchParams.has('userId')) {
    url.searchParams.set('userId', learner.id);
    req.url = url.pathname + url.search;
    if (req.query) req.query.userId = learner.id;
  }
  next();
}

export function workerOnly(req, res, next) {
  const key = process.env.KIKI_WORKER_TOKEN;
  if (!key || !same(req.get('authorization') || '', 'Bearer ' + key)) return res.sendStatus(403);
  next();
}

export function adminOnly(req, res, next) {
  const password = process.env.ADMIN_PASSWORD;
  if (!password) return res.status(401).json({ error: 'admin_password_not_set' });
  if (!same(req.get('x-admin-key') || '', password)) return res.status(401).json({ error: 'admin_auth' });
  next();
}

export function protectPrivateApi(app) {
  app.use(LEARNER_ROUTES, learnerOnly);
  app.use('/api/whatsapp', workerOnly);
  app.use('/api/admin', adminOnly);
}
