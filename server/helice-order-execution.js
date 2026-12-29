import { randomUUID } from 'node:crypto';
import { transaction, withConnection } from './database.js';
import { CatalogError, requireActiveProduct } from './product-catalog.js';
import { HELICE_ORDER_PREFIX } from './helice-order-store.js';
import { consumeLatao } from './latao-stock.js';
import { consumeLiga } from './liga-stock.js';
import { consumeBuchas } from './bucha-stock.js';
import { consumeHeliceMaterials } from './consumo-stock.js';
import { readHeliceCoverage } from './helice-analysis.js';
import { boardStageOf } from './production-board.js';
import { FLOW_GATES, FLOW_RULE, flowPlan, splitsBelowPaintLot } from './stage-flow.js';
import { BUSHING_STAGE, HELICE_FIRST_STAGE, buchaStageOf, currentBuchaOrder, withReceipt, withRework, withWaitingMaterial } from './production-stages.js';

// start: bucha sai de Aguardando matéria-prima para Usinagem; hold: volta (só antes de qualquer apontamento).
const AUDIT_ACTIONS = { report: 'REPORT_OP_STAGE', release: 'RELEASE_OP_LOT', start: 'START_BUCHA_OP', hold: 'HOLD_BUCHA_OP' };

// Hélice no Estoque bruto ou no Estoque usinado: quantas peças do lote podem seguir agora (regra em stage-flow.js).
// Lote em espera está parado: não conta como peça à frente (auditoria de 27/12/2026, A10).
const flowGate = order => order.kind ? null : FLOW_GATES[boardStageOf(order)] ?? null;
async function readFlowPlan(client, order) {
  const item = await readHeliceCoverage(client, order.product_id);
  if (!item || item.stock_one_quantity === null) return null;
  const stage = boardStageOf(order), ahead = item.open_orders.filter(other => other.id !== order.id && other.status === 'open' && boardStageOf(other) > stage).reduce((sum, other) => sum + other.remaining_quantity, 0);
  return { ...flowPlan({ stage, productionMonths: item.parameters.productionMonths, available: item.stock_one_quantity + ahead, monthly: item.monthly_average, pieces: order.remaining_quantity }), stock: item.stock_one_quantity, ahead, monthly: item.monthly_average };
}
export async function getFlowPlan(orderId) {
  if (!/^[0-9a-f-]{36}$/.test(orderId)) throw new CatalogError('Ordem inválida.');
  return withConnection(async client => {
    const row = (await client.query("SELECT value FROM public.app_state WHERE key LIKE 'hrn_helice_order_v1:%' AND value::jsonb->>'id'=$1", [orderId])).rows[0];
    if (!row) throw new CatalogError('OP não encontrada.', 'ORDER_NOT_FOUND', 404);
    const order = JSON.parse(row.value), plan = flowGate(order) ? await readFlowPlan(client, order) : null;
    return plan?.send === undefined ? null : plan;
  });
}

function validateAction(input) {
  const { action, requestId, version } = input ?? {};
  if (!Object.hasOwn(AUDIT_ACTIONS, action) || typeof requestId !== 'string' || !/^[0-9a-f]{32}$/.test(requestId) ||
      !Number.isSafeInteger(version) || version < 1) {
    throw new CatalogError('Ação ou versão da OP inválida.');
  }
  const notes = String(input.notes ?? '').trim();
  if (notes.length > 500) throw new CatalogError('A observação deve ter até 500 caracteres.');
  const command = { action, requestId, version, notes };
  if (action === 'release' || action === 'hold') return command;
  if (action === 'start') {
    if (!Number.isSafeInteger(input.quantity) || input.quantity <= 0 || input.quantity > 1e9) throw new CatalogError('Informe quantas peças vão para a usinagem.');
    return { ...command, quantity: input.quantity };
  }
  const { approved, scrap, waiting, rework = 0, extra = 0, held = 0 } = input;
  if (![approved, scrap, waiting, rework, extra, held].every(value => Number.isSafeInteger(value) && value >= 0 && value <= 1e9)) {
    throw new CatalogError('Informe quantidades inteiras e não negativas.');
  }
  const location = String(input.location ?? '').trim();
  if (location.length > 100 || (waiting > 0 && !location)) {
    throw new CatalogError('Informe o local do estoque temporário com até 100 caracteres.');
  }
  const limitReason = String(input.limitReason ?? '').trim();
  if (limitReason.length > 300) throw new CatalogError('O motivo deve ter até 300 caracteres.');
  return { ...command, approved, scrap, waiting, ...(held ? { held } : {}), ...(limitReason ? { limitReason } : {}), ...(rework ? { rework } : {}), ...(extra ? { extra } : {}), ...(input.inTiny === true ? { inTiny: true } : {}), location: waiting ? location : '' };
}

