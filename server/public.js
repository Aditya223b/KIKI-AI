import { paymentEvents } from './routes/checkout.js';
import mentor from './routes/mentor.js';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { enrollment, session } from './routes/enrollment.js';

// Only this listener is for public ingress. The worker and admin share the private API.
export function landingServer(app) {
  const site = express();
  site.disable('x-powered-by');
  if (process.env.KIKI_TRUST_PROXY) site.set('trust proxy',/^\d+$/.test(process.env.KIKI_TRUST_PROXY) ? Number(process.env.KIKI_TRUST_PROXY) : process.env.KIKI_TRUST_PROXY);
  site.use((req,res,next) => {
    res.set('Referrer-Policy','same-origin');
    res.set('Cache-Control','private, no-store');
    const origins = [req.protocol+'://'+req.get('host'), process.env.KIKI_PUBLIC_ORIGIN];
    if (req.method === 'POST' && req.headers.origin && !origins.includes(req.headers.origin)) return res.sendStatus(403);
    next();
  });
  site.post('/mentor-api/payment-events', paymentEvents);
  site.use('/mentor-api',mentor);
  site.use('/signup',express.json({limit:'4kb'}),enrollment);
  site.use('/api',express.json({limit:'64kb'}),(req,res,next) => {
    const learner = session(req);
    if (!learner) return res.sendStatus(401);
    const allowed = req.method === 'GET' ? ['/status','/usage','/words','/map'] :
      req.method === 'POST' ? ['/user','/user/settings','/user/next-day','/turn','/call/start','/call/end','/tts'] : [];
    if (!allowed.includes(req.path)) return res.sendStatus(404);
    req.body = {...req.body,id:learner,userId:learner};
    req.query.userId=learner;
    // Express re-parses the query when entering the private app.
    const url=new URL(req.originalUrl,'http://localhost');
    url.searchParams.set('userId',learner);
    req.url=url.pathname+url.search;
    app.handle(req,res,next);
  });
  site.get('/mentor',(req,res)=>res.redirect(308,'/'+new URL(req.originalUrl,'http://localhost').search));
  site.get('/mentor-qr.png',(_req,res)=>res.sendFile(path.join(config.webDist,'mentor-qr.png')));
  site.use('/assets',express.static(path.join(config.webDist,'assets')));
  site.get('/kiki-intro.mp4',(req,res)=>res.sendFile(path.join(config.webDist,'kiki-intro.mp4'),err=>err && !res.headersSent && res.sendStatus(404)));
  site.get(['/','/practice','/call','/me','/policies','/partner/:code','/u/:token','/u/:token/pay'],(req,res)=>{

    res.set('Cache-Control','no-store').type('html').send(fs.readFileSync(path.join(config.webDist,'index.html'),'utf8')
      .replace('<head>', '<head><meta name="kiki-site" content="learners">'));
  });
  return site;
}
