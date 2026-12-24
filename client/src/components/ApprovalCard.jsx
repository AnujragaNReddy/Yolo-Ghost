import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, ShieldAlert, X } from 'lucide-react';
import Icon, { GROUP_COLORS, groupOf } from './Icon.jsx';
import { timeAgo } from '../lib/format.js';
import { useGhost } from '../context/GhostContext.jsx';
import './ApprovalCard.css';

const NODE_ICON = {
  'file.write': 'FilePen', 'file.copy': 'Copy', 'file.move': 'FolderOutput', 'file.delete': 'Trash2',
  'browser.click': 'MousePointerClick', 'browser.press': 'Keyboard', 'browser.fill': 'TextCursorInput', 'phone.notify': 'Smartphone',
};

export default function ApprovalCard({ approval, showRun = true }) {
  const { decide } = useGhost();
  const [busy, setBusy] = useState(false);
  const color = GROUP_COLORS[groupOf(approval.action)];
  const details = Object.entries(approval.details || {}).filter(([, v]) => v !== '' && v != null);

  async function go(ok) {
    setBusy(true);
    await decide(approval.id, ok);
    setBusy(false);
  }

  return (
    <div className="approval-card">
      <div className="approval-icon" style={{ color, background: `color-mix(in srgb, ${color} 14%, transparent)` }}>
        <Icon name={NODE_ICON[approval.action] || 'Zap'} size={18} />
      </div>
      <div className="approval-main">
        <div className="approval-title">
          <ShieldAlert size={14} className="approval-shield" />
          {approval.summary}
        </div>
        {details.length > 0 && (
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
