'use strict';
// Connettore SumUp Cloud API per il lettore Solo (developer.sumup.com/terminal-payments/cloud-api).
// Facoltativo: serve internet e un account SumUp. L'esito definitivo SumUp lo invia via webhook a un indirizzo
// pubblico, che con la configurazione solo-VPN non esiste: per questo l'operatore conferma l'esito letto sul lettore.
const BASE = 'https://api.sumup.com';

async function request(cfg, path, body) {
  if (!cfg || !cfg.merchant_code || !cfg.api_key) throw new Error('SumUp non configurato: inserisci codice esercente e chiave API');
  const r = await fetch(`${BASE}/v0.1/merchants/${encodeURIComponent(cfg.merchant_code)}${path}`, {
    method: 'POST', signal: AbortSignal.timeout(15000),
    headers: { Authorization: `Bearer ${cfg.api_key}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  }).catch(() => { throw new Error('SumUp non raggiungibile: controlla la connessione a internet'); });
  const text = await r.text();
  let data = null; try { data = JSON.parse(text); } catch { /* risposta vuota */ }
  if (!r.ok) {
    const type = data?.errors?.type || data?.title || `HTTP ${r.status}`;
    const known = { READER_OFFLINE: 'Il lettore SumUp è spento o non connesso', READER_BUSY: 'Il lettore SumUp è occupato con un altro pagamento' };
    throw new Error(known[type] || `SumUp ha rifiutato la richiesta (${type})`);
  }
  return data;
}

// Invia l'importo al lettore. Restituisce l'identificativo da riportare sullo scontrino.
async function startCheckout(cfg, readerId, cents, description) {
  if (!readerId) throw new Error('Nessun lettore SumUp associato a questa cassa');
  const body = { total_amount: { currency: 'EUR', value: cents, minor_unit: 2 }, description };
  if (cfg.affiliate_app_id && cfg.affiliate_key) body.affiliate = { app_id: cfg.affiliate_app_id, key: cfg.affiliate_key };
  const data = await request(cfg, `/readers/${encodeURIComponent(readerId)}/checkout`, body);
  return data?.data?.client_transaction_id || null;
}

const terminate = (cfg, readerId) => request(cfg, `/readers/${encodeURIComponent(readerId)}/terminate`);

module.exports = { startCheckout, terminate };
