/* MNG ERP — server entry: static SPA + REST API backed by MariaDB
   Compatible with Phusion Passenger (Plesk IN_PASSENGER=1) and standalone Node */
const fs = require('fs');
const path = require('path');
const express = require('express');
const cfg = require('./config');
const BangkokTime = require('../assets/js/bangkok-time');
const { ensureSchema, healthCheck, workPool } = require('./db');
const auth = require('./auth');
const hermes = require('./hermes');
const oauth = require('./oauth').createOAuth();
const api = require('./routes');
const mcp = require('./mcp');

const app = express();
// คำสั่งและคีย์ของแมนนี่มีขนาดเล็กกว่ารูปโปรไฟล์/ไฟล์ที่ API อื่นรองรับมาก
app.use('/api/manny', express.json({ limit: '64kb' }));
app.use('/api/manny', (err, _req, res, next) => {
  if (err.type === 'entity.too.large') return res.status(413).set('Cache-Control', 'no-store').json({error:'ข้อมูลสำหรับแมนนี่ยาวเกินกำหนด'});
  if (err.type === 'entity.parse.failed') return res.status(400).set('Cache-Control', 'no-store').json({error:'รูปแบบข้อมูลไม่ถูกต้อง'});
  next(err);
});
app.use(express.json({ limit: '15mb' }));

const setNoStore = (res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
};

/* ---------- background DB schema + seed init (never blocks Passenger spawn!) ---------- */
let dbReadyResolved = cfg.demoOnly;
const dbInitPromise = (async () => {
  if (cfg.demoOnly) {
    console.log('[mng-erp] DB_AUTH_PASS / DB_WORK_PASS not set → Demo SPA mode');
    return;
  }
  try {
    const h = await healthCheck();
    console.log('[mng-erp] db auth:', h.auth ? 'OK' : `FAIL (${h.authErr})`, '| work:', h.work ? 'OK' : `FAIL (${h.workErr})`);
    if (h.work) {
      await ensureSchema();
      const { seed } = require('./seed');
      await seed(workPool); // idempotent + fast-path
    }
  } catch (e) {
    console.error('[mng-erp] db init warning (continuing to serve requests):', e.message);
  } finally {
    dbReadyResolved = true;
  }
})();

const waitDbReady = () => dbReadyResolved
  ? Promise.resolve()
  : Promise.race([dbInitPromise, new Promise(resolve => setTimeout(resolve, 15000))]);

/* tiny request log + API no-store + CORS for Hermes / external AI agents */
app.use('/api', (req, res, next) => {
  setNoStore(res);
  res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Token, X-Auth-Email, X-Auth-Password, X-MNG-Email, X-MNG-Password, X-Hermes-Agent');
  res.setHeader('Access-Control-Expose-Headers', 'X-Token-Slot, X-Next-Recommended-Slot');
  if (req.method === 'OPTIONS') return res.status(204).end();
  console.log(`[api] ${req.method} ${req.path}`);
  next();
});

/* ---------- public endpoints ---------- */
// ใช้สอบเทียบนาฬิกาเบราว์เซอร์โดยไม่รอฐานข้อมูล; instant เป็น UTC ที่ระบุ Z ชัดเจน
app.get('/api/clock', (_req, res) => {
  res.json({ timezone: BangkokTime.timezone, serverTime: new Date().toISOString() });
});

app.get('/api/health', async (_req, res) => {
  res.json({ ok: true, dbReady: dbReadyResolved, hermesApi: true, ...(await healthCheck()) });
});

app.get('/api/hermes/manual.md', hermes.serveMarkdownDoc('docs/API-MANUAL.md'));
app.get('/api/hermes/flow-integrations.md', hermes.serveMarkdownDoc('docs/FLOW-INTEGRATIONS.md'));
app.get('/api/hermes/text-speed-manny.md', hermes.serveMarkdownDoc('docs/TEXT-SPEED-MANNY.md'));
app.get('/api/hermes/skill.md', hermes.serveMarkdownDoc('skills/mng-erp/SKILL.md'));
app.get('/api/hermes/client.py', hermes.serveMarkdownDoc('skills/mng-erp/scripts/mng_erp_client.py', 'text/x-python; charset=utf-8'));
app.get('/api/hermes/mcp.md', hermes.serveMarkdownDoc('docs/MCP-ARENA.md'));

/* ข้อมูลสาธารณะของ MCP server (ไม่ต้อง login) สำหรับ Arena.ai / MCP client ตรวจสอบก่อนเชื่อม */
app.get('/mcp/info', (_req, res) => {
  res.json({ ok: true, name: mcp.SERVER_INFO.name, title: mcp.SERVER_INFO.title, version: mcp.SERVER_INFO.version,
    transport: 'streamable-http', endpoint: 'https://mng.uarea.in/mcp', alternateEndpoint: 'https://mng.uarea.in/api/mcp',
    auth: { type: 'bearer', loginEndpoint: 'POST https://mng.uarea.in/api/hermes/login', header: 'Authorization: Bearer <token จากบัญชีผู้ใช้ MNG ของตัวเอง>',
      detail: 'login ด้วย email/password ของผู้ใช้เอง จะได้รับ Token pool 20 ตัว (วนใช้งานได้) — ห้ามใช้ Token ของผู้อื่น' },
    tools: mcp.TOOLS.map(t => t.name), manual: 'https://mng.uarea.in/api/hermes/mcp.md' });
});

