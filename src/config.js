// Toda la configuración sale de variables de entorno. Las claves NUNCA van en el código.
function req(name) {
  const v = process.env[name];
  if (!v) throw new Error(`Falta la variable de entorno ${name}`);
  return v;
}

export const config = {
  port: Number(process.env.PORT || 3000),
  // Token secreto que va en la URL del webhook (/webhook/<token>) para que nadie más lo dispare.
  webhookToken: () => req('WEBHOOK_TOKEN'),
  // DRY_RUN=true: arma carrito y llega hasta el pago, pero NO confirma la orden.
  dryRun: (process.env.DRY_RUN ?? 'true').toLowerCase() !== 'false',

  texora: {
    baseUrl: process.env.TEXORA_URL || 'https://texora.cl',
    email: () => req('TEXORA_EMAIL'),
    password: () => req('TEXORA_PASSWORD'),
    // Texto que identifica la dirección de despacho en el checkout.
    addressMatch: process.env.TEXORA_ADDRESS_MATCH || 'PUERTO CISNE',
    deliveryMethod: process.env.TEXORA_DELIVERY_METHOD || 'Despacho a domicilio',
    deliveryComuna: process.env.TEXORA_DELIVERY_COMUNA || 'Maipú',
    paymentMatch: process.env.TEXORA_PAYMENT_MATCH || '45 y 90',
    // Máximo de líneas (talla/color) por orden; si se supera se divide en varias órdenes. 0 = sin límite.
    maxLinesPerOrder: Number(process.env.TEXORA_MAX_LINES_PER_ORDER || 0),
    headless: (process.env.HEADLESS ?? 'true').toLowerCase() !== 'false',
    artifactsDir: process.env.ARTIFACTS_DIR || '/tmp/agente-texora',
  },

  mail: {
    host: process.env.MAIL_IMAP_HOST || 'imap.gmail.com',
    user: process.env.MAIL_USER || 'informacion@romans.cl',
    waitMinutes: Number(process.env.MAIL_WAIT_MINUTES || 30),
  },

  // Revisión periódica de Monday (alternativa al webhook): cada N segundos busca pedidos en "Cómpralo IA". 0 = apagado.
  pollSeconds: Number(process.env.MONDAY_POLL_SECONDS || 0),

  monday: {
    token: () => req('MONDAY_TOKEN'),
    apiUrl: 'https://api.monday.com/v2',
    apiVersion: process.env.MONDAY_API_VERSION || '2025-04',
    pedidosBoard: Number(process.env.MONDAY_PEDIDOS_BOARD || 18412235410),
    pedidosGroupEnProduccion: process.env.MONDAY_GRUPO_COMPRA || 'group_mm34ejha', // solo se compra el grupo "En Producción"
    comprasBoard: Number(process.env.MONDAY_COMPRAS_BOARD || 18394113476),
    comprasGroup: process.env.MONDAY_COMPRAS_GROUP || 'topics',
    cols: {
      // Pedidos 2026 2.0 (elemento)
      compra: 'color_mm44rz97',
      // Subelementos
      sexo: 'dropdown_mm34dzm2',
      color: 'text_mm34e6tt',
      talla: 'dropdown_mm34cc1v',
      unidades: 'numeric_mm34wdbe',
      tenemos: 'numeric_mm34196f',
      compraIA: 'color_mma0cb2x',
      codigoCaja: 'text_mm3xa9nk',
      bodega: 'text_mm3xwbee',
      // Compras 2026
      cCodigoCaja: 'n_meros73',
      cAsociado: 'text',
      cTipoPago: 'dup__of_estado',
      cTipoDespacho: 'estado',
      cValorPagado: 'dup__of_pago',
      cLinkPedido: 'board_relation_mm572wdr',
      cUnidades: 'numeric_mm5b8s3h',
    },
    labels: {
      triggerCompra: 'Cómpralo IA',
      compraFinalizada: process.env.COMPRA_OK_LABEL || 'Revisarlo',
      compraFalta: 'Falta comprar',
      llegaraBodega: 'LLegará de bodega',
      gestionarlo: 'Gestionarlo',
      porEntregarCheque: 'Por entregar cheque',
      proveedorDespacha: process.env.TIPO_DESPACHO_COMPRA || 'Revisarlo', // período de prueba: Jonathan revisa y cambia el estado
    },
    // Estados de "Compra IA" que indican que la línea todavía hay que comprarla.
    pendingCompraIA: (process.env.MONDAY_PENDING_COMPRA_IA || 'Por solicitar a bodega,')
      .split(',').map((s) => s.trim()),
  },
};
