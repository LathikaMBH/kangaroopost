import { useState, useEffect, useRef } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import api from '../../services/api';
import { TrashIcon, PlusIcon, PinIcon, DELETE_BTN, LOCATE_BTN } from '../../components/RowActions';
import MapCanvas, { MapFocus, MapFitBounds, CircleMarker, DotMarker, RouteLine } from '../../components/GoogleMapView';
import useRoadPath from '../../services/useRoadPath';
import { MODE_WARNING } from '../../services/roads';
import useDirections, { directionsUrl } from '../../services/useDirections';
import SortingStatus, { useSortingUpdates } from '../../components/SortingStatus';

const formatDistance = m => (m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`);

// base: '/owner' (route owners). The page is shared, so every link is built from it.
export default function RouteDetail({ base = '/owner' }) {
  const { id } = useParams();
  const navigate = useNavigate();
  const [route, setRoute] = useState(null);
  const [riders, setRiders] = useState([]);
  const [sorters, setSorters] = useState([]);      // KAN-68: the owner's sorters, and this route's sorting this week
  const [sorting, setSorting] = useState(null);
  const [sorterError, setSorterError] = useState('');
  const [prices, setPrices] = useState(null);       // KAN-69: { delivery_price, sorting_price } being edited
  const [priceMsg, setPriceMsg] = useState('');
  const [error, setError] = useState('');
  const [assignError, setAssignError] = useState('');
  const [stopError, setStopError] = useState('');
  const [locateStop, setLocateStop] = useState(null);
  const [locateNonce, setLocateNonce] = useState(0);
  const [showMap, setShowMap] = useState(false);
  const mapCardRef = useRef(null);
  const routeMapRef = useRef(null);

  const locate = stop => { setLocateStop(stop); setLocateNonce(n => n + 1); };

  // draws the already-saved road path (never asks Google for a new one just to view the route)
  const road = useRoadPath({ routeId: id, stops: route?.stops || [], saved: route?.road_path, canSave: false, enabled: Boolean(route?.road_path) });

  // road directions from the owner's current location to the located stop (asked again on every locate click)
  const directions = useDirections(locateStop, locateNonce);

  // scroll the map card into view every time a stop is located (nonce changes even on
  // re-clicking the same stop), so it's visible even if the clicked stop is far below
  // the map's position in the list
  useEffect(() => {
    if (locateStop && mapCardRef.current) mapCardRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [locateNonce]);

  useEffect(() => {
    if (showMap && routeMapRef.current) routeMapRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [showMap]);

  useEffect(() => {
    setError('');
    api.getRoute(id).then(setRoute).catch(e => setError(e?.error || 'Could not load this route'));
    api.getRiders().then(setRiders).catch(() => setRiders([]));
    api.getSorters().then(setSorters).catch(() => setSorters([]));
    api.getRouteSorting(id).then(s => setSorting(s.sorting)).catch(() => {});
  }, [id]);

  useSortingUpdates(m => { if (String(m.route_id) === String(id)) setSorting(m.sorting); }, [id]);

  const toggleSorter = async (sorterId, on) => {
    setSorterError('');
    const ids = new Set(route.sorter_ids || []);
    on ? ids.add(sorterId) : ids.delete(sorterId);
    try { setRoute({ ...route, ...(await api.setRouteSorters(id, [...ids])) }); }
    catch (e) { setSorterError(e?.error || 'Could not change the sorters'); }
  };

  const assign = async (rider_id) => {
    setAssignError('');
    try {
      await api.assignRoute(id, rider_id === '' ? null : Number(rider_id));
      setRoute(await api.getRoute(id));
    } catch (e) { setAssignError(e?.error || 'Could not assign the rider'); }
  };

  const deleteStop = async (stop, index) => {
    if (!confirm(`Delete stop ${index + 1} (${stop.address})?`)) return;
    setStopError('');
    try {
      await api.deleteStop(stop.id);
      setRoute(await api.getRoute(id));
    } catch (e) { setStopError(e?.error || 'Could not delete the stop'); }
  };

  const back = () => navigate(`${base}/routes`);

  if (error) return (
    <div className="screen">
      <div className="page-header">
        <button className="back-btn" onClick={back}><i className="ti ti-arrow-left" /></button>
        <h3>Route</h3><div style={{ width:30 }} />
      </div>
      <div style={{ padding:'0 22px', textAlign:'center', color:'var(--mut)', paddingTop:40 }}>{error}</div>
    </div>
  );

  if (!route) return <div className="spinner" style={{ marginTop:80 }} />;

  const mbox = route.stops?.filter(s=>s.type==='mailbox').length || 0;
  const apt  = route.stops?.filter(s=>s.type==='apartment').length || 0;
  const done = route.stops?.filter(s=>s.delivered).length || 0;
  const inProgress = route.status === 'ongoing' || route.status === 'paused';
  const stopCount = route.stops?.length || 0;

  // "+" between two stops (position = where the new stop will sit: 1 = first ... n+1 = last)
  const insertGap = position => {
    const label = position === 1 ? 'Add a stop at the start'
      : position === stopCount + 1 ? 'Add a stop at the end'
      : `Add a stop between stop ${position - 1} and stop ${position}`;
    return (
      <div style={{ display:'flex', alignItems:'center', gap:8, height:26 }}>
        <div style={{ flex:1, height:1, background:'var(--border)' }} />
        <button title={label} aria-label={label} onClick={() => navigate(`${base}/routes/${id}/edit?insert=${position}`)}
          style={{ width:22, height:22, borderRadius:11, border:'1px solid var(--pr)', background:'var(--card)', color:'var(--pl)', display:'flex', alignItems:'center', justifyContent:'center', cursor:'pointer', padding:0, flexShrink:0 }}>
          <PlusIcon size={12} />
        </button>
        <div style={{ flex:1, height:1, background:'var(--border)' }} />
      </div>
    );
  };

  return (
    <div className="screen">
      <div className="page-header">
        <button className="back-btn" onClick={back}><i className="ti ti-arrow-left" /></button>
        <h3>{route.name}</h3>
        <button className="btn btn-ghost btn-sm" onClick={() => navigate(`${base}/routes/${id}/edit`)}>
          <i className="ti ti-edit" style={{ fontSize:14 }} /> Edit
        </button>
      </div>

      <div style={{ padding:'0 22px' }}>
        {/* Stats */}
        <div style={{ display:'grid', gridTemplateColumns:'repeat(4,1fr)', gap:10, marginBottom:20 }}>
          <div className="stat-card"><div className="stat-val" style={{ color:'var(--grn)', fontSize:22 }}>{done}</div><div className="stat-lbl">Delivered</div></div>
          <div className="stat-card"><div className="stat-val" style={{ color:'var(--pl)', fontSize:22 }}>{mbox}</div><div className="stat-lbl">Mailboxes</div></div>
          <div className="stat-card"><div className="stat-val" style={{ color:'var(--apt)', fontSize:22 }}>{apt}</div><div className="stat-lbl">Apartments</div></div>
          <button className="stat-card" disabled={stopCount === 0} onClick={() => setShowMap(v => !v)}
            style={{ cursor: stopCount === 0 ? 'default' : 'pointer', opacity: stopCount === 0 ? 0.5 : 1, fontFamily:'inherit',
              borderColor: showMap ? 'var(--pr)' : 'var(--border)' }}>
            <i className="ti ti-map-2" style={{ fontSize:22, color: showMap ? 'var(--pr)' : 'var(--pl)' }} />
            <div className="stat-lbl">Map</div>
          </button>
        </div>

        {/* Route map */}
        {showMap && stopCount > 0 && (
          <div ref={routeMapRef} className="card" style={{ marginBottom:16, padding:0, overflow:'hidden', scrollMarginTop:16 }}>
            <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', padding:'10px 14px', borderBottom:'1px solid var(--border)' }}>
              <div style={{ color:'var(--tx)', fontSize:13, fontWeight:600 }}>Route map</div>
              <button className="btn btn-ghost btn-sm" style={{ flexShrink:0, padding:'4px 8px' }} onClick={() => setShowMap(false)}>
                <i className="ti ti-x" style={{ fontSize:14 }} />
              </button>
            </div>
            <div style={{ height:220 }}>
              <MapCanvas center={[route.stops[0].lat, route.stops[0].lng]} zoom={14}>
                <MapFitBounds positions={route.stops.map(s => [s.lat, s.lng])} />
                {road.legs
                  ? <RouteLine path={road.legs.flat()} color="#6D3FE0" weight={4} opacity={0.85} />
                  : stopCount >= 2 && <RouteLine path={route.stops.map(s => [s.lat, s.lng])} color="#6D3FE0" weight={3} opacity={0.6} dashed />}
                {route.stops.map((s, i) => (
                  <CircleMarker key={s.id} position={[s.lat, s.lng]}
                    color={s.delivered ? '#1C9A54' : s.type === 'apartment' ? '#B5720A' : '#6D3FE0'}
                    label={s.delivered ? '✓' : i + 1} size={26} onClick={() => locate(s)} />
                ))}
              </MapCanvas>
            </div>
            {route.road_path && road.status === 'loading' && (
              <div style={{ padding:'6px 14px', fontSize:10.5, color:'var(--mut)' }}>Loading the road route…</div>
            )}
            {road.legs && MODE_WARNING && (
              <div style={{ padding:'6px 14px', fontSize:10, lineHeight:1.4, color:'var(--mut)' }}>{MODE_WARNING}</div>
            )}
          </div>
        )}

        {/* Assign rider */}
        <div className="card" style={{ marginBottom:16 }}>
          <div className="label" style={{ marginBottom:8 }}>Assigned rider</div>
          <select className="input" value={route.rider_id || ''} onChange={e => assign(e.target.value)}
            style={{ appearance:'auto' }}>
            <option value="">— Unassigned —</option>
            {riders.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
          {assignError && <div style={{ color:'var(--red)', fontSize:13, marginTop:8 }}>{assignError}</div>}
          {riders.length === 0 && (
            <div style={{ color:'var(--mut)', fontSize:12, marginTop:8 }}>
              You have no riders yet. <span style={{ color:'var(--pl)', cursor:'pointer' }} onClick={() => navigate(`${base}/riders`)}>Add a rider</span> to assign this route.
            </div>
          )}
        </div>

        {/* KAN-69: what the rider and the sorter are paid for this route each week */}
        <div className="card" data-testid="route-prices" style={{ marginBottom:16 }}>
          <div className="label" style={{ marginBottom:8 }}>Prices per week (€, before taxes)</div>
          {(() => {
            const p = prices || { delivery_price: route.delivery_price ?? '', sorting_price: route.sorting_price ?? '' };
            const edit = (k, v) => { setPriceMsg(''); setPrices({ ...p, [k]: v }); };
            const save = async () => {
              try { setRoute({ ...route, ...(await api.setRoutePrices(id, p)) }); setPrices(null); setPriceMsg('Saved. Weeks already delivered or sorted keep their price.'); }
              catch (e) { setPriceMsg(e?.error || 'Could not save the prices'); }
            };
            return <>
              <div style={{ display:'flex', gap:10 }}>
                <label style={{ flex:1, fontSize:12, color:'var(--mut)' }}>Delivery
                  <input className="input" aria-label="Delivery price" inputMode="decimal" placeholder="e.g. 45" value={String(p.delivery_price).replace('.', ',')} onChange={e => edit('delivery_price', e.target.value)} />
                </label>
                <label style={{ flex:1, fontSize:12, color:'var(--mut)' }}>Sorting
                  <input className="input" aria-label="Sorting price" inputMode="decimal" placeholder="e.g. 15" value={String(p.sorting_price).replace('.', ',')} onChange={e => edit('sorting_price', e.target.value)} />
                </label>
              </div>
              {prices && <button className="btn btn-primary btn-sm" style={{ width:'100%', marginTop:10 }} onClick={save}>Save prices</button>}
              {priceMsg && <div style={{ fontSize:12, marginTop:8, color: priceMsg.startsWith('Saved') ? 'var(--grn)' : 'var(--red)' }}>{priceMsg}</div>}
            </>;
          })()}
        </div>

        {/* KAN-68: who sorts this route, and its sorting this week */}
        <div className="card" data-testid="route-sorters" style={{ marginBottom:16 }}>
          <div className="label" style={{ marginBottom:8 }}>Sorters</div>
          {sorters.map(s => (
            <label key={s.id} style={{ display:'flex', alignItems:'center', gap:10, fontSize:14, padding:'5px 0', cursor:'pointer' }}>
              <input type="checkbox" checked={(route.sorter_ids || []).includes(s.id)} onChange={e => toggleSorter(s.id, e.target.checked)} />
              <span>{s.name}{s.kind === 'owner' ? ' (you)' : ''}</span>
            </label>
          ))}
          {sorters.length === 0 && (
            <div style={{ color:'var(--mut)', fontSize:12 }}>
              No sorters yet. <span style={{ color:'var(--pl)', cursor:'pointer' }} onClick={() => navigate(`${base}/sorters`)}>Add a sorter</span> to have this route sorted.
            </div>
          )}
          {sorterError && <div style={{ color:'var(--red)', fontSize:13, marginTop:8 }}>{sorterError}</div>}
          <SortingStatus sorting={sorting} hasSorter={(route.sorter_ids || []).length > 0} style={{ marginTop:10 }} />
        </div>

        {/* Locate a single stop on the map */}
        {locateStop && (
          <div ref={mapCardRef} className="card" style={{ marginBottom:16, padding:0, overflow:'hidden', scrollMarginTop:16 }}>
            <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', padding:'10px 14px', borderBottom:'1px solid var(--border)' }}>
              <div style={{ minWidth:0 }}>
                <div style={{ color:'var(--tx)', fontSize:13, fontWeight:500, whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis' }}>{locateStop.address}</div>
                <div style={{ color:'var(--mut)', fontSize:11 }}>{locateStop.lat.toFixed(5)}°, {locateStop.lng.toFixed(5)}°</div>
              </div>
              <button className="btn btn-ghost btn-sm" style={{ flexShrink:0, padding:'4px 8px' }} onClick={() => setLocateStop(null)}>
                <i className="ti ti-x" style={{ fontSize:14 }} />
              </button>
            </div>
            <div style={{ height:260 }}>
              <MapCanvas center={[locateStop.lat, locateStop.lng]} zoom={17}>
                {directions.origin
                  ? <MapFitBounds positions={[directions.origin, locateStop]} />
                  : <MapFocus target={[locateStop.lat, locateStop.lng]} zoom={17} />}
                {directions.path && (
                  <RouteLine path={directions.path} color="#4285F4" weight={directions.status === 'ready' ? 5 : 3}
                    opacity={directions.status === 'ready' ? 0.85 : 0.6} dashed={directions.status !== 'ready'} />
                )}
                {directions.origin && <DotMarker position={directions.origin} />}
                <CircleMarker position={[locateStop.lat, locateStop.lng]} color="#E11D48" size={36} label={<PinIcon size={16} />} />
              </MapCanvas>
            </div>
            <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', gap:10, padding:'8px 14px', fontSize:11.5, color:'var(--mut)' }}>
              <span style={{ minWidth:0 }}>
                {directions.status === 'locating' && 'Finding your location…'}
                {directions.status === 'loading' && 'Loading directions…'}
                {directions.status === 'ready' && <>Directions from your location · <b style={{ color:'var(--tx)' }}>{formatDistance(directions.meters)}</b></>}
                {directions.status === 'straight' && 'No road route found, showing a straight line from your location.'}
                {directions.status === 'no-location' && 'Allow location access to see directions from where you are.'}
              </span>
              <a className="btn btn-ghost btn-sm" href={directionsUrl(locateStop)} target="_blank" rel="noopener noreferrer"
                style={{ flexShrink:0, padding:'4px 8px', fontSize:12, gap:4, textDecoration:'none' }}>
                <i className="ti ti-navigation" style={{ fontSize:14 }} /> Google Maps
              </a>
            </div>
            {directions.status === 'ready' && MODE_WARNING && (
              <div style={{ padding:'0 14px 8px', fontSize:10, lineHeight:1.4, color:'var(--mut)' }}>{MODE_WARNING}</div>
            )}
          </div>
        )}

        {/* Stop list */}
        <div className="section-label">Stops ({route.stops?.length || 0})</div>
        {stopError && <div style={{ color:'var(--red)', fontSize:13, marginBottom:8 }}>{stopError}</div>}
        {inProgress && route.stops?.length > 0 && (
          <div style={{ color:'var(--mut)', fontSize:12, marginBottom:8 }}>This route is in progress, so stops can't be added or deleted until it is finished.</div>
        )}
        {stopCount > 0 && !inProgress && insertGap(1)}
        {route.stops?.map((s, i) => (
          <div key={s.id}>
            <div style={{ display:'flex', alignItems:'center', gap:10, padding:'10px 14px', background:'var(--el)', borderRadius:12, border:`1px solid ${s.delivered?'var(--grn)44':s.type==='apartment'?'var(--apt)44':'var(--border)'}` }}>
              <div style={{ width:28, height:28, borderRadius:9, background:s.delivered?'var(--grn)':s.type==='apartment'?'var(--apt)':'var(--pr)', display:'flex', alignItems:'center', justifyContent:'center', color:'white', fontWeight:700, fontSize:12, flexShrink:0 }}>
                {s.delivered ? <i className="ti ti-check" style={{ fontSize:14 }} /> : i+1}
              </div>
              <div style={{ flex:1, minWidth:0 }}>
                <div style={{ color:'var(--tx)', fontSize:13, fontWeight:500 }}>{s.address}</div>
                <div style={{ color:'var(--mut)', fontSize:11, marginTop:1 }}>
                  {s.lat.toFixed(5)}°, {s.lng.toFixed(5)}°
                  {s.delivered && <span style={{ color:'var(--grn)' }}> · ✓ {s.delivered_method}</span>}
                </div>
              </div>
              <span className={`badge badge-${s.type}`}><i className={`ti ti-${s.type==='mailbox'?'mailbox':'building'}`} style={{ fontSize:10 }} /> {s.type}</span>
              <button className="btn btn-ghost btn-sm" title="Show this stop's location on the map" aria-label={`Locate stop ${i+1} on the map`}
                style={LOCATE_BTN} onClick={() => locate(s)}>
                <PinIcon />
              </button>
              <button className="btn btn-danger btn-sm" title={inProgress ? "Can't delete while the route is in progress" : 'Delete stop'} aria-label={`Delete stop ${i+1}`}
                disabled={inProgress} style={{ ...DELETE_BTN, opacity: inProgress ? 0.4 : 1, cursor: inProgress ? 'not-allowed' : 'pointer' }}
                onClick={() => deleteStop(s, i)}>
                <TrashIcon />
              </button>
            </div>
            {!inProgress && insertGap(i + 2)}
          </div>
        ))}
        {(!route.stops || route.stops.length === 0) && (
          <div style={{ color:'var(--mut)', fontSize:13, textAlign:'center', padding:'16px 0' }}>No stops yet. Use the edit button to pin some on the map.</div>
        )}
      </div>
    </div>
  );
}
