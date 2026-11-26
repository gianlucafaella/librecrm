'use strict';
// Intermediari per lo SdI: interfaccia comune { send(xml, filename), status(ref), inbox(days) }.
// Stati normalizzati: sent, delivered, rejected (NS), not_delivered (MC/AT), accepted, refused (esito PA),
// expired (decorrenza termini), error.
//   Aruba Fatturazione Elettronica: fatturazioneelettronica.aruba.it/apidoc (utente API, limiti di chiamate).
//   OpenAPI SDI: console.openapi.com/oas/it/sdi.openapi.json (token creato nella console OpenAPI).
const BASES = {
  aruba: { test: { auth: 'https://demoauth.fatturazioneelettronica.aruba.it', ws: 'https://demows.fatturazioneelettronica.aruba.it' },
    prod: { auth: 'https://auth.fatturazioneelettronica.aruba.it', ws: 'https://ws.fatturazioneelettronica.aruba.it' } },
  openapi: { test: 'https://test.sdi.openapi.it', prod: 'https://sdi.openapi.it' },
};
const ARUBA_TRANSMITTER = '01879020517'; // Aruba PEC: deve comparire come IdTrasmittente nell'XML

async function http(url, { method = 'GET', headers = {}, body } = {}) {
  let r;
  try { r = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(30000) }); } catch { throw new Error('Intermediario non raggiungibile: controlla la connessione a internet'); }
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch { /* XML o vuoto */ }
  if (r.status === 401 || json?.error === 'invalid_grant') throw new Error('Intermediario: credenziali non valide o scadute');
  if (r.status === 429) throw new Error('Intermediario: troppe richieste, riprova tra qualche minuto');
  if (!r.ok) throw new Error(`Intermediario: errore ${r.status}${json?.error_description || json?.message ? ` (${json.error_description || json.message})` : ''}`);
  return { json, text };
}

// ---------- Aruba ----------
const ARUBA_STATUS = { 'Presa in carico': 'sent', Inviata: 'sent', 'Errore elaborazione': 'error', Scartata: 'rejected', 'Non consegnata': 'not_delivered',
  'Recapito impossibile': 'not_delivered', Consegnata: 'delivered', Accettata: 'accepted', Rifiutata: 'refused', 'Decorrenza termini': 'expired' };

function aruba(cfg) {
  const base = BASES.aruba[cfg.env === 'prod' ? 'prod' : 'test'];
  let token = null; // valido 30 minuti; Aruba consente un login al minuto per IP
  const auth = async () => {
    if (token && token.until > Date.now()) return token.value;
    const { json } = await http(`${base.auth}/auth/signin`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body: new URLSearchParams({ grant_type: 'password', username: cfg.username || '', password: cfg.password || '' }).toString() });
    token = { value: json.access_token, until: Date.now() + (Number(json.expires_in) || 1800) * 1000 - 60000 };
    return token.value;
  };
  const get = async (path) => (await http(`${base.ws}${path}`, { headers: { Authorization: `Bearer ${await auth()}`, Accept: 'application/json' } })).json;
  return {
    prepare: (xml) => xml.replace(/<IdTrasmittente><IdPaese>IT<\/IdPaese><IdCodice>[^<]*<\/IdCodice><\/IdTrasmittente>/, `<IdTrasmittente><IdPaese>IT</IdPaese><IdCodice>${ARUBA_TRANSMITTER}</IdCodice></IdTrasmittente>`),
    async send(xml) {
      const { json } = await http(`${base.ws}/services/invoice/upload`, { method: 'POST',
        headers: { Authorization: `Bearer ${await auth()}`, Accept: 'application/json', 'Content-Type': 'application/json;charset=UTF-8' },
        body: JSON.stringify({ dataFile: Buffer.from(xml, 'utf8').toString('base64') }) });
      if (json.errorCode && json.errorCode !== '0000') throw new Error(`Aruba ha rifiutato la fattura: ${json.errorDescription || json.errorCode}`);
      return { ref: json.uploadFileName };
    },
    async status(ref) {
      const j = await get(`/services/invoice/out/getByFilename?filename=${encodeURIComponent(ref)}&includeFile=false`);
      const inv = (j.invoices || [])[0] || {};
      return { status: ARUBA_STATUS[inv.status] || 'sent', message: inv.statusDescription || inv.status || null };
    },
    async inbox(days) {
      const start = new Date(Date.now() - days * 864e5).toISOString();
      const list = await get(`/services/invoice/in/findByUsername?username=${encodeURIComponent(cfg.username)}&size=100&startDate=${encodeURIComponent(start)}`);
      const out = [];
      for (const x of list.content || []) {
        const full = await get(`/services/invoice/in/getByFilename?filename=${encodeURIComponent(x.filename)}&includeFile=true`);
        out.push({ ref: x.filename, filename: x.filename, sender_name: x.sender?.description, sender_vat: x.sender?.vatCode,
          number: x.invoices?.[0]?.number, date: x.invoices?.[0]?.invoiceDate?.slice(0, 10), xml: full.file ? Buffer.from(full.file, 'base64').toString('utf8') : null });
      }
      return out;
    },
  };
}

