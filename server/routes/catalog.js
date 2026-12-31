import { Router } from "express";
import { executeHeliceOrder, getFlowPlan } from '../helice-order-execution.js';
import { convertBrutoLots, getProductionBoard, getProductionForecast, importProductionLots, listBrutoProducts, openBrutoOrder } from '../production-board.js';
import { getBrutoAnalysis, getBrutoPriorities, importBrutoOps, loadBrutoPlanilha, registerBrutoModels } from '../bruto-analysis.js';
import { saveCapacity } from '../production-forecast.js';
import { saveBrutoSettings } from '../bruto-settings.js';
import { getBuchaAnalysis, importBuchaStart, loadBuchaPlanilha, openBuchaOrder, registerBuchaModels, saveBuchaInventory, saveBuchaSettings } from '../bucha-analysis.js';
import { adjustLataoStock } from '../latao-stock.js';
import { releaseConsumo, saveConsumoCount, zeroConsumo } from '../consumo-stock.js';
import { getConsumo } from '../consumo-view.js';
import { saveLot } from '../purchase-lots.js';
import { getSupplyPurchase, saveSupplyArrival, saveSupplyPurchase, solveSupplyDifference } from '../supply-purchase.js';
import { getSupplyMaterials, saveBomConsumption } from '../supply-materials.js';
import { getSupplyAnalysis, getSupplyOrders, getSupplyReceipts } from '../supply-analysis.js';
import { cancelSupplyLine, importSupplySheet, receiveSupplyItem, saveSupplyDue, saveSupplyMonths, saveSupplySecondary, sendSupplyOrder } from '../supply-program.js';
import { adjustLiga, receiveLiga, saveLigaWeights } from '../liga-stock.js';
import { getBuchaBoard } from '../bucha-board.js';
import { importMonthlySales } from '../sales-history.js';
import { getIdleHelices } from '../idle-helices.js';
import { cancelOrder, previewOrderCancel } from '../order-cancel.js';
import { previewRevert, revertLastReport } from '../order-revert.js';
import { captureSeenAt, requireSeenAt } from '../open-guard.js';
import { createLataoOrder, previewLataoInvoice, receiveLataoOrder } from '../purchase-orders.js';
import { cancelPurchaseOrder, closePurchaseOrder, createPurchaseOrder, exportOpenPurchaseOrders, exportPurchaseOrder, getPurchaseSuggestion, listPurchaseOrders, receivePurchaseOrder } from '../purchase-orders.js';
import { exportStockInventory, importStockInventory } from '../stock-inventory.js';
import { addBomLine, addRoutingStep, CatalogError, createProduct, deactivateProduct, deleteBomLine, deleteRoutingStep, deleteStep, deleteSupplier, getProduct, listProducts, listSteps, listStock, listSuppliers, saveStep, saveSupplier, updateProduct } from "../product-catalog.js";

const router=Router();
import {setProductStatus, setProductVisibility} from '../product-catalog.js';
import { getHeliceAnalysis, getHeliceStructure, saveAverageSource, saveCoverageParameters, previewHeliceOrder, openHeliceOrder, previewHeliceOrders, openHeliceOrders, getHeliceOrderSuggestions, listHeliceOrders } from '../helice-analysis.js';
const actor=req=>String(req.auth?.username||"").slice(0,100);
const admin=(req,res,next)=>req.auth?.role==="admin"?next():res.status(403).json({ok:false,error:"Permissão de administrador obrigatória."});
const reply=(error,res,next)=>error instanceof CatalogError?res.status(error.status).json({ok:false,code:error.code,error:error.message}):next(error);

