#!/usr/bin/env node
/* Sistema General (tablero-romans) para el agente comprador. Reemplaza las lecturas y escrituras que se hacían en Monday.
   Solo datos: nunca cambia configuración, columnas ni código del Sistema General.

   Llave: en las sesiones en la nube la pone el entorno (Network secret "Authorization: Bearer ..." para el host del sistema).
   En un PC: variable SG_TOKEN. URL: SG_URL (por defecto la de Railway).

   Uso:
     node sg/sg.cjs pedidos [--estados "Por iniciar,Falta comprar"] [--bodega TEXORA] [--todos]
         Pedidos del grupo En Producción con su Estado de Compra en la lista, y sus subelementos.
         Sin --todos solo trae las líneas pendientes (sin Código de caja). --bodega filtra por la columna Bodega.
     node sg/sg.cjs pedido <n° o id>            Un pedido (busca "7210" en el nombre) con todos sus subelementos.
     node sg/sg.cjs sub <idSub> '<json values>'  Cambia columnas de un subelemento, ej. '{"estado_compra":"LLegará de bodega","codigo_caja":"694199","bodega":"TEXORA"}'
         "costo" (costo unitario NETO de la prenda) va a la columna privada Costo (priv/sub-<id>); Valor costo y Ganancia se calculan solos.
         Requiere que el usuario "Agente comprador" esté en "quién ve" de la columna Costo; si no, el sistema lo ignora y se avisa.
     node sg/sg.cjs item <idPedido> '<json values>'  Cambia columnas de un pedido, ej. '{"estado_pago":"Revisarlo"}'
     node sg/sg.cjs compra '<json>'              Crea elemento en Compras 2026 (grupo Pedidos por recibir).
         {"proveedor":"TEXORA","caja":"694199","asociado":"7210","valor":22467,"unidades":4,"pago":"Por entregar cheque","despacho":"Revisarlo"}
     node sg/sg.cjs compras <texto>              Compras 2026 cuyo "Asociado a" o Código de caja contiene el texto.
     node sg/sg.cjs compra-set <idCompra> '<json values>'  Cambia columnas de una compra (ids de columna de Compras 2026).
     node sg/sg.cjs nota <pedidos|compras> <item|sub>:<id> "texto" [archivo ...]   Actualización (con archivos adjuntos).
     node sg/sg.cjs notas <pedidos|compras> <item|sub>:<id>   Lee las actualizaciones de un elemento o subelemento.
     node sg/sg.cjs get <ruta> | coll <ruta>     Lectura directa (diagnóstico).
*/
const fs = require("fs"), path = require("path");
const URL_ = (process.env.SG_URL || "https://tablero-production-5de165c3.up.railway.app").replace(/\/+$/, "");
const H = process.env.SG_TOKEN ? { Authorization: "Bearer " + process.env.SG_TOKEN.trim() } : {};
const BOARD = { pedidos: "", compras: "b/compras/" };
const EN_PRODUCCION = "en_produccion", GRUPO_COMPRAS = "topics";

async function call(p, opt = {}) {
  const r = await fetch(URL_ + p, { ...opt, headers: { ...H, ...(opt.headers || {}) }, signal: AbortSignal.timeout(60000) });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch (e) { j = { raw: t.slice(0, 300) }; }
  if (r.status === 401) throw new Error("Sin acceso al Sistema General (401): falta la llave del agente en este entorno.");
  if (!r.ok || j.ok === false) throw new Error(`Sistema General ${r.status}: ${j.message || j.error || j.code || j.raw || ""}`);
  return j;
}
const db = b => call("/api/db", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) });
const getDoc = async p => { const d = (await db({ op: "get", k: "doc", p })).d; return d.exists ? d.data : null; };
const coll = async p => (await db({ op: "get", k: "coll", p })).docs.map(x => ({ id: x.id, ...x.data }));
const update = (p, data) => db({ op: "update", p, data });
const set = (p, data) => db({ op: "set", p, data });
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const out = x => console.log(JSON.stringify(x, null, 2));
const flags = a => { const o = { _: [] }; for (let i = 0; i < a.length; i++) { if (a[i].startsWith("--")) { const k = a[i].slice(2); o[k] = a[i + 1] && !a[i + 1].startsWith("--") ? a[++i] : true; } else o._.push(a[i]); } return o; };
const json = s => { try { return JSON.parse(s); } catch (e) { throw new Error("JSON no válido: " + s); } };

