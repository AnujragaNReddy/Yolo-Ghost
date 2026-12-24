import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { PageHeader } from '../components/Layout.jsx';
import RunList from '../components/RunList.jsx';
import { useGhost } from '../context/GhostContext.jsx';

const FILTERS = [
  ['', 'All'], ['running', 'Running'], ['waiting_approval', 'Needs approval'], ['succeeded', 'Done'], ['failed', 'Failed'], ['rejected', 'Rejected'], ['cancelled', 'Cancelled'],
];

export default function RunsPage() {
  const { api, toast } = useGhost();
  const [status, setStatus] = useState('');
  const [version, setVersion] = useState(0);

  async function clear() {
    if (!window.confirm('Delete all finished runs from history?')) return;
    const { deleted } = await api.clearRuns();
    toast(`Deleted ${deleted} run(s)`, 'ok');
    setVersion((v) => v + 1);
  }

  return (
    <div className="page">
      <PageHeader
        title="History"
        subtitle="Every run, with each step it took, what went in and what came out."
        actions={<button className="btn ghost" onClick={clear}><Trash2 size={15} /> Clear finished</button>}
      />
      <div className="row filter-row" role="tablist" style={{ marginBottom: 14, flexWrap: 'wrap', gap: 6 }}>
        {FILTERS.map(([v, label]) => (
          <button key={v} role="tab" aria-selected={status === v} className={`btn sm ${status === v ? 'primary' : ''}`} onClick={() => setStatus(v)}>{label}</button>
        ))}
      </div>
      <RunList key={version} filter={{ status }} limit={100} empty={status ? 'No runs with this status.' : 'Nothing has run yet.'} />
    </div>
  );
}
