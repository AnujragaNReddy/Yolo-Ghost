import { fileActions } from './files.js';
import { browserActions } from './browser.js';
import { phoneActions } from './phone.js';

// The things Ghost can do. Workflow action nodes and agent tools both run
// through these, so the approval rules are the same either way.
export const ACTIONS = [...fileActions, ...browserActions, ...phoneActions];
export const ACTION_BY_NAME = new Map(ACTIONS.map((a) => [a.name, a]));

export const TOOL_GROUPS = [
  { id: 'files', label: 'Files', description: 'List, read, write, move, copy and delete in allowed folders' },
  { id: 'browser', label: 'Browser', description: 'Open pages, read them, type, click' },
  { id: 'phone', label: 'Phone', description: 'Send notifications to the paired phone' },
];

/** Ollama/OpenAI-style tool definitions for the given groups. */
export function toolDefinitions(groups) {
  return ACTIONS.filter((a) => groups.includes(a.category)).map((a) => ({
    type: 'function',
    function: {
      name: a.name.replace('.', '_'),
      description: a.description,
      parameters: {
        type: 'object',
        properties: Object.fromEntries(
          Object.entries(a.params).map(([k, p]) => [k, { type: p.type, description: p.description }])
        ),
        required: Object.entries(a.params).filter(([, p]) => p.required).map(([k]) => k),
      },
    },
  }));
}

export const actionForTool = (toolName) => ACTION_BY_NAME.get(String(toolName).replace('_', '.'));
