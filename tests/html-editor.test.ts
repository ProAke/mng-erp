import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { JSDOM } from 'jsdom'
import { describe, it, expect, beforeAll } from 'vitest'

const root = path.resolve(__dirname, '..')
const load = (dom: JSDOM) => vm.runInContext(fs.readFileSync(path.join(root, 'assets/js/html-editor.js'), 'utf8'), dom.getInternalVMContext(), { filename: 'html-editor.js' })

describe('HTML Editor — ช่องรายละเอียดทุกส่วนงาน', () => {
  let dom: JSDOM, win: any
  beforeAll(() => {
    dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true })
    win = dom.window; load(dom)
  })

  it('sanitizes dangerous HTML but keeps safe formatting and links', () => {
    const H = win.HtmlEditor
    const out = H.sanitize('<p onclick="x()">สวัสดี <strong>ทีม</strong></p><script>alert(1)</script><a href="javascript:alert(1)">bad</a> <a href="https://example.com">ok</a><img src=x onerror=alert(2)>')
    expect(out).toContain('<strong>ทีม</strong>')
    expect(out).toContain('href="https://example.com"')
    expect(out).not.toContain('script'); expect(out).not.toContain('onclick'); expect(out).not.toContain('javascript:'); expect(out).not.toContain('onerror')
    expect(H.render('บรรทัดหนึ่ง\nบรรทัดสอง')).toBe('<p>บรรทัดหนึ่ง<br>บรรทัดสอง</p>')
    expect(H.plainText('<p>มี <b>รูปแบบ</b></p>')).toBe('มี รูปแบบ')
  })

  it('mounts a toolbar editor over detail textareas and syncs HTML back to the textarea value', async () => {
    win.document.body.innerHTML = '<form><div class="f-group"><label>รายละเอียด</label><textarea id="d1" data-html-editor placeholder="อธิบาย…">ข้อความเดิม</textarea></div></form>'
    win.HtmlEditor.mountAll(win.document)
    const ta = win.document.querySelector('#d1')
    expect(ta.style.display).toBe('none')
    const area = win.document.querySelector('.he-area')
    expect(area.innerHTML).toBe('<p>ข้อความเดิม</p>')
    expect(win.document.querySelectorAll('.he-btn').length).toBeGreaterThan(8)
    area.innerHTML = '<p>งาน <strong>สำคัญ</strong></p>'
    area.dispatchEvent(new win.Event('input', { bubbles: true }))
    expect(ta.value).toBe('<p>งาน <strong>สำคัญ</strong></p>')
    // โหมดดูโค้ด HTML
    win.document.querySelector('.he-src').click()
    expect(ta.style.display).toBe('block')
    ta.value = '<p>แก้จากโค้ด</p><script>x</script>'
    win.document.querySelector('.he-src').click()
    expect(area.innerHTML).toBe('<p>แก้จากโค้ด</p>')
    // auto-mount เมื่อโมดัลเพิ่ม textarea ใหม่เข้า DOM
    const div = win.document.createElement('div')
    div.innerHTML = '<textarea id="d2" data-html-editor>ใหม่</textarea>'
    win.document.body.appendChild(div)
    await new Promise(r => setTimeout(r, 30))
    expect(win.document.querySelectorAll('.html-editor')).toHaveLength(2)
  })

  it('tags every detail/description textarea in the app with the shared editor', () => {
    const files = ['assets/js/app.js', 'assets/js/agency-os.js', 'assets/js/project-flow.js', 'assets/js/flow-operations.js', 'assets/js/profile.js', 'assets/js/task-management.js']
    const sources = files.map(f => fs.readFileSync(path.join(root, f), 'utf8')).join('\n')
    for (const id of ['fDesc', 'eDesc', 'pDesc', 'fnDesc', 'dgBody', 'fanContent', 'fadContent', 'profileBio', 'tmNewIssue', 'tmLegacyNote'])
      expect(sources, id).toMatch(new RegExp(id + '"[^>]*data-html-editor|data-html-editor[^>]*' + id))
    const index = fs.readFileSync(path.join(root, 'index.html'), 'utf8')
    expect(index).toContain('assets/js/html-editor.js'); expect(index).toContain('assets/css/html-editor.css')
  })
})
