// Conector de Monday: lee un pedido de "Pedidos 2026 2.0" y escribe el resultado en ese tablero y en "Compras 2026".
// Para migrar a "Sistema General" basta con escribir otro conector con las mismas dos funciones: loadOrder y applyResult.
import { config } from '../config.js';
import { extractCode, pedidoCode } from '../core/rules.js';

const M = config.monday;
const C = M.cols;
const L = M.labels;

export async function gql(query, variables = {}) {
  const res = await fetch(M.apiUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: M.token(), 'API-Version': M.apiVersion },
    body: JSON.stringify({ query, variables }),
  });
  const json = await res.json();
  if (!res.ok || json.errors) throw new Error(`Monday API: ${JSON.stringify(json.errors || json).slice(0, 500)}`);
  return json.data;
}

const colText = (item, id) => item.column_values.find((c) => c.id === id)?.text?.trim() ?? '';
const colNum = (item, id) => {
  const t = colText(item, id);
  return t === '' ? null : Number(t);
};

/** Lee el pedido y sus subelementos. */
export async function loadOrder(itemId) {
  const ids = [C.sexo, C.color, C.talla, C.unidades, C.tenemos, C.compraIA, C.codigoCaja, C.bodega];
  const data = await gql(
    `query($id:[ID!], $cols:[String!]) { items(ids:$id) { id name board { id } group { id title }
        column_values(ids:["${C.compra}"]) { id text }
        subitems { id name board { id } column_values(ids:$cols) { id text } } } }`,
    { id: [String(itemId)], cols: ids },
  );
  const item = data.items?.[0];
  if (!item) throw new Error(`No existe el elemento ${itemId} en Monday`);
  if (item.group?.id !== M.pedidosGroupEnProduccion) {
    throw new Error(`El pedido ${item.name} está en el grupo "${item.group?.title}"; solo se compran pedidos del grupo "En Producción".`);
  }
  const subitems = item.subitems || [];
  const lines = [];
  for (const s of subitems) {
    const compraIA = colText(s, C.compraIA);
    if (!M.pendingCompraIA.includes(compraIA)) continue; // ya gestionada o no corresponde
    if (colText(s, C.codigoCaja)) continue; // ya tiene código de caja: se compró antes, no repetir
    const unidades = colNum(s, C.unidades) || 0;
    const tenemos = colNum(s, C.tenemos) || 0;
    const qty = unidades - tenemos;
    if (qty <= 0) continue;
    lines.push({
      lineId: s.id,
      name: s.name,
      code: extractCode(s.name),
      sexo: colText(s, C.sexo),
      color: colText(s, C.color),
      talla: colText(s, C.talla),
      qty,
    });
  }
  return {
    id: item.id,
    name: item.name,
    pedido: pedidoCode(item.name),
    compra: colText(item, C.compra),
    subitemsBoardId: subitems[0]?.board?.id,
    lines,
  };
}

async function setColumns(boardId, itemId, values) {
  await gql(
    `mutation($b:ID!, $i:ID!, $v:JSON!) { change_multiple_column_values(board_id:$b, item_id:$i, column_values:$v, create_labels_if_missing:false) { id } }`,
    { b: String(boardId), i: String(itemId), v: JSON.stringify(values) },
  );
}

async function postUpdate(itemId, body) {
  await gql(`mutation($i:ID!, $b:String!) { create_update(item_id:$i, body:$b) { id } }`, { i: String(itemId), b: body });
}

/**
 * Escribe el resultado de la compra en Monday.
 * @param {Awaited<ReturnType<typeof loadOrder>>} order
 * @param {Awaited<ReturnType<import('../core/purchase.js').purchaseOrder>>} result
 */
