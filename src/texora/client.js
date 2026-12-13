// Cliente de texora.cl (PrestaShop) manejado con un navegador sin pantalla (Playwright).
// Los selectores se basan en el sitio tal como estaba el 13-12-2026.
import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { normalize, colorsEqual, parseCLP } from '../core/rules.js';

const T = config.texora;
const log = (...a) => console.log('[texora]', ...a);

export class TexoraClient {
  constructor({ runId = Date.now().toString() } = {}) {
    this.runId = runId;
    this.artifacts = path.join(T.artifactsDir, runId);
  }

  async start() {
    await fs.mkdir(this.artifacts, { recursive: true });
    this.browser = await chromium.launch({ headless: T.headless });
    this.context = await this.browser.newContext({
      locale: 'es-CL',
      timezoneId: 'America/Santiago',
      viewport: { width: 1366, height: 900 },
      // El Chrome sin pantalla se anuncia como "HeadlessChrome"; usamos el agente de un Chrome normal.
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    });
    this.page = await this.context.newPage();
    this.page.setDefaultTimeout(30_000);
  }

  async close() {
    await this.browser?.close().catch(() => {});
  }

  url(p) {
    return new URL(p, T.baseUrl).toString();
  }

  async snapshot(name) {
    const base = path.join(this.artifacts, `${Date.now()}-${name}`);
    try {
      await this.page.screenshot({ path: `${base}.png`, fullPage: true });
      await fs.writeFile(`${base}.html`, await this.page.content());
    } catch (e) {
      log('no se pudo guardar captura', e.message);
    }
    return base;
  }

  async isLogged() {
    return this.page.evaluate(() => Boolean(window.prestashop?.customer?.is_logged)).catch(() => false);
  }

  async login() {
    await this.page.goto(this.url('/iniciar-sesion?back=my-account'), { waitUntil: 'domcontentloaded' });
    if (await this.isLogged()) return;
    const hasForm = await this.page.locator('#login-form input[name="email"]').first().isVisible({ timeout: 15_000 }).catch(() => false);
    if (!hasForm) {
      await this.snapshot('login-sin-formulario');
      const info = await this.page.evaluate(() => `${document.title} | ${location.href} | ${document.body?.innerText.slice(0, 300).replace(/\s+/g, ' ')}`);
      throw new Error(`No apareció el formulario de inicio de sesión de Texora: ${info}`);
    }
    const form = this.page.locator('form#login-form, form:has(input[name="password"])').first();
    await form.locator('input[name="email"]').fill(T.email());
    await form.locator('input[name="password"]').fill(T.password());
    await Promise.all([
      this.page.waitForLoadState('domcontentloaded'),
      form.locator('button[type="submit"], #submit-login').first().click(),
    ]);
    await this.page.waitForLoadState('networkidle').catch(() => {});
    if (!(await this.isLogged())) {
      await this.snapshot('login-fallido');
      throw new Error('No se pudo iniciar sesión en Texora (revisa TEXORA_EMAIL / TEXORA_PASSWORD)');
    }
    log('sesión iniciada');
  }

  /** Busca un código y devuelve las URLs de los productos encontrados. */
  async search(code) {
    await this.page.goto(this.url(`/busqueda?controller=search&s=${encodeURIComponent(code)}`), {
      waitUntil: 'domcontentloaded',
    });
    return this.page.evaluate(() => {
      const links = [...document.querySelectorAll('.js-product-miniature a, article.product-miniature a, .product-miniature a')]
        .map((a) => a.href)
        .filter((h) => /\.html/.test(h))
        .map((h) => h.split('#')[0]);
      return [...new Set(links)];
    });
  }

  /** Busca un texto y devuelve las tarjetas de resultado: [{title, sku, url}]. */
  async searchCards(query) {
    await this.page.goto(this.url(`/busqueda?controller=search&s=${encodeURIComponent(query)}`), {
      waitUntil: 'domcontentloaded',
    });
    return this.page.evaluate(() =>
      [...document.querySelectorAll('.js-product-miniature, .product-miniature')].map((a) => ({
        title: (a.querySelector('.product-title, h3, h2')?.textContent || '').trim(),
        sku: (a.textContent.match(/SKU\s*([0-9A-Z]+)/) || [])[1] || null,
        url: (a.querySelector('a[href*=".html"]')?.href || '').split('#')[0],
      })).filter((c) => c.url),
    );
  }

