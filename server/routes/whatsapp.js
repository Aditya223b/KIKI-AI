// Private API for the WhatsApp worker: POST /api/whatsapp/message runs the mentor
// journey for one WhatsApp learner. The public learner site does not allow this path.
import { Router } from 'express';
import { whatsappMessage } from '../services/whatsappMentor.js';

const router = Router();
const validId = (id) => typeof id === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(id);

router.post('/message', async (req, res, next) => {
  try {
    const { id, text, typed, code } = req.body || {};
    if (!validId(id)) return res.status(400).json({ error: 'bad_user_id' });
    res.json(await whatsappMessage({ id, text, typed: typed !== false, code: typeof code === 'string' ? code : null }));
  } catch (e) {
    next(e);
  }
});

export default router;
