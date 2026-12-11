# คู่มือตั้งค่า Deploy อัตโนมัติด้วย GitHub Actions → mng.uarea.in

เมื่อ merge PR เข้า `main` ระบบจะ **รันเทสต์ก่อน แล้ว deploy ขึ้น production ให้อัตโนมัติ** (ไฟล์ `.github/workflows/deploy.yml`) ทำตามขั้นตอนนี้ **ครั้งเดียว** ก็ใช้ได้ตลอด

> ⚠️ สำคัญ: ห้ามใส่ IP/รหัสผ่าน/กุญแจจริงลงในไฟล์ repo หรือแชต — ใส่ใน GitHub Secrets/Variables และบนเซิร์ฟเวอร์เท่านั้น

---

## ขั้นที่ 1 — สร้าง SSH Key สำหรับ Deploy

บนเครื่องของคุณ (หรือบนเซิร์ฟเวอร์) สร้างกุญแจเฉพาะงาน deploy:

```bash
ssh-keygen -t ed25519 -f ~/mng-deploy-key -C "github-actions-mng-erp" -N ""
```

- **กุญแจสาธารณะ** `~/mng-deploy-key.pub` → ติดตั้งบนเซิร์ฟเวอร์ production:
  - Plesk: เพิ่มเข้า SSH Access / `~/.ssh/authorized_keys` ของ user ที่ใช้รันเว็บ `mng.uarea.in`
- **กุญแจส่วนตัว** `~/mng-deploy-key` → ใส่เป็น GitHub Secret ชื่อ `DEPLOY_SSH_KEY` (ขั้นที่ 2) แล้วลบไฟล์ต้นฉบับออกจากเครื่องที่ไม่ปลอดภัย

ทดสอบจากเครื่องคุณว่าเข้าได้: `ssh -i ~/mng-deploy-key <user>@203.146.252.149`

## ขั้นที่ 2 — ตั้งค่าใน GitHub Repo

ไปที่ **ProAke/mng-erp → Settings → Secrets and variables → Actions**

### Variables (แท็บ Variables — ค่าที่ไม่ลับ)
| ชื่อ | ตัวอย่างค่า | หมายเหตุ |
|---|---|---|
| `DEPLOY_HOST` | `203.146.252.149` | IP หรือโฮสต์ของเซิร์ฟเวอร์ |
| `DEPLOY_USER` | `<user บนเซิร์ฟเวอร์>` | user เดียวกับที่ Plesk ใช้รันเว็บ |
| `DEPLOY_PORT` | `22` | พอร์ต SSH (เว้นว่างได้ = 22) |
| `DEPLOY_PATH` | `<พาธโฟลเดอร์เว็บ mng.uarea.in>` | โฟลเดอร์ที่มี `index.html` และ `server/` อยู่ (ดูใน Plesk → File Manager) |
| `DEPLOY_HEALTH_URL` | `https://mng.uarea.in/api/health` | เว้นว่างได้ ใช้ค่าเริ่มต้นนี้ |
| `DEPLOY_RESTART_CMD` | (เว้นว่าง) | เว้นว่าง = ใช้ Passenger `touch tmp/restart.txt` อัตโนมัติ |

### Secrets (แท็บ Secrets — ค่าลับ)
| ชื่อ | ค่า |
|---|---|
| `DEPLOY_SSH_KEY` | เนื้อหาไฟล์กุญแจส่วนตัวทั้งหมดจากขั้นที่ 1 |

## ขั้นที่ 3 — เปิดใช้และทดสอบ

1. Merge PR ที่มี workflow นี้เข้า `main` ก่อน (workflow จะยังไม่ทำงานจนกว่าจะอยู่บน main)
2. ไปที่แท็บ **Actions** → เลือก workflow **CI & Deploy to Production** → กด **Run workflow** เพื่อทดสอบครั้งแรก
3. ถ้ายังไม่ได้ตั้งค่า Variables/Secrets งาน Deploy จะหยุดพร้อมข้อความบอกว่าขาดตัวไหน — ตั้งค่าให้ครบแล้ว Run ใหม่
4. ครั้งต่อไป: **ทุกการ merge เข้า `main` จะเทสต์ → deploy → restart Passenger → ตรวจ `/api/health` ให้เอง**

## พฤติกรรมของ Workflow

- PR ทุกอัน: รัน `npm ci`, ตรวจ syntax, `npm test` และ `npm run build` (ไม่ deploy)
- Merge เข้า `main`: ทำเทสต์ชุดเดียวกันก่อน ผ่านจึง deploy
- rsync **ไม่แตะ** ไฟล์ `.env`, โฟลเดอร์ `uploads/` และ `node_modules/` บนเซิร์ฟเวอร์
- บนเซิร์ฟเวอร์: `npm ci --omit=dev` ในโฟลเดอร์ `server/` แล้ว restart Passenger
- Deploy ทีละครั้งเท่านั้น (concurrency lock) — ไม่ชนกันแม้ merge ติด ๆ กัน

## แก้ปัญหาเบื้องต้น

| อาการ | ตรวจอะไร |
|---|---|
| `ยังไม่ได้ตั้งค่า: ...` | ใส่ Variables/Secrets ตามตารางขั้นที่ 2 ให้ครบ |
| `Permission denied (publickey)` | กุญแจสาธารณะยังไม่ถูกติดตั้งให้ user นั้น หรือ `DEPLOY_USER` ผิด |
| Deploy สำเร็จแต่เว็บไม่อัปเดต | ตรวจ `DEPLOY_PATH` ให้ตรงโฟลเดอร์เว็บจริง และดู Passenger log ใน Plesk |
| Health check ไม่ตอบ 200 | เซิร์ฟเวอร์อาจยัง restart ไม่เสร็จ หรือมีปัญหาที่ตัวเซิร์ฟเวอร์เอง (workflow จะเตือนเป็น warning) |
