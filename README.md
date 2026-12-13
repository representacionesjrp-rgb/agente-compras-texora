# Agente comprador Texora

Compra en texora.cl los pedidos de "Pedidos 2026 2.0" cuando la columna **Compra** cambia a **Cómpralo IA**.

## Cómo funciona
1. Monday llama al webhook `POST /webhook/<WEBHOOK_TOKEN>`.
2. El agente lee los subelementos con *Compra IA* = "Por solicitar a bodega" (cantidad = Unidades − Tenemos).
3. Por cada producto (código + sexo + color) busca el código en Texora, verifica sexo y color, y revisa el stock de **todas** las tallas.
   - Si falta stock de una talla, no compra ninguna talla de ese producto y las marca **Gestionarlo**.
   - Si el código no está en Texora, la línea no se toca (otro proveedor).
4. Arma el carrito, emite la orden de venta: despacho a domicilio Puerto Cisne (Maipú), pago 2 cheques a 45 y 90 días, "Pedido con obligación de pago".
5. Escribe en Monday: subelementos comprados → *LLegará de bodega* + Código de caja = OV; crea "TEXORA" en Compras 2026; Compra del pedido → *Finalizada* o *Falta comprar*; deja un comentario con el resumen.

## Partes
- `src/core/` reglas y motor de compra. **No dependen de Monday**: reciben líneas y devuelven el resultado por línea.
- `src/texora/` navegador automático para texora.cl.
- `src/connectors/monday.js` lee y escribe Monday. Para pasar a Tablero Romans (Sistema General) se agrega otro conector con `loadOrder` y `applyResult`.

## Variables de entorno
| Variable | Uso |
|---|---|
| `TEXORA_EMAIL`, `TEXORA_PASSWORD` | Cuenta de la empresa en Texora |
| `MONDAY_TOKEN` | Token de la API de Monday |
| `WEBHOOK_TOKEN` | Secreto que va en la URL del webhook |
| `DRY_RUN` | `true` (por defecto): llega hasta el pago sin confirmar. `false`: compra de verdad |
| `TEXORA_MAX_LINES_PER_ORDER` | Divide en varias órdenes si hay más líneas (0 = sin límite) |

## Rutas
- `GET /health`
- `POST /webhook/<token>` (Monday)
- `POST /run/<token>/<itemId>?dry=1` ejecución manual (dry=1 prueba, dry=0 real)
- `GET /runs/<token>` últimas ejecuciones
