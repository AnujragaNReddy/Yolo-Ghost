import db, { json } from '../db.js';
import { askAI } from './ai.js';
import { toDevices, toUser } from './events.js';
import { runChat } from './ollama.js';
import { getSettings } from './settings.js';
import { fill, fillAll } from './template.js';
import { isTrigger, topoOrder } from './nodes.js';
import { journal, redact, redactSecretsDeep, resolveSecrets, secretNames } from './safety.js';
import { actionByName, actionForTool, enabledSkillIds, getSkill, isEnabled, skillSettings, toolDefinitions, undoHandler } from './skills/index.js';

// Runs a workflow (or a task handed straight to an agent), step by step,
// recording everything. Every action says what it does — read, reversible or
// consequential — and the approval level decides what runs on its own:
//   read        only reading; anything else is refused
//   reversible  reading and undoable changes run; consequential ones ask
//   ask         everything that changes something asks
// Consequential actions (sending, paying, deleting, pushing) ask at every level.

class Rejected extends Error {}
class Cancelled extends Error {}
class Blocked extends Error {}

export const LEVELS = ['read', 'reversible', 'ask'];
export const normLevel = (m) => ({ risky: 'reversible', trusted: 'reversible', always: 'ask' })[m] || (LEVELS.includes(m) ? m : 'reversible');

const active = new Map(); // runId -> { controller }
const waiting = new Map(); // approvalId -> { resolve, reject }

const now = () => Date.now();

/** One readable line: library errors carry colour codes and call logs. */
const tidy = (e) => String(e?.message || e || 'Failed').replace(/\x1b\[[0-9;]*m/g, '').split(/\nCall log:|\n=+/)[0].trim().split('\n').slice(0, 3).join(' ');
const MAX_STORED = 60_000;

function store(value) {
  if (value === undefined) return null;
  const s = JSON.stringify(value);
  return s.length > MAX_STORED ? JSON.stringify({ text: `${s.slice(0, MAX_STORED)}…`, truncated: true }) : s;
}

export function publicRun(r) {
  if (!r) return null;
  return {
    id: r.id,
    workflowId: r.workflow_id,
    agentId: r.agent_id,
    title: r.title,
    triggerType: r.trigger_type,
    triggerData: json(r.trigger_data, {}),
    status: r.status,
    result: json(r.result),
    error: r.error,
    startedAt: r.started_at,
    endedAt: r.ended_at,
    createdAt: r.created_at,
    undoable: undoableCount(r.id),
  };
}

export function publicStep(s) {
  return {
    id: s.id,
    runId: s.run_id,
    parentId: s.parent_id,
    nodeId: s.node_id,
    type: s.type,
    label: s.label,
    status: s.status,
    input: json(s.input),
    output: json(s.output),
    error: s.error,
    startedAt: s.started_at,
    endedAt: s.ended_at,
  };
}

export function publicApproval(a) {
  return {
    id: a.id,
    runId: a.run_id,
    stepId: a.step_id,
    action: a.action,
    summary: a.summary,
    details: json(a.details, {}),
    status: a.status,
    decidedBy: a.decided_by,
    note: a.note,
    createdAt: a.created_at,
    decidedAt: a.decided_at,
    runTitle: a.run_title,
  };
}

const getRun = (id) => db.prepare('SELECT * FROM runs WHERE id = ?').get(id);

function updateRun(run, fields) {
  const keys = Object.keys(fields);
  db.prepare(`UPDATE runs SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => fields[k]), run.id);
  const row = getRun(run.id);
  toUser(run.user_id, 'run:update', publicRun(row));
  return row;
}

function addStep(run, { parentId = null, nodeId = null, type, label, input, status = 'running' }) {
  const t = now();
  const { lastInsertRowid } = db
    .prepare('INSERT INTO run_steps (run_id, parent_id, node_id, type, label, status, input, started_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(run.id, parentId, nodeId, type, label, status, store(input), t);
  const step = db.prepare('SELECT * FROM run_steps WHERE id = ?').get(lastInsertRowid);
  toUser(run.user_id, 'run:step', publicStep(step));
  return step;
}

function updateStep(run, step, fields) {
  const keys = Object.keys(fields);
  db.prepare(`UPDATE run_steps SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => fields[k]), step.id);
  const row = db.prepare('SELECT * FROM run_steps WHERE id = ?').get(step.id);
  toUser(run.user_id, 'run:step', publicStep(row));
  return row;
}

