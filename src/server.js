import express from 'express';
import { config } from './config.js';
import { runForMondayItem } from './agent.js';

const app = express();
app.use(express.json({ limit: '1mb' }));

// Cola: se procesa un pedido a la vez (una sola sesión en Texora).
const queue = [];
const queued = new Set();
const runs = []; // historial en memoria (últimos 50)
let working = false;

function enqueue(itemId, opts = {}) {
  const key = String(itemId);
  if (queued.has(key)) return false;
  queued.add(key);
  queue.push({ itemId: key, opts, at: new Date().toISOString() });
  setImmediate(drain);
  return true;
}

async function drain() {
  if (working) return;
  working = true;
  while (queue.length) {
    const job = queue.shift();
    const rec = { itemId: job.itemId, dryRun: job.opts.dryRun ?? config.dryRun, startedAt: new Date().toISOString() };
    runs.unshift(rec);
    runs.length = Math.min(runs.length, 50);
    try {
      const { order, result } = await runForMondayItem(job.itemId, job.opts);
      Object.assign(rec, { ok: true, pedido: order.pedido, lines: order.lines, result });
    } catch (e) {
      Object.assign(rec, { ok: false, error: e.message });
    } finally {
      rec.finishedAt = new Date().toISOString();
      queued.delete(job.itemId);
    }
  }
  working = false;
}

const auth = (req, res, next) => (req.params.token === config.webhookToken() ? next() : res.sendStatus(404));

app.get('/health', (_req, res) => res.json({ ok: true, dryRun: config.dryRun, queue: queue.length, working }));

// Webhook de Monday: "cuando Compra cambie a Cómpralo IA".
app.post('/webhook/:token', auth, (req, res) => {
  if (req.body?.challenge) return res.json({ challenge: req.body.challenge });
  const ev = req.body?.event || {};
  const label = ev.value?.label?.text;
  const isTrigger =
    String(ev.boardId) === String(config.monday.pedidosBoard) &&
    ev.columnId === config.monday.cols.compra &&
    label === config.monday.labels.triggerCompra;
  if (isTrigger && ev.pulseId) {
    const added = enqueue(ev.pulseId);
    console.log(`[webhook] pedido ${ev.pulseId} -> ${added ? 'en cola' : 'ya estaba en cola'}`);
  }
  res.json({ ok: true });
});

// Ejecución manual: POST /run/<token>/<itemId>?dry=1  (dry=1 fuerza modo prueba)
app.post('/run/:token/:itemId', auth, (req, res) => {
  const opts = {};
  if (req.query.dry === '1') opts.dryRun = true;
  if (req.query.dry === '0') opts.dryRun = false;
  res.json({ queued: enqueue(req.params.itemId, opts) });
});

// Capturas de pantalla de la última ejecución (para revisar errores): /artifacts/<token>
app.get('/artifacts/:token', auth, async (_req, res) => {
  const fs = await import('node:fs/promises');
  const path = await import('node:path');
  const root = config.texora.artifactsDir;
  const dirs = (await fs.readdir(root).catch(() => [])).sort().reverse().slice(0, 5);
  const out = [];
  for (const d of dirs) for (const f of (await fs.readdir(path.join(root, d))).filter((x) => x.endsWith('.png'))) out.push(`${d}/${f}`);
  res.send(out.map((f) => `<p>${f}<br><img style="max-width:100%" src="/artifact/${_req.params.token}/${encodeURIComponent(f)}"></p>`).join(''));
});
app.get('/artifact/:token/:file', auth, (req, res) => {
  const f = decodeURIComponent(req.params.file);
  if (f.includes('..')) return res.sendStatus(400);
  res.sendFile(f, { root: config.texora.artifactsDir });
});

app.get('/runs/:token', auth, (_req, res) => res.json(runs));

// Modo revisión periódica (sirve cuando el agente corre en un PC sin URL pública).
if (config.pollSeconds > 0) {
  const { findTriggeredOrders } = await import('./connectors/monday.js');
  const pollSeen = new Map();
  const tick = async () => {
    try {
      for (const it of await findTriggeredOrders()) {
        // No repetir un pedido ya procesado en las últimas 6 horas (en modo prueba el estado no cambia).
        const last = pollSeen.get(it.id);
        if (last && Date.now() - last < 6 * 3600e3) continue;
        if (enqueue(it.id)) {
          pollSeen.set(it.id, Date.now());
          console.log(`[revisión] pedido ${it.name} en cola`);
        }
      }
    } catch (e) {
      console.error('[revisión] error', e.message);
    }
  };
  setInterval(tick, config.pollSeconds * 1000);
  tick();
}

app.listen(config.port, () => console.log(`agente-texora escuchando en :${config.port} (modo ${config.dryRun ? 'PRUEBA' : 'REAL'})`));
