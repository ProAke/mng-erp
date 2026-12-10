/* MNG ERP — HTML Editor กลางสำหรับช่อง "รายละเอียด" ทุกส่วนงาน
   - แถบเครื่องมือ: ตัวหนา/เอียง/ขีดเส้นใต้ หัวข้อ รายการ ลิงก์ อ้างอิง ล้างรูปแบบ ย้อน/ทำซ้ำ และสลับดูโค้ด HTML
   - เก็บค่าลง <textarea> เดิมที่ซ่อนไว้ (ซิงก์ทุกครั้งที่พิมพ์) ฟอร์มเดิมจึงอ่าน .value / FormData ได้เหมือนเดิม
   - sanitize ด้วย allowlist เสมอ: ตัด script, on* handler และ javascript: URL ทิ้ง กัน XSS
   - ข้อความธรรมดาเดิม (ไม่มีแท็ก) จะถูกแปลงเป็นย่อหน้าให้อัตโนมัติ ไม่ทำลายข้อมูลเก่า */
(function () {
  const ALLOWED = { P: [], BR: [], STRONG: [], B: [], EM: [], I: [], U: [], S: [], H1: [], H2: [], H3: [], H4: [], UL: [], OL: [], LI: [], BLOCKQUOTE: [], CODE: [], PRE: [], A: ['href', 'title'] };
  const hasTags = (v) => /<\/?[a-z][\s\S]*>/i.test(String(v || ''));

  function sanitize(html) {
    const tpl = document.createElement('template');
    tpl.innerHTML = String(html || '');
    const walk = (node) => {
      [...node.childNodes].forEach((child) => {
        if (child.nodeType === 8) { child.remove(); return; }
        if (child.nodeType !== 1) return;
        const tag = child.tagName;
        if (['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'LINK', 'META', 'TITLE'].includes(tag)) { child.remove(); return; }
        if (!(tag in ALLOWED)) { walk(child); child.replaceWith(...child.childNodes); return; }
        [...child.attributes].forEach((a) => {
          const keep = ALLOWED[tag].includes(a.name.toLowerCase());
          let ok = keep;
          if (tag === 'A' && a.name === 'href' && !/^(https?:|mailto:|\/|#)/i.test(a.value.trim())) ok = false;
          if (!ok) child.removeAttribute(a.name);
        });
        if (tag === 'A') { child.setAttribute('rel', 'noopener noreferrer'); }
        walk(child);
      });
    };
    walk(tpl.content);
    return tpl.innerHTML.trim();
  }

  function toHtml(value) {
    const v = String(value || '');
    if (!v.trim()) return '';
    if (hasTags(v)) return sanitize(v);
    return v.split(/\n{2,}/).map((p) => `<p>${p.split('\n').map(escText).join('<br>')}</p>`).join('');
  }
  function escText(s) { const d = document.createElement('div'); d.textContent = s; return d.innerHTML; }
  function render(value) { return toHtml(value); }
  function plainText(value) {
    if (!hasTags(value)) return String(value || '');
    const d = document.createElement('div'); d.innerHTML = sanitize(value); return d.textContent || '';
  }

  const BUTTONS = [
    ['bold', '<b>B</b>', 'ตัวหนา'], ['italic', '<i>I</i>', 'ตัวเอียง'], ['underline', '<u>U</u>', 'ขีดเส้นใต้'], ['strikeThrough', '<s>S</s>', 'ขีดฆ่า'],
    ['sep'], ['formatBlock:H2', 'H2', 'หัวข้อใหญ่'], ['formatBlock:H3', 'H3', 'หัวข้อย่อย'], ['formatBlock:P', '¶', 'ย่อหน้าปกติ'],
    ['sep'], ['insertUnorderedList', '• รายการ', 'รายการจุด'], ['insertOrderedList', '1. รายการ', 'รายการเลข'], ['formatBlock:BLOCKQUOTE', '❝ อ้างอิง', 'ข้อความอ้างอิง'],
    ['sep'], ['link', '🔗 ลิงก์', 'แทรกลิงก์'], ['removeFormat', 'ล้างรูปแบบ', 'ล้างการจัดรูปแบบ'], ['undo', '↩', 'ย้อนกลับ'], ['redo', '↪', 'ทำซ้ำ'],
  ];

  function mount(textarea) {
    if (!textarea || textarea.dataset.htmlMounted) return;
    textarea.dataset.htmlMounted = '1';
    const wrap = document.createElement('div');
    wrap.className = 'html-editor';
    const bar = document.createElement('div');
    bar.className = 'he-toolbar'; bar.setAttribute('role', 'toolbar'); bar.setAttribute('aria-label', 'เครื่องมือจัดรูปแบบข้อความ');
    const area = document.createElement('div');
    area.className = 'he-area'; area.contentEditable = textarea.disabled ? 'false' : 'true';
    area.setAttribute('role', 'textbox'); area.setAttribute('aria-multiline', 'true');
    if (textarea.id) area.setAttribute('aria-labelledby', textarea.id);
    area.dataset.placeholder = textarea.placeholder || 'พิมพ์รายละเอียด…';
    area.innerHTML = toHtml(textarea.value);
    const sync = () => { textarea.value = area.innerHTML; textarea.dispatchEvent(new Event('input', { bubbles: true })); };
    area.addEventListener('input', sync);
    area.addEventListener('blur', () => { area.innerHTML = sanitize(area.innerHTML); sync(); });
    area.addEventListener('paste', (e) => { e.preventDefault(); const t = (e.clipboardData || window.clipboardData).getData('text/html') || (e.clipboardData || window.clipboardData).getData('text/plain'); document.execCommand('insertHTML', false, sanitize(t)); });

    let sourceMode = false;
    const srcBtn = document.createElement('button');
    srcBtn.type = 'button'; srcBtn.className = 'he-btn he-src'; srcBtn.textContent = '</> HTML'; srcBtn.title = 'สลับดู/แก้โค้ด HTML';
    srcBtn.onclick = () => {
      sourceMode = !sourceMode; srcBtn.classList.toggle('on', sourceMode);
      if (sourceMode) { textarea.value = sanitize(area.innerHTML); wrap.classList.add('he-source'); textarea.style.display = 'block'; area.style.display = 'none'; }
      else { area.innerHTML = toHtml(textarea.value); wrap.classList.remove('he-source'); textarea.style.display = 'none'; area.style.display = 'block'; sync(); }
    };
    BUTTONS.forEach(([cmd, label, title]) => {
      if (cmd === 'sep') { const s = document.createElement('span'); s.className = 'he-sep'; bar.appendChild(s); return; }
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'he-btn'; b.innerHTML = label; b.title = title;
      b.onmousedown = (e) => e.preventDefault();
      b.onclick = () => {
        area.focus();
        if (cmd === 'link') {
          const url = prompt('ใส่ URL ลิงก์ (https://…)');
          if (url && /^(https?:|mailto:)/i.test(url.trim())) document.execCommand('createLink', false, url.trim());
          return;
        }
        if (cmd.startsWith('formatBlock:')) document.execCommand('formatBlock', false, cmd.split(':')[1]);
        else document.execCommand(cmd, false, null);
        sync();
      };
      bar.appendChild(b);
    });
    bar.appendChild(srcBtn);
    textarea.parentNode.insertBefore(wrap, textarea);
    wrap.appendChild(bar); wrap.appendChild(area); wrap.appendChild(textarea);
    textarea.style.display = 'none'; textarea.classList.add('he-source-area');
    sync();
  }

  function mountAll(root) { (root || document).querySelectorAll?.('textarea[data-html-editor]:not([data-html-mounted])').forEach(mount); }

  /* ติดตั้งอัตโนมัติทุกครั้งที่มี textarea รายละเอียดถูกเพิ่มเข้า DOM (โมดัล/หน้าใหม่) */
  if (typeof MutationObserver !== 'undefined' && document.documentElement) {
    const obs = new MutationObserver((muts) => { for (const m of muts) m.addedNodes.forEach((n) => { if (n.nodeType === 1) { if (n.matches?.('textarea[data-html-editor]')) mount(n); mountAll(n); } }); });
    obs.observe(document.documentElement, { childList: true, subtree: true });
  }
  globalThis.HtmlEditor = { sanitize, render, toHtml, plainText, mount, mountAll, hasTags };
})();
