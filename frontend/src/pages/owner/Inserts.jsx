import { useState, useEffect, useRef } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import api from '../../services/api';
import shrinkImage from '../../services/shrinkImage';

// KAN-67: weekly insert lists. The owner photographs each route's insert paper (one paper per route); the app reads the
// route code and the items into a draft, the owner checks it and publishes it. Riders then see product and pcs.

const weekText = l => `Week ${l.iso_week}${l.iso_year !== new Date().getFullYear() ? `, ${l.iso_year}` : ''}`;
const fiDate = d => d ? new Date(`${d}T12:00:00Z`).toLocaleDateString('fi-FI', { weekday:'short', day:'numeric', month:'numeric', timeZone:'UTC' }) : '';
const ERR = { color:'var(--red)', fontSize:13 };
const MUTED = { color:'var(--mut)', fontSize:12 };

function StatusBadge({ list }) {
  if (!list) return <span className="badge badge-not_started" style={{ fontSize:10 }}>Not uploaded</span>;
  if (list.status === 'published') return <span className="badge badge-completed" style={{ fontSize:10 }}>Published · {list.item_count}</span>;
  return <span className="badge badge-paused" style={{ fontSize:10 }}>Draft · check it</span>;
}

export default function OwnerInserts() {
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');          // "Reading 1 of 3…"
  const [results, setResults] = useState([]);    // per-file messages of the last upload
  const camRef = useRef(null), fileRef = useRef(null);

  const load = () => api.getInserts().then(setData).catch(e => setError(e?.error || 'Could not load the insert lists'));
  useEffect(() => { load(); }, []);

  const upload = async files => {
    files = [...files]; if (!files.length) return;
    setResults([]); const done = [], msgs = [];
    for (const [i, f] of files.entries()) {
      setBusy(`Reading ${i + 1} of ${files.length}…`);
      try { const l = await api.readInsertPaper(await shrinkImage(f)); done.push(l); msgs.push({ ok: true, text: `${f.name}: ${l.route_name || `no route for code ${l.route_code || '—'}`}` }); }
      catch (e) { msgs.push({ ok: false, text: `${f.name}: ${e?.error || e?.message || 'Could not read it'}` }); }
    }
    setBusy(''); camRef.current.value = ''; fileRef.current.value = '';
    if (done.length === 1 && msgs.length === 1) return navigate(`/owner/inserts/${done[0].id}`);
    setResults(msgs); load();
  };

  const typeByHand = async () => {
    try { const l = await api.createInsertList({}); navigate(`/owner/inserts/${l.id}`); } catch (e) { setError(e?.error || 'Could not start a list'); }
  };

  const lists = data?.lists || [];
  const thisWeek = l => data && l.iso_year === data.week.iso_year && l.iso_week === data.week.iso_week;
  const forRoute = id => lists.filter(l => thisWeek(l) && l.route_id === id).sort((a, b) => (a.status === 'published') - (b.status === 'published'))[0];
  const loose = lists.filter(l => thisWeek(l) && !l.route_id);
  const earlier = lists.filter(l => !thisWeek(l));

  return (
    <div className="screen">
      <div className="page-header">
        <button className="back-btn" onClick={() => navigate('/owner')}><i className="ti ti-arrow-left" /></button>
        <h3>Inserts</h3>
        <div style={{ width:30 }} />
      </div>
      <div style={{ padding:'0 22px 20px' }}>
        <div className="card" style={{ marginBottom:14 }}>
          <div style={{ fontSize:14, fontWeight:700, marginBottom:4 }}><i className="ti ti-news" /> Upload the insert papers</div>
          <div style={{ ...MUTED, marginBottom:12 }}>One photo per route. The app reads the route code and the items; you check them before your riders see them.</div>
          <input ref={camRef} type="file" accept="image/*" capture="environment" multiple hidden data-testid="insert-camera" onChange={e => upload(e.target.files)} />
          <input ref={fileRef} type="file" accept="image/*,application/pdf" multiple hidden data-testid="insert-file" onChange={e => upload(e.target.files)} />
          <div style={{ display:'flex', gap:10 }}>
            <button className="btn btn-primary btn-sm" style={{ flex:1 }} disabled={!!busy} onClick={() => camRef.current.click()}><i className="ti ti-camera" /> Take photo</button>
            <button className="btn btn-ghost btn-sm" style={{ flex:1 }} disabled={!!busy} onClick={() => fileRef.current.click()}><i className="ti ti-upload" /> Choose file</button>
          </div>
          {busy && <div style={{ display:'flex', alignItems:'center', gap:8, marginTop:12, fontSize:13 }}><div className="spinner" style={{ width:16, height:16, margin:0 }} />{busy}</div>}
          {results.map((r, i) => <div key={i} style={{ fontSize:12, marginTop:8, color: r.ok ? 'var(--grn)' : 'var(--red)' }}><i className={`ti ti-${r.ok ? 'check' : 'alert-triangle'}`} /> {r.text}</div>)}
          {data?.reads && <div style={{ ...MUTED, marginTop:10 }}>Papers read this month: {data.reads.used} of {data.reads.limit}</div>}
          <button className="btn btn-ghost btn-sm" style={{ marginTop:10, width:'100%' }} onClick={typeByHand}><i className="ti ti-keyboard" /> Type a list by hand</button>
        </div>

        {error && <div style={{ ...ERR, marginBottom:12 }}><i className="ti ti-alert-triangle" /> {error}</div>}
        {!data && !error && <div className="spinner" />}

        {data && <>
          <div className="section-label">This week · {weekText(data.week)}</div>
          {data.routes.length === 0 && <div style={MUTED}>You have no routes yet.</div>}
          {data.routes.map(r => {
            const l = forRoute(r.id);
            return (
              <button key={r.id} data-testid="insert-route" className="card" disabled={!l} onClick={() => l && navigate(`/owner/inserts/${l.id}`)}
                style={{ width:'100%', display:'flex', alignItems:'center', gap:10, marginBottom:8, textAlign:'left', cursor: l ? 'pointer' : 'default', color:'var(--tx)' }}>
                <span style={{ flex:1, minWidth:0, fontSize:13, fontWeight:600 }}>{r.name}</span>
                <StatusBadge list={l} />
              </button>
            );
          })}
          {loose.map(l => (
            <button key={l.id} className="card" onClick={() => navigate(`/owner/inserts/${l.id}`)}
              style={{ width:'100%', display:'flex', alignItems:'center', gap:10, marginBottom:8, textAlign:'left', color:'var(--tx)' }}>
              <span style={{ flex:1, fontSize:13, fontWeight:600 }}>No route yet{l.route_code ? ` · code ${l.route_code}` : ''}</span>
              <StatusBadge list={l} />
            </button>
          ))}

          {earlier.length > 0 && <>
            <div className="section-label" style={{ marginTop:18 }}>Other weeks</div>
            {earlier.map(l => (
              <button key={l.id} className="card" onClick={() => navigate(`/owner/inserts/${l.id}`)}
                style={{ width:'100%', display:'flex', alignItems:'center', gap:10, marginBottom:8, textAlign:'left', color:'var(--tx)' }}>
                <span style={{ flex:1, minWidth:0 }}>
                  <span style={{ fontSize:13, fontWeight:600 }}>{l.route_name || 'No route yet'}</span><br />
                  <span style={MUTED}>{weekText(l)}{l.distribution_date ? ` · ${fiDate(l.distribution_date)}` : ''}</span>
                </span>
                <StatusBadge list={l} />
              </button>
            ))}
          </>}
        </>}
      </div>
    </div>
  );
}

