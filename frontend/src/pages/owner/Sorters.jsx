import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import api from '../../services/api';
import PasswordField, { CredentialsNotice, ResetPassword } from '../../components/PasswordField';
import PhoneInput, { toE164 } from '../../components/PhoneInput';
import { TrashIcon, ACTION_BTN, DELETE_BTN } from '../../components/RowActions';
import { PeopleTabs } from './Riders';

// KAN-68: the owner's sorters. A new email creates a sorter account (max 5). The owner's own email, or one of their
// riders' emails, gives that account the Sorter role instead: they sign in with their own password, choosing Sorting.
// Sorters are assigned to routes on each route's page.
const KIND = { owner: 'You', rider: 'Also a rider', sorter: null };

function SorterEditForm({ sorter, onSaved, onCancel }) {
  const [form, setForm] = useState({ name: sorter.name || '', email: sorter.email || '', phone: toE164(sorter.phone || '') });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const submit = async e => {
    e.preventDefault(); setError(''); setSaving(true);
    try { onSaved(await api.updateSorter(sorter.id, form)); }
    catch (err) { setError(err.error || 'Could not save changes'); setSaving(false); }
  };
  return (
    <form onSubmit={submit} style={{ marginTop:12, padding:14, background:'var(--bg)', border:'1px solid var(--pr)44', borderRadius:14, display:'flex', flexDirection:'column', gap:10 }}>
      <input className="input" placeholder="Full name *" value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} required />
      <input className="input" type="email" placeholder="Email address *" value={form.email} onChange={e => setForm(f => ({ ...f, email: e.target.value }))} required />
      <PhoneInput value={form.phone} onChange={v => setForm(f => ({ ...f, phone: v }))} />
      {error && <div style={{ color:'var(--red)', fontSize:13 }}>{error}</div>}
      <div style={{ display:'flex', gap:10 }}>
        <button className="btn btn-primary btn-sm" type="submit" style={{ flex:2 }} disabled={saving}>{saving ? 'Saving...' : 'Save changes'}</button>
        <button className="btn btn-ghost btn-sm" type="button" style={{ flex:1 }} onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

export default function OwnerSorters() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const [sorters, setSorters] = useState([]);
  const [riders, setRiders] = useState([]);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({ name:'', email:'', password:'', phone:'' });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [created, setCreated] = useState(null);
  const [saved, setSaved] = useState('');
  const [resetFor, setResetFor] = useState(null);
  const [editFor, setEditFor] = useState(null);

  const load = () => { api.getSorters().then(setSorters).catch(() => {}); api.getRiders().then(setRiders).catch(() => {}); };
  useEffect(() => { load(); }, []);

  const email = form.email.trim().toLowerCase();
  const isSelf = !!user?.email && email === user.email.toLowerCase();
  const rider = riders.find(r => r.email === email);
  const accounts = sorters.filter(s => s.kind === 'sorter').length;
  const atLimit = accounts >= 5;

  const create = async e => {
    e.preventDefault(); setError(''); setSaved(''); setSaving(true);
    try {
      const r = await api.createSorter(isSelf || rider ? { email: form.email } : form);
      if (r.self) setSaved('You are now a sorter too. Sign in with your own email and password and choose Sorting.');
      else if (r.existing) setSaved(`${r.name} is now a sorter too. They sign in with their own password and choose Sorting.`);
      else setCreated({ email, password: form.password });
      setForm({ name:'', email:'', password:'', phone:'' }); setShowForm(false); load();
    } catch (err) { setError(err.error || 'Could not add the sorter'); }
    finally { setSaving(false); }
  };

  const remove = async s => {
    const msg = s.kind === 'sorter' ? `Delete the sorter ${s.name}?` : s.kind === 'owner' ? 'Remove your Sorter role?' : `Remove the Sorter role from ${s.name}? They stay a rider.`;
    if (!confirm(msg)) return;
    try { await api.deleteSorter(s.id); load(); } catch (err) { alert(err.error || 'Could not remove'); }
  };

  return (
    <div className="screen">
      <div className="page-header">
        <button className="back-btn" onClick={() => navigate('/owner')}><i className="ti ti-arrow-left" /></button>
        <h3>Sorters ({sorters.length})</h3>
        <button className="btn btn-sm" aria-label="Add sorter" style={{ background:'#fff', color:'var(--pr)', padding:'8px 12px' }} onClick={() => { setCreated(null); setShowForm(!showForm); }}>
          <i className={`ti ti-${showForm ? 'x' : 'plus'}`} />
        </button>
      </div>
      <div style={{ padding:'0 22px' }}>
        <PeopleTabs active="sorters" />
        <div style={{ fontSize:12, color:'var(--mut)', marginBottom:14 }}>Sorters prepare the papers and inserts; your riders see when each route will be ready. Assign sorters on each route's page.</div>

        {saved && <div style={{ background:'var(--grn-tint)', border:'1px solid var(--grn)66', color:'var(--grn)', borderRadius:12, padding:'10px 14px', fontSize:13, marginBottom:14 }}><i className="ti ti-circle-check" /> {saved}</div>}
        {created && <CredentialsNotice title="Sorter created" email={created.email} password={created.password} onDismiss={() => setCreated(null)} />}

        {showForm && (
          <div className="card" style={{ marginBottom:20, borderColor:'var(--pr)44' }}>
            <div style={{ color:'var(--pl)', fontWeight:600, fontSize:14, marginBottom:14 }}><i className="ti ti-user-plus" /> Add sorter</div>
            <form onSubmit={create} style={{ display:'flex', flexDirection:'column', gap:12 }}>
              <input className="input" type="email" placeholder="Email address" value={form.email} onChange={e => setForm(f => ({ ...f, email: e.target.value }))} required />
              {isSelf || rider ? (
                <div data-testid="sorter-existing-note" style={{ background:'var(--el)', border:'1px solid var(--border)', borderRadius:12, padding:'10px 12px', fontSize:13, color:'var(--sub)' }}>
                  <i className="ti ti-info-circle" /> {isSelf ? "This is your own email. You'll get the Sorter role and sign in with your current password, choosing Sorting."
                    : `This is your rider ${rider.name}. They'll get the Sorter role too and sign in with their own password, choosing Sorting.`}
                </div>
              ) : atLimit ? (
                <div style={{ color:'var(--red)', fontSize:13 }}><i className="ti ti-alert-triangle" /> Maximum 5 sorter accounts. You can still give the Sorter role to one of your riders or yourself.</div>
              ) : <>
                <input className="input" placeholder="Full name" value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} required />
                <PhoneInput value={form.phone} onChange={v => setForm(f => ({ ...f, phone: v }))} />
                <PasswordField value={form.password} onChange={v => setForm(f => ({ ...f, password: v }))} placeholder="Password" />
              </>}
              {error && <div style={{ color:'var(--red)', fontSize:13 }}>{error}</div>}
              <div style={{ display:'flex', gap:10 }}>
                <button className="btn btn-primary" type="submit" style={{ flex:2 }} disabled={saving || (atLimit && !isSelf && !rider)}>{saving ? 'Adding...' : isSelf || rider ? 'Give the Sorter role' : 'Create Sorter'}</button>
                <button className="btn btn-ghost" type="button" style={{ flex:1 }} onClick={() => setShowForm(false)}>Cancel</button>
              </div>
            </form>
          </div>
        )}

        {sorters.map(s => (
          <div key={s.id} className="card" data-testid="sorter-row" style={{ marginBottom:12 }}>
            <div style={{ display:'flex', alignItems:'center', gap:14 }}>
              <div style={{ width:48, height:48, borderRadius:16, background: s.kind === 'owner' ? 'var(--pl)' : 'var(--pr)', display:'flex', alignItems:'center', justifyContent:'center', color:'#fff', fontWeight:700, fontSize:18, flexShrink:0 }}>{s.name[0]}</div>
              <div style={{ flex:1, minWidth:0 }}>
                <div style={{ fontWeight:600, fontSize:15 }}>{s.name}{KIND[s.kind] && <span className="badge badge-not_started" style={{ fontSize:9, padding:'1px 6px', marginLeft:6 }}>{KIND[s.kind]}</span>}</div>
                <div style={{ color:'var(--mut)', fontSize:12, marginTop:2, wordBreak:'break-all' }}>{s.email}</div>
                {s.phone && <div style={{ color:'var(--mut)', fontSize:12, marginTop:1 }}><i className="ti ti-phone" style={{ fontSize:11 }} /> {s.phone}</div>}
              </div>
            </div>
            {editFor === s.id && <SorterEditForm sorter={s} onCancel={() => setEditFor(null)} onSaved={u => { setEditFor(null); setSaved(`Saved. ${u.name} now signs in with ${u.email}`); load(); }} />}
            {resetFor === s.id && <ResetPassword user={s} onSubmit={pw => api.resetPassword('sorters', s.id, pw)} onClose={() => setResetFor(null)} />}
            <div style={{ display:'flex', alignItems:'flex-start', gap:8, marginTop:14 }}>
              <div style={{ flex:1, minWidth:0, display:'flex', flexWrap:'wrap', gap:6 }}>
                {s.kind === 'sorter' && <>
                  <button className="btn btn-ghost btn-sm" style={ACTION_BTN} onClick={() => { setSaved(''); setEditFor(id => id === s.id ? null : s.id); }}><i className="ti ti-edit" style={{ fontSize:13 }} /> Edit</button>
                  <button className="btn btn-ghost btn-sm" style={ACTION_BTN} onClick={() => setResetFor(id => id === s.id ? null : s.id)}><i className="ti ti-key" style={{ fontSize:13 }} /> Password</button>
                </>}
              </div>
              <button className="btn btn-danger btn-sm" title={s.kind === 'sorter' ? 'Delete sorter' : 'Remove Sorter role'} aria-label={`Remove ${s.name}`} style={DELETE_BTN} onClick={() => remove(s)}><TrashIcon /></button>
            </div>
          </div>
        ))}

        {sorters.length === 0 && (
          <div style={{ textAlign:'center', color:'var(--mut)', paddingTop:40 }}>
            <i className="ti ti-stack-2" style={{ fontSize:48, display:'block', marginBottom:12 }} />
            No sorters yet — tap + to add one
          </div>
        )}
      </div>
    </div>
  );
}
