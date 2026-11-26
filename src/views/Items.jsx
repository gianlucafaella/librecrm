import { VAT_NATURES, eur, lineNet } from '../api';

const kindTag = (p) => (p.kind === 'service' ? ' (servizio)' : p.kind === 'sale' ? ' (vendita)' : '');

// Righe con articoli di magazzino, articoli di vendita o servizi: usate da documenti e opportunità.
// purchase = prende il costo d'acquisto invece del prezzo di vendita.
// allowEmpty = si può togliere anche l'ultima riga (righe facoltative, es. opportunità).
export default function ItemsTable({ items, onChange, products = [], ro, purchase, allowEmpty }) {
  const setItem = (n, k) => (e) => onChange(items.map((it, i) => (i === n ? { ...it, [k]: e.target.value } : it)));
  const pickProduct = (n) => (e) => {
    const p = products.find((x) => String(x.id) === e.target.value);
    onChange(items.map((it, i) => (i !== n ? it : p
      ? { ...it, product_id: p.id, description: p.name, unit_price: purchase ? p.cost : p.price, vat_rate: p.vat_rate }
      : { ...it, product_id: null })));
  };
  const addItem = () => onChange([...items, { description: '', quantity: 1, unit_price: 0, discount: 0, vat_rate: items.at(-1)?.vat_rate ?? 22 }]);
  const delItem = (n) => onChange(items.filter((_, i) => i !== n));
  return (
    <>
      <table className="items">
        <thead><tr>{products.length > 0 && <th>Articolo</th>}<th>Descrizione</th><th className="r">Q.tà</th><th className="r">Prezzo €</th><th className="r">Sconto %</th><th className="r">IVA %</th><th className="r">Importo</th><th /></tr></thead>
        <tbody>
          {items.map((it, n) => (
            <tr key={n}>
              {products.length > 0 && <td className="item-product">
                <select value={it.product_id ?? ''} onChange={pickProduct(n)} disabled={ro} aria-label="Articolo">
                  <option value="">— libero —</option>
                  {products.filter((p) => p.active || p.id === it.product_id).map((p) => <option key={p.id} value={p.id}>{p.code}{kindTag(p)}</option>)}
                </select>
              </td>}
              <td><textarea rows="1" value={it.description} onChange={setItem(n, 'description')} disabled={ro} placeholder="Descrizione prodotto o servizio" /></td>
              <td><input type="number" min="0" step="any" value={it.quantity} onChange={setItem(n, 'quantity')} disabled={ro} /></td>
              <td><input type="number" min="0" step="0.01" value={it.unit_price} onChange={setItem(n, 'unit_price')} disabled={ro} /></td>
              <td><input type="number" min="0" max="100" step="any" value={it.discount} onChange={setItem(n, 'discount')} disabled={ro} /></td>
              <td><input type="number" min="0" max="100" step="any" value={it.vat_rate} onChange={setItem(n, 'vat_rate')} disabled={ro} />
                {Number(it.vat_rate) === 0 && <select className="nature" value={it.vat_nature || ''} onChange={setItem(n, 'vat_nature')} disabled={ro} aria-label="Natura IVA" title="Natura IVA (obbligatoria per la fattura elettronica)">
                  <option value="">Natura…</option>
                  {Object.entries(VAT_NATURES).map(([k, l]) => <option key={k} value={k} title={l}>{k}</option>)}
                </select>}
              </td>
              <td className="r"><b>{eur(lineNet(it))}</b></td>
              <td>{!ro && (allowEmpty || items.length > 1) && <button className="icon-btn" title="Rimuovi riga" onClick={() => delItem(n)}>✕</button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!ro && <button className="btn ghost small" onClick={addItem}>+ Aggiungi riga</button>}
    </>
  );
}
