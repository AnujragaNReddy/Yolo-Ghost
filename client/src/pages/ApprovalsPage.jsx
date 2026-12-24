import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ShieldCheck } from 'lucide-react';
import { PageHeader } from '../components/Layout.jsx';
import ApprovalCard from '../components/ApprovalCard.jsx';
import StatusBadge from '../components/StatusBadge.jsx';
import { timeAgo } from '../lib/format.js';
import { useGhost } from '../context/GhostContext.jsx';

export default function ApprovalsPage() {
  const { api, pending } = useGhost();
  const [history, setHistory] = useState([]);
  useEffect(() => {
    api.approvals().then((d) => setHistory(d.approvals.filter((a) => a.status !== 'pending')));
  }, [api, pending.length]);

  return (
    <div className="page">
      <PageHeader title="Approvals" subtitle="Consequential steps — sending, paying, deleting, pushing — always wait here for you. You can also answer from the phone." />
      {pending.length === 0 ? (
        <div className="empty"><ShieldCheck size={34} /><p>Nothing is waiting for you.</p></div>
      ) : (
        <div className="grid">{pending.map((a) => <ApprovalCard key={a.id} approval={a} />)}</div>
      )}
      {history.length > 0 && (
        <>
          <h2 className="section-title">Decided</h2>
          <div className="card" style={{ overflow: 'hidden' }}>
            <table className="table">
              <thead><tr><th>Decision</th><th>Action</th><th>Run</th><th>By</th><th>When</th></tr></thead>
              <tbody>
                {history.map((a) => (
                  <tr key={a.id}>
                    <td><StatusBadge status={a.status} /></td>
                    <td className="table-wide">{a.summary}{a.note ? <span className="faint"> — {a.note}</span> : null}</td>
                    <td><Link to={`/runs/${a.runId}`}>{a.runTitle || `#${a.runId}`}</Link></td>
                    <td className="faint">{a.decidedBy || '—'}</td>
                    <td className="faint">{timeAgo(a.decidedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
