// Une el conector (Monday) con el motor de compra.
import { config } from './config.js';
import { purchaseOrder } from './core/purchase.js';
import * as monday from './connectors/monday.js';

export async function runForMondayItem(itemId, { dryRun = config.dryRun } = {}) {
  const order = await monday.loadOrder(itemId);
  console.log(`[agente] pedido ${order.pedido} (${order.id}): ${order.lines.length} líneas pendientes, modo ${dryRun ? 'PRUEBA' : 'REAL'}`);
  if (!order.lines.length) {
    if (!dryRun) await monday.reportFailure(order.id, 'No hay líneas pendientes por comprar (Compra IA = "Por solicitar a bodega").');
    return { order, result: null };
  }
  try {
    const result = await purchaseOrder({ pedido: order.pedido, lines: order.lines, dryRun });
    if (!dryRun) await monday.applyResult(order, result);
    return { order, result };
  } catch (e) {
    console.error('[agente] error', e);
    if (!dryRun) await monday.reportFailure(order.id, e.message);
    throw e;
  }
}
