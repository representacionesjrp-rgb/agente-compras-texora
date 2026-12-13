// Une el conector (Monday) con el motor de compra.
import { config } from './config.js';
import { purchaseOrder } from './core/purchase.js';
import * as monday from './connectors/monday.js';
import { mailEnabled, waitForOvPdf } from './mail/ovMail.js';

export async function runForMondayItem(itemId, { dryRun = config.dryRun } = {}) {
  const order = await monday.loadOrder(itemId);
  console.log(`[agente] pedido ${order.pedido} (${order.id}): ${order.lines.length} líneas pendientes, modo ${dryRun ? 'PRUEBA' : 'REAL'}`);
  if (!order.lines.length) {
    if (!dryRun) await monday.reportFailure(order.id, 'No hay líneas pendientes por comprar (Compra IA = "Por solicitar a bodega").');
    return { order, result: null };
  }
  try {
    const result = await purchaseOrder({ pedido: order.pedido, lines: order.lines, dryRun });
    if (!dryRun) {
      const applied = await monday.applyResult(order, result);
      // El PDF de la OV llega por correo unos minutos después: se sube en segundo plano.
      if (mailEnabled()) for (const c of applied.comprasItems) if (c.ov) attachOvPdf(c.ov, c.itemId, order.pedido);
    }
    return { order, result };
  } catch (e) {
    console.error('[agente] error', e);
    if (!dryRun) await monday.reportFailure(order.id, e.message);
    throw e;
  }
}

async function attachOvPdf(ov, comprasItemId, pedido) {
  const pdf = await waitForOvPdf(ov);
  if (!pdf) {
    console.log(`[correo] no llegó el PDF de la OV ${ov}`);
    return;
  }
  await monday
    .uploadFileUpdate(comprasItemId, `🤖 Orden de venta Texora ${ov} — pedido ${pedido}`, pdf.filename, pdf.content)
    .then(() => console.log(`[correo] PDF de OV ${ov} subido a Compras 2026 (${comprasItemId})`))
    .catch((e) => console.error('[correo] error subiendo PDF', e.message));
}
