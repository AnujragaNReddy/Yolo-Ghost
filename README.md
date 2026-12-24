# Ghost — an AI that operates your digital world

Ghost runs on your own computer. You create **agents** (instructions + tools), wire **workflows** on a visual canvas, and let them work with your **files**, a **browser** and your **Android phone**, all thinking with a **local AI model** through [Ollama](https://ollama.com). Anything risky waits for your **approval**, and every run is recorded step by step.

Nothing goes to the cloud: no API keys, no paid services.

## What's in the MVP

| | |
|---|---|
| **AI agents** | Name, instructions, tools (files / browser / phone), model, approval rule, step limit. Hand one a task and watch it work: it plans, calls tools, reads the results, and reports back. Starter templates: File Organizer, Web Researcher, Phone Assistant. |
| **Visual workflow builder** | Drag steps onto a canvas and connect them. Triggers: manual, schedule, new file in a folder, phone notification, shared from phone. Steps: Ask AI, Run agent, file and browser actions, notify phone, if/else, compose text, wait. Fill fields with values from earlier steps (`{{trigger.text}}`, `{{nodes.read1.text}}`). Five starter templates. |
| **Local file automation** | List, read, write, create folders, copy, move, delete — one file or every match of a pattern like `*.pdf`. Only inside the folders you allow in Settings. |
| **Browser automation** | Opens your installed Chrome (or Edge) with its own Ghost profile: open pages, read text or links, type, click, press keys, screenshot. Web addresses only. |
| **Android companion** | Forwards phone notifications (with an app exclusion list) and "Share → Ghost" from any app; shows Ghost's messages; approve or reject from a notification. |
| **History & approvals** | Every run with its steps, inputs, outputs, screenshots and timing, live as it happens. Risky steps pause until you approve on the web or the phone. |

### What counts as risky

With the default rule (**Ask for risky steps**), Ghost asks before it:
moves or deletes files, overwrites an existing file, clicks in the browser, or presses a key (both can submit or buy).
Reading, listing, opening pages, typing into a field, creating new files and notifying your phone run freely.
Per agent or workflow you can switch to **Ask for every action** or **Trusted — never ask**.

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
    runner.js     runs workflows and agents, records steps, pauses for approval
    nodes.js      the step catalogue the builder draws from
    triggers.js   schedules, folder watchers, phone events
    ollama.js     local model calls (tool calling)
    actions/      files, browser (playwright-core), phone
android/  Kotlin companion: notification listener, share target, approvals
```

Data lives in `server/data/` (database, login key, Ghost's browser profile). Delete that folder to start fresh.

## Security notes

- Ghost listens on your local network so the phone can reach it. Set `HOST=127.0.0.1` if you won't pair a phone.
- Pairing codes last 10 minutes and are single use; a phone can be removed at any time in **Phone**.
- File access is limited to the allowed folders (paths and links that lead outside are refused); whole drives can't be allowed.
- Browser steps accept only `http`/`https` addresses.
- Phone traffic is plain HTTP on your Wi-Fi. Don't pair over untrusted networks.
