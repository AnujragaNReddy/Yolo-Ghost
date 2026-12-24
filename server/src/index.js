import express from 'express';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import { Server } from 'socket.io';
import { CLIENT_ORIGIN, HOST, lanUrls, PORT } from './config.js';
import authRoutes from './routes/auth.js';
import agentRoutes from './routes/agents.js';
import workflowRoutes from './routes/workflows.js';
import { approvalsRouter, runsRouter } from './routes/runs.js';
import { deviceApi, devicesRouter } from './routes/devices.js';
import systemRoutes from './routes/system.js';
import { attachSocket } from './socket/index.js';
import { setIo } from './engine/events.js';
import { recoverInterrupted } from './engine/runner.js';
import { startTriggers, stopTriggers } from './engine/triggers.js';
import { closeAllBrowsers } from './engine/actions/browser.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const app = express();
app.set('trust proxy', 'loopback');
app.use(cors({ origin: CLIENT_ORIGIN }));
app.use(express.json({ limit: '2mb' }));

app.get('/api/health', (req, res) => res.json({ ok: true, app: 'ghost' }));
app.use('/api/auth', authRoutes);
app.use('/api/agents', agentRoutes);
app.use('/api/workflows', workflowRoutes);
app.use('/api/runs', runsRouter);
app.use('/api/approvals', approvalsRouter);
app.use('/api/devices', devicesRouter);
app.use('/api/device', deviceApi);
app.use('/api/system', systemRoutes);
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

// Serve the built web app when it exists (npm run build in client/).
const clientDist = [
  path.join(__dirname, '..', 'client-dist'),
  path.join(__dirname, '..', '..', 'client', 'dist'),
].find((dir) => fs.existsSync(dir));

if (clientDist) {
  app.use(express.static(clientDist));
  app.get('*', (req, res) => res.sendFile(path.join(clientDist, 'index.html')));
}

const server = http.createServer(app);
const io = new Server(server, { cors: { origin: CLIENT_ORIGIN } });
app.set('io', io);
setIo(io);
attachSocket(io);

recoverInterrupted();
startTriggers();

server.listen(PORT, HOST, () => {
  console.log(`Ghost server running on http://localhost:${PORT}`);
  const lan = lanUrls();
  if (HOST === '0.0.0.0' && lan.length) console.log(`Phone pairing address: ${lan.join('  or  ')}`);
});

async function shutdown() {
  stopTriggers();
  await closeAllBrowsers();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
