import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bot, ChevronRight, Workflow } from 'lucide-react';
import StatusBadge from './StatusBadge.jsx';
import { duration, timeAgo, TRIGGER_LABELS } from '../lib/format.js';
import { useGhost } from '../context/GhostContext.jsx';
import { useSocketEvent } from '../context/SocketContext.jsx';
import './RunList.css';

/** Runs, newest first, kept live. `filter` = query for /runs. */
export default function RunList({ filter = {}, limit = 50, empty = 'Nothing has run yet.', onLoaded }) {
  const { api } = useGhost();
  const [runs, setRuns] = useState(null);
  const [, tick] = useState(0);
  const key = JSON.stringify(filter);

  useEffect(() => {
    let live = true;
    api.runs({ ...filter, limit }).then((d) => {
      if (!live) return;
      setRuns(d.runs);
      onLoaded?.(d.runs);
    }).catch(() => setRuns([]));
    return () => { live = false; };
  }, [api, key, limit]); // eslint-disable-line react-hooks/exhaustive-deps

  // Running durations keep counting.
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);

  useSocketEvent('run:update', useCallback((run) => {
    const f = JSON.parse(key);
    if (f.status && run.status !== f.status) return setRuns((rs) => rs?.filter((r) => r.id !== run.id));
    if (f.workflowId && run.workflowId !== Number(f.workflowId)) return;
    if (f.agentId && run.agentId !== Number(f.agentId)) return;
    setRuns((rs) => {
      if (!rs) return rs;
      const i = rs.findIndex((r) => r.id === run.id);
      if (i === -1) return [run, ...rs].slice(0, limit);
      const next = [...rs];
      next[i] = run;
      return next;
    });
  }, [key, limit]));

  if (!runs) return <div className="run-list skeleton">{[0, 1, 2].map((i) => <div key={i} className="run-row pulse" />)}</div>;
  if (!runs.length) return <div className="empty">{empty}</div>;

  return (
    <div className="run-list">
      {runs.map((r) => (
        <Link key={r.id} to={`/runs/${r.id}`} className={`run-row s-${r.status}`}>
          <span className="run-kind">{r.workflowId ? <Workflow size={15} /> : <Bot size={15} />}</span>
          <span className="run-title">
            <span className="run-name">{r.title}</span>
            <span className="run-sub faint">
              #{r.id} · {TRIGGER_LABELS[r.triggerType] || r.triggerType}
              {r.error && <span className="run-error"> · {r.error}</span>}
            </span>
          </span>
          <StatusBadge status={r.status} />
          <span className="run-time faint">
            <span>{timeAgo(r.createdAt)}</span>
            <span className="mono">{duration(r.startedAt, r.endedAt)}</span>
          </span>
          <ChevronRight size={16} className="faint" />
        </Link>
      ))}
    </div>
  );
}
