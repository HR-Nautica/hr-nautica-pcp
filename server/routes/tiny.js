import { Router } from 'express';
import { CatalogError } from '../product-catalog.js';
import { requireAdmin } from '../operator-access.js';
import { beginTinyLogin, disconnectTiny, finishTinyLogin, getTinyStatus, startTinyComparison } from '../tiny-auto.js';

const run = (action, status = 200) => async (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  try { res.status(status).json({ ok: true, ...await action(String(req.auth?.username || '').slice(0, 100), req.body) }); }
  catch (error) { if (error instanceof CatalogError) res.status(error.status).json({ ok: false, code: error.code, error: error.message }); else next(error); }
};
export const tinyRouter = Router();
tinyRouter.use(requireAdmin);
tinyRouter.get('/', run(getTinyStatus));
tinyRouter.post('/connect', run((actor, body) => beginTinyLogin(body, actor)));
tinyRouter.post('/callback', run((actor, body) => finishTinyLogin(body, actor)));
tinyRouter.post('/disconnect', run(disconnectTiny));
tinyRouter.post('/compare', run(async actor => { await startTinyComparison('manual', actor); return { started: true }; }, 202));
