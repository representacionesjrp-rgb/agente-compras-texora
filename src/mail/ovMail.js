// Busca en informacion@romans.cl el correo "Confirmación de pedido <OV>" de Texora y devuelve su PDF.
// Se lee con BODY.PEEK (sin marcar como leído) y nunca se modifica ni se responde el correo.
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { config } from '../config.js';

const log = (...a) => console.log('[correo]', ...a);

export function mailEnabled() {
  return Boolean(process.env.MAIL_APP_PASSWORD);
}

async function findOnce(ov) {
  const client = new ImapFlow({
    host: config.mail.host,
    port: 993,
    secure: true,
    auth: { user: config.mail.user, pass: process.env.MAIL_APP_PASSWORD },
    logger: false,
  });
  await client.connect();
  try {
    await client.mailboxOpen('INBOX', { readOnly: true }); // solo lectura: no cambia "no leído"
    const since = new Date(Date.now() - 3 * 864e5);
    const uids = await client.search({ since, subject: `Confirmación de pedido ${ov}` }, { uid: true });
    for (const uid of (uids || []).reverse()) {
      const msg = await client.fetchOne(String(uid), { source: true }, { uid: true }); // fetch en buzón readOnly no marca \\Seen
      const parsed = await simpleParser(msg.source);
      if (!new RegExp(`Confirmaci[oó]n de pedido\\s*${ov}\\b`, 'i').test(parsed.subject || '')) continue;
      const pdf = parsed.attachments.find((a) => /pdf/i.test(a.contentType) || /\.pdf$/i.test(a.filename || ''));
      if (pdf) return { filename: pdf.filename || `OV-${ov}.pdf`, content: pdf.content, subject: parsed.subject };
    }
    return null;
  } finally {
    await client.logout().catch(() => {});
  }
}

/** Espera hasta `timeoutMin` minutos a que llegue el correo de la OV. */
export async function waitForOvPdf(ov, { timeoutMin = config.mail.waitMinutes, everySec = 60 } = {}) {
  const end = Date.now() + timeoutMin * 60e3;
  while (Date.now() < end) {
    try {
      const found = await findOnce(ov);
      if (found) return found;
    } catch (e) {
      log('error leyendo correo', e.message);
    }
    await new Promise((r) => setTimeout(r, everySec * 1000));
  }
  return null;
}
