# คู่มือเชื่อมต่อ MNG ERP ผ่าน MCP กับ Arena.ai (และ MCP Client อื่น ๆ)

MNG ERP เปิด **MCP Server (Model Context Protocol, แบบ Streamable HTTP)** ให้ AI เช่น **Arena.ai** เชื่อมเข้ามาอ่าน/เขียนข้อมูล ERP ได้โดยตรง โดยใช้ **บัญชีผู้ใช้ MNG ของตัวเอง** (`mng.uarea.in`) เป็นตัวตน — สิทธิ์ทั้งหมดเป็นไปตาม role ของบัญชีนั้น (Viewer อ่านอย่างเดียว)

| รายการ | ค่า |
|---|---|
| MCP Endpoint | `https://mng.uarea.in/mcp` (สำรอง: `https://mng.uarea.in/api/mcp`) |
| Transport | Streamable HTTP (stateless, JSON-RPC 2.0) |
| Auth | `Authorization: Bearer <token>` |
| ข้อมูลเซิร์ฟเวอร์ (สาธารณะ) | `GET https://mng.uarea.in/mcp/info` |
| คู่มือนี้ | `GET https://mng.uarea.in/api/hermes/mcp.md` |

---

## ขั้นที่ 1 — รับ Token ด้วยบัญชีของตัวเอง

ล็อกอินด้วย email/password ของผู้ใช้ MNG (บัญชีเดียวกับที่เข้าเว็บ `mng.uarea.in`):

```bash
curl -s -X POST https://mng.uarea.in/api/hermes/login \
  -H "Content-Type: application/json" \
  -d '{"email":"ชื่อผู้ใช้@ของคุณ","password":"รหัสผ่านของคุณ","poolSize":20}'
```

จะได้รับ **Token 20 ตัว** (`mng_s01_...` ถึง `mng_s20_...`) วนใช้งานสลับกันได้ (round-robin) ใช้ตัวใดตัวหนึ่งเป็น Bearer token ของ MCP ได้ทันที

> ⚠️ Token คือกุญแจเข้าบัญชีของคุณ — ห้ามแชร์ให้ผู้อื่น ห้าม commit ลง Git และถ้าสงสัยว่ารั่วให้ rotate ใหม่ผ่าน `POST /api/hermes/tokens/rotate` (ต้องยืนยันรหัสผ่าน)

## ขั้นที่ 2 — เชื่อมใน Arena.ai

1. เปิด Arena.ai แล้วไปที่การตั้งค่า **Connectors / MCP / Tools** (เมนูอาจต่างกันตามเวอร์ชัน)
2. เลือก **Add MCP Server / Custom MCP** แบบ Remote (HTTP)
3. กรอก:
   - **URL:** `https://mng.uarea.in/mcp`
   - **Transport:** Streamable HTTP
   - **Header:** `Authorization` = `Bearer mng_s01_...` (ใส่ Token ของคุณ)
4. บันทึก แล้วลองสั่ง: *"ใช้เครื่องมือ mng_whoami ตรวจสอบว่าเชื่อมด้วยบัญชีใคร"* และ *"สรุปภาพรวมงานวันนี้จาก mng_overview"*

> หมายเหตุ: ชื่อเมนูใน Arena.ai อาจเปลี่ยนตามเวอร์ชันของ Arena ถ้าหน้าตั้งค่าให้ใส่เป็นไฟล์ config ให้ใช้ตัวอย่างด้านล่างแทน

## ขั้นที่ 2 (ทางเลือก) — ไฟล์ config สำหรับ MCP client ทั่วไป

```json
{
  "mcpServers": {
    "mng-erp": {
      "type": "streamable-http",
      "url": "https://mng.uarea.in/mcp",
      "headers": { "Authorization": "Bearer <ใส่ Token ของคุณที่นี่>" }
    }
  }
}
```

ตัวอย่างไฟล์พร้อมใช้อยู่ใน repo: `docs/mcp-arena.example.json`

## เครื่องมือ (Tools) ที่ใช้ได้

| Tool | ทำอะไร | สิทธิ์ |
|---|---|---|
| `mng_whoami` | ดูว่ากำลังเชื่อมด้วยบัญชีใคร | ทุก role |
| `mng_overview` | ภาพรวม: โปรเจกต์ งานเปิด งานเลยกำหนด ปัญหาค้าง บิลค้าง | ทุก role |
| `mng_list_projects` | รายชื่อโปรเจกต์ (Project Code) | ทุก role |
| `mng_list_tasks` | รายการงาน กรองตามโปรเจกต์/สถานะ | ทุก role |
| `mng_task_timeline` | ไทม์ไลน์โปรเจกต์หลัก–ย่อย + คาดการณ์ส่งมอบ (Task Management) | ทุก role |
| `mng_create_task` | สร้างการ์ดงานใหม่ | ยกเว้น Viewer |
| `mng_update_task` | อัปเดตสถานะ/ความคืบหน้างาน | ยกเว้น Viewer |
| `mng_report_issue` | บันทึกปัญหาที่ติดขัดในงาน | ยกเว้น Viewer |

ข้อมูลทั้งหมดมาจากฐานข้อมูลจริงของผู้ใช้ที่ login — AI ต้องไม่เดาสถานะงานเอง

## ทดสอบด้วย curl (ไม่ผ่าน Arena)

```bash
# initialize
curl -s -X POST https://mng.uarea.in/mcp \
  -H "Authorization: Bearer mng_s01_..." -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"curl","version":"1"}}}'

# ดูรายการเครื่องมือ
curl -s -X POST https://mng.uarea.in/mcp \
  -H "Authorization: Bearer mng_s01_..." -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'

# เรียกเครื่องมือ
curl -s -X POST https://mng.uarea.in/mcp \
  -H "Authorization: Bearer mng_s01_..." -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"mng_overview","arguments":{}}}'
```

## แก้ปัญหาเบื้องต้น

| อาการ | สาเหตุ/วิธีแก้ |
|---|---|
| `401 unauthorized` | ไม่ได้ส่ง Header `Authorization: Bearer ...` หรือ Token หมดอายุ/ถูก revoke — login ใหม่ที่ `/api/hermes/login` |
| `401 credential_user_mismatch` | บัญชีเปิด Strict Dual-Auth — ต้อง login ใหม่หรือปิดโหมดนี้ |
| เครื่องมือเขียนงานตอบ Viewer | บัญชีเป็น Viewer — ขอ Admin ปรับ role |
| เชื่อมไม่ได้เลย | ตรวจว่าเซิร์ฟเวอร์ production deploy โค้ดล่าสุดและ restart แล้ว (`GET /mcp/info` ต้องตอบ 200) |