app.post('/api/hermes/login', async (req, res) => {
  if (cfg.demoOnly) return res.status(503).json({ error: 'โหมดสาธิต (ยังไม่ได้ตั้งค่าฐานข้อมูล MariaDB)' });
  await waitDbReady();
  return hermes.loginHermesHandler(req, res);
});

app.post('/api/auth/login', async (req, res) => {
  if (cfg.demoOnly) return res.status(503).json({ error: 'โหมดสาธิต (ยังไม่ได้ตั้งค่าฐานข้อมูล MariaDB)' });
  await waitDbReady();
  const { email, password } = req.body || {};
  if (!email || !password) return res.status(400).json({ error: 'กรุณากรอกอีเมลและรหัสผ่าน' });
  try {
    const out = await auth.login(String(email).trim().toLowerCase(), String(password));
    console.log(`[auth] login ok: ${email}`);
    res.json(out);
  } catch (e) {
    console.log(`[auth] login fail: ${email} — ${e.message}`);
    res.status(e.code || 500).json({ error: e.message || 'login_failed' });
  }
});

app.post('/api/auth/logout', async (req, res) => {
  if (!cfg.demoOnly) {
    const h = req.headers.authorization || '';
    await auth.logout(h.startsWith('Bearer ') ? h.slice(7) : null);
  }
  res.json({ ok: true, success: true });
});

/* ---------- OAuth callback + protected API ---------- */
// provider status เป็นสาธารณะ; callback ใช้ state/cookie แบบครั้งเดียว ไม่ใส่ session ใน URL
app.use('/api/oauth', async (_req, _res, next) => { await waitDbReady(); next(); }, oauth.publicRouter);
app.use('/api/users/me/connections', async (_req, _res, next) => { await waitDbReady(); next(); }, auth.middleware, oauth.connectionRouter);
app.use('/api/hermes', async (_req, _res, next) => { await waitDbReady(); next(); }, auth.middleware, hermes.router);
/* MCP (Model Context Protocol) — Arena.ai เชื่อมด้วย Bearer token ของบัญชีผู้ใช้ตัวเอง; อยู่หลัง auth.middleware เสมอ */
const mcpCors = (req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Token, Mcp-Protocol-Version, Mcp-Session-Id');
  res.setHeader('Access-Control-Expose-Headers', 'Mcp-Protocol-Version, X-Token-Slot, X-Next-Recommended-Slot');
  if (req.method === 'OPTIONS') return res.status(204).end();
  next();
};
app.use(['/mcp', '/api/mcp'], mcpCors, async (_req, _res, next) => { await waitDbReady(); next(); }, auth.middleware, mcp.router);
app.use('/api/users', async (_req, _res, next) => { await waitDbReady(); next(); }, auth.middleware, require('./users'));
app.use('/api/manny', async (_req, _res, next) => { await waitDbReady(); next(); }, auth.middleware, require('./manny').createManny().router);
app.use('/api', async (_req, _res, next) => { await waitDbReady(); next(); }, auth.middleware, api);

/* ---------- static SPA + safe /uploads ---------- */
const root = path.join(__dirname, '..');
const uploadsDir = path.join(root, 'uploads');
try { fs.mkdirSync(uploadsDir, { recursive: true }); } catch {}

// Prevent serving internal backend/test/source directories over HTTP
app.use(['/server', '/tests', '/web', '/node_modules'], (_req, res) => res.status(404).end());

// Serve uploaded Chat/Drive files safely (nosniff + sandbox CSP so uploads never execute scripts)
app.use('/uploads', express.static(uploadsDir, {
  dotfiles: 'ignore',
  setHeaders: (res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox");
  },
}));

// no-cache ทุกไฟล์ — ป้องกัน browser cache ไฟล์เก่า
app.use(express.static(root, { dotfiles: 'ignore', extensions: ['html'], setHeaders: (res) => setNoStore(res) }));

// catch-all → SPA; **ยกเว้น** /hub และ /workspace (ของ MNG Hub เดิม — อย่าแย่งเส้นทาง)
app.get(/^\/(?!api\/|hub(?:\/|$)|workspace(?:\/|$)).*/, (_req, res) => {
  setNoStore(res);
  res.sendFile(path.join(root, 'index.html'));
});

/* ---------- start HTTP listener immediately (critical for Phusion Passenger!) ---------- */
function startServer() {
  const inPassenger = !!(process.env.IN_PASSENGER || typeof global.PhusionPassenger !== 'undefined');
  if (inPassenger) {
    return app.listen(cfg.port, () => console.log(`[mng-erp] listening via Phusion Passenger (port ${cfg.port})`));
  }
  return app.listen(cfg.port, '0.0.0.0', () => console.log(`[mng-erp] listening on http://0.0.0.0:${cfg.port}`));
}

/* IMPORTANT: Phusion Passenger loads server/index.js via require() inside node-loader.js,
   so `require.main === module` is FALSE under Passenger! Always start unless inside Vitest. */
if (!process.env.VITEST) {
  startServer();
}

module.exports = { app, startServer, dbInitPromise };
