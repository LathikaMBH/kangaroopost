import { useEffect, useState } from 'react';
import api from '../services/api';

// KAN-69: monthly payouts of riders and sorters. Shared by the owner's Payouts report, the admin's Payouts report and
// everyone's own "My pay". Amounts are before taxes.
export const euro = n => n == null ? '—' : Number(n).toLocaleString('fi-FI', { style:'currency', currency:'EUR' });
const fiDate = t => new Date(t).toLocaleDateString('fi-FI', { day:'numeric', month:'numeric', timeZone:'Europe/Helsinki' });
const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
export const monthName = m => `${MONTHS[m.month - 1]} ${m.year}`;
const MUTED = { color:'var(--mut)', fontSize:12 };

// the months with payouts (December 2026 onwards), newest first; value "2026-12"
export function MonthSelect({ value, onChange }) {
  const [months, setMonths] = useState([]);
  useEffect(() => { api.getPayoutMonths().then(ms => { setMonths(ms); if (!value && ms[0]) onChange(ms[0].key); }).catch(() => {}); }, []);
  return (
    <select className="input" aria-label="Month" value={value || ''} onChange={e => onChange(e.target.value)} style={{ marginBottom:14 }}>
      {months.map(m => <option key={m.key} value={m.key}>{monthName(m)}</option>)}
    </select>
  );
}