  /** Abre una ficha y devuelve nombre, referencia y colores disponibles. */
  async openProduct(url) {
    await this.page.goto(url, { waitUntil: 'domcontentloaded' });
    await this.page.waitForLoadState('networkidle').catch(() => {});
    return this.readProduct();
  }

  async readProduct() {
    return this.page.evaluate(() => {
      const main = document.querySelector('#main') || document.body;
      const text = main.innerText;
      const ref = (text.match(/Referencia:\s*([0-9A-Z-]+)/i) || [])[1] || null;
      const name = document.querySelector('h1')?.innerText.trim() || '';
      const colors = [...document.querySelectorAll('form#add-to-cart-or-refresh input.input-color, #add-to-cart-or-refresh input[type=radio][name^="group"]')]
        .map((i) => ({
          value: i.value,
          name: (i.title || i.closest('label')?.innerText || i.closest('li')?.innerText || '').trim(),
          checked: i.checked,
        }));
      const selected = (text.match(/Seleccione Color:\s*([^\n]+)/i) || [])[1]?.trim() || null;
      return { url: location.href, ref, name, colors, selectedColor: selected };
    });
  }

  /** Selecciona un color en la ficha actual. Devuelve false si el color no existe. */
  async selectColor(color) {
    const info = await this.readProduct();
    const opt = info.colors.find((c) => colorsEqual(c.name, color));
    if (!opt) return false;
    if (!(info.selectedColor && colorsEqual(info.selectedColor, color))) {
      const input = this.page.locator(`#add-to-cart-or-refresh input[type=radio][value="${opt.value}"]`).first();
      await input.check({ force: true });
      await this.page.waitForFunction(
        (want) => {
          const t = (document.querySelector('#main') || document.body).innerText;
          const m = t.match(/Seleccione Color:\s*([^\n]+)/i);
          const norm = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().trim();
          return m && norm(m[1]) === norm(want);
        },
        opt.name,
        { timeout: 20_000 },
      );
      await this.page.waitForLoadState('networkidle').catch(() => {});
    }
    return true;
  }

  /** Lee la tabla TALLA / CÓDIGO / CANTIDAD / STOCK del color seleccionado. */
  async readMatrix() {
    return this.page.evaluate(() =>
      [...document.querySelectorAll('input.cantidad')].map((input) => {
        const tr = input.closest('tr');
        const cells = tr ? [...tr.querySelectorAll('td,th')].map((c) => c.innerText.replace(/\s+/g, ' ').trim()) : [];
        const status = cells[cells.length - 1] || '';
        const stockNum = /^\d+$/.test(status.replace(/\./g, '')) ? Number(status.replace(/\./g, '')) : null;
        return {
          size: cells[0] || '',
          sku: input.dataset.reference || cells[1] || '',
          enabled: !input.disabled,
          stock: stockNum,
          status,
        };
      }),
    );
  }

  /**
   * Busca el producto que corresponde a un código (coincidencia exacta de "Referencia").
   * Devuelve { url, ref, name, colors } o null.
   */
  async findProductByCode(code) {
    const urls = await this.search(code);
    for (const u of urls.slice(0, 8)) {
      const p = await this.openProduct(u);
      if (p.ref && normalize(p.ref) === normalize(code)) return p;
    }
    return null;
  }

  /** Agrega al carrito las cantidades por SKU del producto/color abiertos en la página actual. */
  async addCurrentProductToCart(items) {
    for (const it of items) {
      const input = this.page.locator(`input.cantidad[data-reference="${it.sku}"]`).first();
      await input.fill(String(it.qty));
      await input.dispatchEvent('change');
    }
    const btn = this.page.locator('text=/AÑADIR AL CARRITO/i').first();
    await btn.click();
    await this.page.waitForLoadState('networkidle').catch(() => {});
    await this.page.waitForTimeout(1500);
  }

