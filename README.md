# Yolo-Ghost — an AI that operates your digital world

**Yolo-Ghost** (Ghost for short) is a private AI agent platform. You create **agents** (instructions + skills), wire **workflows** on a visual canvas, and let them work with your **files, browser, email, tasks, code and Android phone**, all thinking with a **local AI model** through [Ollama](https://ollama.com). Every action says what it does, consequential ones always wait for your **approval**, undoable ones can be **undone**, and every run is recorded step by step.

Nothing goes to the cloud: no API keys, no paid services.

## Skills

Everything Ghost can do comes from a skill. These are built in (switch them on or off under **Skills**):

| Skill | What it does |
|---|---|
| **Files** | Organize a folder by category (Images, Documents, **Invoices** found by reading them, Installers…), rename documents by their contents, find duplicates, read PDF and Word files, summarize, extract fields like vendor / date / total. Plus list, read, write, copy, move, delete. |
| **Browser** | Search the web, open and read pages, extract lists (e.g. laptops with price and specs) into a CSV or Markdown comparison, fill forms, download reports, watch a page for changes, screenshot. |
| **Tasks & reminders** | A shared to-do list: turn messages into tasks, due dates in plain words ("friday 5pm"), reminders on your phone, daily report. |
| **Email** | Over IMAP with an app password (Gmail, Outlook, Yahoo, Zoho, any server): search, read, triage into categories with deadlines, find unanswered emails, save draft replies. Sending always asks. |
| **Developer** | Run tests and builds, look around a project, search code, git status / diff / commit (undoable). Pushing asks. |
| **Android development** | Build an APK, run unit tests, list devices, install (asks), read logcat. |
| **Phone** | Notifications to your paired phone; phone notifications and shares start workflows. |

Other developers can build skills too. They run in a sandbox with only the permissions they declare. See **[docs/SKILLS.md](docs/SKILLS.md)** and the example **[skills/bizreport](skills/bizreport)** (sales reports from a CSV).

Each skill brings agent templates (File Organizer, Shopping Researcher, Email Assistant, Dev Assistant, Android Developer, Productivity Assistant…) and workflow templates (Organize Downloads every evening, Read new invoices, Evening task summary, Messages → tasks, Morning inbox triage, Alert when a page changes…).

## What Ghost never does on its own

Every action is **read**, **reversible** or **consequential**. Each agent and workflow has an approval level:

| Level | Reading | Undoable changes | Consequential |
|---|---|---|---|
| **Read-only** | runs | refused | refused |
| **Run undoable actions** (default) | runs | run, and **Undo** is on the run page | **ask you** |
| **Ask before every change** | runs | ask you | ask you |

Consequential actions ask **at every level**. There is no "never ask". They include:
- sending an email;
- clicks that pay, buy, order, book, submit or send;
- typing into card or bank fields, and Enter in a non-search form;
- deleting files (they go to Ghost's trash for 30 days);
- installing on a phone, pushing code, and commands other than tests and builds.

More safeguards:
- **Secrets vault:** passwords are stored encrypted. Ghost types them with `{{secret.NAME}}`; the AI, logs and phone never see them.
- **Redaction:** before anything reaches a model, passwords, one-time codes, card numbers, API keys and private keys are blanked out. Ghost refuses to read `.env`, key and password files for AI.
- **Blocked sites:** sites Ghost must never open, such as your bank.
- **Stop all:** a red button whenever something runs. **Pause all automations** stops every trigger.
- **Full log:** every step's inputs, outputs, approvals and who decided them, on the web and the phone.

## Run it

You need [Node.js](https://nodejs.org) 22.9 or newer, Chrome or Edge, and Ollama.

**1. Local AI.** Install Ollama from [ollama.com/download](https://ollama.com/download), then pull a model that supports tool calling:

```bash
ollama pull llama3.1        # ~5 GB, good default
# or a smaller one: ollama pull qwen2.5:3b
```

**2. Install.**

```bash
cd server && npm install
cd ../client && npm install
```

**3. Use it (one process).** Build the web app once, then start the server; it serves the app too:

```bash
cd client && npm run build
cd ../server && npm start
```

Open http://localhost:4000 and create your account. The first account can be made from anywhere; after that only from this computer.

**Or develop it (two terminals):** `cd server && npm run dev` and `cd client && npm run dev`, then open http://localhost:5173.

Settings are optional; see [server/.env.example](server/.env.example) (copy to `server/.env`).
By default Ghost may only touch `GhostFiles` in your home folder. Add folders in **Settings**.

## The Android app

The companion app lives in [android/](android). Build it with Android Studio, or:

```bash
cd android
./gradlew assembleDebug      # → app/build/outputs/apk/debug/app-debug.apk
```

Install the APK on your phone, then:

1. Phone and computer on the **same Wi-Fi**. On Windows, allow Node.js through the firewall for private networks.
2. In Ghost on the computer: **Phone → Show a pairing code**.
3. In the app: type the computer's address (shown on that page, e.g. `192.168.1.20:4000`), the 6-digit code, and press **Pair**.
4. Turn on **notification access** when the app asks. That lets Ghost see notifications and keeps the live connection open for approvals.

Use **Never forward from** in the app to keep banking or one-time-code apps out.

## How it fits together

```
client/   React + Vite web app (React Flow canvas for the builder)
server/   Express + Socket.IO + SQLite (node:sqlite)
  src/engine/
    runner.js     runs workflows and agents; approval levels, plans, undo, stop-all
    safety.js     secrets vault, redaction, trash, undo journal
    nodes.js      the step catalogue, built from the enabled skills
    triggers.js   schedules, folder watchers, page watchers, reminders, phone events
    ollama.js     local model calls (tool calling)
    skills/       built-in skills, the registry, and the sandbox for installed skills
skills/   example third-party skill (bizreport)
docs/     SKILLS.md — how to build a skill
android/  Kotlin companion: notification listener, share target, approvals
```

Data lives in `server/data/` (database, login key, Ghost's browser profile, installed skills, trash). Delete that folder to start fresh.

## Security notes

- Ghost listens on your local network so the phone can reach it. Set `HOST=127.0.0.1` if you won't pair a phone.
- Pairing codes last 10 minutes and are single use; a phone can be removed at any time in **Phone**.
- File access is limited to the allowed folders (paths and links that lead outside are refused); whole drives can't be allowed.
- Browser steps accept only `http`/`https` addresses, and never sites on your blocked list.
- Installing or removing a skill is only allowed from the computer Ghost runs on. Installed skills run in a separate process under Node's permission model.
- Phone traffic is plain HTTP on your Wi-Fi. Don't pair over untrusted networks.
