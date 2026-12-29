import { Router } from 'express';
import { CatalogError } from '../product-catalog.js';
import { createOperator, listOperators, requireAdmin, resetOperatorPassword, setOperatorEnabled } from '../operator-access.js';
import { executeOperatorAction, getOperatorBoard, receiveOperatorSupply, saveOperatorCounts } from '../operator-board.js';

const actor = req => String(req.auth?.username || '').slice(0, 100);
const run = action => async (req, res, next) => {
  try { res.json({ ok: true, ...await action(req) }); }
  catch (error) { if (error instanceof CatalogError) res.status(error.status).json({ ok: false, code: error.code, error: error.message }); else next(error); }
};

// O perfil vem sempre da sessão; só o administrador escolhe qual tela ver, e sem registrar por ela.
export const operatorRouter = Router();
operatorRouter.get('/board', run(req => getOperatorBoard(req.auth?.role === 'admin' ? req.query.profile : req.auth?.profile)));
operatorRouter.post('/orders/:id/execution', run(req => {
  if (req.auth?.role !== 'operator') throw new CatalogError('Registre pela tela da OP.', 'OPERATOR_FORBIDDEN', 403);
  return executeOperatorAction(req.auth.profile, req.params.id, req.body, actor(req));
}));

operatorRouter.put('/counts', run(req => {
  if (req.auth?.role !== 'operator') throw new CatalogError('Conte pela tela Materiais de consumo.', 'OPERATOR_FORBIDDEN', 403);
  return saveOperatorCounts(req.auth.profile, req.body, actor(req));
}));

operatorRouter.post('/supplies/:id/receive', run(req => {
  if (req.auth?.role !== 'operator') throw new CatalogError('Dê a entrada pela tela Entradas Previstas.', 'OPERATOR_FORBIDDEN', 403);
  return receiveOperatorSupply(req.auth.profile, req.params.id, req.body, actor(req));
}));

export const usersRouter = Router();
usersRouter.use(requireAdmin);
usersRouter.get('/', run(() => listOperators()));
usersRouter.post('/', run(req => createOperator(req.body, actor(req))));
usersRouter.put('/:username/password', run(req => resetOperatorPassword(req.params.username, req.body, actor(req))));
usersRouter.put('/:username/access', run(req => setOperatorEnabled(req.params.username, req.body, actor(req))));