router.use(admin);
router.get('/board/helices', async (_req, res, next) => {
  try { res.json({ ok: true, ...await getProductionBoard() }); } catch (error) { reply(error, res, next); }
});
router.get('/board/forecast', async (_req, res, next) => {
  try { res.json({ ok: true, ...await getProductionForecast() }); } catch (error) { reply(error, res, next); }
});
router.put('/board/capacity', async (req, res, next) => {
  try { res.json({ ok: true, ...await saveCapacity(req.body, actor(req)) }); } catch (error) { reply(error, res, next); }
});
router.get('/board/brutos/priorities', async (_req, res, next) => {
  try { res.json({ ok: true, ...await getBrutoPriorities() }); } catch (error) { reply(error, res, next); }
});
router.get('/board/buchas', async (_req, res, next) => {
  try { res.json({ ok: true, ...await getBuchaBoard() }); } catch (error) { reply(error, res, next); }
});
router.get('/purchase-orders/suggestion', async (_req, res, next) => {
  try { res.json({ ok: true, seenAt: await captureSeenAt(), ...await getPurchaseSuggestion() }); } catch (error) { reply(error, res, next); }
});
router.get('/purchase-orders', async (_req, res, next) => {
  try { res.json({ ok: true, items: await listPurchaseOrders() }); } catch (error) { reply(error, res, next); }
});
router.post('/purchase-orders', async (req, res, next) => {
  try { res.status(201).json({ ok: true, ...await createPurchaseOrder(requireSeenAt(req.body), actor(req)) }); } catch (error) { reply(error, res, next); }
});
router.post('/purchase-orders/latao', async (req, res, next) => {
  try { res.status(201).json({ ok: true, ...await createLataoOrder(requireSeenAt(req.body), actor(req)) }); } catch (error) { reply(error, res, next); }
});
router.post('/purchase-orders/:id/nfe', async (req, res, next) => {
  try { res.json({ ok: true, ...await previewLataoInvoice(req.params.id, fileBody(req).buffer) }); } catch (error) { reply(error, res, next); }
});
router.post('/purchase-orders/:id/receive-latao', async (req, res, next) => {
  try { res.json({ ok: true, ...await receiveLataoOrder(req.params.id, req.body, actor(req)) }); } catch (error) { reply(error, res, next); }
});
router.put('/analysis/buchas/latao-stock', async (req, res, next) => {
  try { res.json({ ok: true, movements: await adjustLataoStock(req.body, actor(req)) }); } catch (error) { reply(error, res, next); }
});
router.post('/purchase-orders/:id/receive', async (req, res, next) => {
  try { res.json({ ok: true, ...await receivePurchaseOrder(req.params.id, req.body, actor(req)) }); } catch (error) { reply(error, res, next); }
});
router.post('/purchase-orders/:id/cancel', async (req, res, next) => {
  try { res.json({ ok: true, ...await cancelPurchaseOrder(req.params.id, req.body, actor(req)) }); } catch (error) { reply(error, res, next); }
});
router.post('/purchase-orders/:id/close', async (req, res, next) => {
  try { res.json({ ok: true, ...await closePurchaseOrder(req.params.id, req.body, actor(req)) }); } catch (error) { reply(error, res, next); }
});
router.get('/purchase-orders/open/export', async (req, res, next) => {
  try {
    const { fileName, buffer } = await exportOpenPurchaseOrders(String(req.query.supplier ?? '').slice(0, 300));
    res.set('Cache-Control', 'no-store').attachment(fileName).send(buffer);
  } catch (error) { reply(error, res, next); }
});
router.get('/purchase-orders/:id/export', async (req, res, next) => {
  try {
    const { fileName, buffer } = await exportPurchaseOrder(req.params.id);
    res.set('Cache-Control', 'no-store').attachment(fileName).send(buffer);
  } catch (error) { reply(error, res, next); }
});
// Buchas: análise, parâmetros/latão, planilha de referência, cadastro, carga inicial e OP.
export const fileBody = req => {
  const { fileBase64, fileName, expectedPlan } = req.body ?? {};
  if (typeof fileBase64 !== 'string' || !fileBase64 || fileBase64.length > 20000000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(fileBase64)) throw new CatalogError('Arquivo inválido ou maior que 15 MB.');
  return { buffer: Buffer.from(fileBase64, 'base64'), fileName, expectedPlan };
};
router.get('/analysis/buchas', async (_req, res, next) => {
  try { res.json({ ok: true, seenAt: await captureSeenAt(), ...await getBuchaAnalysis() }); } catch (error) { reply(error, res, next); }
});
router.put('/analysis/buchas/parameters', async (req, res, next) => {
  try { res.json({ ok: true, ...await saveBuchaSettings(req.body, actor(req)) }); } catch (error) { reply(error, res, next); }
});
router.post('/analysis/buchas/orders', async (req, res, next) => {
  try { res.status(201).json({ ok: true, ...await openBuchaOrder(req.body?.productId, requireSeenAt(req.body), actor(req)) }); } catch (error) { reply(error, res, next); }
});
for (const preview of [true, false]) {
  router.post(preview ? '/analysis/buchas/planilha/preview' : '/analysis/buchas/planilha', async (req, res, next) => {
    try { const { buffer, fileName } = fileBody(req); res.json({ ok: true, ...await loadBuchaPlanilha(buffer, { actor: actor(req), fileName, preview }) }); } catch (error) { reply(error, res, next); }
  });
  router.post(preview ? '/analysis/buchas/import/preview' : '/analysis/buchas/import', async (req, res, next) => {
    try { const { buffer, fileName, expectedPlan } = fileBody(req); res.json({ ok: true, ...await importBuchaStart(buffer, { actor: actor(req), fileName, preview, expectedPlan }) }); } catch (error) { reply(error, res, next); }
  });
  router.post(preview ? '/analysis/buchas/register/preview' : '/analysis/buchas/register', async (req, res, next) => {
    try { res.json({ ok: true, ...await registerBuchaModels({ preview }, actor(req)) }); } catch (error) { reply(error, res, next); }
  });
}
router.put('/analysis/buchas/inventory', async (req, res, next) => {
  try { res.json({ ok: true, ...await saveBuchaInventory(req.body, actor(req)) }); } catch (error) { reply(error, res, next); }
});
router.get('/analysis/suprimentos', async (_req, res, next) => {
  try { res.json({ ok: true, seenAt: await captureSeenAt(), ...await getSupplyAnalysis() }); } catch (error) { reply(error, res, next); }
});
router.get('/analysis/suprimentos/orders', async (_req, res, next) => {
  try { res.json({ ok: true, ...await getSupplyOrders() }); } catch (error) { reply(error, res, next); }
});
for (const preview of [true, false]) {
  router.post('/analysis/suprimentos/planilha' + (preview ? '/preview' : ''), async (req, res, next) => {
    try { const { buffer, fileName, expectedPlan } = fileBody(req); res.json({ ok: true, ...await importSupplySheet(buffer, { actor: actor(req), fileName, preview, expectedPlan }) }); } catch (error) { reply(error, res, next); }
  });
}
router.get('/analysis/suprimentos/received', async (_req, res, next) => {
  try { res.json({ ok: true, ...await getSupplyReceipts() }); } catch (error) { reply(error, res, next); }
});
router.get('/analysis/suprimentos/consumo', async (_req, res, next) => {
  try { res.json({ ok: true, seenAt: await captureSeenAt(), ...await getConsumo() }); } catch (error) { reply(error, res, next); }
});
router.post('/analysis/suprimentos/materials', async (req, res, next) => {
  try { res.json({ ok: true, seenAt: await captureSeenAt(), ...await getSupplyMaterials(req.body) }); } catch (error) { reply(error, res, next); }
});
for (const [method, path, action] of [['put', 'materials/consumption', saveBomConsumption], ['put', 'consumo/count', saveConsumoCount], ['put', 'consumo/lot', saveLot], ['post', 'consumo/release', releaseConsumo], ['post', 'consumo/zero', zeroConsumo], ['post', 'orders', (input, user) => sendSupplyOrder(requireSeenAt(input), user)], ['post', 'orders/receive', receiveSupplyItem], ['put', 'months', saveSupplyMonths], ['put', 'secondary', saveSupplySecondary]]) {
  router[method]('/analysis/suprimentos/' + path, async (req, res, next) => {
    try { res.json({ ok: true, ...await action(req.body, actor(req)) }); } catch (error) { reply(error, res, next); }
  });
}
for (const [path, action] of [['cancel', cancelSupplyLine], ['due', saveSupplyDue], ['purchase', saveSupplyPurchase], ['arrival', saveSupplyArrival], ['difference', solveSupplyDifference]]) {
  router.post('/analysis/suprimentos/orders/:id/' + path, async (req, res, next) => {
    try { res.json({ ok: true, ...await action(req.params.id, req.body, actor(req)) }); } catch (error) { reply(error, res, next); }
  });
}
router.get('/analysis/suprimentos/orders/:id/purchase', async (req, res, next) => {
  try { res.json({ ok: true, ...await getSupplyPurchase(req.params.id) }); } catch (error) { reply(error, res, next); }
});
router.get('/analysis/brutos', async (_req, res, next) => {
  try { res.json({ ok: true, seenAt: await captureSeenAt(), ...await getBrutoAnalysis() }); } catch (error) { reply(error, res, next); }
});
for (const preview of [true, false]) {
  router.post(preview ? '/analysis/brutos/register/preview' : '/analysis/brutos/register', async (req, res, next) => {
    try { res.json({ ok: true, ...await registerBrutoModels({ preview }, actor(req)) }); } catch (error) { reply(error, res, next); }
  });
}
for (const [method, path, action] of [['post', 'entries', receiveLiga], ['put', 'stock', adjustLiga], ['put', 'weights', saveLigaWeights]]) {
  router[method]('/analysis/brutos/liga/' + path, async (req, res, next) => {
    try { res.json({ ok: true, ...await action(req.body, actor(req)) }); } catch (error) { reply(error, res, next); }
  });
}
router.put('/analysis/brutos/parameters', async (req, res, next) => {
  try { res.json({ ok: true, ...await saveBrutoSettings(req.body, actor(req)) }); } catch (error) { reply(error, res, next); }
});
for (const preview of [true, false]) {
  router.post(preview ? '/analysis/brutos/planilha/preview' : '/analysis/brutos/planilha', async (req, res, next) => {
    try {
      const { fileBase64, fileName } = req.body ?? {};
      if (typeof fileBase64 !== 'string' || !fileBase64 || fileBase64.length > 20000000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(fileBase64)) {
        throw new CatalogError('Arquivo inválido ou maior que 15 MB.');
      }
      res.json({ ok: true, ...await loadBrutoPlanilha(Buffer.from(fileBase64, 'base64'), { actor: actor(req), fileName, preview }) });
    } catch (error) { reply(error, res, next); }
  });
}
for (const preview of [true, false]) {
  router.post(preview ? '/analysis/brutos/import-ops/preview' : '/analysis/brutos/import-ops', async (req, res, next) => {
    try {
      const { fileBase64, fileName, expectedPlan } = req.body ?? {};
      if (typeof fileBase64 !== 'string' || !fileBase64 || fileBase64.length > 20000000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(fileBase64)) {
        throw new CatalogError('Arquivo inválido ou maior que 15 MB.');
      }
      res.json({ ok: true, ...await importBrutoOps(Buffer.from(fileBase64, 'base64'), { actor: actor(req), fileName, preview, expectedPlan }) });
    } catch (error) { reply(error, res, next); }
  });
}
router.get('/board/brutos/products', async (_req, res, next) => {
  try { res.json({ ok: true, seenAt: await captureSeenAt(), items: await listBrutoProducts() }); } catch (error) { reply(error, res, next); }
});
router.post('/board/brutos/orders', async (req, res, next) => {
  try { res.status(201).json({ ok: true, ...await openBrutoOrder(req.body?.productId, requireSeenAt(req.body), actor(req)) }); } catch (error) { reply(error, res, next); }
});
for (const preview of [true, false]) {
  router.post(preview ? '/board/brutos/convert/preview' : '/board/brutos/convert', async (req, res, next) => {
    try { res.json({ ok: true, ...await convertBrutoLots({ preview, expectedPlan: req.body?.expectedPlan }, actor(req)) }); } catch (error) { reply(error, res, next); }
  });
}
for (const preview of [true, false]) {
  router.post(preview ? '/board/helices/import/preview' : '/board/helices/import', async (req, res, next) => {
    try {
      const { fileBase64, fileName, expectedPlan } = req.body ?? {};
      if (typeof fileBase64 !== 'string' || !fileBase64 || fileBase64.length > 20000000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(fileBase64)) {
        throw new CatalogError('Arquivo inválido ou maior que 15 MB.');
      }
      res.json({ ok: true, ...await importProductionLots(Buffer.from(fileBase64, 'base64'), { actor: actor(req), fileName, preview, expectedPlan }) });
    } catch (error) { reply(error, res, next); }
  });
}
router.get('/orders/helices',async(_req,res,next)=>{try{res.json({ok:true,items:await listHeliceOrders()});}catch(error){reply(error,res,next);}});
// Antes das rotas com :id, para "batch" não ser lido como produto.
router.get('/orders/helices/suggestion',async(_req,res,next)=>{try{res.json({ok:true,...await getHeliceOrderSuggestions()});}catch(error){reply(error,res,next);}});
router.get('/orders/helices/:id/flow',async(req,res,next)=>{try{res.json({ok:true,plan:await getFlowPlan(req.params.id)});}catch(error){reply(error,res,next);}});
router.post('/orders/helices/batch/preview',async(req,res,next)=>{try{res.json({ok:true,...await previewHeliceOrders(req.body)});}catch(error){reply(error,res,next);}});
router.post('/orders/helices/batch',async(req,res,next)=>{try{res.status(201).json({ok:true,...await openHeliceOrders(req.body,actor(req))});}catch(error){reply(error,res,next);}});
router.get('/orders/helices/:id/cancel', async (req, res, next) => {
  try { res.json({ ok: true, ...await previewOrderCancel(req.params.id) }); } catch (error) { reply(error, res, next); }
});
router.post('/orders/helices/:id/cancel', async (req, res, next) => {
  try { res.json({ ok: true, ...await cancelOrder(req.params.id, req.body, actor(req)) }); } catch (error) { reply(error, res, next); }
});
router.get('/orders/helices/:id/revert', async (req, res, next) => {
  try { res.json({ ok: true, ...await previewRevert(req.params.id) }); } catch (error) { reply(error, res, next); }
});
router.post('/orders/helices/:id/revert', async (req, res, next) => {
  try { res.json({ ok: true, ...await revertLastReport(req.params.id, req.body, actor(req)) }); } catch (error) { reply(error, res, next); }
});
router.post('/orders/helices/:id/execution', async (req, res, next) => {
  try {
    res.json({ ok: true, ...await executeHeliceOrder(req.params.id, req.body, actor(req)) });
  } catch (error) { reply(error, res, next); }
});
router.post('/orders/helices/:id/preview',async(req,res,next)=>{try{res.json({ok:true,...await previewHeliceOrder(req.params.id,req.body?.quantity)});}catch(error){reply(error,res,next);}});
router.post('/orders/helices/:id',async(req,res,next)=>{try{res.status(201).json({ok:true,...await openHeliceOrder(req.params.id,req.body,actor(req))});}catch(error){reply(error,res,next);}});
router.get('/analysis/helices',async(_req,res,next)=>{try{res.json({ok:true,...await getHeliceAnalysis()});}catch(error){reply(error,res,next);}});
router.get('/analysis/helices/sem-venda',async(_req,res,next)=>{try{res.json({ok:true,...await getIdleHelices()});}catch(error){reply(error,res,next);}});
for(const preview of [true,false])router.post('/analysis/helices/vendas'+(preview?'/preview':''),async(req,res,next)=>{try{const{buffer,fileName,expectedPlan}=fileBody(req);res.json({ok:true,...await importMonthlySales(buffer,{actor:actor(req),fileName,preview,expectedPlan,uses:req.body.uses})});}catch(error){reply(error,res,next);}});
router.get('/analysis/helices/:id/structure',async(req,res,next)=>{try{res.json({ok:true,...await getHeliceStructure(req.params.id)});}catch(error){reply(error,res,next);}});
router.put('/analysis/helices/average-source',async(req,res,next)=>{try{res.json({ok:true,...await saveAverageSource(req.body,actor(req))});}catch(error){reply(error,res,next);}});
router.put('/analysis/helices/parameters',async(req,res,next)=>{try{res.json({ok:true,...await saveCoverageParameters(req.body,actor(req))});}catch(error){reply(error,res,next);}});
router.get("/products",async(req,res,next)=>{try{res.json({ok:true,...await listProducts(req.query)});}catch(e){reply(e,res,next);}});
router.post("/products",async(req,res,next)=>{try{res.status(201).json({ok:true,product:await createProduct(req.body,actor(req))});}catch(e){reply(e,res,next);}});
router.get("/products/:id",async(req,res,next)=>{try{res.json({ok:true,...await getProduct(req.params.id)});}catch(e){reply(e,res,next);}});
router.put("/products/:id",async(req,res,next)=>{try{res.json({ok:true,product:await updateProduct(req.params.id,req.body,actor(req))});}catch(e){reply(e,res,next);}});
router.patch('/products/:id/status',async(req,res,next)=>{try{res.json({ok:true,product:await setProductStatus(req.params.id,req.body?.status,req.body?.version,actor(req),req.body?.hide===true)});}catch(e){reply(e,res,next);}});
router.patch('/products/:id/visibility',async(req,res,next)=>{try{res.json({ok:true,product:await setProductVisibility(req.params.id,req.body?.hidden,req.body?.version,actor(req))});}catch(e){reply(e,res,next);}});
router.delete("/products/:id",async(req,res,next)=>{try{res.json({ok:true,product:await deactivateProduct(req.params.id,req.body?.version,actor(req),req.body?.hide===true)});}catch(e){reply(e,res,next);}});
router.post("/products/:id/bom",async(req,res,next)=>{try{res.status(201).json({ok:true,item:await addBomLine(req.params.id,req.body,actor(req))});}catch(e){reply(e,res,next);}});
router.delete("/products/:id/bom/:lineId",async(req,res,next)=>{try{res.json({ok:true,item:await deleteBomLine(req.params.id,req.params.lineId,actor(req))});}catch(e){reply(e,res,next);}});
router.post("/products/:id/routing",async(req,res,next)=>{try{res.status(201).json({ok:true,item:await addRoutingStep(req.params.id,req.body,actor(req))});}catch(e){reply(e,res,next);}});
router.delete("/products/:id/routing/:routingId",async(req,res,next)=>{try{res.json({ok:true,item:await deleteRoutingStep(req.params.id,req.params.routingId,req.body?.version,actor(req))});}catch(e){reply(e,res,next);}});
router.get("/suppliers",async(_req,res,next)=>{try{res.json({ok:true,items:await listSuppliers()});}catch(e){reply(e,res,next);}});
router.post("/suppliers",async(req,res,next)=>{try{res.status(201).json({ok:true,item:await saveSupplier(req.body,actor(req))});}catch(e){reply(e,res,next);}});
router.put("/suppliers/:id",async(req,res,next)=>{try{res.json({ok:true,item:await saveSupplier(req.body,actor(req),req.params.id)});}catch(e){reply(e,res,next);}});
router.delete("/suppliers/:id",async(req,res,next)=>{try{res.json({ok:true,item:await deleteSupplier(req.params.id,actor(req))});}catch(e){reply(e,res,next);}});
router.get("/steps",async(_req,res,next)=>{try{res.json({ok:true,items:await listSteps()});}catch(e){reply(e,res,next);}});
router.post("/steps",async(req,res,next)=>{try{res.status(201).json({ok:true,item:await saveStep(req.body,actor(req))});}catch(e){reply(e,res,next);}});
router.put("/steps/:id",async(req,res,next)=>{try{res.json({ok:true,item:await saveStep(req.body,actor(req),req.params.id)});}catch(e){reply(e,res,next);}});
router.delete("/steps/:id",async(req,res,next)=>{try{res.json({ok:true,item:await deleteStep(req.params.id,actor(req))});}catch(e){reply(e,res,next);}});
router.get("/stock",async(req,res,next)=>{try{res.json({ok:true,items:await listStock(req.query)});}catch(e){reply(e,res,next);}});
router.get('/stock/inventory/export', async (_req, res, next) => {
  try {
    const workbook = await exportStockInventory();
    res.set('Cache-Control', 'no-store').attachment('inventario-estoque.xlsx').send(workbook);
  } catch (error) { reply(error, res, next); }
});