// ---------- OpenAPI ----------
const OPENAPI_STATUS = { rejected: 'rejected', delivered: 'delivered', 'delivered-pa': 'delivered', 'non consegnata': 'not_delivered', 'not-delivered': 'not_delivered',
  'accepted-pa': 'accepted', 'accettata-pa': 'accepted', 'rejected-pa': 'refused', 'deadline-terms': 'expired', 'invoice-error': 'error', quarantena: 'error' };

function openapi(cfg) {
  const base = BASES.openapi[cfg.env === 'prod' ? 'prod' : 'test'];
  const h = (extra = {}) => ({ Authorization: `Bearer ${cfg.token || ''}`, ...extra });
  return {
    prepare: (xml) => xml,
    async send(xml) {
      const { json } = await http(`${base}/invoices`, { method: 'POST', headers: h({ 'Content-Type': 'application/xml', Accept: 'application/json' }), body: xml });
      if (!json?.success || !json.data?.uuid) throw new Error(`OpenAPI ha rifiutato la fattura: ${json?.message || json?.error || 'risposta non valida'}`);
      return { ref: json.data.uuid };
    },
    async status(ref) {
      const { json } = await http(`${base}/invoices/${encodeURIComponent(ref)}`, { headers: h({ Accept: 'application/json' }) });
      const m = String(json?.data?.marking || '').toLowerCase();
      return { status: OPENAPI_STATUS[m] || 'sent', message: json?.data?.marking || null };
    },
    async inbox(days) {
      const after = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10);
      const { json } = await http(`${base}/invoices?type=1&itemsPerPage=30&createdAt[after]=${after}`, { headers: h({ Accept: 'application/json' }) });
      const out = [];
      for (const x of json?.data || []) {
        const { text } = await http(`${base}/invoices_download/${encodeURIComponent(x.uuid)}`, { headers: h({ Accept: 'application/xml' }) });
        out.push({ ref: x.uuid, filename: x.sdi_file_name, sender_name: x.sender?.business_name, sender_vat: x.sender?.business_vat_number_code,
          number: x.payload?.fattura_elettronica_body?.[0]?.dati_generali?.dati_generali_documento?.numero, date: x.created_at?.slice(0, 10), xml: text });
      }
      return out;
    },
  };
}

const connector = (cfg) => {
  if (!cfg || cfg.provider === 'manual' || !cfg.provider) throw new Error('Nessun intermediario configurato: scarica l\'XML e invialo tu');
  return cfg.provider === 'aruba' ? aruba(cfg) : openapi(cfg);
};

module.exports = { connector, BASES, ARUBA_TRANSMITTER };
