import { Router } from 'express';
import { CatalogError } from '../product-catalog.js';
import { requireAdmin } from '../operator-access.js';
import { claimDiretoria, getDiretoria, getDiretoriaAccess, releaseDiretoria, requireOwner } from '../diretoria.js';
import { getCostSheets, importCostSheet } from '../cost-sheet.js';
import { exportBalance, getBalance, importStockReport, redoClosing } from '../balance-closing.js';
import { fileBody } from './catalog.js';

// O dono da aba vem sempre da sessão.
const actorOf = req => String(req.auth?.username || '').slice(0, 100);
const run = action => async (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  try { res.json({ ok: true, ...await action(actorOf(req), req) }); }
  catch (error) { if (error instanceof CatalogError) res.status(error.status).json({ ok: false, code: error.code, error: error.message }); else next(error); }
};
export const diretoriaRouter = Router();
diretoriaRouter.use(requireAdmin);
diretoriaRouter.get('/', run(getDiretoria));
diretoriaRouter.get('/access', run(getDiretoriaAccess));
diretoriaRouter.get('/balanco', run(async actor => { await requireOwner(actor); return getBalance(); }));
diretoriaRouter.post('/balanco/refazer', run(async actor => { await requireOwner(actor); return redoClosing(actor); }));
diretoriaRouter.get('/balanco/:month/planilha', async (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  try {
    await requireOwner(actorOf(req));
    const { fileName, buffer } = await exportBalance(req.params.month);
    res.attachment(fileName).type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(buffer);
  } catch (error) { if (error instanceof CatalogError) res.status(error.status).json({ ok: false, code: error.code, error: error.message }); else next(error); }
});
diretoriaRouter.get('/custos', run(async actor => { await requireOwner(actor); return getCostSheets(); }));
for (const preview of [true, false]) {
  diretoriaRouter.post(preview ? '/balanco/visao/preview' : '/balanco/visao', run(async (actor, req) => { await requireOwner(actor); const { buffer, fileName, expectedPlan } = fileBody(req); return importStockReport(buffer, { actor, fileName, preview, month: req.body.month, expectedPlan }); }));
  diretoriaRouter.post(preview ? '/custos/preview' : '/custos', run(async (actor, req) => { await requireOwner(actor); const { buffer, fileName, expectedPlan } = fileBody(req); return importCostSheet(buffer, { actor, fileName, preview, month: req.body.month, aluminum: req.body.aluminum, expectedPlan }); }));
}
diretoriaRouter.post('/claim', run(claimDiretoria));
diretoriaRouter.post('/release', run(releaseDiretoria));
