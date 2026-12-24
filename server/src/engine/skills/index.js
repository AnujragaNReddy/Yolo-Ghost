import db, { json } from '../../db.js';
import { seal, unseal } from '../safety.js';
import { BUILTIN_SKILLS } from './builtin.js';
import { externalSkills } from './external.js';

// The skill registry: every capability Ghost has comes from a skill, built in
// or installed. Agents get the tools of the skills they are given; workflows
// get the nodes. People switch skills on and off and keep their settings here.

export const EFFECTS = ['read', 'reversible', 'consequential'];

for (const s of BUILTIN_SKILLS) for (const a of s.actions) a.skill = s.id;

export const allSkills = () => [...BUILTIN_SKILLS, ...externalSkills()];
export const getSkill = (id) => allSkills().find((s) => s.id === id) || null;

export function allActions() {
  return allSkills().flatMap((s) => s.actions);
}

export const actionByName = (name) => allActions().find((a) => a.name === name) || null;
/** Tool names swap the first "." for "_" (models dislike dots). */
export const actionForTool = (toolName) => actionByName(String(toolName).replace('_', '.'));

export function undoHandler(kind) {
  for (const s of allSkills()) if (s.undo?.[kind]) return s.undo[kind];
  return null;
}

// ---------------------------------------------------------------- per user

function stateRows(userId) {
  return new Map(db.prepare('SELECT * FROM user_skills WHERE user_id = ?').all(userId).map((r) => [r.skill_id, r]));
}

/** Built-in skills start switched on; installed ones start off until the person turns them on. */
export function isEnabled(userId, skillId, rows = stateRows(userId)) {
  const r = rows.get(skillId);
  if (r) return Boolean(r.enabled);
  return BUILTIN_SKILLS.some((s) => s.id === skillId);
}

export function enabledSkillIds(userId) {
  const rows = stateRows(userId);
  return allSkills().filter((s) => isEnabled(userId, s.id, rows)).map((s) => s.id);
}

export function setEnabled(userId, skillId, enabled) {
  db.prepare('INSERT INTO user_skills (user_id, skill_id, enabled) VALUES (?, ?, ?) ON CONFLICT(user_id, skill_id) DO UPDATE SET enabled = excluded.enabled')
    .run(userId, skillId, enabled ? 1 : 0);
}

const passwordKeys = (skill) => (skill.settings || []).filter((f) => f.kind === 'password').map((f) => f.key);

/** Settings with passwords decrypted. Server side only; never sent to a browser or a model. */
export function skillSettings(userId, skillId) {
  const skill = getSkill(skillId);
  const raw = json(stateRows(userId).get(skillId)?.settings, {});
  const out = { ...Object.fromEntries((skill?.settings || []).filter((f) => f.default != null).map((f) => [f.key, f.default])), ...raw };
  for (const k of passwordKeys(skill || {})) {
    if (out[k]) {
      try {
        out[k] = unseal(out[k]);
      } catch {
        out[k] = '';
      }
    }
  }
  return out;
}

export function saveSkillSettings(userId, skillId, patch) {
  const skill = getSkill(skillId);
  if (!skill) throw Object.assign(new Error('Unknown skill'), { status: 404 });
  const fields = new Map((skill.settings || []).map((f) => [f.key, f]));
  const cur = json(stateRows(userId).get(skillId)?.settings, {});
  for (const [k, v] of Object.entries(patch || {})) {
    const f = fields.get(k);
    if (!f) continue;
    if (f.kind === 'password') {
      if (v === null) delete cur[k];
      else if (typeof v === 'string' && v.trim()) cur[k] = seal(v.trim());
      // empty string = keep the stored one
    } else if (f.kind === 'number') cur[k] = Number(v) || null;
    else cur[k] = String(v ?? '').slice(0, 500);
  }
  db.prepare('INSERT INTO user_skills (user_id, skill_id, enabled, settings) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, skill_id) DO UPDATE SET settings = excluded.settings')
    .run(userId, skillId, isEnabled(userId, skillId) ? 1 : 0, JSON.stringify(cur));
}

const effectLabel = (a) => (typeof a.effect === 'string' ? a.effect : 'depends');

export function publicSkill(skill, userId, rows = stateRows(userId)) {
  const stored = json(rows.get(skill.id)?.settings, {});
  return {
    id: skill.id,
    name: skill.name,
    version: skill.version,
    author: skill.author,
    publisher: skill.publisher || skill.author,
    price: skill.price || 'Free',
    homepage: skill.homepage || null,
    icon: skill.icon || 'Puzzle',
    color: skill.color || '#94a3b8',
    description: skill.description,
    permissions: skill.permissions || [],
    builtin: BUILTIN_SKILLS.includes(skill),
    sandboxed: Boolean(skill.external),
    enabled: isEnabled(userId, skill.id, rows),
    settingsFields: skill.settings || [],
    settings: Object.fromEntries((skill.settings || []).map((f) => [f.key, f.kind === 'password' ? (stored[f.key] ? '••••••••' : '') : stored[f.key] ?? f.default ?? ''])),
    canTest: Boolean(skill.test),
    actions: skill.actions.map((a) => ({ name: a.name, label: a.label, description: a.description, effect: effectLabel(a) })),
    agentTemplates: skill.agentTemplates || [],
    workflowTemplates: skill.workflowTemplates || [],
    error: skill.error || null,
  };
}

export const publicSkills = (userId) => {
  const rows = stateRows(userId);
  return allSkills().map((s) => publicSkill(s, userId, rows));
};

// ---------------------------------------------------------------- tools for models

function schemaOf(p) {
  if (p.type === 'array') return { type: 'array', items: { type: 'string' }, description: p.description };
  return { type: p.type === 'number' ? 'number' : p.type === 'boolean' ? 'boolean' : 'string', description: p.description, ...(p.options ? { enum: p.options } : {}) };
}

/** Ollama/OpenAI-style tool definitions for the given (enabled) skills. */
export function toolDefinitions(skillIds) {
  return allSkills()
    .filter((s) => skillIds.includes(s.id))
    .flatMap((s) => s.actions)
    .map((a) => ({
      type: 'function',
      function: {
        name: a.name.replace('.', '_'),
        description: `${a.description}${a.effect === 'consequential' ? ' (Always asks the user first.)' : ''}`,
        parameters: {
          type: 'object',
          properties: Object.fromEntries(Object.entries(a.params || {}).map(([k, p]) => [k, schemaOf(p)])),
          required: Object.entries(a.params || {}).filter(([, p]) => p.required).map(([k]) => k),
        },
      },
    }));
}
