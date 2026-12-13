// Uso: node src/cli.js <itemId de Monday> [--real]
import { runForMondayItem } from './agent.js';

const [itemId, flag] = process.argv.slice(2);
if (!itemId) {
  console.error('Uso: node src/cli.js <itemId> [--real]');
  process.exit(1);
}
const { order, result } = await runForMondayItem(itemId, { dryRun: flag !== '--real' });
console.log(JSON.stringify({ pedido: order.pedido, lines: order.lines, result }, null, 2));