  /** Lee el carrito: [{sku, qty}] y totales. */
  async readCart() {
    return this.page.evaluate(async () => {
      const html = await fetch('/carrito?action=show', { credentials: 'include' }).then((r) => r.text());
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const lines = [...doc.querySelectorAll('.cart-item, li.cart-item, .product-line-grid')]
        .map((el) => {
          const t = el.innerText || el.textContent || '';
          const sku = (t.match(/SKU:\s*([0-9A-Z]+)/i) || [])[1];
          const q = el.querySelector('input.js-cart-line-product-quantity, input[name="product-quantity-spin"], input[type=number]');
          return sku ? { sku, qty: Number(q?.value || q?.getAttribute('value') || 0) } : null;
        })
        .filter(Boolean);
      const removeLinks = [...doc.querySelectorAll('a.remove-from-cart, a[data-link-action="delete-from-cart"]')].map((a) => a.href);
      const text = (doc.querySelector('#main') || doc.body).textContent;
      return { lines, removeLinks, text };
    });
  }

  async clearCart() {
    for (let i = 0; i < 5; i++) {
      const cart = await this.readCart();
      if (!cart.removeLinks.length) return;
      await this.page.evaluate(async (links) => {
        for (const l of links) {
          const sep = l.includes('?') ? '&' : '?';
          await fetch(`${l}${sep}ajax=1&action=update`, { method: 'POST', credentials: 'include' });
        }
      }, cart.removeLinks);
    }
    const cart = await this.readCart();
    if (cart.removeLinks.length) throw new Error('No se pudo vaciar el carrito de Texora');
  }

