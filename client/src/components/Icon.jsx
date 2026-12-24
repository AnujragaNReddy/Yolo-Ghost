import {
  BellRing, Camera, Clock, Copy, FilePen, FileText, FolderInput, FolderOutput, FolderPlus, FolderSearch, Ghost,
  GitBranch, Globe, Keyboard, MousePointerClick, Play, ScanText, Share2, Smartphone, Sparkles, TextCursorInput,
  Timer, Trash2, Type, Zap,
} from 'lucide-react';

// Node icons by name (the server's catalogue names them). Listed explicitly
// so only these end up in the bundle.
const ICONS = {
  BellRing, Camera, Clock, Copy, FilePen, FileText, FolderInput, FolderOutput, FolderPlus, FolderSearch, Ghost,
  GitBranch, Globe, Keyboard, MousePointerClick, Play, ScanText, Share2, Smartphone, Sparkles, TextCursorInput,
  Timer, Trash2, Type, Zap,
};

export default function Icon({ name, size = 16, ...rest }) {
  const C = ICONS[name] || Zap;
  return <C size={size} {...rest} />;
}

export const GROUP_COLORS = {
  trigger: '#f59e0b',
  ai: '#a78bfa',
  files: '#38bdf8',
  browser: '#34d399',
  phone: '#f472b6',
  logic: '#94a3b8',
};

export function groupOf(type) {
  const t = String(type || '');
  if (t.startsWith('trigger.')) return 'trigger';
  if (t.startsWith('ai.') || t === 'agent') return 'ai';
  if (t.startsWith('file.')) return 'files';
  if (t.startsWith('browser.')) return 'browser';
  if (t.startsWith('phone.')) return 'phone';
  return 'logic';
}
