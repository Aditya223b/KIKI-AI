import { Router } from 'express';
import { buildMemoryMap } from '../services/memoryMap.js';
import { currentLearner } from '../services/learnerSession.js';

const router = Router();

// GET /api/map → everything Kiki remembers about the signed-in person, grouped and linked.
// It used to take a bare ?userId=, which let anyone with an id read that person's memory:
// now only a login cookie counts, and any userId in the query is ignored.
router.get('/', async (req, res, next) => {
  try {
    const user = currentLearner(req);
    if (!user) return res.status(401).json({ error: 'sign_in_required' });
    res.set('Cache-Control', 'private, no-store');
    res.json(await buildMemoryMap(user));
  } catch (e) {
    next(e);
  }
});

export default router;
