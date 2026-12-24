import { CircleCheck, CircleDashed, CirclePause, CircleSlash, CircleX, Hand, LoaderCircle, Lock } from 'lucide-react';

const MAP = {
  queued: ['', CircleDashed, 'Queued'],
  running: ['info', LoaderCircle, 'Running'],
  waiting_approval: ['warn', Hand, 'Needs approval'],
  waiting: ['warn', Hand, 'Waiting for you'],
  succeeded: ['ok', CircleCheck, 'Done'],
  approved: ['ok', CircleCheck, 'Approved'],
  failed: ['err', CircleX, 'Failed'],
  rejected: ['err', CircleSlash, 'Rejected'],
  cancelled: ['', CirclePause, 'Cancelled'],
  expired: ['', CirclePause, 'Expired'],
  pending: ['warn', Hand, 'Pending'],
  blocked: ['err', Lock, 'Blocked (read-only)'],
};

export default function StatusBadge({ status, compact = false }) {
  const [kind, Icon, label] = MAP[status] || ['', CircleDashed, status];
  return (
    <span className={`badge ${kind}`} title={label}>
      <Icon size={12} className={status === 'running' ? 'spin' : ''} />
      {!compact && label}
    </span>
  );
}