for (const preview of [true, false]) {
  router.post(preview ? '/stock/inventory/preview' : '/stock/inventory/apply', async (req, res, next) => {
    try {
      const { fileBase64, fileName, expectedPlan } = req.body ?? {};
      if (typeof fileBase64 !== 'string' || fileBase64.length > 20000000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(fileBase64)) {
        throw new CatalogError('Arquivo inválido ou maior que 15 MB.');
      }
      if (!preview && !/^[0-9a-f]{64}$/.test(String(expectedPlan ?? ''))) {
        throw new CatalogError('Analise a planilha antes de confirmar.');
      }
      const result = await importStockInventory(Buffer.from(fileBase64, 'base64'), {
        actor: actor(req), fileName, preview, expectedPlan
      });
      res.json({ ok: true, ...result });
    } catch (error) { reply(error, res, next); }
  });
}

export default router;
import { syncTinyStock, getLastTinyStockUpdate, identifyPcpFiles } from '../tiny-stock-sync.js';
import { startTinyComparison } from '../tiny-auto.js';
router.get('/stock/last-update',async(req,res,next)=>{try{res.json({ok:true,lastUpdate:await getLastTinyStockUpdate(String(req.query.scope??'all'))});}catch(error){reply(error,res,next);}});
// Atualizar PCP: estoque do Tiny e peças vendidas entram sempre juntos, na mesma transação.
for(const preview of [true,false])router.post(preview?'/stock/preview':'/stock/sync',async(req,res,next)=>{try{
 const files=(Array.isArray(req.body?.files)?req.body.files:[]).map(file=>{
  const encoded=String(file?.fileBase64||'');
  if(!encoded||encoded.length>12000000||!/^[A-Za-z0-9+/=]+$/.test(encoded))throw new CatalogError('Arquivo inválido ou maior que o limite permitido.');
  return {name:String(file?.fileName||'planilha').slice(0,300),buffer:Buffer.from(encoded,'base64'),at:file?.exportedAt??null};
 });
 const {stock,sales}=identifyPcpFiles(files);
 if(!preview&&!/^[0-9a-f]{64}$/.test(String(req.body?.expectedPlan||'')))throw new CatalogError('Analise as planilhas antes de confirmar.');
 const result=await syncTinyStock(stock.buffer,{actor:actor(req),fileName:stock.name,sales:sales.buffer,salesFileName:sales.name,requestId:req.body?.requestId,preview,expectedPlan:req.body?.expectedPlan,scope:req.body?.scope??'all',confirmSalesDrop:req.body?.confirmSalesDrop===true,confirmOlder:req.body?.confirmOlder===true,
  stockAt:stock.at,salesAt:sales.at,requireExportTime:true,posted:req.body?.posted&&typeof req.body.posted==='object'?req.body.posted:null});
 res.json({ok:true,...result});
 // Planilha gravada: compara com o Tiny do mesmo momento, em segundo plano. Sem conexão com o Tiny, não faz nada.
 if(!preview&&!result.idempotent)startTinyComparison('planilha',actor(req)).catch(()=>{});
}catch(error){reply(error,res,next);}});
