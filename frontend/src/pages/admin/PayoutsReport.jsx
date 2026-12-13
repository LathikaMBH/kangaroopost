import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../../services/api';
import { ReportsNav } from './Reports';
import { ExportButtons, MonthSelect, PersonPay, downloadCsv, downloadPdf, euro, monthName } from '../../components/Payouts';

// KAN-69: admin Payouts report. Every route owner's riders and sorters for a month: totals per owner, then each owner's
// people with their lines. Admin only looks (and can unlock a month marked paid); owners make the changes.
export default function PayoutsReport() {
  const navigate = useNavigate();
  const [month, setMonth] = useState('');
  const [data, setData] = useState(null);
  const [owner, setOwner] = useState(null);   // { owner_id, owner_name, people } when one owner is open
  const [error, setError] = useState('');

  useEffect(() => { if (month) { setOwner(null); api.getPayouts(month).then(setData).catch(e => setError(e?.error || 'Could not load payouts')); } }, [month]);
  const openOwner = async o => { setError(''); try { const d = await api.getPayouts(month, o.owner_id); setOwner({ ...o, people: d.people }); } catch (e) { setError(e?.error || 'Could not load'); } };
  const unlock = async p => {
    if (!confirm(`Unlock ${p.name}'s ${monthName(data.month)}? The owner can then change it again.`)) return;
    try { const d = await api.unmarkPaid(month, owner.owner_id, p.user_id); setOwner(o => ({ ...o, people: d.people })); } catch (e) { setError(e?.error || 'Could not unlock'); }
  };
  const total = data?.owners?.reduce((s, o) => s + o.total, 0) || 0;

  return (
    <div className="screen">
      <div className="page-header">
        <button className="back-btn" onClick={() => owner ? setOwner(null) : navigate('/admin')}><i className="ti ti-arrow-left" /></button>
        <h3>{owner ? owner.owner_name : 'Payouts'}</h3>
        <div style={{ width:30 }} />
      </div>
      <div style={{ padding:'0 22px 20px' }}>
        <ReportsNav />
        <MonthSelect value={month} onChange={m => { setData(null); setMonth(m); }} />
        {error && <div style={{ color:'var(--red)', fontSize:13, marginBottom:10 }}>{error}</div>}
        {!owner && data && <>
          <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:12 }}>
            <div><div style={{ color:'var(--mut)', fontSize:12 }}>All route owners · {monthName(data.month)} · before taxes</div>
              <div data-testid="payouts-all-total" style={{ fontWeight:700, fontSize:20 }}>{euro(total)}</div></div>
            <ExportButtons onCsv={() => downloadCsv(month).catch(() => setError('Could not export'))} onPdf={() => downloadPdf(month).catch(() => setError('Could not export'))} />
          </div>
          {data.owners.length === 0 && <div style={{ color:'var(--mut)', fontSize:13 }}>No payouts this month.</div>}
          {data.owners.map(o => (
            <button key={o.owner_id} className="card" data-testid="payout-owner" onClick={() => openOwner(o)}
              style={{ width:'100%', display:'flex', alignItems:'center', gap:10, marginBottom:10, textAlign:'left', cursor:'pointer', color:'var(--tx)' }}>
              <div style={{ flex:1 }}>
                <div style={{ fontWeight:600, fontSize:15 }}>{o.owner_name}</div>
                <div style={{ color:'var(--mut)', fontSize:12 }}>{o.people} people · {o.paid} paid{o.missing_prices ? ` · ${o.missing_prices} without a price` : ''}</div>
              </div>
              <div style={{ fontWeight:700 }}>{euro(o.total)}</div>
              <i className="ti ti-chevron-right" style={{ color:'var(--mut)' }} />
            </button>
          ))}
        </>}
        {owner && <>
          <div style={{ display:'flex', justifyContent:'flex-end', marginBottom:10 }}>
            <ExportButtons onCsv={() => downloadCsv(month, owner.owner_id).catch(() => setError('Could not export'))} onPdf={() => downloadPdf(month, owner.owner_id).catch(() => setError('Could not export'))} />
          </div>
          {owner.people.map(p => <PersonPay key={p.user_id} person={p} onUnlock={unlock} onPdf={p => downloadPdf(month, owner.owner_id, p).catch(() => setError('Could not export'))} />)}
        </>}
      </div>
    </div>
  );
}
