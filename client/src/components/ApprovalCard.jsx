import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, ShieldAlert, X } from 'lucide-react';
import Icon, { GROUP_COLORS, groupOf } from './Icon.jsx';
import { EFFECTS, timeAgo } from '../lib/format.js';
import { useGhost } from '../context/GhostContext.jsx';
import './ApprovalCard.css';

export default function ApprovalCard({ approval, showRun = true }) {
  const { decide, nodeType } = useGhost();
  const [busy, setBusy] = useState(false);
  const color = GROUP_COLORS[groupOf(approval.action)];
  const { plan, effect, ...args } = approval.details || {};
  const details = Object.entries(args).filter(([, v]) => v !== '' && v != null);
  const fx = EFFECTS[effect];

  async function go(ok) {
    setBusy(true);
    await decide(approval.id, ok);
    setBusy(false);
  }

  return (
    <div className="approval-card">
      <div className="approval-icon" style={{ color, background: `color-mix(in srgb, ${color} 14%, transparent)` }}>
        <Icon name={nodeType(approval.action)?.icon || 'Zap'} size={18} />
      </div>
      <div className="approval-main">
        <div className="approval-title">
          <ShieldAlert size={14} className="approval-shield" />
          {approval.summary}
        </div>
        {fx && (
          <div className="approval-effect">
            <span className={`badge ${fx.kind}`}>{effect === 'consequential' ? 'Consequential' : fx.label}</span>
            <span className="faint">{effect === 'consequential' ? 'This cannot simply be undone, so Ghost always asks.' : 'You asked to approve every change.'}</span>
          </div>
        )}
        {Array.isArray(plan) && plan.length > 0 && (
          <ul className="approval-plan mono">
            {plan.slice(0, 60).map((line, i) => <li key={i}>{line}</li>)}
            {plan.length > 60 && <li className="faint">…and {plan.length - 60} more</li>}
          </ul>
        )}
        {!plan && details.length > 0 && (
          <dl className="approval-details">
            {details.map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd className="mono">{typeof v === 'string' ? v : JSON.stringify(v)}</dd>
              </div>
            ))}
          </dl>
        )}
        <div className="approval-meta faint">
          {showRun && <><Link to={`/runs/${approval.runId}`}>{approval.runTitle || `Run #${approval.runId}`}</Link> · </>}
          {timeAgo(approval.createdAt)}
        </div>
      </div>
      <div className="approval-actions">
        <button className="btn ok sm" disabled={busy} onClick={() => go(true)}><Check size={14} /> Approve</button>
        <button className="btn danger sm" disabled={busy} onClick={() => go(false)}><X size={14} /> Reject</button>
      </div>
    </div>
  );
}