// receipt: apontamento do fornecedor; a última etapa da bucha passa a aguardar o recebimento da HR em vez de creditar o estoque.
export async function executeHeliceOrder(orderId, input, actor, { receipt = false } = {}) {
  const command = validateAction(input);
  if (!/^[0-9a-f-]{36}$/.test(orderId) || !actor?.trim()) throw new CatalogError('Ordem ou usuário inválido.');
  return transaction(async client => {
    // A abertura também estabiliza o cadastro antes de consultar as OPs.
    await client.query('LOCK TABLE public.master_items IN SHARE ROW EXCLUSIVE MODE');
    const row = (await client.query(`SELECT key,value,version FROM public.app_state
      WHERE key LIKE 'hrn_helice_order_v1:%' AND value::jsonb->>'id'=$1 FOR UPDATE`, [orderId])).rows[0];
    if (!row) throw new CatalogError('OP não encontrada.', 'ORDER_NOT_FOUND', 404);
    const order = currentBuchaOrder(JSON.parse(row.value));
    const history = order.events ?? [];
    const previous = history.find(event => event.request_id === command.requestId);
    if (previous) {
      if (previous.actor !== actor || previous.command !== JSON.stringify(command)) {
        throw new CatalogError('Identificador de ação já utilizado.', 'ORDER_REQUEST_CONFLICT', 409);
      }
      return { order, idempotent: true };
    }
    if (order.version !== command.version) {
      throw new CatalogError('A OP mudou. Reabra os detalhes antes de tentar novamente.', 'ORDER_STALE', 409);
    }
    await requireActiveProduct(client, order.product_id);
    const at = new Date().toISOString();
    const event = { action: command.action, request_id: command.requestId, command: JSON.stringify(command), actor, at, notes: command.notes };
    const children = [];
    const splitLot = fields => {
      const suffix = history.reduce((sum, entry) => sum + (entry.child_id ? 1 : 0) + (entry.rework_id ? 1 : 0) + (entry.held_id ? 1 : 0), 0) + children.length + 1;
      const child = {
        id: randomUUID(), number: `${order.number}.${suffix}`, parent_id: order.id, parent_number: order.number,
        ...(order.kind ? { kind: order.kind } : {}), ...(order.start_stage_count ? { start_stage_count: order.start_stage_count } : {}),
        product_id: order.product_id, sku: order.sku, description: order.description, unit: order.unit,
        completed_stage_count: order.completed_stage_count, current_stage: order.routing[order.completed_stage_count], routing: order.routing, consumption: [],
        created_by: actor, created_at: at, version: 1, events: [], ...fields, remaining_quantity: fields.quantity
      };
      children.push(child);
      return child;
    };
    const buchaStage = order.kind === 'bucha' ? buchaStageOf(order) : null, casting = order.kind === 'bruto' && boardStageOf(order) === 1;
    const bushing = !order.kind && boardStageOf(order) === BUSHING_STAGE, machining = !order.kind && boardStageOf(order) === HELICE_FIRST_STAGE;

    if (command.action === 'release') {
      if (order.status !== 'waiting') throw new CatalogError('Somente lotes em espera podem ser liberados.');
      event.location = order.waiting_location;
      order.status = 'open';
      order.waiting_location = null;
    } else if (command.action === 'start') {
      if (order.status !== 'open' || buchaStage !== 'aguardando') throw new CatalogError('Somente OP de bucha aguardando matéria-prima pode iniciar a usinagem.');
      const held = order.remaining_quantity - command.quantity;
      if (held < 0) throw new CatalogError(`A OP tem ${order.remaining_quantity} peças aguardando.`);
      Object.assign(event, { stage_index: order.completed_stage_count, step: order.routing[order.completed_stage_count], approved: command.quantity, held });
      if (held) {
        const child = splitLot({ quantity: held, status: 'open' });
        Object.assign(event, { child_id: child.id, child_number: child.number });
      }
      order.remaining_quantity = command.quantity;
      order.completed_stage_count++;
      order.current_stage = order.routing[order.completed_stage_count];
    } else if (command.action === 'hold') {
      if (order.status !== 'open' || buchaStage !== 'usinagem' || history.some(entry => entry.action === 'report' && !entry.reverted_at)) {
        throw new CatalogError('Só volta para aguardando matéria-prima a OP em Usinagem que ainda não teve apontamento.');
      }
      event.step = order.current_stage;
      // OPs abertas antes da etapa existir ganham a etapa no roteiro.
      if (order.completed_stage_count > 0) order.completed_stage_count--;
      else order.routing = withWaitingMaterial(order.routing);
      order.current_stage = order.routing[order.completed_stage_count];
    } else {
      const stageIndex = order.completed_stage_count;
      const step = order.routing[stageIndex];
      if (order.status !== 'open' || !step) throw new CatalogError('A OP precisa estar em produção e ter uma etapa pendente.');
      if (buchaStage === 'aguardando') throw new CatalogError('Esta OP aguarda matéria-prima. Use Iniciar usinagem.');
      const { approved, scrap, waiting, rework = 0, extra = 0, held = 0, limitReason, location } = command;
      const gate = flowGate(order);
      const receiving = buchaStage === 'recebimento';
      if (limitReason && !gate) throw new CatalogError('Só o envio da hélice no Estoque bruto ou no Estoque usinado tem limite.');
      if (rework && !['usinagem', 'vulcanizacao', 'recebimento'].includes(buchaStage)) throw new CatalogError('Retrabalho só pode ser separado na Usinagem, na Vulcanização ou no recebimento da bucha.');
      // Peças a mais (decisão do responsável em 22/12/2026): a contagem real pode passar da OP em bruto e bucha. Na hélice usinada
      // não: cada peça a mais usaria um bruto que não foi baixado na abertura.
      if (extra && !['bruto', 'bucha'].includes(order.kind)) throw new CatalogError('Peças a mais só podem ser apontadas em OP de bruto ou de bucha.');
      const counted = order.remaining_quantity + extra;
      // Produção parcial (auditoria de 27/12/2026, A9): em qualquer etapa, `held` são as peças que continuam nela, em um lote aberto.
      if (held && held === counted) throw new CatalogError(receiving ? 'Nenhuma peça chegou: não há o que confirmar.' : `Todas as peças continuam em ${step.name}: não há o que registrar.`);
      if (approved + scrap + waiting + rework + held !== counted) {
        throw new CatalogError(`Distribua as ${counted} peças entre aprovadas, as que continuam na etapa, refugo${order.kind === 'bucha' ? ', retrabalho' : ''} e espera.`);
      }
      Object.assign(event, { stage_index: stageIndex, step, approved, scrap, waiting, ...(rework ? { rework } : {}), ...(extra ? { extra } : {}), location });
      const belowLot = Boolean(gate) && splitsBelowPaintLot(boardStageOf(order), counted - held, held);
      if (belowLot && !limitReason) {
        throw new CatalogError(`Lote mínimo da Pintura: ${FLOW_RULE.paintMinLot} peças para ir e ${FLOW_RULE.paintMinLot} para ficar. Envie o lote inteiro ou informe o motivo.`, 'PAINT_MIN_LOT', 409);
      }
      // Só segue o que a cobertura pede; acima disso, apenas com motivo registrado.
      const plan = gate && approved ? await readFlowPlan(client, order) : null;
      if (plan?.send !== undefined) {
        const above = approved > plan.send;
        if (above && !limitReason) {
          throw new CatalogError(plan.send ? `Só ${plan.send} peças podem ir para a ${gate.next} agora. Deixe as demais no ${gate.here} ou informe o motivo.`
            : `Este item já tem peças suficientes e não deve ir para a ${gate.next} agora. Deixe no ${gate.here} ou informe o motivo.`, 'STAGE_LIMIT', 409);
        }
        event.flow = { limit: plan.send, coverage: plan.coverage, monthly: plan.monthly, ...(above ? { reason: limitReason } : {}) };
      }
      if (belowLot) event.flow = { ...event.flow, reason: limitReason, min_lot: FLOW_RULE.paintMinLot };
      if (held) {
        const child = splitLot({ quantity: held, status: 'open' });
        Object.assign(event, { held, held_id: child.id, held_number: child.number });
      }
      if (waiting) {
        const child = splitLot({ quantity: waiting, status: 'waiting', waiting_location: location });
        Object.assign(event, { child_id: child.id, child_number: child.number });
      }
      if (rework) {
        const routing = withRework(order.routing, stageIndex);
        const child = splitLot({ quantity: rework, status: 'open', routing, completed_stage_count: stageIndex + 1, current_stage: routing[stageIndex + 1] });
        Object.assign(event, { rework_id: child.id, rework_number: child.number });
      }
      // Só este lote ganha a etapa; os separados acima seguem o próprio roteiro.
      if (receipt && buchaStage === 'vulcanizacao' && approved && !order.routing[stageIndex + 1]) order.routing = withReceipt(order.routing);
      order.completed_stage_count++;
      order.current_stage = order.routing[stageIndex + 1] ?? null;
      order.remaining_quantity = order.current_stage ? approved : 0;
      const routingDone = !order.current_stage;
      if (!approved || routingDone) {
        order.status = 'completed';
        order.finished_at = at;
        order.finished_quantity = approved;
        order.remaining_quantity = 0;
        order.current_stage = null;
        // Sem esta marca, a hélice pronta conta no estoque livre até a próxima posição do Tiny (helice-order-store.js).
        if (command.inTiny && routingDone && !order.kind) order.in_tiny = event.in_tiny = true;
      }
      // OP de bruto: concluir o polimento credita o estoque físico do bruto (invariante 6), uma única vez
      // por apontamento, dentro desta transação. Hélice usinada continua sem crédito (invariante 5).
      if (['bruto', 'bucha'].includes(order.kind) && routingDone && approved > 0) {
        // Produto que nunca teve saldo começa vazio (NULL): conta como zero, senão o crédito se perderia.
        const credited = await client.query(`UPDATE public.product_stock_balances SET physical_quantity=COALESCE(physical_quantity,0)+$2::numeric,
          version=version+1,updated_at=clock_timestamp(),source_position_at=clock_timestamp(),updated_by=$3
          WHERE product_id=$1 AND stock_authority='erp' RETURNING physical_quantity,version`, [order.product_id, approved, actor]);
        if (!credited.rowCount) {
          throw new CatalogError(`O estoque deste ${order.kind === 'bucha' ? 'bucha' : 'bruto'} não é controlado pelo ERP. Configure o controle interno antes de concluir.`, 'BRUTO_STOCK_UNAVAILABLE', 409);
        }
        const current = Number(credited.rows[0].physical_quantity);
        event.stock_credit = { product_id: order.product_id, sku: order.sku, quantity: approved, previous: current - approved, current, version: credited.rows[0].version };
      }
    }

    order.version++;
    order.events = [...history, event];
    // Só o apontamento da Usinagem da bucha baixa latão, na mesma transação e uma única vez por apontamento.
    if (command.action === 'report' && buchaStage === 'usinagem') {
      const consumed = await consumeLatao(client, order, command.approved + command.scrap + (command.rework ?? 0), actor);
      if (consumed.length) event.latao = consumed.map(({ diameter, sku, meters, previous, current }) => ({ diameter, sku, meters: -meters, previous, current }));
    }
    // A liga sai do estoque quando o bruto é fundido: mesma transação, uma única vez por apontamento.
    if (command.action === 'report' && casting) {
      const consumed = await consumeLiga(client, order, command.approved, actor);
      if (consumed) event.liga = consumed;
    }
    if (command.action === 'report' && bushing) {
      const consumed = await consumeBuchas(client, order, command.approved + command.scrap, actor);
      if (consumed) event.buchas = consumed;
    }
    // Tubo do anel na CODAN usinagem e caixa na última etapa, só do que já é controlado no sistema (decisão do responsável em 29/12/2026).
    if (command.action === 'report' && !order.kind) {
      const consumed = await consumeHeliceMaterials(client, order, { machining, finished: !order.routing[order.completed_stage_count], approved: command.approved, scrap: command.scrap }, actor);
      if (consumed.length) event.materials = consumed;
    }
    const audit = async (key, action, version, payload) => client.query(
      'INSERT INTO public.audit_log(state_key,action,version,payload,actor,created_at) VALUES($1,$2,$3,$4,$5,clock_timestamp())',
      [key, action, version, JSON.stringify(payload), actor]
    );
    await client.query('UPDATE public.app_state SET value=$2,version=$3,updated_at=clock_timestamp() WHERE key=$1',
      [row.key, JSON.stringify(order), order.version]);
    await audit(row.key, AUDIT_ACTIONS[command.action], order.version, event);
    if (event.stock_credit) await audit(row.key, order.kind === 'bucha' ? 'CREDIT_BUCHA' : 'CREDIT_BRUTO', order.version, event.stock_credit);
    if (event.buchas?.length) await audit(row.key, 'DEBIT_BUCHA', order.version, event.buchas);
    for (const child of children) {
      const childKey = HELICE_ORDER_PREFIX + 'child:' + child.id;
      await client.query('INSERT INTO public.app_state(key,value,version,updated_at) VALUES($1,$2,1,clock_timestamp())',
        [childKey, JSON.stringify(child)]);
      await audit(childKey, 'SPLIT_OP', 1, child);
    }
    return { order, child: children[0], children };
  });
}
