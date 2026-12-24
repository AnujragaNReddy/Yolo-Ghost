import db, { json } from '../db.js';
import { ACTION_BY_NAME, actionForTool, toolDefinitions } from './actions/index.js';
import { toDevices, toUser } from './events.js';
import { runChat } from './ollama.js';
import { getSettings } from './settings.js';
import { fill, fillAll } from './template.js';
import { isTrigger, topoOrder } from './nodes.js';

// Runs a workflow (or a task handed straight to an agent), step by step,
// recording everything. Risky actions pause the run until someone approves.

class Rejected extends Error {}
class Cancelled extends Error {}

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

async function needsApproval(action, args, ctx, mode) {
  if (mode === 'trusted') return false;
  if (mode === 'always') return true;
  return Boolean(await action.risky(args, ctx));
}

/** Pauses until the approval is decided. Throws Rejected or Cancelled. */
async function askApproval(run, step, action, args, signal) {
  const summary = action.describe(args);
  const { lastInsertRowid } = db
    .prepare('INSERT INTO approvals (user_id, run_id, step_id, action, summary, details, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(run.user_id, run.id, step.id, action.name, summary, store(args), now());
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
  const step = addStep(run, { parentId, nodeId, type: action.name, label: action.describe(args), input: args });
  try {
    if (await needsApproval(action, args, ctx, mode)) await askApproval(run, step, action, args, signal);
    checkCancelled(signal);
    const output = await action.run(args, ctx);
    updateStep(run, step, { status: 'succeeded', output: store(output), ended_at: now() });
    return output;
  } catch (e) {
    if (!(e instanceof Rejected)) updateStep(run, step, { status: e instanceof Cancelled ? 'cancelled' : 'failed', error: tidy(e), ended_at: now() });
    e.message = tidy(e);
    throw e;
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

function agentSystem(agent, settings) {
  return [
    `You are ${agent.name}, an assistant inside Ghost that does real tasks on the user's computer and phone using tools.`,
    agent.instructions?.trim(),
    `Today is ${new Date().toString()}.`,
    agent.tools.includes('files') ? `Files: you may only use these folders: ${settings.fileRoots.join(', ')}. Use full paths inside them.` : '',
    'Work step by step: call one tool, look at the result, then decide the next step. Do not invent file names or page content; look first.',
    'Some actions need the user\'s approval. If a tool result says the user rejected it, do not try the same thing again; explain or try a different way.',
    'When the task is done, reply with a short plain summary of what you did and the result. Do not call a tool in that reply.',
  ].filter(Boolean).join('\n\n');
}

/** Small models sometimes write a tool call as JSON text instead of a real call. */
function toolCallFromText(content, toolNames) {
  const m = String(content || '').match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const obj = JSON.parse(m[0]);
    const name = obj.name || obj.function || obj.tool;
    if (!toolNames.has(name)) return null;
    return { name, arguments: obj.arguments || obj.parameters || obj.args || {} };
  } catch {
    return null;
  }
}

function forModel(output) {
  const { image, ...rest } = output || {};
  const s = JSON.stringify(image ? { ...rest, image: '(screenshot taken)' } : rest);
  return s.length > 6000 ? `${s.slice(0, 6000)}…(truncated)` : s;
}

async function runAgent(run, ctx, agentRow, task, { parentId, signal }) {
  const agent = publicAgent(agentRow);
  const settings = getSettings(run.user_id);
  const model = agent.model || settings.defaultModel;
  const tools = toolDefinitions(agent.tools);
  const toolNames = new Set(tools.map((t) => t.function.name));
  const messages = [
    { role: 'system', content: agentSystem(agent, settings) },
    { role: 'user', content: String(task || '').trim() || 'Introduce yourself and say what you can do.' },
  ];
  const step = addStep(run, { parentId, type: 'agent', label: `${agent.emoji} ${agent.name}`, input: { task, model } });
  try {
    for (let turn = 0; turn < agent.maxSteps; turn++) {
      checkCancelled(signal);
      const reply = await runChat({ model, messages, tools, signal });
      let calls = reply.toolCalls;
      if (!calls.length) {
        const fromText = toolCallFromText(reply.content, toolNames);
        if (fromText) calls = [fromText];
      }
      if (!calls.length) {
        const output = { text: reply.content.trim() || '(no answer)', turns: turn + 1, model };
        updateStep(run, step, { status: 'succeeded', output: store(output), ended_at: now() });
        return output;
      }
      messages.push({ role: 'assistant', content: reply.content || '', tool_calls: calls.map((c) => ({ function: { name: c.name, arguments: c.arguments } })) });
      for (const call of calls) {
        const action = actionForTool(call.name);
        let result;
        if (!action || !toolNames.has(call.name)) {
          result = { error: `No tool called ${call.name}.` };
        } else {
          try {
            result = await doAction(run, ctx, { action, args: call.arguments || {}, parentId: step.id, mode: agent.approvalMode, signal });
          } catch (e) {
            if (e instanceof Cancelled) throw e;
            result = { error: e instanceof Rejected ? `The user rejected this action. ${e.message}` : tidy(e) };
          }
        }
        messages.push({ role: 'tool', tool_name: call.name, content: forModel(result) });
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

  const action = ACTION_BY_NAME.get(type);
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
      if (config.system) messages.push({ role: 'system', content: fill(config.system, ctx.vars) });
      messages.push({ role: 'user', content: fill(config.prompt, ctx.vars) || 'Hello' });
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
    const { output, branch } = await runNode(run, ctx, byId.get(id), workflow.approval_mode, signal);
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
