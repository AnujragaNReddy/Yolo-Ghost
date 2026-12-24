# Building Ghost skills

Everything Ghost can do comes from a **skill**: Files, Browser, Tasks, Email, Developer, Android and Phone are built in. You can add your own.

A skill gives Ghost:
- new **actions**, which are steps in the workflow builder and tools for agents;
- **agent templates**;
- **workflow templates**.

People install a skill, read the permissions it asks for, and switch it on.

The complete working example is [`skills/bizreport`](../skills/bizreport). It turns a sales CSV into a report.

## The two files

```
myskill/
  skill.json     what the skill is, what it may do, its actions and templates
  main.js        the code: one async function per action
  package.json   { "type": "module" } so main.js loads as an ES module
```

### skill.json

```json
{
  "id": "bizreport",
  "name": "Business reporting",
  "version": "1.0.0",
  "author": "Your name",
  "publisher": "Your company",
  "price": "Free",
  "description": "One or two sentences people see on the Skills page.",
  "icon": "BarChart3",
  "color": "#f97316",
  "main": "main.js",
  "permissions": ["files.read", "files.write", "ai"],
  "actions": [
    {
      "name": "bizreport.sales_summary",
      "label": "Sales report from CSV",
      "description": "What it does, written for both people and the AI that picks tools.",
      "effect": "reversible",
      "params": {
        "file": { "type": "string", "description": "CSV file path", "required": true },
        "insights": { "type": "boolean", "description": "Add AI-written insights" }
      }
    }
  ],
  "agentTemplates": [],
  "workflowTemplates": []
}
```

| Field | Rules |
| --- | --- |
| `id` | 2–31 lowercase letters or digits, starting with a letter. It must be the folder name. Some ids are reserved: `files`, `browser`, `email`, `dev`, `android`, `tasks`, `phone`. |
| `actions[].name` | `<id>.<name>`, using lowercase, digits and `_`. |
| `actions[].effect` | `read`, `reversible` or `consequential`. See the next section. |
| `params` | Types are `string`, `number`, `boolean`, or `string` with `"options": [...]`. |
| `icon` | Any [Lucide](https://lucide.dev/icons) icon name in PascalCase. |

### main.js

```js
export const actions = {
  async 'bizreport.sales_summary'(args, ghost) {
    const csv = await ghost.files.read(args.file);
    // ...work it out...
    const saved = await ghost.files.write('Reports/sales-report.md', markdown);
    return { text: `Report saved to ${saved}`, saved };
  },
};
```

Each action function:
- gets the step's arguments and the `ghost` object;
- returns an object, whose `text` field is what people and agents see as the result;
- signals failure by throwing an `Error` with a message a person can act on.

## Effects: what makes Ghost trustworthy

Every action states what it does. Ghost uses that, together with the approval level a person picked, to decide whether the action runs on its own:

| Effect | Meaning | Read-only level | Undoable level (default) | Ask-every-change level |
| --- | --- | --- | --- | --- |
| `read` | Only looks. | runs | runs | runs |
| `reversible` | Changes something Ghost can undo. | refused | runs | asks |
| `consequential` | Sends, pays, deletes, publishes or pushes. | refused | **asks** | **asks** |

Ghost enforces these declarations:
- An action declared `read` cannot write files, add tasks or send notifications. The API refuses.
- Changes made through `ghost.files.write` and `ghost.tasks.add` are journaled automatically, so **Undo** on the run page reverses them.

If your action does something irreversible outside Ghost, such as calling an external API that sends money or messages, declare it `consequential`.

## The `ghost` API

| Call | Needs permission | Notes |
| --- | --- | --- |
| `ghost.files.list(folder, pattern?)` | `files.read` | Only inside the user's allowed folders. |
| `ghost.files.read(path)` | `files.read` | Returns text. Works for text, PDF and .docx files. Password and key files are refused. |
| `ghost.files.write(path, content, { append })` | `files.write` | Not allowed from `read` actions. A replaced file is backed up for Undo. |
| `ghost.ai(prompt, { json })` | `ai` | Uses the user's local model. Secrets, one-time codes and card numbers are blanked out first. With `json: true` you get parsed JSON back. |
| `ghost.tasks.list({ status, when })` | `tasks.read` | |
| `ghost.tasks.add({ title, due, remind, notes })` | `tasks.write` | `due` accepts words such as "friday 5pm". |
| `ghost.notify(title, message)` | `notify` | Goes to the user's own phone. |
| `ghost.settings()` | — | The skill's non-secret settings. |

Add `"network"` to `permissions` if your code calls web APIs with `fetch`.

## The sandbox

Installed skills do not run inside Ghost. Each one runs in its own Node.js process, started with Node's permission model (`--permission`):
- **Files:** it can read only its own folder and cannot write anywhere. Everything else goes through `ghost.files`, which keeps it inside the user's allowed folders.
- **Processes:** it cannot start other programs or worker threads.
- **Network:** none unless it declared `network`.
- **Environment:** it gets an empty environment and cannot see Ghost's keys or the vault.
- **Lifecycle:** it is stopped when a person presses **Stop**, after 10 minutes per call, and after 5 idle minutes.

So the permissions on the Skills page are what the skill can actually do, not only what it promises.

## Testing your skill

1. Install it: Ghost → **Skills** → **Add a skill**, then give the folder path. Installing is only allowed from the computer Ghost runs on. Ghost copies the folder into its data folder, so reinstall after each change.
2. Switch it on. Your actions appear in the workflow builder under the skill's name.
3. Build a workflow (**Run manually** → your action) and run it. The run page shows the arguments, the output, the errors, and **Undo**.
4. Give the skill to an agent. Agents see the action `description` and `params`, so write them for a reader who has never seen your code.

## Templates

Include starters so people get value in one click:

- **agentTemplates**: `{ name, emoji, description, instructions, tools: ["myskill", "files"], approvalMode, maxSteps, example }`. `example` is shown as a one-click task.
- **workflowTemplates**: `{ name, description, graph: { nodes, edges } }`. Export a workflow you built to get the `graph`. A template is offered only when every step in it is available.

## Distribution and selling

`publisher`, `price` and `homepage` are shown on the Skills page. Today a skill is shared as a folder (a zip or a git repository).

The planned marketplace adds:
- signed packages, so people can see who published a skill and that it wasn't changed;
- one-click install from a catalogue;
- license keys for paid skills;
- automatic updates that ask again when a new version wants more permissions.