function save(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export const downloadCsv = async (month, owner_id) => save(await api.exportPayouts(month, owner_id), `payouts-${month}.csv`);
// "Aino Rider" -> "aino-rider", for a file name
const slug = s => String(s).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'person';
// KAN-70: the month as PDF; person: only that one person (a payslip-style page)
export const downloadPdf = async (month, owner_id, person) =>
  save(await api.exportPayouts(month, owner_id, 'pdf', person?.user_id), `payouts-${month}${person ? `-${slug(person.name)}` : ''}.pdf`);
export const downloadMyPdf = async month => save(await api.exportMyPay(month), `my-pay-${month}.pdf`);

// the CSV and PDF buttons
export function ExportButtons({ onCsv, onPdf }) {
  return (
    <div style={{ display:'flex', gap:6 }}>
      {onCsv && <button className="btn btn-ghost btn-sm" aria-label="Download CSV" onClick={onCsv}><i className="ti ti-download" /> CSV</button>}
      <button className="btn btn-ghost btn-sm" aria-label="Download PDF" onClick={onPdf}><i className="ti ti-file-type-pdf" /> PDF</button>
    </div>
  );
}

function AdjustmentForm({ onAdd }) {
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async e => {
    e.preventDefault(); setBusy(true);
    try { await onAdd(amount, note); setAmount(''); setNote(''); } finally { setBusy(false); }
  };
  return (
    <form onSubmit={submit} style={{ display:'flex', gap:6, marginTop:8 }}>
      <input className="input" aria-label="Adjustment amount" placeholder="€ e.g. 20 or -10" value={amount} onChange={e => setAmount(e.target.value)} style={{ width:110, flexShrink:0 }} inputMode="decimal" />
      <input className="input" aria-label="Adjustment note" placeholder="Note, e.g. bonus" value={note} onChange={e => setNote(e.target.value)} style={{ flex:1, minWidth:0 }} />
      <button className="btn btn-ghost btn-sm" type="submit" disabled={busy || !amount || !note.trim()}>Add</button>
    </form>
  );
}

// One person's month. editable: the owner (adjustments, mark paid); unlock: admin (back to unpaid); onPdf: this person's PDF.
export function PersonPay({ person, editable, onAdjust, onRemoveAdjustment, onPaid, onUnlock, onPdf, open: startOpen = false }) {
  const [open, setOpen] = useState(startOpen);
  const p = person;
  return (
    <div className="card" data-testid="payout-person" style={{ marginBottom:10 }}>
      <button onClick={() => setOpen(o => !o)} aria-expanded={open} style={{ width:'100%', display:'flex', alignItems:'center', gap:10, background:'none', border:'none', padding:0, color:'var(--tx)', cursor:'pointer', textAlign:'left' }}>
        <div style={{ flex:1, minWidth:0 }}>
          <div style={{ fontWeight:600, fontSize:15 }}>{p.name}</div>
          <div style={MUTED}>{p.deliveries} delivered · {p.sortings} sorted{p.adjustments.length ? ` · ${p.adjustments.length} adjustment${p.adjustments.length > 1 ? 's' : ''}` : ''}</div>
          {p.paid ? <div style={{ color:'var(--grn)', fontSize:12, fontWeight:600 }}><i className="ti ti-circle-check" /> Paid {fiDate(p.paid.paid_at)}</div>
            : p.missing_prices > 0 && <div style={{ color:'var(--amb)', fontSize:12 }}><i className="ti ti-alert-triangle" /> {p.missing_prices} route{p.missing_prices > 1 ? 's have' : ' has'} no price set</div>}
        </div>
        <div style={{ textAlign:'right' }}>
          <div data-testid="payout-total" style={{ fontWeight:700, fontSize:16 }}>{euro(p.total)}</div>
          <div style={{ ...MUTED, fontSize:10 }}>before taxes</div>
        </div>
        <i className={`ti ti-chevron-${open ? 'up' : 'down'}`} style={{ color:'var(--mut)' }} />
      </button>
      {open && <div style={{ marginTop:12, borderTop:'1px solid var(--border)', paddingTop:8 }}>
        {p.lines.map((l, i) => (
          <div key={`${l.kind}-${l.ref_id ?? i}`} data-testid="payout-line" style={{ display:'flex', gap:8, fontSize:13, padding:'5px 0', borderBottom:'1px solid var(--border)' }}>
            <span style={{ width:46, color:'var(--mut)' }}>{fiDate(l.at)}</span>
            <span style={{ flex:1, minWidth:0 }}>{l.kind === 'delivery' ? 'Delivered' : 'Sorted'} · {l.route_name} <span style={MUTED}>wk {l.iso_week}</span></span>
            <span style={{ fontWeight:600, color: l.price == null ? 'var(--amb)' : 'var(--tx)' }}>{l.price == null ? 'No price' : euro(l.price)}</span>
          </div>
        ))}
        {p.adjustments.map(a => (
          <div key={a.id} data-testid="payout-adjustment" style={{ display:'flex', gap:8, fontSize:13, padding:'5px 0', borderBottom:'1px solid var(--border)' }}>
            <span style={{ width:46, color:'var(--mut)' }}>{fiDate(a.created_at)}</span>
            <span style={{ flex:1, minWidth:0 }}>{a.note}</span>
            <span style={{ fontWeight:600, color: a.amount < 0 ? 'var(--red)' : 'var(--grn)' }}>{euro(a.amount)}</span>
            {editable && !p.paid && <button className="btn btn-ghost btn-sm" aria-label={`Remove adjustment ${a.note}`} style={{ padding:'0 6px' }} onClick={() => onRemoveAdjustment(a)}><i className="ti ti-x" /></button>}
          </div>
        ))}
        {p.lines.length === 0 && p.adjustments.length === 0 && <div style={MUTED}>Nothing this month.</div>}
        <div style={{ display:'flex', justifyContent:'space-between', fontSize:13, padding:'8px 0 0', fontWeight:700 }}>
          <span>Total (before taxes)</span><span>{euro(p.total)}</span>
        </div>
        {editable && !p.paid && <>
          <AdjustmentForm onAdd={(amount, note) => onAdjust(p, amount, note)} />
          <button className="btn btn-primary btn-sm" style={{ width:'100%', marginTop:10 }} onClick={() => onPaid(p)}><i className="ti ti-circle-check" /> Mark as paid</button>
        </>}
        {onPdf && <button className="btn btn-ghost btn-sm" style={{ width:'100%', marginTop:10 }} onClick={() => onPdf(p)}><i className="ti ti-file-type-pdf" /> PDF for {p.name}</button>}
        {p.paid && onUnlock && <button className="btn btn-ghost btn-sm" style={{ width:'100%', marginTop:10 }} onClick={() => onUnlock(p)}><i className="ti ti-lock-open" /> Unlock (mark unpaid)</button>}
      </div>}
    </div>
  );
}

// the owner's people for a month, with adjustments, mark paid and export (owner Reports -> Payouts)
export function OwnerPayouts() {
  const [month, setMonth] = useState('');
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => { if (month) api.getPayouts(month).then(setData).catch(e => setError(e?.error || 'Could not load payouts')); }, [month]);
  const act = async (call) => { setError(''); try { setData(await call()); } catch (e) { setError(e?.error || 'Could not save'); } };
  const total = data?.people.reduce((s, p) => s + p.total, 0) || 0;
  return (
    <div>
      <MonthSelect value={month} onChange={m => { setData(null); setMonth(m); }} />
      <div style={{ ...MUTED, marginBottom:12 }}>Each route delivered or sorted this month at the route's price (set it on the route's page). Totals are before taxes.</div>
      {error && <div style={{ color:'var(--red)', fontSize:13, marginBottom:10 }}>{error}</div>}
      {data && <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:12 }}>
        <div><div style={MUTED}>Total {monthName(data.month)}</div><div data-testid="payouts-month-total" style={{ fontWeight:700, fontSize:20 }}>{euro(total)}</div></div>
        <ExportButtons onCsv={() => downloadCsv(month).catch(() => setError('Could not export'))} onPdf={() => downloadPdf(month).catch(() => setError('Could not export'))} />
      </div>}
      {!data && !error && month && <div className="spinner" />}
      {data?.people.length === 0 && <div style={MUTED}>No routes delivered or sorted this month.</div>}
      {data?.people.map(p => <PersonPay key={p.user_id} person={p} editable onPdf={p => downloadPdf(month, null, p).catch(() => setError('Could not export'))}
        onAdjust={(p, amount, note) => act(() => api.addPayoutAdjustment({ month, user_id: p.user_id, amount, note }))}
        onRemoveAdjustment={a => confirm(`Remove "${a.note}"?`) && act(() => api.deletePayoutAdjustment(a.id))}
        onPaid={p => confirm(`Mark ${p.name}'s ${monthName(data.month)} as paid (${euro(p.total)})? It can't be changed afterwards.`) && act(() => api.markPaid(month, p.user_id))} />)}
    </div>
  );
}

