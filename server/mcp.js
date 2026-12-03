/* MNG ERP — MCP (Model Context Protocol) Server สำหรับ Arena.ai และ MCP client อื่น ๆ
   - Transport: Streamable HTTP (stateless) ที่ POST /mcp และ POST /api/mcp
   - Auth: ใช้บัญชีผู้ใช้ MNG ของตัวเอง — login ที่ POST /api/hermes/login (หรือ /api/auth/login)
     เพื่อรับ Bearer token (pool 20 ตัวของ Hermes) แล้วส่ง Authorization: Bearer <token> ทุกคำขอ
   - สิทธิ์ตาม role ของผู้ใช้นั้น ๆ: viewer อ่านอย่างเดียว, ห้ามเขียนทับสิทธิ์เดิมของ ERP */
const express = require('express');
const { workPool } = require('./db');
const BangkokTime = require('../assets/js/bangkok-time');
const TaskModel = require('../assets/js/task-management-model');

const PROTOCOLS = ['2025-03-26', '2025-06-18', '2024-11-05'];
const SERVER_INFO = { name: 'mng-erp', title: 'MNG ERP', version: '1.0.0' };
const WRITERS = new Set(['super_admin', 'admin', 'manager', 'user']);
const numId = (value, prefix) => {
  const m = new RegExp('^' + prefix + '([1-9]\\d*)$').exec(String(value ?? ''));
  return m ? Number(m[1]) : 0;
};
const text = (data) => ({ content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) }] });
const toolError = (message) => ({ isError: true, content: [{ type: 'text', text: String(message) }] });

const TOOLS = [
  { name: 'mng_whoami', description: 'ตรวจสอบว่ากำลังเชื่อมต่อ MNG ERP ด้วยบัญชีผู้ใช้คนใด (ชื่อ อีเมล สิทธิ์ และ Token slot ที่ใช้)', inputSchema: { type: 'object', properties: {} } },
  { name: 'mng_overview', description: 'ภาพรวมงานวันนี้จากข้อมูลจริง: จำนวนโปรเจกต์ งานที่ยังเปิด งานเลยกำหนด ปัญหาที่ยังไม่ปิด และบิลค้างชำระ', inputSchema: { type: 'object', properties: {} } },
  { name: 'mng_list_projects', description: 'รายชื่อโปรเจกต์ทั้งหมด (ใช้ Project Code เป็นชื่อแสดง) พร้อมสถานะและวันส่ง', inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'ค้นหาจาก Code หรือชื่อโปรเจกต์' } } } },
  { name: 'mng_list_tasks', description: 'รายการงานจากข้อมูลจริง กรองตามโปรเจกต์หรือสถานะได้', inputSchema: { type: 'object', properties: { projectId: { type: 'string', description: 'เช่น p1' }, status: { type: 'string', enum: ['todo', 'doing', 'review', 'done'] }, limit: { type: 'number', description: 'จำนวนสูงสุด (ค่าเริ่มต้น 30, ไม่เกิน 100)' } } } },
  { name: 'mng_task_timeline', description: 'ไทม์ไลน์โปรเจกต์หลัก–ย่อย (Task Management): ลำดับชั้นโปรเจกต์ ผู้รับผิดชอบ ปัญหาที่ยังเปิด และการคาดการณ์ว่าจะส่งทันกำหนดหรือไม่', inputSchema: { type: 'object', properties: {} } },
  { name: 'mng_create_task', description: 'สร้างการ์ดงานใหม่ในโปรเจกต์ (ต้องไม่ใช่ Viewer)', inputSchema: { type: 'object', required: ['projectId', 'title'], properties: { projectId: { type: 'string', description: 'เช่น p1' }, title: { type: 'string' }, due: { type: 'string', description: 'วันกำหนดส่ง YYYY-MM-DD' }, start: { type: 'string', description: 'วันเริ่ม YYYY-MM-DD' }, priority: { type: 'string', enum: ['low', 'med', 'high'] } } } },
  { name: 'mng_update_task', description: 'อัปเดตสถานะหรือความคืบหน้าของงาน (ต้องไม่ใช่ Viewer)', inputSchema: { type: 'object', required: ['taskId'], properties: { taskId: { type: 'string', description: 'เช่น t12' }, status: { type: 'string', enum: ['todo', 'doing', 'review', 'done'] }, progress: { type: 'number', description: '0-100' } } } },
  { name: 'mng_report_issue', description: 'บันทึกปัญหาที่ติดขัดในงานหนึ่งรายการ พร้อมเก็บประวัติการติดตาม (ต้องไม่ใช่ Viewer)', inputSchema: { type: 'object', required: ['taskId', 'description'], properties: { taskId: { type: 'string', description: 'เช่น t12' }, description: { type: 'string', description: 'รายละเอียดปัญหา ไม่เกิน 1,000 ตัวอักษร' } } } },
];

