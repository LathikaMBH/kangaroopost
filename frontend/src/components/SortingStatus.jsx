import { useCallback, useEffect, useState } from 'react';
import { useSocket } from '../context/SocketContext';
import api from '../services/api';

// KAN-68: a route's sorting this delivery week, for riders, owners, sorters and admin.
//   none                 -> "Not started" (or nothing when the route has no sorter)
//   sorting, eta ahead   -> "Ready in 24 min"            (counts down)
//   sorting, eta passed  -> "Sorting is late (expected 19:30)"
//   ready                -> "Ready ✓ since 19:12"
export const hhmm = t => new Date(t).toLocaleTimeString('fi-FI', { hour:'2-digit', minute:'2-digit', timeZone:'Europe/Helsinki' });

const inText = ms => {
  const min = Math.max(1, Math.round(ms / 60000));
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')} min`;
};

export function sortingState(sorting, now = Date.now()) {
  if (!sorting) return { key:'none', text:'Not started', color:'var(--mut)', icon:'ti-clock' };
  if (sorting.status === 'ready') return { key:'ready', text:`Ready ✓ since ${hhmm(sorting.ready_at)}`, color:'var(--grn)', icon:'ti-circle-check' };
  if (!sorting.eta) return { key:'sorting', text:'Sorting', color:'var(--apt)', icon:'ti-hourglass' };
  const left = new Date(sorting.eta).getTime() - now;
  return left > 0
    ? { key:'sorting', text:`Ready in ${inText(left)}`, sub:`at ${hhmm(sorting.eta)}`, color:'var(--apt)', icon:'ti-hourglass' }
    : { key:'late', text:`Sorting is late (expected ${hhmm(sorting.eta)})`, color:'var(--red)', icon:'ti-alert-triangle' };
}

// re-renders every 20 s so a countdown stays current
export function useNow(ms = 20000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(t); }, [ms]);
  return now;
}

// calls onUpdate({ route_id, sorting }) for every sorting change the server sends (the user's own routes, or the rooms
// of routes joined with join:route)
export function useSortingUpdates(onUpdate, routeIds = []) {
  const socket = useSocket();
  const key = routeIds.join(',');
  useEffect(() => {
    if (!socket) return;
    routeIds.forEach(id => socket.emit('join:route', id));
    socket.on('sorting:update', onUpdate);
    return () => socket.off('sorting:update', onUpdate);
  }, [socket, key]);
}

// this week's sorting of every route the user sees: { [route_id]: { sorting, has_sorter } }, kept live
export function useSortingMap() {
  const [map, setMap] = useState({});
  useEffect(() => {
    api.getSorting().then(d => setMap(Object.fromEntries(d.routes.map(r => [r.id, { sorting: r.sorting, has_sorter: r.has_sorter }])))).catch(() => {});
  }, []);
  const ids = Object.keys(map).map(Number);
  useSortingUpdates(useCallback(m => setMap(prev => ({ ...prev, [m.route_id]: { has_sorter: true, ...prev[m.route_id], sorting: m.sorting } })), []), ids);
  return map;
}

// a small coloured line; hidden when nobody sorts the route and nothing was started
export default function SortingStatus({ sorting, hasSorter = true, style }) {
  const now = useNow();
  if (!sorting && !hasSorter) return null;
  const s = sortingState(sorting, now);
  return (
    <div data-testid="sorting-status" data-state={s.key} style={{ display:'flex', alignItems:'center', gap:6, fontSize:13, fontWeight:600, color:s.color, ...style }}>
      <i className={`ti ${s.icon}`} style={{ fontSize:15 }} />
      <span>{s.text}</span>{s.sub && <span style={{ fontWeight:400, color:'var(--mut)' }}>{s.sub}</span>}
    </div>
  );
}