const ITEM = { product:'', pcs:'', weight_g:'', full_bundles:'', single_pcs:'' };
const toForm = l => ({
  route_id: l.route_id ?? '', distribution_date: l.distribution_date || '', total_products: l.total_products ?? '',
  recipient_name: l.recipient_name || '', recipient_address: l.recipient_address || '', employee_no: l.employee_no || '', area_class: l.area_class || '',
  items: l.items.map(i => Object.fromEntries(Object.keys(ITEM).map(k => [k, i[k] ?? '']))),
});
const SMALL = { padding:'8px 8px', fontSize:13, minWidth:0 };

// One list: the review screen of a draft (photo next to the editable list), or a published list
export function InsertList() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [list, setList] = useState(null);
  const [routes, setRoutes] = useState([]);
  const [form, setForm] = useState(null);
  const [photo, setPhoto] = useState(null);      // object URL, or 'gone'
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [showDetails, setShowDetails] = useState(false);

  useEffect(() => {
    let url = null;
    Promise.all([api.getInsertList(id), api.getInserts()]).then(([l, d]) => {
      setList(l); setForm(toForm(l)); setRoutes(d.routes || []);
      if (l.has_photo) api.getInsertPhoto(id).then(b => { url = URL.createObjectURL(b); setPhoto(url); }).catch(() => setPhoto('gone'));
      else setPhoto(l.photo_deleted_at ? 'gone' : null);
    }).catch(e => setError(e?.error || 'Could not load the list'));
    return () => url && URL.revokeObjectURL(url);
  }, [id]);

  if (!form) return <div className="screen"><div style={{ padding:22 }}>{error ? <div style={ERR}>{error}</div> : <div className="spinner" />}</div></div>;

  const draft = list.status === 'draft';
  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));
  const setItem = (i, k, v) => setForm(f => ({ ...f, items: f.items.map((it, j) => j === i ? { ...it, [k]: v } : it) }));
  const rows = draft ? form.items : list.items;
  const total = form.total_products === '' ? null : Number(form.total_products);
  const mismatch = total != null && rows.filter(i => String(i.product).trim()).length !== total;

  const save = async () => {
    const l = await api.updateInsertList(list.id, form);
    setList(l); setForm(toForm(l)); return l;
  };
  const run = async fn => { setError(''); setSaving(true); try { await fn(); } catch (e) { setError(e?.error || 'Could not save'); } finally { setSaving(false); } };
  const publish = () => run(async () => {
    await save();
    // KAN-72: a list already published for the week asks to replace it; a route not completed yet asks to publish anyway
    const send = async (opts) => {
      try { await api.publishInsertList(list.id, opts); return true; }
      catch (e) {
        if (e?.exists && !opts.replace) return confirm(e.error) && send({ ...opts, replace: true });
        if (e?.not_completed && !opts.anyway) return confirm(e.error) && send({ ...opts, anyway: true });
        throw e;
      }
    };
    if (!await send({})) return;
    navigate('/owner/inserts');
  });
  const remove = () => { if (confirm(draft ? 'Delete this draft?' : 'Delete this published list? Your riders will no longer see it.')) run(async () => { await api.deleteInsertList(list.id); navigate('/owner/inserts'); }); };

  const route = routes.find(r => r.id === Number(form.route_id));
  return (
    <div className="screen">
      <div className="page-header">
        <button className="back-btn" onClick={() => navigate('/owner/inserts')}><i className="ti ti-arrow-left" /></button>
        <h3>{draft ? 'Check the list' : 'Insert list'}</h3>
        <div style={{ width:30 }} />
      </div>
      <div style={{ padding:'0 22px 20px', display:'flex', flexWrap:'wrap', gap:16, alignItems:'flex-start' }}>
        <div style={{ flex:'1 1 300px', minWidth:0 }}>
          {photo && photo !== 'gone' && <a href={photo} target="_blank" rel="noreferrer"><img src={photo} alt="Insert paper" style={{ width:'100%', borderRadius:12, border:'1px solid var(--border)' }} /></a>}
          {photo === 'gone' && <div style={{ ...MUTED, padding:12, background:'var(--el)', borderRadius:12 }}><i className="ti ti-photo-off" /> Photo removed after the delivery week</div>}
          {!photo && !list.photo_deleted_at && <div style={{ ...MUTED, padding:12, background:'var(--el)', borderRadius:12 }}>Typed by hand, no photo</div>}
        </div>

        <div style={{ flex:'1 1 320px', minWidth:0, display:'flex', flexDirection:'column', gap:10 }}>
          {list.route_id
            ? <div data-testid="insert-match" style={{ fontSize:13, fontWeight:700, color:'var(--grn)' }}><i className="ti ti-circle-check" /> {list.route_name}</div>
            : <div data-testid="insert-match" style={{ fontSize:13, fontWeight:600, color:'var(--apt)' }}><i className="ti ti-alert-circle" /> {list.route_code ? `No route of yours has the code ${list.route_code}.` : 'The route code could not be read.'} Pick the route.</div>}

          {draft ? <>
            <label style={MUTED}>Route
              <select className="input" aria-label="Route" value={form.route_id} onChange={e => set('route_id', e.target.value)} style={{ marginTop:4 }}>
                <option value="">Pick the route…</option>
                {routes.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
              </select>
            </label>
            <label style={MUTED}>Distribution date
              <input className="input" type="date" aria-label="Distribution date" value={form.distribution_date} onChange={e => set('distribution_date', e.target.value)} style={{ marginTop:4 }} />
            </label>
            <div style={MUTED}>Delivery week {list.iso_week}{form.distribution_date !== (list.distribution_date || '') ? ' (updated from the date when you save)' : ''}</div>
          </> : <div style={MUTED}>{route?.name || list.route_name} · {weekText(list)}{list.distribution_date ? ` · ${fiDate(list.distribution_date)}` : ''} · <span style={{ color:'var(--grn)', fontWeight:600 }}>Published</span></div>}

          <button className="btn btn-ghost btn-sm" onClick={() => setShowDetails(s => !s)} style={{ alignSelf:'flex-start' }}>
            <i className={`ti ti-chevron-${showDetails ? 'up' : 'down'}`} /> Paper details
          </button>
          {showDetails && <div style={{ display:'grid', gap:8 }}>
            {[['recipient_name', 'Name'], ['recipient_address', 'Address'], ['employee_no', 'Employee (Jakaja)'], ['area_class', 'Area class (Piiriluokka)']].map(([k, label]) => (
              draft ? <input key={k} className="input" style={SMALL} aria-label={label} placeholder={label} value={form[k]} onChange={e => set(k, e.target.value)} />
                    : <div key={k} style={{ fontSize:12 }}><span style={MUTED}>{label}: </span>{list[k] || '—'}</div>
            ))}
          </div>}

          <div className="section-label" style={{ margin:'6px 0 0' }}>Items ({rows.length})</div>
          {rows.map((it, i) => draft ? (
            <div key={i} data-testid="insert-item" style={{ background:'var(--card)', border:'1px solid var(--border)', borderRadius:12, padding:10, display:'grid', gap:6 }}>
              <div style={{ display:'flex', gap:6 }}>
                <input className="input" style={{ ...SMALL, flex:1 }} aria-label="Product" placeholder="Product" value={it.product} onChange={e => setItem(i, 'product', e.target.value)} />
                <button className="btn btn-ghost btn-sm" aria-label="Remove item" style={{ padding:'6px 10px' }} onClick={() => set('items', form.items.filter((_, j) => j !== i))}><i className="ti ti-trash" /></button>
              </div>
              <div style={{ display:'grid', gridTemplateColumns:'repeat(4, minmax(0, 1fr))', gap:6 }}>
                {[['pcs', 'Pcs'], ['weight_g', 'Weight g'], ['full_bundles', 'Bundles'], ['single_pcs', 'Single']].map(([k, label]) => (
                  <input key={k} className="input" style={SMALL} inputMode="numeric" aria-label={label} placeholder={label} value={it[k]} onChange={e => setItem(i, k, e.target.value.replace(/\D/g, ''))} />
                ))}
              </div>
            </div>
          ) : (
            <div key={i} data-testid="insert-item" style={{ display:'flex', gap:10, fontSize:13, padding:'8px 0', borderBottom:'1px solid var(--border)' }}>
              <span style={{ flex:1, fontWeight:600 }}>{it.product}</span>
              <span>{it.pcs ?? '—'} pcs</span>
              {it.weight_g != null && <span style={MUTED}>{it.weight_g} g</span>}
            </div>
          ))}
          {draft && <button className="btn btn-ghost btn-sm" onClick={() => set('items', [...form.items, { ...ITEM }])}><i className="ti ti-plus" /> Add item</button>}

          {draft && <label style={MUTED}>Total products on the paper
            <input className="input" style={{ ...SMALL, marginTop:4 }} inputMode="numeric" aria-label="Total products" value={form.total_products} onChange={e => set('total_products', e.target.value.replace(/\D/g, ''))} />
          </label>}
          {mismatch && <div data-testid="insert-mismatch" style={{ fontSize:12, color:'var(--apt)', background:'var(--amber-tint)', borderRadius:10, padding:'8px 10px' }}>
            <i className="ti ti-alert-triangle" /> The paper says {total} products, the list has {rows.filter(i => String(i.product).trim()).length}. Check for a missed or doubled row.
          </div>}

          {error && <div style={ERR}><i className="ti ti-alert-triangle" /> {error}</div>}
          <div style={{ display:'flex', gap:10, marginTop:4 }}>
            {draft && <button className="btn btn-primary btn-sm" style={{ flex:2 }} disabled={saving} onClick={publish}><i className="ti ti-send" /> Publish</button>}
            {draft && <button className="btn btn-ghost btn-sm" style={{ flex:1 }} disabled={saving} onClick={() => run(save)}>Save</button>}
            <button className="btn btn-danger btn-sm" style={{ flex:1 }} disabled={saving} onClick={remove}><i className="ti ti-trash" /> Delete</button>
          </div>
        </div>
      </div>
    </div>
  );
}