  /**
   * Checkout completo. Si dryRun=true se detiene antes de "PEDIDO CON OBLIGACIÓN DE PAGO".
   * Devuelve { total, neto, iva, ov, confirmationText }.
   */
  async checkout({ dryRun }) {
    const page = this.page;
    await page.goto(this.url('/pedido'), { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle').catch(() => {});

    // Paso 2: dirección
    if (await page.locator('button[name="confirm-addresses"]').isVisible().catch(() => false)) {
      const radioValue = await page.evaluate((match) => {
        const norm = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
        const radios = [...document.querySelectorAll('input[name="id_address_delivery"]')];
        const r = radios.find((x) => norm((x.closest('article, .address-item, label, .js-address-item') || x.parentElement).innerText).includes(norm(match)));
        return r ? r.value : null;
      }, T.addressMatch);
      if (!radioValue) throw new Error(`No se encontró la dirección "${T.addressMatch}" en Texora`);
      await page.locator(`input[name="id_address_delivery"][value="${radioValue}"]`).check({ force: true });
      await Promise.all([
        page.waitForLoadState('domcontentloaded'),
        page.locator('button[name="confirm-addresses"]').click(),
      ]);
      await page.waitForLoadState('networkidle').catch(() => {});
    }

    // Paso 3: método de envío
    const deliveryVisible = await page.locator('button[name="confirmDeliveryOption"]').isVisible().catch(() => false);
    if (deliveryVisible) {
      const ok = await page.evaluate(({ method, comuna }) => {
        const norm = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().trim();
        const radios = [...document.querySelectorAll('input[name^="delivery_option"]')];
        const r = radios.find((x) => {
          const lab = document.querySelector(`label[for="${x.id}"]`) || x.closest('.delivery-option, .row');
          return lab && norm(lab.innerText).includes(norm(method));
        });
        if (!r) return 'sin-metodo';
        r.checked = true;
        window.jQuery ? window.jQuery(r).trigger('change') : r.dispatchEvent(new Event('change', { bubbles: true }));
        const selects = [...document.querySelectorAll('select[id^="inputGroupSelect"]')];
        const sel = selects.find((s) => s.offsetParent !== null && [...s.options].some((o) => norm(o.text) === norm(comuna)))
          || selects.find((s) => [...s.options].some((o) => norm(o.text) === norm(comuna)));
        if (!sel) return 'sin-comuna';
        const opt = [...sel.options].find((o) => norm(o.text) === norm(comuna));
        sel.value = opt.value;
        // El sitio habilita "Continuar" escuchando el evento 'click' del select.
        if (window.jQuery) window.jQuery(sel).trigger('click');
        else sel.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        return 'ok';
      }, { method: T.deliveryMethod, comuna: T.deliveryComuna });
      if (ok !== 'ok') throw new Error(`No se pudo elegir el despacho (${ok})`);
      await page.waitForFunction(() => !document.querySelector('button[name="confirmDeliveryOption"]')?.disabled, null, { timeout: 15_000 });
      await Promise.all([
        page.waitForLoadState('domcontentloaded'),
        page.locator('button[name="confirmDeliveryOption"]').click(),
      ]);
      await page.waitForLoadState('networkidle').catch(() => {});
    }

    // Paso 4: pago
    const payId = await page.evaluate((match) => {
      const norm = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
      const radios = [...document.querySelectorAll('input[name="payment-option"]')];
      const r = radios.find((x) => {
        const lab = document.querySelector(`label[for="${x.id}"]`) || x.closest('.payment-option');
        return lab && norm(lab.innerText).includes(norm(match));
      });
      return r ? r.id : null;
    }, T.paymentMatch);
    if (!payId) {
      await this.snapshot('sin-medio-pago');
      throw new Error(`No se encontró el medio de pago "${T.paymentMatch}"`);
    }
    await page.locator(`#${payId}`).check({ force: true });
    const terms = page.locator('input[name="conditions_to_approve[terms-and-conditions]"]');
    if (await terms.count()) await terms.check({ force: true });

    const totals = await page.evaluate(() => {
      const t = (document.querySelector('#js-checkout-summary, .cart-summary, #main') || document.body).innerText;
      const grab = (label) => {
        const m = t.match(new RegExp(`(?:^|\\n)\\s*${label}\\s*\\n?\\s*(\\$\\s*[\\d.]+)`, 'i'));
        return m ? m[1] : null;
      };
      return { neto: grab('Neto'), iva: grab('IVA'), total: grab('Total') };
    });
    const result = {
      neto: parseCLP(totals.neto),
      iva: parseCLP(totals.iva),
      total: parseCLP(totals.total),
    };
    await this.snapshot(dryRun ? 'listo-para-confirmar' : 'antes-de-confirmar');
    if (dryRun) {
      log('MODO PRUEBA: no se confirma la orden', result);
      return { ...result, dryRun: true, ov: null };
    }

    const confirmBtn = page.locator('#payment-confirmation button, button:has-text("OBLIGACIÓN DE PAGO")').first();
    await page.waitForFunction(() => {
      const b = document.querySelector('#payment-confirmation button') || [...document.querySelectorAll('button')].find((x) => /OBLIGACI/i.test(x.innerText));
      return b && !b.disabled;
    }, null, { timeout: 15_000 });
    await Promise.all([
      page.waitForURL(/confirmacion|order-confirmation|id_order=/i, { timeout: 90_000 }),
      confirmBtn.click(),
    ]);
    await page.waitForLoadState('networkidle').catch(() => {});
    const confirmationText = await page.evaluate(() => (document.querySelector('#main') || document.body).innerText);
    await this.snapshot('confirmacion');
    const ov = parseOrderNumber(confirmationText, page.url());
    log('orden confirmada', { ov, total: result.total });
    return { ...result, dryRun: false, ov, confirmationText: confirmationText.slice(0, 3000) };
  }
}

/** Intenta sacar el número de orden de venta de la página de confirmación. */
export function parseOrderNumber(text, url = '') {
  const t = String(text || '');
  const patterns = [
    /orden\s+de\s+venta[^\d\n]{0,40}(\d{4,})/i,
    /n[°ºo.]*\s*(?:de\s+)?(?:orden|pedido)[^\d\n]{0,20}(\d{4,})/i,
    /(?:orden|pedido)[^\d\n]{0,40}(\d{5,})/i,
    /referencia(?:\s+del\s+pedido)?[:\s]+([A-Z0-9]{5,})/i,
  ];
  for (const p of patterns) {
    const m = t.match(p);
    if (m) return m[1];
  }
  const u = String(url).match(/id_order=(\d+)/);
  return u ? u[1] : null;
}
