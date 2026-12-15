import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useSocket } from '../../context/SocketContext';
import api from '../../services/api';
import RouteStatusTiles, { STATUSES, routeStatus } from '../../components/RouteStatusTiles';
import RouteTable, { ViewToggle } from '../../components/RouteTable';
import ComplaintCard from '../../components/ComplaintCard';
import SortingStatus, { useSortingMap } from '../../components/SortingStatus';
import { WithCompletedAt } from '../../components/CompletedAt';

export default function RiderDashboard() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const socket = useSocket();
  const [routes, setRoutes] = useState([]);
  const [complaints, setComplaints] = useState([]);
  const [busyId, setBusyId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState(null);
  const [view, setView] = useState('cards');
  const sortingMap = useSortingMap();   // KAN-68: when each route's bundle will be ready, live

  useEffect(() => {
    const load = () => {
      api.getComplaints().then(setComplaints).catch(() => {});
      return api.getRoutes().then(setRoutes).catch(() => {}).finally(() => setLoading(false));
    };
    load();
    const t = setInterval(load, 10000);
    return () => clearInterval(t);
  }, []);

  // a new complaint from the route owner shows up straight away (the 10 s refresh would also catch it)
  const loadComplaints = () => api.getComplaints().then(setComplaints).catch(() => {});
  useEffect(() => {
    if (!socket) return;
    const events = ['complaint:created', 'complaint:deleted', 'complaint:resolved']; // resolved: the owner may close it
    events.forEach(e => socket.on(e, loadComplaints));
    return () => events.forEach(e => socket.off(e, loadComplaints));
  }, [socket]);

  // Accept, then Mark as done
  const advance = call => async c => {
    setBusyId(c.id);
    try { await call(c.id); } catch (err) { alert(err.error || 'Could not update the complaint'); }
    finally { setBusyId(null); loadComplaints(); }
  };

  // resolved ones are finished: only the route owner still sees them
  const openComplaints = complaints.filter(c => c.status !== 'resolved');

  const visibleRoutes = statusFilter ? routes.filter(r => routeStatus(r) === statusFilter) : routes;

  return (
    <div className="screen">
      <div className="page-header">
        <div>
          <p style={{ fontSize:12, color:'rgba(255,255,255,0.75)', margin:0 }}>Rider dashboard{user?.acting_owner ? ' · route owner' : ''}</p>
          <h2 style={{ fontSize:20, color:'#fff' }}>{user?.name}</h2>
        </div>
        <div style={{ width:44, height:44, borderRadius:22, background:'#fff', display:'flex', alignItems:'center', justifyContent:'center', color:'var(--pr)', fontWeight:700, fontSize:18 }}>
          {user?.name?.[0]}
        </div>
      </div>

      <div style={{ padding:'0 22px 20px' }}>

      {openComplaints.length > 0 && <>
        <div className="section-label" style={{ color:'var(--red)' }}>
          <i className="ti ti-alert-triangle" /> Missed deliveries ({openComplaints.length})
        </div>
        {openComplaints.map(c => <ComplaintCard key={c.id} complaint={c} busy={busyId === c.id}
          onAccept={advance(api.acceptComplaint)} onResolve={advance(api.resolveComplaint)} />)}
        <div style={{ marginBottom:10 }} />
      </>}

      <div className="section-label">Route status</div>
      <RouteStatusTiles routes={routes} value={statusFilter} onChange={setStatusFilter} />

      <div className="section-label" style={{ marginTop:10 }}>{user?.acting_owner ? 'Your Routes' : 'Your Assigned Routes'}{statusFilter ? ' · filtered' : ''}</div>

      <ViewToggle value={view} onChange={setView} />
      {loading && <div className="spinner" />}
      {view === 'list' && !loading && <RouteTable routes={visibleRoutes} role="rider" onRowClick={r => navigate(`/rider/navigate/${r.id}`)} emptyText={statusFilter ? 'No routes with this status' : 'No routes assigned yet'} />}

      {view === 'cards' && visibleRoutes.map(r => {
        const mbox = 0; // would need stop details — shown as total for now
        const done = r.delivered_count || 0;
        const total = r.stop_count || 0;
        const pct = total ? Math.round(done/total*100) : 0;

        return (
          <div key={r.id} className="card" style={{ marginBottom:16, border:'1.5px solid var(--pr)44' }}>
            <div style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-start', marginBottom:14 }}>
              <div>
                <div style={{ color:'var(--pl)', fontSize:11, fontWeight:600, textTransform:'uppercase', letterSpacing:'0.06em' }}>Assigned route</div>
                <div style={{ fontSize:20, fontWeight:700, marginTop:3 }}>{r.name}</div>
                <SortingStatus sorting={sortingMap[r.id]?.sorting} hasSorter={!!sortingMap[r.id]?.has_sorter} style={{ marginTop:6 }} />
              </div>
              <WithCompletedAt route={r}>
                <span className={`badge badge-${routeStatus(r)}`}>
                  {STATUSES.find(x => x.key === routeStatus(r))?.label}
                </span>
              </WithCompletedAt>
            </div>

            <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:10, marginBottom:16 }}>
              {[
                { icon:'ti-mailbox', label:'Total stops', val:total },
                { icon:'ti-check', label:'Delivered', val:done },
              ].map(s => (
                <div key={s.label} style={{ background:'var(--bg)', borderRadius:14, padding:12, border:'1px solid var(--border)' }}>
                  <i className={`ti ${s.icon}`} style={{ fontSize:20, color:'var(--pl)', display:'block', marginBottom:4 }} />
                  <div style={{ color:'var(--mut)', fontSize:11 }}>{s.label}</div>
                  <div style={{ fontSize:16, fontWeight:700 }}>{s.val}</div>
                </div>
              ))}
            </div>

            {/* Progress bar */}
            {(r.status === 'ongoing' || r.status === 'paused') && (
              <div style={{ marginBottom:14 }}>
                <div style={{ display:'flex', justifyContent:'space-between', fontSize:12, color:'var(--mut)', marginBottom:6 }}>
                  <span>Progress</span><span style={{ color:'var(--grn)', fontWeight:700 }}>{pct}%</span>
                </div>
                <div style={{ height:6, background:'var(--el)', borderRadius:3 }}>
                  <div style={{ height:'100%', width:`${pct}%`, background:'var(--grn)', borderRadius:3, transition:'width 0.5s' }} />
                </div>
              </div>
            )}

            <button className="btn btn-green" onClick={() => navigate(`/rider/navigate/${r.id}`)}>
              <i className="ti ti-player-play" style={{ fontSize:18 }} />
              {r.status === 'ongoing' || r.status === 'paused' ? 'Continue Route' : 'Start Route'}
            </button>
          </div>
        );
      })}

      {view === 'cards' && !loading && visibleRoutes.length === 0 && (
        <div style={{ textAlign:'center', color:'var(--mut)', paddingTop:60 }}>
          <i className="ti ti-calendar-off" style={{ fontSize:48, display:'block', marginBottom:12 }} />
          {statusFilter ? 'No routes with this status' : user?.acting_owner ? 'You have no routes yet' : <>No routes assigned yet<br/><span style={{ fontSize:13 }}>Contact your admin</span></>}
        </div>
      )}

      <div className="card" style={{ marginTop:16 }}>
        <div className="section-label" style={{ marginBottom:10 }}>How delivery works</div>
        {[
          ['ti-current-location', '#4285F4', 'Mailboxes auto-detect', 'GPS marks delivered when you ride within 20m'],
          ['ti-building',         'var(--apt)', 'Apartments pause the app', 'Tap Delivered button after going inside'],
          ['ti-rosette-discount-check', 'var(--grn)', 'No tapping for mailboxes', 'Just keep riding — it tracks automatically'],
        ].map(([ic, col, t, s]) => (
          <div key={t} style={{ display:'flex', gap:11, marginBottom:10, alignItems:'flex-start' }}>
            <i className={`ti ${ic}`} style={{ fontSize:18, color:col, flexShrink:0, marginTop:1 }} />
            <div>
              <div style={{ fontSize:13, fontWeight:600 }}>{t}</div>
              <div style={{ color:'var(--mut)', fontSize:12 }}>{s}</div>
            </div>
          </div>
        ))}
      </div>
      </div>
    </div>
  );
}
