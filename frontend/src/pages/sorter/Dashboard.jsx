import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import api from '../../services/api';
import InsertsCard from '../../components/InsertsCard';
import CompletedAt from '../../components/CompletedAt';
import SortingStatus, { hhmm, useSortingUpdates } from '../../components/SortingStatus';

// KAN-68: the sorter's routes this delivery week. For each: its insert list (product · pcs), Start sorting with an
// expected ready time, change that time, Mark sorted, and undo. Riders see the time count down.
const QUICK = [['+30 min', 30], ['+1 h', 60], ['+2 h', 120]];

// "19:30" today on this phone, or tomorrow when that time has passed
const atTime = hm => {
  const [h, m] = hm.split(':').map(Number);
  const d = new Date(); d.setHours(h, m, 0, 0);
  if (d.getTime() < Date.now() - 60000) d.setDate(d.getDate() + 1);
  return d;
};

function EtaPicker({ busy, onPick, onCancel, label }) {
  const [time, setTime] = useState('');
  return (
    <div data-testid="eta-picker" style={{ marginTop:10, padding:12, background:'var(--bg)', border:'1px solid var(--border)', borderRadius:12 }}>
      <div style={{ fontSize:12, color:'var(--mut)', marginBottom:8 }}>{label}</div>
      <div style={{ display:'flex', gap:8, marginBottom:8 }}>
        {QUICK.map(([t, min]) => (
          <button key={t} className="btn btn-ghost btn-sm" style={{ flex:1 }} disabled={busy} onClick={() => onPick(new Date(Date.now() + min * 60000))}>{t}</button>
        ))}
      </div>
      <div style={{ display:'flex', gap:8 }}>
        <input className="input" type="time" aria-label="Ready at" value={time} onChange={e => setTime(e.target.value)} style={{ flex:1 }} />
        <button className="btn btn-primary btn-sm" disabled={busy || !time} onClick={() => onPick(atTime(time))}>Set</button>
        <button className="btn btn-ghost btn-sm" disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

function RouteCard({ route, onChanged }) {
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const s = route.sorting;
  const run = async (call) => {
    setBusy(true);
    try { onChanged(route.id, (await call()).sorting); setPicking(false); }
    catch (e) { alert(e?.error || 'Could not save'); }
    finally { setBusy(false); }
  };
  const pick = eta => run(() => (s ? api.setSortingEta(route.id, eta.toISOString()) : api.startSorting(route.id, eta.toISOString())));

  return (
    <div className="card" data-testid="sort-route" style={{ marginBottom:14 }}>
      <div style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-start', gap:8, marginBottom:6 }}>
        <div style={{ fontSize:17, fontWeight:700 }}>{route.name}</div>
        {route.no_inserts && <span className="badge badge-no_inserts">Insert not available</span>}
      </div>
      <SortingStatus sorting={s} style={{ marginBottom: route.completed_at ? 4 : 10 }} />
      <CompletedAt route={route} always label="Last completed: " style={{ display:'block', marginBottom:10 }} />
      {route.inserts ? <InsertsCard list={route.inserts} /> : <div style={{ fontSize:12, color:'var(--mut)', marginBottom:8 }}>No insert list published for this week yet.</div>}
      {!s && !picking && <div style={{ display:'flex', gap:8 }}>
        <button className="btn btn-primary btn-sm" style={{ flex:2 }} onClick={() => setPicking(true)}><i className="ti ti-player-play" /> Start sorting</button>
        <button className="btn btn-ghost btn-sm" style={{ flex:1 }} disabled={busy} onClick={() => run(() => api.markSorted(route.id))}>Mark sorted</button>
      </div>}
      {s?.status === 'sorting' && !picking && <div style={{ display:'flex', gap:8 }}>
        <button className="btn btn-primary btn-sm" style={{ flex:2 }} disabled={busy} onClick={() => run(() => api.markSorted(route.id))}><i className="ti ti-circle-check" /> Mark sorted</button>
        <button className="btn btn-ghost btn-sm" style={{ flex:1 }} onClick={() => setPicking(true)}>Change time</button>
      </div>}
      {s?.status === 'ready' && <button className="btn btn-ghost btn-sm" style={{ width:'100%' }} disabled={busy}
        onClick={() => confirm('Undo "sorted"? The route goes back to sorting.') && run(() => api.undoSorted(route.id))}><i className="ti ti-arrow-back-up" /> Undo sorted</button>}
      {picking && <EtaPicker busy={busy} onPick={pick} onCancel={() => setPicking(false)}
        label={s ? `Ready at ${s.eta ? hhmm(s.eta) : '—'}. New ready time:` : 'When will this route be ready?'} />}
    </div>
  );
}

export default function SorterDashboard() {
  const { user } = useAuth();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  const load = () => api.getSorting().then(d => { setData(d); setError(''); }).catch(e => setError(e?.error || 'Could not load your routes'));
  useEffect(() => { load(); }, []);

  const setSorting = useCallback((route_id, sorting) =>
    setData(d => d && { ...d, routes: d.routes.map(r => r.id === route_id ? { ...r, sorting } : r) }), []);
  useSortingUpdates(useCallback(m => setSorting(m.route_id, m.sorting), [setSorting]), (data?.routes || []).map(r => r.id));

  return (
    <div className="screen">
      <div className="page-header">
        <div>
          <p style={{ fontSize:12, color:'rgba(255,255,255,0.75)', margin:0 }}>Sorting{user?.acting_owner ? ' · route owner' : ''}{data ? ` · week ${data.week.iso_week}` : ''}</p>
          <h2 style={{ fontSize:20, color:'#fff' }}>{user?.name}</h2>
        </div>
      </div>
      <div style={{ padding:'0 22px 20px' }}>
        {error && <div style={{ color:'var(--red)', fontSize:13, marginBottom:12 }}>{error}</div>}
        {!data && !error && <div className="spinner" />}
        {data && <div className="section-label">Your routes ({data.routes.length})</div>}
        {data?.routes.length === 0 && <div style={{ color:'var(--mut)', fontSize:13 }}>No routes to sort yet. Your route owner assigns them to you.</div>}
        {data?.routes.map(r => <RouteCard key={r.id} route={r} onChanged={setSorting} />)}
      </div>
    </div>
  );
}
