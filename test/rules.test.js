import test from 'node:test';
import assert from 'node:assert/strict';
import { extractCode, codeCandidates, sexMatches, evaluateStock, groupByProduct, parseCLP, pedidoCode, sizesEqual } from '../src/core/rules.js';
import { parseOrderNumber } from '../src/texora/client.js';
import { splitIntoOrders } from '../src/core/purchase.js';

test('extractCode', () => {
  assert.equal(extractCode('COD: 02306 - EXCLUSIVO MARCA T-WORLD POLERA'), '02306');
  assert.equal(extractCode('02136 POLERA PIQUE MANGA CORTA - NEGRO XXL'), '02136');
  assert.equal(extractCode('SKU 07014 MARCA T-WORLD CORTAVIENTO'), '07014');
  assert.equal(extractCode('COD.08381 CHAQUETA KNIT FLEECE'), '08381');
  assert.equal(extractCode('COD: 8520 - X'), '8520');
  assert.equal(extractCode('CAMISA OXFORD CLASSIC'), null);
  assert.deepEqual(codeCandidates('8520'), ['08520', '8520']);
});

test('sexMatches', () => {
  assert.ok(sexMatches('Hombre', 'POLERA POLO DRYFRESH SMOOTH MANGA LARGA HOMBRE'));
  assert.ok(!sexMatches('Mujer', 'POLERA POLO DRYFRESH SMOOTH MANGA LARGA HOMBRE'));
  assert.ok(sexMatches('Mujer', 'POLERA POLO DRYFRESH SMOOTH MANGA CORTA MUJER'));
  assert.ok(sexMatches('Hombre', 'POLERON BASIC MANGA LARGA UNISEX'));
  assert.ok(sexMatches('Unisex', 'GORRO DE LANA'));
  assert.ok(!sexMatches('Unisex', 'CHAQUETA HOMBRE'));
});

test('sizes', () => {
  assert.ok(sizesEqual('XXXXL', '4XL'));
  assert.ok(sizesEqual('l', 'L'));
});

const matrix = [
  { size: 'S', sku: '02306045', enabled: true, stock: 809 },
  { size: 'M', sku: '02306046', enabled: true, stock: 1092 },
  { size: 'L', sku: '02306047', enabled: false, stock: null, status: 'Próximamente 21-12-2026' },
  { size: 'XXL', sku: '02306049', enabled: true, stock: 34 },
];
const line = (id, talla, qty) => ({ lineId: id, code: '02306', sexo: 'Hombre', color: 'AZUL MARINO', talla, qty });

test('todo o nada por producto', () => {
  const [g] = groupByProduct([line('1', 'S', 10), line('2', 'M', 10), line('3', 'L', 10)]);
  const ev = evaluateStock(g, matrix);
  assert.equal(ev.ok, false);
  assert.match(ev.reason, /L sin stock/);
});

test('stock suficiente', () => {
  const [g] = groupByProduct([line('1', 'S', 10), line('2', 'M', 5), line('4', 'S', 2)]);
  const ev = evaluateStock(g, matrix);
  assert.equal(ev.ok, true);
  assert.deepEqual(ev.items.map((i) => [i.sku, i.qty]), [['02306045', 12], ['02306046', 5]]);
});

test('stock insuficiente', () => {
  const [g] = groupByProduct([line('1', 'XXL', 40)]);
  assert.equal(evaluateStock(g, matrix).ok, false);
});

test('utilidades', () => {
  assert.equal(parseCLP('$ 5.605'), 5605);
  assert.equal(pedidoCode('EX 200342 - PRT ARICA AB'), 'EX 200342');
  assert.equal(parseOrderNumber('Su orden de venta N° 685229 fue generada'), '685229');
  const b = (n) => ({ items: Array(n).fill({}) });
  assert.equal(splitIntoOrders([b(3), b(3), b(3)], 6).length, 2);
  assert.equal(splitIntoOrders([b(3), b(3)], 0).length, 1);
});
