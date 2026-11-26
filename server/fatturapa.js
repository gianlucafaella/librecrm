'use strict';
// Export XML FatturaPA, formato FPR12 (fattura tra privati, versione 1.2.x). Nessun invio allo SdI:
// il file va trasmesso con il proprio intermediario o con il portale dell'Agenzia delle Entrate.
const { fail } = require('./validate');

const FPA_TYPES = ['TD01', 'TD04', 'TD05', 'TD06', 'TD24', 'TD25'];
const REGIMES = ['RF01', 'RF02', 'RF04', 'RF05', 'RF06', 'RF07', 'RF08', 'RF09', 'RF10', 'RF11', 'RF12', 'RF13', 'RF14', 'RF15', 'RF16', 'RF17', 'RF18', 'RF19', 'RF20'];

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const r2 = (x) => Math.round((x + Number.EPSILON) * 100) / 100;
const n2 = (x) => r2(x).toFixed(2);
const tag = (name, value) => (value === null || value === undefined || value === '' ? '' : `<${name}>${esc(value)}</${name}>`);
const cut = (s, max) => String(s || '').trim().slice(0, max);

// "Italia", "IT" o vuoto → IT; altrimenti serve il codice ISO a due lettere.
function countryCode(country) {
  const c = String(country || '').trim();
  if (!c || /^ital(ia|y)$/i.test(c)) return 'IT';
  if (/^[A-Za-z]{2}$/.test(c)) return c.toUpperCase();
  return fail(`Nazione "${c}": per la fattura elettronica indica il codice ISO a due lettere (es. DE, FR)`);
}
// Partita IVA senza spazi e senza il prefisso del paese (IdPaese è un elemento a parte).
const vatCode = (s, nation = 'IT') => String(s || '').replace(/\s/g, '').toUpperCase().replace(new RegExp('^' + nation), '');

function sede({ address, zip, city, province, country }, who) {
  const nation = countryCode(country);
  if (!address || !city) fail(`${who}: indirizzo e città sono obbligatori`);
  if (nation === 'IT' && !/^\d{5}$/.test(String(zip || ''))) fail(`${who}: CAP di 5 cifre obbligatorio`);
  if (nation === 'IT' && !/^[A-Za-z]{2}$/.test(String(province || ''))) fail(`${who}: provincia di 2 lettere obbligatoria (es. MI)`);
  return `<Sede>${tag('Indirizzo', cut(address, 60))}${tag('CAP', nation === 'IT' ? zip : '00000')}${tag('Comune', cut(city, 60))}`
    + `${nation === 'IT' ? tag('Provincia', province.toUpperCase()) : ''}${tag('Nazione', nation)}</Sede>`;
}