export async function applyResult(order, result) {
  const byId = Object.fromEntries(order.lines.map((l) => [l.lineId, l]));

  // 1) Subelementos
  for (const [lineId, r] of Object.entries(result.lines)) {
    if (r.status === 'comprado') {
      await setColumns(order.subitemsBoardId, lineId, {
        [C.compraIA]: { label: L.llegaraBodega },
        [C.codigoCaja]: r.ov || 'REVISAR OV',
        [C.bodega]: 'TEXORA',
      });
    } else if (r.status === 'gestionarlo') {
      await setColumns(order.subitemsBoardId, lineId, { [C.compraIA]: { label: L.gestionarlo } });
      // Regla Jonathan: dejar el motivo corto y preciso en cada subelemento.
      if (r.reason) await gql(`mutation($i:ID!, $b:String!) { create_update(item_id:$i, body:$b) { id } }`, { i: String(lineId), b: r.reason });
    }
    // 'no_texora' y 'error' no se tocan: quedan para compra manual.
  }

  // 2) Compras 2026: un elemento TEXORA por cada orden de venta
  const comprasItems = [];
  for (const o of result.orders) {
    const values = {
      [C.cCodigoCaja]: o.ov || 'REVISAR OV',
      [C.cAsociado]: order.pedido,
      [C.cTipoPago]: { label: L.porEntregarCheque },
      [C.cTipoDespacho]: { label: L.proveedorDespacha },
      [C.cLinkPedido]: { item_ids: [Number(order.id)] },
      [C.cUnidades]: o.units,
    };
    if (o.total != null) values[C.cValorPagado] = o.total;
    const created = await gql(
      `mutation($b:ID!, $g:String!, $v:JSON!) { create_item(board_id:$b, group_id:$g, item_name:"TEXORA", column_values:$v) { id } }`,
      { b: String(M.comprasBoard), g: M.comprasGroup, v: JSON.stringify(values) },
    );
    comprasItems.push({ ov: o.ov, itemId: created.create_item.id });
  }

  // 3) Estado del pedido: Finalizada solo si se compró todo lo pendiente.
  const allBought = order.lines.length > 0 && order.lines.every((l) => result.lines[l.lineId]?.status === 'comprado');
  await setColumns(M.pedidosBoard, order.id, { [C.compra]: { label: allBought ? L.compraFinalizada : L.compraFalta } });

  // 4) Resumen como comentario en el pedido, para dejar trazabilidad.
  await postUpdate(order.id, summaryHtml(order, result, byId));
  return { allBought, comprasItems };
}

/** Si el agente falla antes de comprar, deja el pedido en "Falta comprar" con el motivo. */
export async function reportFailure(itemId, message) {
  await setColumns(M.pedidosBoard, itemId, { [C.compra]: { label: L.compraFalta } }).catch(() => {});
  await postUpdate(itemId, `🤖 <b>Agente Texora</b>: no pudo completar la compra.<br>${escapeHtml(message)}`).catch(() => {});
}

export function summaryHtml(order, result, byId) {
  const rows = Object.entries(result.lines).map(([id, r]) => {
    const l = byId[id] || {};
    const label = { comprado: '✅ Comprado', gestionarlo: '⚠️ Gestionarlo', no_texora: '➖ No es de Texora', error: '❌ Error' }[r.status];
    return `${label}: ${escapeHtml(l.code || '')} ${escapeHtml(l.color || '')} ${escapeHtml(l.talla || '')} x${l.qty ?? ''}${r.reason ? ` (${escapeHtml(r.reason)})` : ''}`;
  });
  const ovs = result.orders.map((o) => `OV ${o.ov ?? '¿?'} por $${(o.total ?? 0).toLocaleString('es-CL')}${o.dryRun ? ' (prueba, no confirmada)' : ''}`);
  return `🤖 <b>Agente Texora</b> — pedido ${escapeHtml(order.pedido)}<br>${ovs.join('<br>') || 'No se generó orden.'}<br><br>${rows.join('<br>')}`;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
}

/** IDs de pedidos con Compra = "Cómpralo IA" (para el modo de revisión periódica, sin webhook). */
export async function findTriggeredOrders() {
  const data = await gql(
    `query($b:[ID!], $g:[String], $c:String!, $v:[String]!) { boards(ids:$b) { groups(ids:$g) { items_page(limit:50, query_params:{rules:[{column_id:$c, compare_value:$v, operator:any_of}]}) { items { id name group { id } } } } } }`,
    { b: [String(M.pedidosBoard)], g: [M.pedidosGroupEnProduccion], c: C.compra, v: [L.triggerCompra] },
  );
  // Regla: solo se compran pedidos del grupo "En Producción"; los demás grupos se ignoran.
  return (data.boards?.[0]?.groups?.[0]?.items_page?.items || []).filter((i) => i.group?.id === M.pedidosGroupEnProduccion);
}

/** Sube un archivo como actualización (update) de un elemento. */
export async function uploadFileUpdate(itemId, body, filename, buffer) {
  const upd = await gql(`mutation($i:ID!, $b:String!) { create_update(item_id:$i, body:$b) { id } }`, { i: String(itemId), b: body });
  const form = new FormData();
  form.append('query', 'mutation($file: File!, $u: ID!) { add_file_to_update(update_id: $u, file: $file) { id } }');
  form.append('variables', JSON.stringify({ u: upd.create_update.id }));
  form.append('map', JSON.stringify({ pdf: 'variables.file' }));
  form.append('pdf', new Blob([buffer], { type: 'application/pdf' }), filename);
  const res = await fetch('https://api.monday.com/v2/file', { method: 'POST', headers: { Authorization: M.token(), 'API-Version': M.apiVersion }, body: form });
  const json = await res.json();
  if (!res.ok || json.errors) throw new Error(`Monday file: ${JSON.stringify(json.errors || json).slice(0, 300)}`);
  return json.data;
}