// a rider's or sorter's own pay, per route owner they worked for
export function MyPay() {
  const [month, setMonth] = useState('');
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => { if (month) api.getMyPay(month).then(setData).catch(() => setData({ owners: [] })); }, [month]);
  return (
    <div className="screen">
      <div className="page-header"><h3>My pay</h3></div>
      <div style={{ padding:'0 22px 20px' }}>
        <MonthSelect value={month} onChange={m => { setData(null); setMonth(m); }} />
        <div style={{ display:'flex', alignItems:'flex-start', gap:10, marginBottom:12 }}>
          <div style={{ ...MUTED, flex:1 }}>The routes you delivered and sorted this month. Amounts are before taxes.</div>
          {data?.owners.length > 0 && <ExportButtons onPdf={() => { setError(''); downloadMyPdf(month).catch(() => setError('Could not export')); }} />}
        </div>
        {error && <div style={{ color:'var(--red)', fontSize:13, marginBottom:10 }}>{error}</div>}
        {!data && month && <div className="spinner" />}
        {data?.owners.length === 0 && <div style={MUTED}>Nothing this month yet.</div>}
        {data?.owners.map(o => <div key={o.owner_id}>
          {data.owners.length > 1 && <div className="section-label">{o.owner_name}</div>}
          <PersonPay person={{ ...o.pay, name: data.owners.length > 1 ? o.owner_name : monthName(data.month) }} open />
        </div>)}
      </div>
    </div>
  );
}