async function runTool(req, name, args = {}) {
  const user = { id: 'u' + req.user.user_id, name: req.user.name, email: req.user.email, role: req.user.role };
  const canWrite = WRITERS.has(user.role);
  const today = BangkokTime.fromInstant(new Date()).date;
  switch (name) {
    case 'mng_whoami':
      return text({ ok: true, user, tokenSlot: req.tokenSlot || null, server: SERVER_INFO });
    case 'mng_overview': {
      const [[p]] = await workPool.query('SELECT COUNT(*) AS n FROM projects WHERE COALESCE(erp_archived,0)=0');
      const [[t]] = await workPool.query("SELECT COUNT(*) AS n, SUM(CASE WHEN due_date < ? THEN 1 ELSE 0 END) AS overdue FROM tasks WHERE COALESCE(archived,0)=0 AND status NOT IN ('done','delivery')", [today]);
      const [[i]] = await workPool.query("SELECT COUNT(*) AS n FROM erp_task_issues WHERE status='open'");
      const [[inv]] = await workPool.query("SELECT COUNT(*) AS n FROM erp_invoices WHERE status IN ('pending','overdue')");
      return text({ ok: true, date: today, timezone: BangkokTime.timezone, activeProjects: Number(p.n), openTasks: Number(t.n), overdueTasks: Number(t.overdue || 0), openIssues: Number(i.n), unpaidInvoices: Number(inv.n) });
    }
    case 'mng_list_projects': {
      const q = String(args.query || '').trim();
      const [rows] = await workPool.query(
        `SELECT id, erp_code, title, erp_status, erp_end FROM projects WHERE COALESCE(erp_archived,0)=0
         AND (?='' OR erp_code LIKE CONCAT('%',?,'%') OR title LIKE CONCAT('%',?,'%')) ORDER BY id LIMIT 100`, [q, q, q]);
      return text(rows.map(r => ({ id: 'p' + r.id, code: r.erp_code || 'MNG', name: r.title, status: r.erp_status || 'doing', due: r.erp_end || null })));
    }
    case 'mng_list_tasks': {
      const pid = args.projectId ? numId(args.projectId, 'p') : 0;
      if (args.projectId && !pid) return toolError('projectId ไม่ถูกต้อง (ตัวอย่าง: p1)');
      const limit = Math.min(100, Math.max(1, Number(args.limit) || 30));
      const [rows] = await workPool.query(
        `SELECT id, project_id, erp_code, title, status, due_date, progress, erp_assignee FROM tasks
         WHERE COALESCE(archived,0)=0 AND (?=0 OR project_id=?) AND (?='' OR status=?) ORDER BY due_date IS NULL, due_date, id LIMIT ?`,
        [pid, pid, String(args.status || ''), String(args.status || ''), limit]);
      return text(rows.map(r => ({ id: 't' + r.id, code: r.erp_code || ('MNG-' + (1000 + Number(r.id))), projectId: 'p' + r.project_id, title: r.title, status: r.status, due: r.due_date || null, progress: Number(r.progress) || 0, assignee: r.erp_assignee ? 'u' + r.erp_assignee : null })));
    }
    case 'mng_task_timeline': {
      const [projects] = await workPool.query('SELECT id, erp_code, title, erp_start, erp_end, erp_status FROM projects WHERE COALESCE(erp_archived,0)=0 ORDER BY id');
      const [tasks] = await workPool.query(`SELECT id, project_id, erp_code, title, status, progress, erp_start, due_date, erp_assignee, erp_blocked FROM tasks WHERE COALESCE(archived,0)=0 ORDER BY id`);
      const [links] = await workPool.query('SELECT child_project_id, parent_project_id FROM erp_task_project_links');
      const [issues] = await workPool.query("SELECT id, task_id, status FROM erp_task_issues WHERE status='open'");
      const data = {
        projects: projects.map(p => ({ id: 'p' + p.id, code: p.erp_code || 'MNG', name: p.title, start: p.erp_start || null, end: p.erp_end || null, status: p.erp_status || 'doing' })),
        tasks: tasks.map(t => ({ id: 't' + t.id, project: 'p' + t.project_id, code: t.erp_code || '', title: t.title, start: t.erp_start || null, due: t.due_date || null, status: t.status, progress: t.progress == null ? null : Number(t.progress), assignee: t.erp_assignee ? 'u' + t.erp_assignee : null, legacyBlocked: !!Number(t.erp_blocked) })),
        links: links.map(l => ({ childId: 'p' + l.child_project_id, parentId: 'p' + l.parent_project_id })),
        issues: issues.map(i => ({ id: 'ti' + i.id, taskId: 't' + i.task_id, status: i.status })),
      };
      const tree = TaskModel.build(data, today);
      const flatten = (n, depth, out) => { out.push({ id: n.project.id, code: n.project.code, name: n.project.name, depth, forecast: n.forecast?.kind, reason: n.forecast?.reason, progress: n.forecast?.progress, predictedDate: n.forecast?.predictedDate }); n.children.forEach(c => flatten(c, depth + 1, out)); };
      const out = []; tree.roots.forEach(r => flatten(r, 0, out));
      return text({ ok: true, date: today, projects: out });
    }
    case 'mng_create_task': {
      if (!canWrite) return toolError('บัญชี Viewer อ่านได้อย่างเดียว ไม่สามารถสร้างงานได้');
      const pid = numId(args.projectId, 'p');
      const title = String(args.title || '').trim();
      if (!pid || !title) return toolError('ต้องระบุ projectId (เช่น p1) และ title');
      const date = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null);
      const [pr] = await workPool.query('SELECT erp_code, hub_id, title FROM projects WHERE id=? AND COALESCE(erp_archived,0)=0 LIMIT 1', [pid]);
      if (!pr.length) return toolError('ไม่พบโปรเจกต์');
      const pCode = pr[0].erp_code || 'MNG';
      const [r] = await workPool.query(
        `INSERT INTO tasks (project_id, title, description, status, priority, due_date, progress, erp_start, erp_prio)
         VALUES (?,?, '', 'todo','med',?,0,?,?)`, [pid, title, date(args.due), date(args.start), ['low', 'med', 'high'].includes(args.priority) ? args.priority : 'med']);
      const code = `${pCode}-${1000 + r.insertId}`;
      await workPool.query('UPDATE tasks SET erp_code=? WHERE id=?', [code, r.insertId]);
      return text({ ok: true, id: 't' + r.insertId, code, projectId: 'p' + pid, title });
    }
    case 'mng_update_task': {
      if (!canWrite) return toolError('บัญชี Viewer อ่านได้อย่างเดียว ไม่สามารถแก้ไขงานได้');
      const tid = numId(args.taskId, 't');
      if (!tid) return toolError('taskId ไม่ถูกต้อง (ตัวอย่าง: t12)');
      const sets = [], params = [];
      if (args.status) { sets.push('status=?'); params.push(args.status); if (args.status === 'done') { sets.push('progress=100'); } }
      if (args.progress != null) { const p = Math.min(100, Math.max(0, Number(args.progress))); if (!Number.isFinite(p)) return toolError('progress ต้องเป็นตัวเลข 0-100'); sets.push('progress=?'); params.push(p); }
      if (!sets.length) return toolError('ต้องระบุ status หรือ progress อย่างน้อยหนึ่งอย่าง');
      params.push(tid);
      const [r] = await workPool.query(`UPDATE tasks SET ${sets.join(',')} WHERE id=? AND COALESCE(archived,0)=0`, params);
      if (!r.affectedRows) return toolError('ไม่พบงาน');
      return text({ ok: true, id: 't' + tid, status: args.status || undefined, progress: args.progress });
    }
    case 'mng_report_issue': {
      if (!canWrite) return toolError('บัญชี Viewer อ่านได้อย่างเดียว ไม่สามารถบันทึกปัญหาได้');
      const tid = numId(args.taskId, 't');
      const description = String(args.description || '').trim();
      if (!tid || !description || description.length > 1000) return toolError('ต้องระบุ taskId และรายละเอียดปัญหาไม่เกิน 1,000 ตัวอักษร');
      const [rows] = await workPool.query('SELECT id FROM tasks WHERE id=? AND COALESCE(archived,0)=0 LIMIT 1', [tid]);
      if (!rows.length) return toolError('ไม่พบงาน');
      const [r] = await workPool.query(`INSERT INTO erp_task_issues (task_id, description, status, revision, created_by, created_name) VALUES (?,?,'open',1,?,?)`,
        [tid, description, Number(req.user.user_id), String(user.name).slice(0, 100)]);
      return text({ ok: true, issueId: 'ti' + r.insertId, taskId: 't' + tid, status: 'open' });
    }
    default:
      return toolError('ไม่รู้จักเครื่องมือ: ' + name);
  }
}

