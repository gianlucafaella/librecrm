'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { documentHtml } = require('../electron/pdf');

test('PDF: HTML del documento con escape dei dati utente', () => {
  const html = documentHtml({
    type: 'invoice', number: 'FT-2026/0001', date: '2026-11-21', due_date: '2026-12-21', payment_terms: 'Bonifico',
    subtotal: 100, vat_total: 22, total: 122, notes: '<script>alert(1)</script>',
    company: { name: 'Rossi <b>Srl</b>', address: 'Via Roma 1' }, parent: { number: 'ORD-2026/0001' },
    items: [{ description: 'Servizio', quantity: 1, unit_price: 100, discount: 0, vat_rate: 22 }],
  }, { company_name: 'Mia Spa', company_iban: 'IT00X' });
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(html.includes('Rossi &lt;b&gt;Srl&lt;/b&gt;'));
  assert.ok(html.includes('FT-2026/0001'));
  assert.ok(html.includes('21/12/2026'));
  assert.ok(html.includes('IBAN: IT00X'));
  assert.match(html, /122,00/);
});