function checkCancelled(signal) {
  if (signal.aborted) throw new Cancelled('Cancelled');
}

// ---------------------------------------------------------------- approvals

export async function effectOf(action, args, ctx) {
  const e = typeof action.effect === 'function' ? await action.effect(args, ctx) : action.effect;
  return ['read', 'reversible', 'consequential'].includes(e) ? e : 'consequential';
}

/** Decides whether an action may run, must ask, or is refused at this level. */
async function gate(action, args, ctx, level) {
  const effect = await effectOf(action, args, ctx);
  if (effect === 'read') return { effect, ask: false };
  if (level === 'read') throw new Blocked(`This is read-only, so Ghost may not: ${action.describe(args)}. Change the approval level to allow changes.`);
  return { effect, ask: effect === 'consequential' || level === 'ask' };
}

/** Pauses until the approval is decided. Throws Rejected or Cancelled. */
async function askApproval(run, step, action, args, signal, { plan, effect } = {}) {
  const summary = plan?.summary || action.describe(args);
  const details = { effect, ...(plan?.lines ? { plan: plan.lines.slice(0, 300) } : args) };
  const { lastInsertRowid } = db
    .prepare('INSERT INTO approvals (user_id, run_id, step_id, action, summary, details, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(run.user_id, run.id, step.id, action.name, summary, store(redactSecretsDeep(run.user_id, details)), now());
  const approval = { ...db.prepare('SELECT * FROM approvals WHERE id = ?').get(lastInsertRowid), run_title: run.title };
  updateStep(run, step, { status: 'waiting' });
  updateRun(run, { status: 'waiting_approval' });
  const pub = publicApproval(approval);
  toUser(run.user_id, 'approval:new', pub);
  toDevices(run.user_id, 'approval:new', pub);

  const decision = await new Promise((resolve, reject) => {
    waiting.set(approval.id, { resolve, reject });
    const onAbort = () => reject(new Cancelled('Cancelled'));
    if (signal.aborted) onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
  }).finally(() => waiting.delete(approval.id));

  updateRun(run, { status: 'running' });
  if (!decision.approved) {
    updateStep(run, step, { status: 'rejected', error: decision.note || 'Rejected', ended_at: now() });
    throw new Rejected(`Not approved: ${summary}${decision.note ? ` (${decision.note})` : ''}`);
  }
  updateStep(run, step, { status: 'running' });
}

export function decideApproval(userId, approvalId, approved, by = 'web', note = '') {
  const a = db.prepare('SELECT * FROM approvals WHERE id = ? AND user_id = ?').get(approvalId, userId);
  if (!a) throw Object.assign(new Error('Approval not found'), { status: 404 });
  if (a.status !== 'pending') throw Object.assign(new Error(`Already ${a.status}`), { status: 409 });
  db.prepare('UPDATE approvals SET status = ?, decided_by = ?, note = ?, decided_at = ? WHERE id = ?').run(
    approved ? 'approved' : 'rejected', by, String(note || '').slice(0, 500), now(), approvalId
  );
  const row = db.prepare('SELECT a.*, r.title AS run_title FROM approvals a JOIN runs r ON r.id = a.run_id WHERE a.id = ?').get(approvalId);
  const pub = publicApproval(row);
  toUser(userId, 'approval:update', pub);
  toDevices(userId, 'approval:update', pub);
  waiting.get(approvalId)?.resolve({ approved, note });
  return pub;
}

// ---------------------------------------------------------------- actions

async function doAction(run, ctx, { action, args, parentId, nodeId, mode, signal }) {
  if (!isEnabled(run.user_id, action.skill)) throw new Error(`The ${getSkill(action.skill)?.name || action.skill} skill is turned off. Turn it on under Skills.`);
  if (action.normalise) args = action.normalise(args);
  const level = normLevel(mode);
  const step = addStep(run, { parentId, nodeId, type: action.name, label: action.describe(args), input: args });
  const actx = {
    ...ctx,
    signal,
    stepId: step.id,
    skillId: action.skill,
    settings: skillSettings(run.user_id, action.skill),
    journal: (kind, data) => journal({ userId: run.user_id, runId: run.id, stepId: step.id, skillId: action.skill }, kind, data),
    ai: (prompt, opts = {}) => askAI(run.user_id, prompt, { ...opts, signal }),
  };
  try {
    // Catch impossible requests before bothering the user with an approval.
    if (action.check) await action.check(args, actx);
    const { effect, ask } = await gate(action, args, actx, level);
    // Actions with a plan show the whole plan in one approval (e.g. 40 file moves).
    const plan = action.plan ? await action.plan(args, actx) : null;
    if (plan?.empty) {
      const output = { text: plan.empty, count: 0 };
      updateStep(run, step, { status: 'succeeded', output: store(output), ended_at: now() });
      return output;
    }
    if (plan?.summary) updateStep(run, step, { label: plan.summary });
    if (ask) await askApproval(run, step, action, args, signal, { plan, effect });
    checkCancelled(signal);
    // Saved secrets are put in only now, so they never reach logs or models.
    const output = redactSecretsDeep(run.user_id, await action.run(resolveSecrets(run.user_id, args), actx, plan));
    updateStep(run, step, { status: 'succeeded', output: store(output), ended_at: now() });
    return output;
  } catch (e) {
    const err = e?.cancelled ? new Cancelled('Cancelled') : e;
    if (!(err instanceof Rejected)) updateStep(run, step, { status: err instanceof Cancelled ? 'cancelled' : err instanceof Blocked ? 'blocked' : 'failed', error: tidy(err), ended_at: now() });
    err.message = tidy(err);
    throw err;
  }
}

// ---------------------------------------------------------------- agents

export function publicAgent(a) {
  return {
    id: a.id,
    name: a.name,
    emoji: a.emoji,
    description: a.description,
    instructions: a.instructions,
    model: a.model,
    tools: json(a.tools, []),
    approvalMode: a.approval_mode,
    maxSteps: a.max_steps,
    createdAt: a.created_at,
    updatedAt: a.updated_at,
  };
}

function agentSystem(agent, settings, userId) {
  const level = normLevel(agent.approvalMode);
  const secrets = secretNames(userId);
  return [
    `You are ${agent.name}, an assistant inside Ghost that does real tasks on the user's computer and phone using tools.`,
    agent.instructions?.trim(),
    `Today is ${new Date().toString()}.`,
    agent.tools.some((t) => ['files', 'dev', 'android', 'images'].includes(t)) ? `Files: you may only use these folders: ${settings.fileRoots.join(', ')}. Use full paths inside them.` : '',
    level === 'read' ? 'You are read-only: you may look and report, but every tool that changes something will be refused.' : '',
    secrets.length && agent.tools.includes('browser') ? `To type a saved password or key, write {{secret.NAME}} as the value; Ghost fills it in without you seeing it. Saved names: ${secrets.join(', ')}.` : '',
    'Passwords, one-time codes and card numbers are hidden from you on purpose. Never ask the user to paste them.',
    'Work step by step: call one tool, look at the result, then decide the next step. Do not invent file names or page content; look first.',
    'Some actions need the user\'s approval. If a tool result says the user rejected it, do not try the same thing again; explain or try a different way.',
    'When the task is done, reply with a short plain summary of what you did and the result. Do not call a tool in that reply.',
  ].filter(Boolean).join('\n\n');
}

/**
 * Small models get tool names slightly wrong ("mkdir", "file.move",
 * "move_files"). Map such a name to the real tool, or null.
 */
export function resolveToolName(raw, toolNames) {
  const name = String(raw || '').trim().toLowerCase().replace(/[.\s-]+/g, '_');
  if (toolNames.has(name)) return name;
  const all = [...toolNames];
  const bare = name.replace(/^(file|files|browser|phone|task|tasks|email|mail|code|git|android|dev|image|images|picture|pictures)_/, '').replace(/_?files?$/, '');
  return (
    all.find((t) => t.endsWith(`_${name}`)) ||
    all.find((t) => t.split('_').slice(1).join('_') === bare) ||
    all.find((t) => bare && t.includes(bare)) ||
    null
  );
}

/** Small models sometimes write a tool call as JSON text instead of a real call. */
function toolCallFromText(content, toolNames) {
  const m = String(content || '').match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const obj = JSON.parse(m[0]);
    const raw = obj.name || obj.function || obj.tool || obj.action;
    if (!raw) return null;
    return { name: resolveToolName(raw, toolNames) || String(raw), arguments: obj.arguments || obj.parameters || obj.args || obj.input || {}, fromText: true };
  } catch {
    return null;
  }
}