/* JSON-RPC 2.0 handler (stateless Streamable HTTP) */
async function handleRpc(req, body) {
  const reply = (id, result) => ({ jsonrpc: '2.0', id, result });
  const fail = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
  if (Array.isArray(body)) {
    const out = [];
    for (const item of body) { const r = await handleRpc(req, item); if (r) out.push(r); }
    return out.length ? out : null;
  }
  if (!body || typeof body !== 'object' || typeof body.method !== 'string') return fail(body?.id ?? null, -32600, 'Invalid Request');
  const { id, method, params } = body;
  const isNotification = id === undefined;
  try {
    switch (method) {
      case 'initialize':
        return reply(id, { protocolVersion: PROTOCOLS.includes(params?.protocolVersion) ? params.protocolVersion : PROTOCOLS[0], capabilities: { tools: {} }, serverInfo: SERVER_INFO, instructions: 'MNG ERP MCP — ข้อมูลทั้งหมดมาจากฐานข้อมูลจริงของผู้ใช้ที่ login อยู่ ห้ามเดาสถานะงาน ใช้เครื่องมือ mng_overview และ mng_task_timeline เพื่อดูภาพรวมและคาดการณ์ส่งมอบ' });
      case 'ping': return reply(id, {});
      case 'tools/list': return reply(id, { tools: TOOLS });
      case 'tools/call': {
        if (!params?.name) return fail(id, -32602, 'tools/call ต้องระบุ name');
        try { return reply(id, await runTool(req, params.name, params.arguments || {})); }
        catch (e) { console.warn('[mcp]', params.name, e.message); return reply(id, toolError('เรียกเครื่องมือไม่สำเร็จ: ' + (e.message || 'db_error'))); }
      }
      case 'resources/list': return reply(id, { resources: [] });
      case 'prompts/list': return reply(id, { prompts: [] });
      default:
        return isNotification ? null : fail(id, -32601, 'Method not found: ' + method);
    }
  } catch (e) {
    return fail(id ?? null, -32603, e.message || 'Internal error');
  }
}

const router = express.Router();
router.post('/', async (req, res) => {
  const out = await handleRpc(req, req.body);
  if (out == null) return res.status(202).end();
  res.setHeader('Mcp-Protocol-Version', PROTOCOLS[0]);
  res.json(out);
});
/* Streamable HTTP: เซิร์ฟเวอร์นี้ไม่เปิด SSE stream ฝั่ง server จึงตอบ 405 ตามสเปก */
router.get('/', (_req, res) => res.status(405).json({ error: 'method_not_allowed', detail: 'MCP endpoint นี้รับเฉพาะ POST (Streamable HTTP, stateless) พร้อม Authorization: Bearer <token>' }));
router.delete('/', (_req, res) => res.status(405).json({ error: 'method_not_allowed' }));

module.exports = { router, handleRpc, TOOLS, SERVER_INFO, PROTOCOLS };
