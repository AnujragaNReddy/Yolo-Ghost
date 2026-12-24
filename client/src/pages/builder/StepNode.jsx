import { memo } from 'react';
import { Handle, Position } from '@xyflow/react';
import { CircleCheck, CircleX, Hand, LoaderCircle, ShieldAlert, CircleSlash } from 'lucide-react';
import Icon, { GROUP_COLORS, groupOf } from '../../components/Icon.jsx';

const STATUS_ICON = { running: LoaderCircle, waiting: Hand, succeeded: CircleCheck, failed: CircleX, rejected: CircleSlash, cancelled: CircleX };

/** One summary line from the step's settings, so the canvas reads at a glance. */
function summary(def, config = {}) {
  if (!def) return '';
  for (const f of def.fields || []) {
    const v = config[f.key];
    if (v === undefined || v === '' || v === false) continue;
    if (f.kind === 'select') return f.options?.find((o) => o.value === v)?.label || String(v);
    if (f.kind === 'boolean') continue;
    return String(v).replace(/\s+/g, ' ');
  }
  return def.description;
}

function StepNode({ id, data, selected }) {
  const { def, ghostType, label, config, runStatus } = data;
  const group = groupOf(ghostType);
  const color = GROUP_COLORS[group];
  const trigger = group === 'trigger';
  const branches = def?.branches;
  const S = STATUS_ICON[runStatus];

  return (
    <div className={`step-node${selected ? ' selected' : ''}${runStatus ? ` run-${runStatus}` : ''}`} style={{ '--node-color': color }}>
      {!trigger && <Handle type="target" position={Position.Left} className="step-handle" />}
      <div className="step-top">
        <span className="step-icon"><Icon name={def?.icon} size={15} /></span>
        <span className="step-kind">{trigger ? 'Trigger' : def?.label || ghostType}</span>
        {def?.riskyAlways && <ShieldAlert size={13} className="step-risky" title="Always asks for approval" />}
        {S && <S size={14} className={`step-status ${runStatus === 'running' ? 'spin' : ''}`} />}
      </div>
      <div className="step-label">{label || def?.label}</div>
      <div className="step-summary">{summary(def, config)}</div>
      <div className="step-id mono">{id}</div>
      {branches ? (
        <>
          <Handle type="source" id="true" position={Position.Right} className="step-handle yes" style={{ top: '38%' }} />
          <span className="branch-label yes" style={{ top: '38%' }}>Yes</span>
          <Handle type="source" id="false" position={Position.Right} className="step-handle no" style={{ top: '72%' }} />
          <span className="branch-label no" style={{ top: '72%' }}>No</span>
        </>
      ) : (
        <Handle type="source" position={Position.Right} className="step-handle" />
      )}
    </div>
  );
}

export default memo(StepNode);