// doc: risultato di documents.get (con items e company); fpaType: tipo documento della causale; settings: impostazioni azienda.
function buildFatturaPA(doc, fpaType, settings) {
  if (!FPA_TYPES.includes(fpaType)) fail('Causale senza tipo FatturaPA');
  const s = settings || {};
  const myVat = vatCode(s.company_vat);
  if (!/^\d{11}$/.test(myVat)) fail('Impostazioni: partita IVA della tua azienda (11 cifre) obbligatoria');
  if (!s.company_name) fail('Impostazioni: ragione sociale obbligatoria');
  const regime = s.company_regime || 'RF01';
  if (!REGIMES.includes(regime)) fail('Impostazioni: regime fiscale non valido');
  const mySede = sede({ address: s.company_address, zip: s.company_zip, city: s.company_city, province: s.company_province, country: 'IT' }, 'Impostazioni (tua azienda)');

  const c = doc.company;
  const nation = countryCode(c.country);
  const cVat = vatCode(c.vat_number, nation);
  if (!cVat && !c.tax_code) fail(`${c.name}: partita IVA o codice fiscale obbligatori`);
  if (nation !== 'IT' && !cVat) fail(`${c.name}: per un cliente estero serve la partita IVA`);
  const dest = nation === 'IT' ? (c.sdi_code || '0000000') : 'XXXXXXX';
  const progressivo = Number(doc.id).toString(36).toUpperCase().padStart(5, '0');

  const lines = doc.items.map((i, n) => {
    if (Number(i.vat_rate) === 0 && !i.vat_nature) fail(`Riga ${n + 1}: con IVA 0% indica la natura (es. N2.2)`);
    const net = r2(i.quantity * i.unit_price * (1 - i.discount / 100));
    return { ...i, net, n: n + 1 };
  });
  // Riepilogo per aliquota (e natura per le righe a 0%).
  const groups = new Map();
  for (const l of lines) {
    const k = `${l.vat_rate}|${l.vat_nature || ''}`;
    const g = groups.get(k) || { rate: Number(l.vat_rate), nature: l.vat_nature, base: 0 };
    g.base = r2(g.base + l.net);
    groups.set(k, g);
  }
  const summary = [...groups.values()].map((g) => ({ ...g, tax: r2(g.base * g.rate / 100) }));
  const total = r2(summary.reduce((t, g) => t + g.base + g.tax, 0));

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<p:FatturaElettronica versione="FPR12" xmlns:ds="http://www.w3.org/2000/09/xmldsig#" xmlns:p="http://ivaservizi.agenziaentrate.gov.it/docs/xsd/fatture/v1.2" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<FatturaElettronicaHeader>
<DatiTrasmissione><IdTrasmittente><IdPaese>IT</IdPaese>${tag('IdCodice', myVat)}</IdTrasmittente>${tag('ProgressivoInvio', progressivo)}<FormatoTrasmissione>FPR12</FormatoTrasmissione>${tag('CodiceDestinatario', dest)}${dest === '0000000' ? tag('PECDestinatario', c.pec) : ''}</DatiTrasmissione>
<CedentePrestatore><DatiAnagrafici><IdFiscaleIVA><IdPaese>IT</IdPaese>${tag('IdCodice', myVat)}</IdFiscaleIVA>${tag('CodiceFiscale', s.company_tax_code && s.company_tax_code.toUpperCase())}<Anagrafica>${tag('Denominazione', cut(s.company_name, 80))}</Anagrafica>${tag('RegimeFiscale', regime)}</DatiAnagrafici>${mySede}</CedentePrestatore>
<CessionarioCommittente><DatiAnagrafici>${cVat ? `<IdFiscaleIVA>${tag('IdPaese', nation)}${tag('IdCodice', cVat)}</IdFiscaleIVA>` : ''}${nation === 'IT' ? tag('CodiceFiscale', c.tax_code && c.tax_code.toUpperCase()) : ''}<Anagrafica>${tag('Denominazione', cut(c.name, 80))}</Anagrafica></DatiAnagrafici>${sede(c, c.name)}</CessionarioCommittente>
</FatturaElettronicaHeader>
<FatturaElettronicaBody>
<DatiGenerali><DatiGeneraliDocumento>${tag('TipoDocumento', fpaType)}<Divisa>EUR</Divisa>${tag('Data', doc.date)}${tag('Numero', doc.number)}${tag('ImportoTotaleDocumento', n2(total))}${doc.notes ? tag('Causale', cut(doc.notes, 200)) : ''}</DatiGeneraliDocumento>${
  doc.parent && fpaType === 'TD04' ? `<DatiFattureCollegate>${tag('IdDocumento', doc.parent.number)}</DatiFattureCollegate>` : ''}</DatiGenerali>
<DatiBeniServizi>
${lines.map((l) => `<DettaglioLinee>${tag('NumeroLinea', l.n)}${l.product_code ? `<CodiceArticolo><CodiceTipo>INTERNO</CodiceTipo>${tag('CodiceValore', cut(l.product_code, 35))}</CodiceArticolo>` : ''}${tag('Descrizione', cut(l.description, 1000))}${tag('Quantita', Number(l.quantity).toFixed(2))}${tag('UnitaMisura', l.unit && cut(l.unit, 10))}${tag('PrezzoUnitario', n2(l.unit_price))}${l.discount ? `<ScontoMaggiorazione><Tipo>SC</Tipo>${tag('Percentuale', n2(l.discount))}</ScontoMaggiorazione>` : ''}${tag('PrezzoTotale', n2(l.net))}${tag('AliquotaIVA', n2(l.vat_rate))}${tag('Natura', l.vat_nature)}</DettaglioLinee>`).join('\n')}
${summary.map((g) => `<DatiRiepilogo>${tag('AliquotaIVA', n2(g.rate))}${tag('Natura', g.nature)}${tag('ImponibileImporto', n2(g.base))}${tag('Imposta', n2(g.tax))}${g.nature ? '' : '<EsigibilitaIVA>I</EsigibilitaIVA>'}</DatiRiepilogo>`).join('\n')}
</DatiBeniServizi>${s.company_iban && doc.due_date ? `
<DatiPagamento><CondizioniPagamento>TP02</CondizioniPagamento><DettaglioPagamento><ModalitaPagamento>MP05</ModalitaPagamento>${tag('DataScadenzaPagamento', doc.due_date)}${tag('ImportoPagamento', n2(total))}${tag('IBAN', String(s.company_iban).replace(/\s/g, '').toUpperCase())}</DettaglioPagamento></DatiPagamento>` : ''}
</FatturaElettronicaBody>
</p:FatturaElettronica>
`;
  return { filename: `IT${myVat}_${progressivo}.xml`, xml };
}

module.exports = { buildFatturaPA, FPA_TYPES, REGIMES };
