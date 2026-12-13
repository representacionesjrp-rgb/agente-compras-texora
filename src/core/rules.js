// Reglas de negocio puras (sin navegador ni Monday), para poder probarlas y reutilizarlas
// desde cualquier sistema (Monday hoy, "Sistema general" después).

export function normalize(s) {
  return String(s ?? '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toUpperCase().replace(/\s+/g, ' ').trim();
}

/**
 * Extrae el código de producto del nombre de la línea.
 * Ej: "COD: 02306 - POLERA..." -> "02306"; "SKU 07014 MARCA..." -> "07014"; "02136 POLERA" -> "02136".
 * Devuelve null si no encuentra un número de 4 o 5 dígitos.
 */
export function extractCode(name) {
  const m = String(name ?? '').match(/(?:^|[^\d])(\d{4,5})(?!\d)/);
  return m ? m[1] : null;
}

/** Variantes del código a buscar en Texora (los códigos de Texora tienen 5 dígitos). */
export function codeCandidates(code) {
  if (!code) return [];
  return code.length === 4 ? [`0${code}`, code] : [code];
}

/** Detecta el sexo a partir del nombre del producto en Texora. */
export function sexFromTexoraName(name) {
  const n = normalize(name);
  if (/\bUNISEX\b/.test(n)) return 'Unisex';
  if (/\b(MUJER|FEMENINO|DAMA)\b/.test(n)) return 'Mujer';
  if (/\b(HOMBRE|MASCULINO|VARON)\b/.test(n)) return 'Hombre';
  return null; // el nombre no indica sexo
}

/** ¿El sexo del producto en Texora es compatible con el que pide Monday? */
export function sexMatches(mondaySex, texoraName) {
  const want = normalize(mondaySex);
  const got = sexFromTexoraName(texoraName);
  if (!want) return true; // Monday no indica sexo: no se puede contradecir
  if (got === null) return true; // producto sin sexo en el nombre (ej. gorros, chalecos)
  if (want === 'UNISEX') return got === 'Unisex';
  return normalize(got) === want || got === 'Unisex';
}

/** Talla de Monday -> talla como aparece en Texora. */
export function normalizeSize(s) {
  const n = normalize(s).replace(/^T(?=\d)/, '');
  const map = { XXXXL: '4XL', XXXXXL: '5XL' };
  return map[n] || n;
}

export function sizesEqual(a, b) {
  const x = normalizeSize(a);
  const y = normalizeSize(b);
  if (x === y) return true;
  const alias = { '4XL': 'XXXXL', '5XL': 'XXXXXL' };
  return alias[x] === y || alias[y] === x;
}

export function colorsEqual(a, b) {
  return normalize(a) === normalize(b);
}

/**
 * Agrupa las líneas de un pedido por producto (código + sexo + color).
 * La regla "todo o nada" se aplica a cada grupo: si falta stock de una talla, no se compra ninguna.
 * @param {Array<{lineId:string,name:string,code:string|null,sexo:string,color:string,talla:string,qty:number}>} lines
 */
export function groupByProduct(lines) {
  const groups = new Map();
  for (const l of lines) {
    const key = [l.code, normalize(l.sexo), normalize(l.color)].join('|');
    if (!groups.has(key)) groups.set(key, { key, code: l.code, sexo: l.sexo, color: l.color, lines: [] });
    groups.get(key).lines.push(l);
  }
  return [...groups.values()];
}

/**
 * Evalúa un grupo contra la tabla de stock de Texora para un color.
 * @param {{lines:Array}} group
 * @param {Array<{size:string, sku:string, enabled:boolean, stock:number|null, status:string}>} matrix
 * @returns {{ok:boolean, reason?:string, items?:Array<{lineId:string, size:string, sku:string, qty:number}>}}
 */
export function evaluateStock(group, matrix) {
  const items = [];
  // Sumar cantidades por talla (puede haber dos líneas con la misma talla).
  const bySize = new Map();
  for (const l of group.lines) {
    const k = normalizeSize(l.talla);
    if (!bySize.has(k)) bySize.set(k, { qty: 0, lines: [] });
    const e = bySize.get(k);
    e.qty += l.qty;
    e.lines.push(l);
  }
  for (const [size, { qty, lines }] of bySize) {
    const row = matrix.find((r) => sizesEqual(r.size, size));
    if (!row) return { ok: false, reason: `Talla ${size} no existe en Texora` };
    if (!row.enabled) return { ok: false, reason: `Talla ${size} sin stock (${row.status || 'no disponible'})` };
    if (row.stock != null && row.stock < qty) {
      return { ok: false, reason: `Talla ${size}: se piden ${qty} y hay ${row.stock}` };
    }
    items.push({ size: row.size, sku: row.sku, qty, lineIds: lines.map((l) => l.lineId) });
  }
  return { ok: true, items };
}

/** Divide una lista en trozos de tamaño máximo n (n=0 => un solo trozo). */
export function chunk(arr, n) {
  if (!n || n <= 0 || arr.length <= n) return [arr];
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

/** Convierte "$ 1.234.567" a 1234567. */
export function parseCLP(text) {
  const m = String(text ?? '').match(/\$\s*([\d.]+)/);
  return m ? Number(m[1].replace(/\./g, '')) : null;
}

/** Código del pedido a partir del nombre del elemento: "EX 200342 - PRT ARICA AB" -> "EX 200342". */
export function pedidoCode(itemName) {
  return String(itemName ?? '').split(' - ')[0].trim();
}

// ---------- Versión del otro sexo ----------
// Los ejecutivos a veces ingresan el código de hombre para una prenda de mujer (o al revés).
// Para encontrar la versión correcta se compara el nombre del producto sin sexo ni composición.
const GENDER_WORDS = new Set(['HOMBRE', 'MUJER', 'UNISEX', 'MASCULINO', 'FEMENINO', 'DAMA', 'VARON']);
const FABRIC_WORDS = new Set(['ALGODON', 'POLIESTER', 'SPANDEX', 'ELASTANO', 'VISCOSA', 'RAYON', 'LYCRA', 'Y', 'DE', 'CON']);
const SYNONYMS = { BLUSA: 'CAMISA', 'M/L': 'MANGA LARGA', 'M/C': 'MANGA CORTA', ML: 'MANGA LARGA', MC: 'MANGA CORTA' };

export function nameSignature(name) {
  const tokens = normalize(name).replace(/[®™]/g, '').split(/\s+/).filter(Boolean)
    .flatMap((t) => (SYNONYMS[t] || t).split(' '));
  const words = new Set();
  const pct = new Set();
  for (const t of tokens) {
    if (GENDER_WORDS.has(t) || FABRIC_WORDS.has(t)) continue;
    if (/^\d+%$/.test(t)) pct.add(t);
    else words.add(t);
  }
  return { words, pct };
}

/**
 * Elige, entre candidatos de búsqueda, la versión del sexo pedido del mismo producto.
 * Exige: sexo correcto, mismas 2 primeras cifras del código (misma familia), mismas palabras
 * (sin sexo ni tela) y que la composición del original esté contenida. Si no hay exactamente uno, devuelve null.
 * @param {{name:string, ref:string}} original
 * @param {Array<{title:string, sku:string, url:string}>} candidates
 * @param {string} wantSex 'Hombre' | 'Mujer'
 */
export function pickCounterpart(original, candidates, wantSex) {
  const o = nameSignature(original.name);
  const fam = String(original.ref || '').slice(0, 2);
  const eqSet = (a, b) => a.size === b.size && [...a].every((x) => b.has(x));
  const matches = candidates.filter((c) => {
    if (!c.sku || c.sku === original.ref) return false;
    if (fam && !String(c.sku).startsWith(fam)) return false;
    if (normalize(sexFromTexoraName(c.title)) !== normalize(wantSex)) return false;
    const s = nameSignature(c.title);
    return eqSet(o.words, s.words) && [...o.pct].every((p) => s.pct.has(p));
  });
  const unique = [...new Map(matches.map((m) => [m.sku, m])).values()];
  return unique.length === 1 ? unique[0] : null;
}

/** Texto de búsqueda para la versión del otro sexo. */
export function counterpartQuery(name, wantSex) {
  const n = normalize(name).replace(/[®™]/g, '');
  const swapped = n.replace(/\b(HOMBRE|MUJER|MASCULINO|FEMENINO)\b/g, normalize(wantSex));
  return /\b(HOMBRE|MUJER)\b/.test(swapped) ? swapped : `${swapped} ${normalize(wantSex)}`;
}