function subView(s) {
  const v = s.values || {};
  return { id: s.id, nombre: s.name, sexo: v.sexo, color: v.color, talla: v.talla, unidades: v.unidades ?? 0, tenemos: v.tenemos ?? 0,
    comprar: Math.max(0, (+v.unidades || 0) - (+v.tenemos || 0)), estado_compra: v.estado_compra || "", codigo_caja: v.codigo_caja || "", bodega: v.bodega || "" };
}
function itemView(i) {
  const v = i.values || {};
  return { id: i.id, nombre: i.name, grupo: i.group, estado_compra: v.estado_pago || "", estado_general: v.estado_general || "",
    cronograma: v.cronograma || null, valor_total: v.valor_total ?? null };
}
async function pedidos(f) {
  const est = String(f.estados || "Por iniciar,Falta comprar").split(",").map(s => s.trim()).filter(Boolean);
  const [items, subs] = await Promise.all([coll("items"), coll("subitems")]);
  const sel = items.filter(i => i.group === EN_PRODUCCION && est.includes(i.values?.estado_pago || ""));
  const bod = f.bodega ? String(f.bodega).toLowerCase() : null;
  return sel.map(i => {
    let ss = subs.filter(s => s.parent === i.id).sort((a, b) => (a.order || 0) - (b.order || 0)).map(subView);
    if (!f.todos) ss = ss.filter(s => !s.codigo_caja);
    if (bod) ss = ss.filter(s => s.bodega.toLowerCase().includes(bod));
    return { ...itemView(i), subelementos: ss };
  }).filter(p => f.todos || p.subelementos.length);
}
async function pedido(q) {
  const items = await coll("items");
  const i = items.find(x => x.id === q) || items.filter(x => new RegExp("(^|\\D)" + q.replace(/\W/g, "") + "(\\D|$)").test(x.name || ""))
    .sort((a, b) => (a.group === EN_PRODUCCION ? -1 : 0) - (b.group === EN_PRODUCCION ? -1 : 0))[0];
  if (!i) throw new Error("No encontré el pedido " + q);
  const subs = (await coll("subitems")).filter(s => s.parent === i.id).sort((a, b) => (a.order || 0) - (b.order || 0));
  return { ...itemView(i), subelementos: subs.map(subView) };
}
const PRIV_SUB = ["costo"];
async function setSub(id, vals) {
  const pub = { ...vals }, pv = {};
  for (const k of PRIV_SUB) if (k in pub) { pv[k] = pub[k] === "" || pub[k] == null ? null : +pub[k]; delete pub[k]; }
  const r = Object.keys(pub).length ? await setValues("subitems/" + id, pub) : { ok: true, ruta: "subitems/" + id, valores: {} };
  if (Object.keys(pv).length) {
    if (!(await getDoc("subitems/" + id))) throw new Error("No existe subitems/" + id);
    await update("priv/sub-" + id, { values: pv });
    const after = (await getDoc("priv/sub-" + id))?.values || {};
    for (const k of Object.keys(pv)) {
      if (after[k] !== pv[k]) throw new Error(`El Sistema General no guardó "${k}": el usuario Agente comprador no está en "quién ve" de esa columna.`);
      r.valores[k] = after[k];
    }
  }
  return r;
}
async function setValues(p, vals) {
  const cur = await getDoc(p); if (!cur) throw new Error("No existe " + p);
  await update(p, { values: vals, updatedAt: Date.now() });
  const after = await getDoc(p); const v = {}; for (const k of Object.keys(vals)) v[k] = after.values?.[k];
  return { ok: true, ruta: p, nombre: after.name, valores: v };
}
async function upload(file) {
  const ext = path.extname(file).toLowerCase(), buf = fs.readFileSync(file);
  const type = { ".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".txt": "text/plain" }[ext] || "application/pdf";
  const r = await call("/api/assets", { method: "POST", headers: { "Content-Type": type, "X-Filename": encodeURIComponent(path.basename(file)) }, body: buf });
  return { id: r.id, name: path.basename(file), type, size: buf.length };
}
async function main() {
  const [cmd, ...rest] = process.argv.slice(2), f = flags(rest);
  switch (cmd) {
    case "pedidos": return out(await pedidos(f));
    case "pedido": return out(await pedido(f._[0]));
    case "sub": return out(await setSub(f._[0], json(f._[1])));
    case "item": return out(await setValues("items/" + f._[0], json(f._[1])));
    case "compra-set": return out(await setValues("b/compras/items/" + f._[0], json(f._[1])));
    case "compra": {
      const c = json(f._[0]); if (!c.proveedor || !c.asociado) throw new Error("Faltan proveedor y asociado");
      const values = { n_meros73: String(c.caja ?? ""), text: String(c.asociado), dup__of_estado: c.pago || "Por entregar cheque", estado: c.despacho || "Revisarlo", color_mm5x37gv: "Pendiente" };
      if (c.valor != null) values.dup__of_pago = +c.valor; if (c.unidades != null) values.numeric_mm5b8s3h = +c.unidades;
      const id = uid(), t = Date.now();
      await set("b/compras/items/" + id, { name: String(c.proveedor).toUpperCase(), group: GRUPO_COMPRAS, values, order: t, createdAt: t, updatedAt: t });
      return out({ ok: true, id, ruta: "b/compras/items/" + id, values });
    }
    case "compras": {
      const q = String(f._[0] || "").toLowerCase();
      const L = (await coll("b/compras/items")).filter(c => [c.values?.text, c.values?.n_meros73].some(x => String(x ?? "").toLowerCase().includes(q)));
      return out(L.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).map(c => ({ id: c.id, proveedor: c.name, grupo: c.group, caja: c.values?.n_meros73, asociado: c.values?.text,
        pago: c.values?.dup__of_estado, despacho: c.values?.estado, valor: c.values?.dup__of_pago, creado: c.createdAt ? new Date(c.createdAt).toISOString() : null })));
    }
    case "nota": {
      const [b, target, text, ...files] = f._; if (!(b in BOARD) || !/^(item|sub):./.test(target || "")) throw new Error("Uso: nota <pedidos|compras> <item|sub>:<id> \"texto\" [archivo ...]");
      const me = await call("/api/me"), att = []; for (const x of files) att.push(await upload(x));
      const id = uid();
      await set(BOARD[b] + "updates/" + id, { target, author: me.id, authorName: me.name, text: text || "", mentions: [], files: att, parent: null, createdAt: Date.now() });
      return out({ ok: true, id, target, archivos: att.map(a => a.name) });
    }
    case "notas": {
      const [b, target] = f._; const L = (await coll(BOARD[b] + "updates")).filter(u => u.target === target).sort((a, c) => (a.createdAt || 0) - (c.createdAt || 0));
      return out(L.map(u => ({ id: u.id, autor: u.authorName || u.author, fecha: u.createdAt ? new Date(u.createdAt).toISOString() : null, respuesta_a: u.parent || null, texto: u.text, archivos: (u.files || []).map(x => x.name) })));
    }
    case "get": return out(await getDoc(f._[0]));
    case "coll": return out(await coll(f._[0]));
    default: console.log(fs.readFileSync(__filename, "utf8").split("*/")[0]); process.exit(cmd ? 1 : 0);
  }
}
main().catch(e => { console.error("ERROR:", e.message); process.exit(1); });
