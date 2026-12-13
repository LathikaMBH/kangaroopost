import { useState, useEffect, useRef } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { InfoWindow } from '@vis.gl/react-google-maps';
import api from '../../services/api';
import MapCanvas, { MapFocus, CircleMarker, DotMarker, RouteLine } from '../../components/GoogleMapView';
import useRoadPath from '../../services/useRoadPath';
import { MODE_WARNING } from '../../services/roads';
import AreaPicker from '../../components/AreaPicker';
import { sideLabel } from '../../services/anyOrder';

const RAUMA = [61.1282, 21.5117]; // default map centre

export default function CreateRoute({ base = '/owner' }) {
  const navigate = useNavigate();
  const { id } = useParams(); // present when editing
  const isEdit = Boolean(id);
  const [search] = useSearchParams();
  const insertPos = Number(search.get('insert')) || null;  // set when opened from a "+" between two stops
  const insertMode = Boolean(id && insertPos);
  const [newAddress, setNewAddress] = useState('');

  // the route's name is "Name [route code]" (KAN-67): the code links the weekly insert paper to the route
  const [routeTitle, setRouteTitle] = useState('');
  const [routeCode, setRouteCode] = useState('');
  const routeName = `${routeTitle.trim()} [${routeCode.trim()}]`;
  const nameError = !routeTitle.trim() ? 'Please enter the route name'
    : !/^\d+\s*[-_]\s*\d+$/.test(routeCode.trim()) ? 'Please enter the route code, e.g. 28-28401' : null;
  const [cityId, setCityId] = useState(null);       // region -> city the route is in
  const [stops, setStops] = useState([]);
  const [gpsPos, setGpsPos] = useState(null);
  const [gpsAccuracy, setGpsAccuracy] = useState(null);
  const [nextType, setNextType] = useState('mailbox');
  const [saving, setSaving] = useState(false);
  const [routeId, setRouteId] = useState(id || null);
  const [focus, setFocus] = useState(null);   // where the map should pan to
  const [openId, setOpenId] = useState(null); // stop whose edit bubble is open
  const [savedPath, setSavedPath] = useState(null); // the road path already saved with this route
  const watchRef = useRef(null);

  // Load existing route if editing
  useEffect(() => {
    if (!isEdit) return;
    api.getRoute(id).then(r => {
      const m = /^(.*?)\s*\[([^\]]*)\]\s*$/.exec(r.name || '');
      setRouteTitle(m ? m[1] : r.name || ''); setRouteCode(m ? m[2] : '');
      setCityId(r.city_id);
      setStops(r.stops || []);
      setSavedPath(r.road_path || null);
      if (r.stops?.length) setFocus([r.stops[0].lat, r.stops[0].lng]);
    });
  }, [id]);

  // Start GPS watch
  useEffect(() => {
    if (!navigator.geolocation) return;
    let centred = false;
    watchRef.current = navigator.geolocation.watchPosition(
      pos => {
        const p = [pos.coords.latitude, pos.coords.longitude];
        setGpsPos(p);
        setGpsAccuracy(Math.round(pos.coords.accuracy));
        if (!centred && !isEdit) { centred = true; setFocus(p); } // first fix: bring the map to the user
      },
      null,
      { enableHighAccuracy: true, maximumAge: 3000 }
    );
    return () => { if (watchRef.current) navigator.geolocation.clearWatch(watchRef.current); };
  }, []);

  // Ensure route exists in DB before adding stops
  const ensureRoute = async () => {
    if (routeId) return routeId;
    const r = await api.createRoute({ name: routeName, city_id: cityId });
    setRouteId(r.id);
    return r.id;
  };

  // Adds a stop at (lat, lng): at the end normally, or at the chosen position when opened from a "+".
  const addStop = async (lat, lng) => {
    if (!routeId && nameError) return alert(nameError);
    if (!routeId && !cityId) return alert('Please choose the region and city of this route first');
    try {
      const rId = await ensureRoute();
      if (insertMode) {
        await api.createStop(rId, { lat, lng, type: nextType, address: newAddress.trim() || undefined, position: insertPos });
        navigate(`${base}/routes/${rId}`);   // back to the stop list, which now shows the new stop in place
        return;
      }
      const stop = await api.createStop(rId, { lat, lng, address: `Stop ${stops.length + 1}`, type: nextType });
      setStops(prev => [...prev, stop]);
    } catch (e) { alert(e?.error || 'Could not add the stop'); }
  };

  const saveGPS = async () => {
    if (!gpsPos) return alert('GPS not ready yet. Please wait for a location fix.');
    await addStop(gpsPos[0], gpsPos[1]);
  };

  const handleMapClick = async (latlng) => {
    setOpenId(null);
    await addStop(latlng.lat, latlng.lng);
  };

  const toggleStopType = async (stop) => {
    const newType = stop.type === 'mailbox' ? 'apartment' : 'mailbox';
    await api.updateStop(stop.id, { ...stop, type: newType });
    setStops(prev => prev.map(s => s.id === stop.id ? { ...s, type: newType } : s));
  };

  const deleteStop = async (stop) => {
    await api.deleteStop(stop.id);
    setStops(prev => prev.filter(s => s.id !== stop.id));
    setOpenId(null);
  };

  const updateAddress = async (stop, address) => {
    await api.updateStop(stop.id, { ...stop, address });
    setStops(prev => prev.map(s => s.id === stop.id ? { ...s, address } : s));
  };

  // KAN-55: the side of the road a box is on, for riders delivering in any order. Worked out from the road path;
  // the owner can set it by hand ('auto' gives it back to the automatic one).
  const setSide = async (stop, side) => {
    try {
      const updated = await api.setStopSide(stop.id, side);
      setStops(prev => prev.map(s => s.id === stop.id ? { ...s, side_bearing: updated.side_bearing, side_manual: updated.side_manual } : s));
    } catch (e) { alert(e?.error || 'Could not change the side'); }
  };
  const sideValue = s => !s.side_manual ? 'auto' : s.side_bearing == null ? 'none' : String((Math.round(s.side_bearing / 90) % 4) * 90);

  const saveRoute = async () => {
    if (nameError) return alert(nameError);
    if (!cityId) return alert('Please choose the region and city of this route');
    if (stops.length === 0) return alert('Please add at least one stop');
    setSaving(true);
    try {
      const rId = await ensureRoute();
      await api.updateRoute(rId, { name: routeName, city_id: cityId });
      navigate(`${base}/routes`);
    } catch (e) {
      alert('Save failed: ' + (e.error || e.message));
    } finally { setSaving(false); }
  };

  const polylinePoints = stops.map(s => [s.lat, s.lng]);
  // the roads between the stops (asked from Google only when the stops changed, then saved with the route)
  const road = useRoadPath({ routeId, stops, saved: savedPath, canSave: true });
  const mboxCount = stops.filter(s => s.type === 'mailbox').length;
  const aptCount  = stops.filter(s => s.type === 'apartment').length;
  const openIdx   = stops.findIndex(s => s.id === openId);
  const openStop  = openIdx >= 0 ? stops[openIdx] : null;

  // where the new stop goes, for the banner
  const stopBefore = insertMode ? stops[insertPos - 2] : null;
  const stopAfter  = insertMode ? stops[insertPos - 1] : null;
  const insertLabel = !stopBefore && !stopAfter ? 'Adding a stop'
    : !stopBefore ? `Adding a stop before "${stopAfter.address}"`
    : !stopAfter  ? `Adding a stop after "${stopBefore.address}"`
    : `Adding a stop between "${stopBefore.address}" and "${stopAfter.address}"`;

  return (
    <div className="screen-full" style={{ display:'flex', flexDirection:'column' }}>
      {/* Header */}
      <div style={{ padding:'56px 22px 12px', display:'flex', alignItems:'center', gap:12, flexShrink:0 }}>
        <button className="back-btn" onClick={() => navigate(insertMode ? `${base}/routes/${id}` : `${base}/routes`)}><i className="ti ti-arrow-left" /></button>
        <input className="input" style={{ flex:1, minWidth:0, borderColor:'var(--pr)' }} aria-label="Route name"
          placeholder="Name e.g. Kortela" value={routeTitle} onChange={e => setRouteTitle(e.target.value)} />
        <input className="input" style={{ width:112, flexShrink:0, borderColor:'var(--pr)' }} aria-label="Route code"
          placeholder="Code 28-28401" value={routeCode} onChange={e => setRouteCode(e.target.value)} />
      </div>

      {!insertMode && <AreaPicker cityId={cityId} onChange={setCityId} style={{ margin:'0 22px 10px', flexShrink:0 }} />}

      {insertMode && (
        <div style={{ margin:'0 22px 10px', padding:'10px 12px', background:'var(--card)', border:'1px solid var(--pr)66', borderRadius:14, flexShrink:0 }}>
          <div style={{ fontSize:12, fontWeight:600, color:'var(--pl)', marginBottom:6 }}>{insertLabel}</div>
          <input className="input" style={{ padding:'8px 12px', fontSize:13 }} placeholder="Address or note for the new stop (optional)"
            value={newAddress} onChange={e => setNewAddress(e.target.value)} />
          <div style={{ fontSize:11, color:'var(--mut)', marginTop:6 }}>Tap the map, or use your GPS location below, to place it.</div>
        </div>
      )}

      {/* Map */}
      <div style={{ flex:'0 0 46%', margin:'0 22px', borderRadius:16, overflow:'hidden', border:'2px solid #C8C4BC' }}>
        <MapCanvas center={RAUMA} zoom={16} onMapClick={handleMapClick}>
          <MapFocus target={focus} />

          {/* Route line */}
          {road.legs
            ? <RouteLine path={road.legs.flat()} color="#6D3FE0" weight={4} opacity={0.85} />
            : <RouteLine path={polylinePoints} color="#6D3FE0" weight={3} opacity={0.7} dashed />}

          {/* Stop markers */}
          {stops.map((s, i) => (
            <CircleMarker key={s.id} position={[s.lat, s.lng]} color={s.type === 'apartment' ? '#B5720A' : '#6D3FE0'}
              label={i + 1} onClick={() => setOpenId(s.id)} />
          ))}

          {/* Edit bubble for the tapped stop */}
          {openStop && (
            <InfoWindow position={{ lat: openStop.lat, lng: openStop.lng }} pixelOffset={[0, -18]} onCloseClick={() => setOpenId(null)}>
              <div style={{ fontSize:13, minWidth:160, color:'#222' }}>
                <strong>Stop {openIdx + 1}</strong><br/>
                <input key={openStop.id} style={{ border:'1px solid #ccc', borderRadius:6, padding:'4px 8px', width:'100%', marginTop:6, fontSize:12 }}
                  defaultValue={openStop.address} onBlur={e => updateAddress(openStop, e.target.value)} />
                <div style={{ marginTop:8, display:'flex', gap:6 }}>
                  <button onClick={() => toggleStopType(openStop)} style={{ flex:1, padding:'5px 8px', borderRadius:8, border:'1px solid #ccc', cursor:'pointer', fontSize:11, background: openStop.type==='apartment'?'#FEF3C7':'#D1FAE5' }}>
                    {openStop.type === 'mailbox' ? '📬 Mailbox' : '🏢 Apartment'}
                  </button>
                  <button onClick={() => deleteStop(openStop)} style={{ padding:'5px 8px', borderRadius:8, border:'1px solid #f99', cursor:'pointer', fontSize:11, background:'#FEE2E2' }}>🗑</button>
                </div>
                {openStop.type === 'mailbox' && (
                  <label style={{ display:'block', marginTop:8, fontSize:11, color:'#555' }}>
                    Side of the road
                    <select aria-label="Side of the road" value={sideValue(openStop)} style={{ display:'block', width:'100%', marginTop:3, border:'1px solid #ccc', borderRadius:6, padding:'4px 6px', fontSize:12 }}
                      onChange={e => setSide(openStop, ['auto', 'none'].includes(e.target.value) ? e.target.value : Number(e.target.value))}>
                      <option value="auto">Automatic{!openStop.side_manual ? ` (${sideLabel(openStop.side_bearing)})` : ''}</option>
                      <option value="0">North side</option>
                      <option value="90">East side</option>
                      <option value="180">South side</option>
                      <option value="270">West side</option>
                      <option value="none">No side</option>
                    </select>
                  </label>
                )}
              </div>
            </InfoWindow>
          )}

          {/* GPS dot */}
          {gpsPos && <DotMarker position={gpsPos} />}
        </MapCanvas>
      </div>

      {/* GPS status bar */}
      <div style={{ margin:'0 22px', padding:'7px 12px', background:'#F2EFE8', borderRadius:'0 0 12px 12px', borderTop:'none', display:'flex', alignItems:'center', gap:8, flexShrink:0 }}>
        <div style={{ width:9, height:9, borderRadius:'50%', background: gpsPos ? '#1C9A54' : '#B5720A', flexShrink:0 }} />
        <span style={{ fontSize:11, color:'#5F5A55', flex:1 }}>
          {gpsPos ? `GPS locked ±${gpsAccuracy}m · Tap map or press button to pin` : 'Searching for GPS signal...'}
        </span>
        {stops.length > 0 && (
          <button onClick={() => { setStops(prev => prev.slice(0,-1)); }}
            style={{ fontSize:11, background:'none', border:'1px solid #C0BAB2', borderRadius:7, padding:'3px 8px', cursor:'pointer', color:'#6E6860' }}>
            ↩ Undo
          </button>
        )}
      </div>

      {(road.status === 'loading' || (road.legs && MODE_WARNING)) && (
        <div style={{ margin:'6px 22px 0', fontSize:10.5, lineHeight:1.4, color:'var(--mut)', flexShrink:0 }}>
          {road.status === 'loading' ? 'Finding the roads between the stops…' : MODE_WARNING}
        </div>
      )}

      {/* Controls */}
      <div style={{ padding:'12px 22px 0', flexShrink:0 }}>
        {/* Type toggle */}
        <div className="label" style={{ marginBottom:8 }}>Next pin type</div>
        <div style={{ display:'flex', gap:10, marginBottom:12 }}>
          <button onClick={() => setNextType('mailbox')}
            style={{ flex:1, padding:11, borderRadius:12, border:`1.5px solid ${nextType==='mailbox'?'var(--grn)':'var(--border)'}`,
              cursor:'pointer', background:nextType==='mailbox'?'var(--grn-tint)':'var(--el)',
              color:nextType==='mailbox'?'var(--grn)':'var(--mut)', fontWeight:600, fontSize:13, fontFamily:'inherit' }}>
            <i className="ti ti-mailbox" /> Mailbox (auto-detect)
          </button>
          <button onClick={() => setNextType('apartment')}
            style={{ flex:1, padding:11, borderRadius:12, border:`1.5px solid ${nextType==='apartment'?'var(--apt)':'var(--border)'}`,
              cursor:'pointer', background:nextType==='apartment'?'var(--amber-tint)':'var(--el)',
              color:nextType==='apartment'?'var(--apt)':'var(--mut)', fontWeight:600, fontSize:13, fontFamily:'inherit' }}>
            <i className="ti ti-building" /> Apartment (manual)
          </button>
        </div>

        {/* GPS save button */}
        <button onClick={saveGPS} className="btn"
          style={{ width:'100%', padding:16, borderRadius:16, border:'none', cursor:'pointer',
            background: gpsPos ? '#4285F4' : 'var(--mut)', color:'white', fontSize:15, fontWeight:700,
            display:'flex', alignItems:'center', justifyContent:'center', gap:10, marginBottom:8 }}>
          <i className="ti ti-current-location" style={{ fontSize:22 }} />
          {insertMode ? 'Insert at my GPS location' : `Save GPS Location — Stop ${stops.length + 1}`}
        </button>
        <p style={{ textAlign:'center', fontSize:11, marginBottom:10 }}>
          {gpsPos ? 'Standing at the mailbox? Press to capture your exact location' : 'Or tap anywhere on the map to pin a stop'}
        </p>

        {/* Stop count */}
        {stops.length > 0 && (
          <div style={{ background:'var(--card)', borderRadius:14, padding:'10px 14px', border:'1px solid var(--border)', display:'flex', gap:20, marginBottom:12 }}>
            <span style={{ fontSize:13 }}><i className="ti ti-mailbox" style={{ color:'var(--grn)' }} /> <span style={{ color:'var(--grn)', fontWeight:700 }}>{mboxCount}</span> <span style={{ color:'var(--mut)' }}>mailbox</span></span>
            <span style={{ fontSize:13 }}><i className="ti ti-building" style={{ color:'var(--apt)' }} /> <span style={{ color:'var(--apt)', fontWeight:700 }}>{aptCount}</span> <span style={{ color:'var(--mut)' }}>apartment</span></span>
            <span style={{ fontSize:13, color:'var(--mut)' }}>= <span style={{ color:'var(--tx)', fontWeight:700 }}>{stops.length}</span> total</span>
          </div>
        )}

        {insertMode ? (
          <button className="btn btn-ghost" style={{ width:'100%' }} onClick={() => navigate(`${base}/routes/${id}`)}>Cancel</button>
        ) : (
          <button className="btn btn-primary" onClick={saveRoute} disabled={saving}>
            {saving ? 'Saving...' : <><i className="ti ti-device-floppy" /> Save Route</>}
          </button>
        )}
      </div>
    </div>
  );
}
