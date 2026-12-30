import { Router } from 'express';
import { CatalogError } from '../product-catalog.js';
import { requireAdmin } from '../operator-access.js';
import { claimDiretoria, getDiretoria, getDiretoriaAccess, releaseDiretoria } from '../diretoria.js';

// O dono da aba vem sempre da sessão.
const run = action => async (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  try { res.json({ ok: true, ...await action(String(req.auth?.username || '').slice(0, 100)) }); }
  catch (error) { if (error instanceof CatalogError) res.status(error.status).json({ ok: false, code: error.code, error: error.message }); else next(error); }
};
export const diretoriaRouter = Router();
diretoriaRouter.use(requireAdmin);
diretoriaRouter.get('/', run(getDiretoria));
diretoriaRouter.get('/access', run(getDiretoriaAccess));
diretoriaRouter.post('/claim', run(claimDiretoria));
diretoriaRouter.post('/release', run(releaseDiretoria));
