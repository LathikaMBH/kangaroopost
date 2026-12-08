import { useState } from 'react';

// KAN-67: this week's inserts for the rider's route, product and pcs only. Collapsed until tapped.
export default function InsertsCard({ list }) {
  const [open, setOpen] = useState(false);
  if (!list?.items?.length) return null;
  const date = list.distribution_date && new Date(`${list.distribution_date}T12:00:00Z`).toLocaleDateString('fi-FI', { weekday:'short', day:'numeric', month:'numeric', timeZone:'UTC' });
  return (
    <div data-testid="inserts-card" style={{ background:'var(--card)', borderRadius:14, border:'1px solid var(--border)', marginBottom:8 }}>
      <button onClick={() => setOpen(o => !o)} aria-expanded={open}
        style={{ width:'100%', display:'flex', alignItems:'center', gap:8, padding:'9px 12px', background:'none', border:'none', color:'var(--tx)', fontSize:13, fontWeight:700, cursor:'pointer' }}>
        <i className="ti ti-news" style={{ fontSize:16, color:'var(--pl)' }} />
        <span style={{ flex:1, textAlign:'left' }}>This week's inserts ({list.items.length}){date ? ` · ${date}` : ''}</span>
        <i className={`ti ti-chevron-${open ? 'up' : 'down'}`} />
      </button>
      {open && <div style={{ maxHeight:180, overflowY:'auto', padding:'0 12px 8px' }}>
        {list.items.map((it, i) => (
          <div key={i} data-testid="inserts-item" style={{ display:'flex', gap:10, fontSize:13, padding:'6px 0', borderTop:'1px solid var(--border)' }}>
            <span style={{ flex:1, minWidth:0 }}>{it.product}</span><span style={{ fontWeight:700 }}>{it.pcs ?? '—'}</span>
          </div>
        ))}
      </div>}
    </div>
  );
}
