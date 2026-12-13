// Motor de compra: independiente de Monday. Recibe líneas de un pedido y devuelve qué pasó con cada una.
// Cualquier sistema (Monday hoy, "Sistema General" después) solo tiene que entregar las líneas y aplicar el resultado.
import { config } from '../config.js';
import { TexoraClient } from '../texora/client.js';
import { groupByProduct, evaluateStock, codeCandidates, sexMatches, pickCounterpart, counterpartQuery, normalize } from './rules.js';

const log = (...a) => console.log('[compra]', ...a);

/**
 * @param {object} input
 * @param {string} input.pedido  Código del pedido (ej. "EX 200342"), solo para logs.
 * @param {Array<{lineId:string,name:string,code:string|null,sexo:string,color:string,talla:string,qty:number}>} input.lines
 * @param {boolean} [input.dryRun]
 * @returns {Promise<{
 *   orders: Array<{ov:string|null,total:number|null,neto:number|null,iva:number|null,lineIds:string[],units:number,dryRun:boolean}>,
 *   lines: Record<string,{status:'comprado'|'gestionarlo'|'no_texora'|'error', reason?:string, ov?:string|null}>,
 *   runId:string
 * }>}
 */
export async function purchaseOrder({ pedido, lines, dryRun = config.dryRun }) {
  const runId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${String(pedido).replace(/\W+/g, '_')}`;
  const result = { runId, orders: [], lines: {} };
  const mark = (ids, status, extra = {}) => ids.forEach((id) => (result.lines[id] = { status, ...extra }));

  const client = new TexoraClient({ runId });
  await client.start();
  try {
    await client.login();

    // 1) Revisar cada producto (código + sexo + color) y decidir si se compra completo o no.
    const buyable = []; // { product, items }
    for (const group of groupByProduct(lines)) {
      const ids = group.lines.map((l) => l.lineId);
      if (!group.code) {
        mark(ids, 'no_texora', { reason: 'La línea no tiene código' });
        continue;
      }
      let product = null;
      for (const c of codeCandidates(group.code)) {
        product = await client.findProductByCode(c);
        if (product) break;
      }
      if (!product) {
        mark(ids, 'no_texora', { reason: `Código ${group.code} no está en texora.cl` });
        continue;
      }
      let note = null;
      if (!sexMatches(group.sexo, product.name)) {
        // El ejecutivo ingresó el código del otro sexo: buscar la versión correcta del mismo producto.
        const cards = await client.searchCards(counterpartQuery(product.name, group.sexo));
        const alt = pickCounterpart(product, cards, group.sexo);
        const altProduct = alt ? await client.openProduct(alt.url) : null;
        if (!altProduct || normalize(altProduct.ref) !== normalize(alt.sku)) {
          mark(ids, 'gestionarlo', {
            reason: `El código ${product.ref} es "${product.name}" pero Monday pide ${group.sexo} y no encontré una versión equivalente segura`,
          });
          continue;
        }
        note = `Se compró ${altProduct.ref} (${altProduct.name}) en vez de ${product.ref} porque Monday pide ${group.sexo}`;
        log(note);
        product = altProduct;
      }
      await client.openProduct(product.url);
      if (!(await client.selectColor(group.color))) {
        mark(ids, 'gestionarlo', { reason: `Color "${group.color}" no existe en ${product.ref}` });
        continue;
      }
      const matrix = await client.readMatrix();
      const ev = evaluateStock(group, matrix);
      if (!ev.ok) {
        mark(ids, 'gestionarlo', { reason: `${product.ref} ${group.color}: ${ev.reason}` });
        continue;
      }
      buyable.push({ product, color: group.color, items: ev.items, note });
      log(`OK ${product.ref} ${group.color}`, ev.items.map((i) => `${i.size}x${i.qty}`).join(' '));
    }

    // 2) Armar una o más órdenes con los productos que sí tienen stock completo.
    if (buyable.length) {
      const batches = splitIntoOrders(buyable, config.texora.maxLinesPerOrder);
      for (const batch of batches) {
        const lineIds = batch.flatMap((b) => b.items.flatMap((i) => i.lineIds));
        try {
          await client.clearCart();
          for (const b of batch) {
            await client.openProduct(b.product.url);
            if (!(await client.selectColor(b.color))) throw new Error(`Color ${b.color} desapareció`);
            await client.addCurrentProductToCart(b.items);
          }
          await verifyCart(client, batch);
          const co = await client.checkout({ dryRun });
          const units = batch.reduce((s, b) => s + b.items.reduce((x, i) => x + i.qty, 0), 0);
          result.orders.push({ ov: co.ov, total: co.total, neto: co.neto, iva: co.iva, lineIds, units, dryRun: co.dryRun });
          for (const b of batch) {
            mark(b.items.flatMap((i) => i.lineIds), 'comprado', { ov: co.ov, ref: b.product.ref, ...(b.note ? { reason: b.note } : {}) });
          }
          if (dryRun) await client.clearCart();
        } catch (e) {
          log('error en la orden', e.message);
          await client.snapshot('error-orden');
          mark(lineIds, 'error', { reason: e.message });
          await client.clearCart().catch(() => {});
        }
      }
    }
    return result;
  } finally {
    await client.close();
  }
}

/** Divide los productos en órdenes sin partir un producto entre dos órdenes. */
export function splitIntoOrders(buyable, maxLines) {
  if (!maxLines) return [buyable];
  const out = [];
  let cur = [];
  let n = 0;
  for (const b of buyable) {
    if (cur.length && n + b.items.length > maxLines) {
      out.push(cur);
      cur = [];
      n = 0;
    }
    cur.push(b);
    n += b.items.length;
  }
  if (cur.length) out.push(cur);
  return out;
}

async function verifyCart(client, batch) {
  const cart = await client.readCart();
  const want = new Map();
  for (const b of batch) for (const i of b.items) want.set(i.sku, (want.get(i.sku) || 0) + i.qty);
  const got = new Map(cart.lines.map((l) => [l.sku, l.qty]));
  const problems = [];
  for (const [sku, q] of want) if (got.get(sku) !== q) problems.push(`${sku}: esperado ${q}, carrito ${got.get(sku) ?? 0}`);
  for (const [sku] of got) if (!want.has(sku)) problems.push(`${sku} sobra en el carrito`);
  if (problems.length) throw new Error(`El carrito no coincide: ${problems.join('; ')}`);
}
