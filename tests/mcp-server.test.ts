import http from 'node:http'
import express from 'express'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'

describe('MCP Server — Arena.ai เชื่อมด้วยบัญชีผู้ใช้ตัวเอง (Streamable HTTP + Bearer token)', () => {
  let server: http.Server, base = ''
  const dbPath = require.resolve('../server/db')
  const oldDb = require.cache[dbPath]
  const state: any = { tasks: [{ id: 5, project_id: 1, erp_code: 'MAIN-1005', title: 'งานทดสอบ', status: 'doing', due_date: '2026-10-20', progress: 40, erp_assignee: 2, erp_start: '2026-10-01', erp_blocked: 0 }] }
  const workPool = { async query(sql: string, params: any[] = []) {
    const s = sql.replace(/\s+/g, ' ').trim()
    if (/FROM erp_sessions/i.test(s)) {
      if (params[0] === 'manager-session') return [[{ user_id: 1, name: 'Manager', email: 'manager@test.invalid', role: 'manager' }]]
      if (params[0] === 'viewer-session') return [[{ user_id: 2, name: 'Viewer', email: 'viewer@test.invalid', role: 'viewer' }]]
      return [[]]
    }
    if (/COUNT\(\*\) AS n FROM projects/i.test(s)) return [[{ n: 2 }]]
    if (/FROM tasks WHERE COALESCE\(archived,0\)=0 AND status NOT IN/i.test(s)) return [[{ n: 3, overdue: 1 }]]
    if (/FROM erp_task_issues WHERE status='open'/i.test(s)) return [[{ n: 1 }]]
    if (/FROM erp_invoices/i.test(s)) return [[{ n: 4 }]]
    if (/FROM projects WHERE COALESCE\(erp_archived,0\)=0 ORDER BY id/i.test(s)) return [[{ id: 1, erp_code: 'MAIN', title: 'โครงการหลัก', erp_start: '2026-10-01', erp_end: '2026-10-30', erp_status: 'doing' }]]
    if (/SELECT id, erp_code, title, erp_status, erp_end FROM projects/i.test(s)) return [[{ id: 1, erp_code: 'MAIN', title: 'โครงการหลัก', erp_status: 'doing', erp_end: '2026-10-30' }]]
    if (/FROM erp_task_project_links/i.test(s)) return [[]]
    if (/SELECT id, task_id, status FROM erp_task_issues/i.test(s)) return [[]]
    if (/FROM tasks WHERE COALESCE\(archived,0\)=0 ORDER BY id/i.test(s)) return [state.tasks]
    if (/INSERT INTO erp_task_issues/i.test(s)) return [{ insertId: 9 }]
    if (/SELECT id FROM tasks WHERE id=\?/i.test(s)) return [[{ id: params[0] }]]
    if (/UPDATE erp_api_tokens/i.test(s)) return [{ affectedRows: 1 }]
    throw new Error('unexpected SQL: ' + s)
  } }
  const authPool = { async query(_sql: string, params: any[] = []) {
    return [[{ status: 'active', role: params[0] === 1 ? 'manager' : 'viewer', name: params[0] === 1 ? 'Manager' : 'Viewer', email: params[0] === 1 ? 'manager@test.invalid' : 'viewer@test.invalid' }]]
  } }

  const rpc = async (body: any, token?: string) => {
    const res = await fetch(base + '/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) })
    return { status: res.status, json: res.status === 202 ? null : await res.json() }
  }

  beforeAll(async () => {
    require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { workPool, authPool } } as any
    for (const p of ['../server/hermes', '../server/auth', '../server/mcp']) { const r = require.resolve(p); delete require.cache[r] }
    const auth = require('../server/auth')
    const mcp = require('../server/mcp')
    const app = express(); app.use(express.json()); app.use('/mcp', auth.middleware, mcp.router)
    await new Promise<void>(resolve => { server = app.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${(server.address() as any).port}`; resolve() }) })
  })
  afterAll(async () => {
    await new Promise(r => server.close(r))
    if (oldDb) require.cache[dbPath] = oldDb; else delete require.cache[dbPath]
    for (const p of ['../server/hermes', '../server/auth', '../server/mcp']) { const r = require.resolve(p); delete require.cache[r] }
  })

  it('rejects requests without a user token', async () => {
    const r = await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
    expect(r.status).toBe(401)
  })

  it('initializes, lists tools and answers ping', async () => {
    const init = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'arena', version: '1' } } }, 'manager-session')
    expect(init.json.result.serverInfo.name).toBe('mng-erp')
    expect(init.json.result.protocolVersion).toBe('2025-03-26')
    const list = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, 'manager-session')
    expect(list.json.result.tools.map((t: any) => t.name)).toContain('mng_task_timeline')
    const ping = await rpc({ jsonrpc: '2.0', id: 3, method: 'ping' }, 'manager-session')
    expect(ping.json.result).toEqual({})
    const note = await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' }, 'manager-session')
    expect(note.status).toBe(202)
    const bad = await rpc({ jsonrpc: '2.0', id: 4, method: 'unknown/method' }, 'manager-session')
    expect(bad.json.error.code).toBe(-32601)
  })

  it('calls read tools with the connected user identity and real-data shapes', async () => {
    const who = await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'mng_whoami', arguments: {} } }, 'manager-session')
    expect(JSON.parse(who.json.result.content[0].text).user.role).toBe('manager')
    const ov = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'mng_overview', arguments: {} } }, 'manager-session')
    expect(JSON.parse(ov.json.result.content[0].text)).toMatchObject({ activeProjects: 2, openTasks: 3, overdueTasks: 1 })
    const tl = await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'mng_task_timeline', arguments: {} } }, 'manager-session')
    expect(JSON.parse(tl.json.result.content[0].text).projects[0]).toMatchObject({ code: 'MAIN' })
  })

  it('lets writers report issues but keeps Viewer read-only', async () => {
    const ok = await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'mng_report_issue', arguments: { taskId: 't5', description: 'รอไฟล์จากลูกค้า' } } }, 'manager-session')
    expect(JSON.parse(ok.json.result.content[0].text)).toMatchObject({ ok: true, issueId: 'ti9' })
    const no = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'mng_report_issue', arguments: { taskId: 't5', description: 'x' } } }, 'viewer-session')
    expect(no.json.result.isError).toBe(true)
    expect(no.json.result.content[0].text).toContain('Viewer')
  })
})