/** True when a text reply announces work still to do ("I will move…", "Next, create…"). */
export function soundsUnfinished(text) {
  const t = String(text || '').toLowerCase();
  if (!t.trim()) return false;
  return /\b(i will|i'll|i am going to|i'm going to|let me|next,? i|then,? i|i would|i need to|i can now|now i)\b/.test(t)
    || /\b(will be (moved|created|copied|deleted|written|renamed))\b/.test(t)
    || /^\s*\{\s*"(name|function|tool)"/.test(t);
}

function forModel(output, userId) {
  const { image, ...rest } = output || {};
  const s = redact(userId, JSON.stringify(image ? { ...rest, image: '(screenshot taken)' } : rest));
  return s.length > 6000 ? `${s.slice(0, 6000)}…(truncated)` : s;
}

async function runAgent(run, ctx, agentRow, task, { parentId, signal }) {
  const agent = publicAgent(agentRow);
  const settings = getSettings(run.user_id);
  const model = agent.model || settings.defaultModel;
  const on = new Set(enabledSkillIds(run.user_id));
  const tools = toolDefinitions(agent.tools.filter((t) => on.has(t)));
  const toolNames = new Set(tools.map((t) => t.function.name));
  const messages = [
    { role: 'system', content: agentSystem(agent, settings, run.user_id) },
    { role: 'user', content: redact(run.user_id, String(task || '').trim()) || 'Introduce yourself and say what you can do.' },
  ];
  const step = addStep(run, { parentId, type: 'agent', label: `${agent.emoji} ${agent.name}`, input: { task, model } });
  try {
    let nudges = 0;
    let failNudged = false;
    const failures = new Map(); // what is still broken: key -> "label: error"
    const rejected = new Map(); // what the user said no to: key -> description
    const keyOf = (action, args) => {
      const a = action.normalise ? action.normalise(args) : args;
      return `${action.name}|${a.path || (a.files || []).join(',') || a.folder || a.url || a.selector || ''}`;
    };
    for (let turn = 0; turn < agent.maxSteps; turn++) {
      checkCancelled(signal);
      const reply = await runChat({ model, messages, tools, signal });
      let calls = reply.toolCalls.map((c) => ({ ...c, name: resolveToolName(c.name, toolNames) || c.name }));
      if (!calls.length) {
        const fromText = toolCallFromText(reply.content, toolNames);
        if (fromText) calls = [fromText];
      }
      if (!calls.length && nudges < 2 && soundsUnfinished(reply.content) && turn + 1 < agent.maxSteps) {
        // Small models often describe the plan instead of doing it: push them once or twice.
        nudges++;
        messages.push({ role: 'assistant', content: reply.content || '' });
        messages.push({ role: 'user', content: 'You described steps but did not do them. Do them now by calling the tools, one call at a time. Only answer in text when everything is done.' });
        continue;
      }
      if (!calls.length && failures.size && !failNudged && turn + 1 < agent.maxSteps) {
        failNudged = true;
        messages.push({ role: 'assistant', content: reply.content || '' });
        messages.push({ role: 'user', content: `These actions failed and are NOT done:\n${[...failures.values()].map((f) => `- ${f}`).join('\n')}\nRetry them with corrected arguments, or tell me plainly which ones failed. Do not say they succeeded.` });
        continue;
      }
      if (!calls.length) {
        let text = reply.content.trim() || '(no answer)';
        if (failures.size) text += `\n\n⚠️ Ghost check: ${failures.size} action(s) failed and were not done:\n${[...failures.values()].map((f) => `• ${f}`).join('\n')}`;
        if (rejected.size) text += `\n\n🚫 You rejected ${rejected.size} action(s), so they were not done:\n${[...rejected.values()].map((f) => `• ${f}`).join('\n')}`;
        const output = { text, turns: turn + 1, model, ...(failures.size ? { failed: [...failures.values()] } : {}), ...(rejected.size ? { rejected: [...rejected.values()] } : {}) };
        updateStep(run, step, { status: 'succeeded', output: store(output), ended_at: now() });
        return output;
      }
      messages.push({ role: 'assistant', content: reply.content || '', tool_calls: calls.map((c) => ({ function: { name: c.name, arguments: c.arguments } })) });
      for (const call of calls) {
        const action = actionForTool(call.name);
        let result;
        if (!action || !toolNames.has(call.name)) {
          result = { error: `No tool called "${call.name}". Use one of: ${[...toolNames].join(', ')}.` };
        } else {
          const key = keyOf(action, call.arguments || {});
          try {
            result = await doAction(run, ctx, { action, args: call.arguments || {}, parentId: step.id, mode: normLevel(agent.approvalMode), signal });
            failures.delete(key);
            rejected.delete(key);
          } catch (e) {
            if (e instanceof Cancelled) throw e;
            if (e instanceof Blocked) {
              result = { error: e.message };
              failures.set(key, `${action.label}: refused (read-only)`);
            } else if (e instanceof Rejected) {
              failures.delete(key);
              rejected.set(key, action.describe(action.normalise ? action.normalise(call.arguments || {}) : call.arguments || {}));
              result = { error: `The user rejected this action. ${e.message}` };
            } else {
              result = { error: tidy(e) };
              failures.set(key, `${action.label}: ${result.error}`);
            }
          }
        }
        messages.push({ role: 'tool', tool_name: call.name, content: forModel(result, run.user_id) });
      }
    }
    const output = { text: `Stopped after ${agent.maxSteps} steps without finishing.`, turns: agent.maxSteps, model };
    updateStep(run, step, { status: 'failed', output: store(output), error: output.text, ended_at: now() });
    throw new Error(output.text);
  } catch (e) {
    const status = e instanceof Cancelled ? 'cancelled' : 'failed';
    const cur = db.prepare('SELECT status FROM run_steps WHERE id = ?').get(step.id);
    if (cur.status === 'running' || cur.status === 'waiting') updateStep(run, step, { status, error: e.message, ended_at: now() });
    throw e;
  }
}

// ---------------------------------------------------------------- workflow nodes

function compare(value, op, other) {
  const v = typeof value === 'string' ? value : JSON.stringify(value ?? '');
  const o = String(other ?? '');
  switch (op) {
    case 'contains': return v.toLowerCase().includes(o.toLowerCase());
    case 'not_contains': return !v.toLowerCase().includes(o.toLowerCase());
    case 'equals': return v.trim().toLowerCase() === o.trim().toLowerCase();
    case 'matches': try { return new RegExp(o, 'i').test(v); } catch { throw new Error(`Bad regex: ${o}`); }
    case 'not_empty': return v.trim() !== '' && v !== '""' && v !== '[]' && v !== '{}';
    case 'gt': return Number(v) > Number(o);
    case 'lt': return Number(v) < Number(o);
    default: throw new Error(`Unknown check ${op}`);
  }
}

const sleep = (ms, signal) => new Promise((resolve, reject) => {
  const t = setTimeout(resolve, ms);
  signal.addEventListener('abort', () => { clearTimeout(t); reject(new Cancelled('Cancelled')); }, { once: true });
});

async function runNode(run, ctx, node, mode, signal) {
  const config = node.data?.config || {};
  const label = node.data?.label;
  const type = node.type;

  const action = actionByName(type);
  if (action) {
    const args = fillAll(config, ctx.vars);
    for (const k of Object.keys(args)) if (args[k] === '' || args[k] == null) delete args[k];
    return { output: await doAction(run, ctx, { action, args, nodeId: node.id, mode, signal }) };
  }

  if (type === 'ai.agent') {
    const agent = db.prepare('SELECT * FROM agents WHERE id = ? AND user_id = ?').get(Number(config.agentId), run.user_id);
    if (!agent) throw new Error('Pick an agent for the "Run agent" step.');
    return { output: await runAgent(run, ctx, agent, fill(config.task, ctx.vars), { signal, parentId: null }) };
  }

  const step = addStep(run, { nodeId: node.id, type, label: label || type, input: fillAll(config, ctx.vars) });
  try {
    let output;
    let branch;
    if (type === 'ai.prompt') {
      const settings = getSettings(run.user_id);
      const model = config.model || settings.defaultModel;
      const messages = [];
      if (config.system) messages.push({ role: 'system', content: redact(run.user_id, fill(config.system, ctx.vars)) });
      messages.push({ role: 'user', content: redact(run.user_id, fill(config.prompt, ctx.vars)) || 'Hello' });
      const reply = await runChat({ model, messages, signal });
      output = { text: reply.content.trim(), model };
    } else if (type === 'logic.text') {
      output = { text: fill(config.text, ctx.vars) };
    } else if (type === 'logic.delay') {
      const secs = Math.min(3600, Math.max(0, Number(config.seconds) || 0));
      await sleep(secs * 1000, signal);
      output = { text: `Waited ${secs}s` };
    } else if (type === 'logic.condition') {
      const ok = compare(fill(config.value, ctx.vars), config.op || 'contains', fill(config.compare, ctx.vars));
      branch = ok ? 'true' : 'false';
      output = { result: ok, text: ok ? 'Yes' : 'No' };
    } else {
      throw new Error(`Unknown step type ${type}`);
    }
    updateStep(run, step, { status: 'succeeded', output: store(output), ended_at: now() });
    return { output, branch };
  } catch (e) {
    updateStep(run, step, { status: e instanceof Cancelled ? 'cancelled' : 'failed', error: e.message, ended_at: now() });
    throw e;
  }
}

async function runWorkflow(run, ctx, workflow, signal) {
  const graph = json(workflow.graph, { nodes: [], edges: [] });
  const { nodes, edges } = graph;
  const order = topoOrder(nodes, edges);
  if (!order) throw new Error('Connections form a loop.');
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const trigger = nodes.find((n) => isTrigger(n.type));
  if (!trigger) throw new Error('This workflow has no trigger.');

  const done = new Map(); // nodeId -> { branch }
  done.set(trigger.id, {});
  ctx.vars.nodes[trigger.id] = ctx.vars.trigger;
  const trigStep = addStep(run, { nodeId: trigger.id, type: trigger.type, label: trigger.data?.label || 'Trigger', input: null, status: 'succeeded' });
  updateStep(run, trigStep, { output: store(ctx.vars.trigger), ended_at: trigStep.started_at });
  let last = ctx.vars.trigger;

  for (const id of order) {
    if (id === trigger.id) continue;
    checkCancelled(signal);
    const incoming = edges.filter((e) => e.target === id);
    const live = incoming.some((e) => {
      const src = done.get(e.source);
      if (!src) return false;
      return !src.branch || !e.sourceHandle || e.sourceHandle === src.branch;
    });
    if (!live) continue; // not reached, or on the branch not taken
    const { output, branch } = await runNode(run, ctx, byId.get(id), normLevel(workflow.approval_mode), signal);
    done.set(id, { branch });
    ctx.vars.nodes[id] = output;
    ctx.vars.last = output;
    last = output;
  }
  return last;
}

// ---------------------------------------------------------------- lifecycle

/** Creates the run and starts it in the background. Returns the run row. */
export function startRun({ userId, workflowId = null, agentId = null, title, triggerType, triggerData = {}, task = '' }) {
  const t = now();
  const { lastInsertRowid } = db
    .prepare('INSERT INTO runs (user_id, workflow_id, agent_id, title, trigger_type, trigger_data, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(userId, workflowId, agentId, title, triggerType, store(triggerData), 'queued', t);
  let run = getRun(lastInsertRowid);
  toUser(userId, 'run:update', publicRun(run));

  const controller = new AbortController();
  active.set(run.id, { controller });
  const ctx = { userId, runId: run.id, vars: { trigger: triggerData, nodes: {}, last: triggerData } };

  (async () => {
    run = updateRun(run, { status: 'running', started_at: now() });
    try {
      let output;
      if (workflowId) {
        const wf = db.prepare('SELECT * FROM workflows WHERE id = ? AND user_id = ?').get(workflowId, userId);
        if (!wf) throw new Error('Workflow not found');
        output = await runWorkflow(run, ctx, wf, controller.signal);
      } else {
        const agent = db.prepare('SELECT * FROM agents WHERE id = ? AND user_id = ?').get(agentId, userId);
        if (!agent) throw new Error('Agent not found');
        output = await runAgent(run, ctx, agent, task, { signal: controller.signal });
      }
      updateRun(run, { status: 'succeeded', result: store(output), ended_at: now() });
    } catch (e) {
      const status = e instanceof Cancelled ? 'cancelled' : e instanceof Rejected ? 'rejected' : 'failed';
      updateRun(run, { status, error: tidy(e), ended_at: now() });
    } finally {
      active.delete(run.id);
      db.prepare("UPDATE approvals SET status = 'expired', decided_at = ? WHERE run_id = ? AND status = 'pending'").run(now(), run.id);
    }
  })();

  return run;
}

export function cancelRun(userId, runId) {
  const run = db.prepare('SELECT * FROM runs WHERE id = ? AND user_id = ?').get(runId, userId);
  if (!run) throw Object.assign(new Error('Run not found'), { status: 404 });
  const a = active.get(run.id);
  if (!a) throw Object.assign(new Error('This run is not running'), { status: 409 });
  a.controller.abort();
  return publicRun(run);
}

/** After a restart nothing is really running any more: say so. */
export function recoverInterrupted() {
  const t = now();
  db.prepare("UPDATE runs SET status = 'failed', error = 'Ghost stopped while this was running', ended_at = ? WHERE status IN ('queued', 'running', 'waiting_approval')").run(t);
  db.prepare("UPDATE run_steps SET status = 'failed', error = 'Interrupted', ended_at = ? WHERE status IN ('running', 'waiting')").run(t);
  db.prepare("UPDATE approvals SET status = 'expired', decided_at = ? WHERE status = 'pending'").run(t);
}

export const activeRunCount = () => active.size;

/** The emergency stop: cancels every running run of this user at once. */
export function stopAllRuns(userId) {
  let n = 0;
  for (const [runId, a] of active) {
    const run = getRun(runId);
    if (run?.user_id === userId) {
      a.controller.abort();
      n++;
    }
  }
  return n;
}

export const undoableCount = (runId) => db.prepare('SELECT COUNT(*) n FROM undo_log WHERE run_id = ? AND undone_at IS NULL').get(runId).n;

/** Reverses what a run changed, newest first. Returns what happened to each change. */
export async function undoRun(userId, runId) {
  const run = db.prepare('SELECT * FROM runs WHERE id = ? AND user_id = ?').get(runId, userId);
  if (!run) throw Object.assign(new Error('Run not found'), { status: 404 });
  if (active.has(run.id)) throw Object.assign(new Error('Stop the run before undoing it.'), { status: 409 });
  const rows = db.prepare('SELECT * FROM undo_log WHERE run_id = ? AND undone_at IS NULL ORDER BY id DESC').all(run.id);
  const results = [];
  for (const r of rows) {
    const handler = undoHandler(r.kind);
    let error = null;
    try {
      if (!handler) throw new Error(`Nothing knows how to undo "${r.kind}"`);
      await handler(json(r.data, {}), { userId, settings: skillSettings(userId, r.skill) });
    } catch (e) {
      error = tidy(e);
    }
    db.prepare('UPDATE undo_log SET undone_at = ?, undo_error = ? WHERE id = ?').run(now(), error, r.id);
    results.push({ kind: r.kind, data: json(r.data, {}), ok: !error, error });
  }
  const ok = results.filter((r) => r.ok).length;
  toUser(userId, 'run:update', publicRun(getRun(run.id)));
  return { undone: ok, failed: results.length - ok, results };
}
