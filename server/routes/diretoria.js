import { Router } from 'express';
import { CatalogError } from '../product-catalog.js';
import { requireAdmin } from '../operator-access.js';
import { claimDiretoria, getDiretoria, getDiretoriaAccess, releaseDiretoria, requireOwner } from '../diretoria.js';
import { getCostSheets, importCostSheet } from '../cost-sheet.js';
import { fileBody } from './catalog.js';

// O dono da aba vem sempre da sessão.
const run = action => async (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  try { res.json({ ok: true, ...await action(String(req.auth?.username || '').slice(0, 100), req) }); }
  catch (error) { if (error instanceof CatalogError) res.status(error.status).json({ ok: false, code: error.code, error: error.message }); else next(error); }
};
export const diretoriaRouter = Router();
diretoriaRouter.use(requireAdmin);
diretoriaRouter.get('/', run(getDiretoria));
diretoriaRouter.get('/access', run(getDiretoriaAccess));
diretoriaRouter.get('/custos', run(async actor => { await requireOwner(actor); return getCostSheets(); }));
for (const preview of [true, false]) {
  diretoriaRouter.post(preview ? '/custos/preview' : '/custos', run(async (actor, req) => { await requireOwner(actor); const { buffer, fileName, expectedPlan } = fileBody(req); return importCostSheet(buffer, { actor, fileName, preview, month: req.body.month, aluminum: req.body.aluminum, expectedPlan }); }));
}
diretoriaRouter.post('/claim', run(claimDiretoria));
diretoriaRouter.post('/release', run(releaseDiretoria));
