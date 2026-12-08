import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../../services/api';
import { ReportsNav } from './Reports';

// KAN-67: every insert paper read with Claude (who, when, which route, the cost) and the lists the owners published.

const when = d => new Date(d).toLocaleString('en-FI', { day:'numeric', month:'short', hour:'2-digit', minute:'2-digit', timeZone:'Europe/Helsinki' });
const usd = n => `$${n.toFixed(n < 1 ? 3 : 2)}`;
const MUTED = { color:'var(--mut)' };
const COLUMNS = [['When', '1.1fr'], ['Route owner', '1.2fr'], ['Route', '1.5fr'], ['Tokens in / out', '1fr'], ['Cost', '0.6fr']];
const GRID = { display:'grid', gridTemplateColumns: COLUMNS.map(([, w]) => w).join(' '), gap:10, alignItems:'center', padding:'10px 14px' };
const thisMonth = d => { const a = new Date(d), b = new Date(); return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth(); };

export default function InsertsReport() {
  const navigate = useNavigate();
  const [usage, setUsage] = useState([]);
  const [lists, setLists] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    Promise.all([api.getInsertUsage(), api.getInserts()])
      .then(([u, d]) => { setUsage(u); setLists(d.lists || []); })
      .catch(e => setError(e?.error || 'Could not load the report')).finally(() => setLoading(false));
  }, []);

  const month = usage.filter(u => thisMonth(u.at));
  const published = lists.filter(l => l.status === 'published');

  return (
    <div className="screen">
      <div className="page-header">
        <button className="back-btn" onClick={() => navigate('/admin/reports')}><i className="ti ti-arrow-left" /></button>
        <h3>Insert lists</h3>
        <div style={{ width:30 }} />
      </div>
      <div style={{ padding:'0 22px 20px' }}>
        <ReportsNav />
        {loading && <div className="spinner" />}
        {error && <div style={{ color:'var(--red)', fontSize:13, marginBottom:12 }}><i className="ti ti-alert-triangle" /> {error}</div>}
        {!loading && !error && <>
          <div className="admin-narrow" style={{ display:'flex', gap:10, marginBottom:14 }}>
            {[['Papers read this month', month.length], ['Cost this month', usd(month.reduce((s, u) => s + u.cost_usd, 0))], ['Lists published', published.length]].map(([label, v]) => (
              <div key={label} className="card" style={{ flex:1, textAlign:'center', padding:'10px 6px' }}>
                <div style={{ fontSize:18, fontWeight:700 }}>{v}</div><div style={{ fontSize:11, ...MUTED }}>{label}</div>
              </div>
            ))}
          </div>

          <div className="section-label">Papers read ({usage.length}, last 12 months)</div>
          <div style={{ background:'var(--card)', border:'1px solid var(--border)', borderRadius:16, overflowX:'auto', marginBottom:18 }}>
            <div style={{ minWidth:640 }}>
              <div style={{ ...GRID, background:'var(--el)', fontSize:10, fontWeight:600, color:'var(--mut)', textTransform:'uppercase', letterSpacing:'0.06em' }}>
                {COLUMNS.map(([label]) => <span key={label}>{label}</span>)}
              </div>
              {usage.map(u => (
                <div key={u.id} data-testid="usage-row" style={{ ...GRID, fontSize:12, borderTop:'1px solid var(--border)' }}>
                  <span>{when(u.at)}</span>
                  <span>{u.owner_name || '—'}</span>
                  <span style={u.route_name ? null : MUTED}>{u.route_name || (u.ok ? 'No route matched' : 'Not read')}</span>
                  <span style={MUTED}>{u.input_tokens.toLocaleString('en-FI')} / {u.output_tokens.toLocaleString('en-FI')}</span>
                  <span>{usd(u.cost_usd)}</span>
                </div>
              ))}
              {usage.length === 0 && <div style={{ textAlign:'center', ...MUTED, fontSize:13, padding:'16px 12px', borderTop:'1px solid var(--border)' }}>No papers read yet</div>}
            </div>
          </div>

          <div className="section-label">Published lists</div>
          {published.map(l => (
            <div key={l.id} className="card" style={{ display:'flex', gap:10, alignItems:'center', marginBottom:8, fontSize:13 }}>
              <span style={{ flex:1, minWidth:0 }}><b>{l.route_name || '—'}</b><br /><span style={{ ...MUTED, fontSize:12 }}>{l.owner_name} · Week {l.iso_week}, {l.iso_year}</span></span>
              <span className="badge badge-completed" style={{ fontSize:10 }}>{l.item_count} items</span>
            </div>
          ))}
          {published.length === 0 && <div style={{ ...MUTED, fontSize:13 }}>No lists published yet</div>}
        </>}
      </div>
    </div>
  );
}
