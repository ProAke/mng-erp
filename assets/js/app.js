/* ============================================================
   MNG ERP — Store, Router, Topbar, Modals, Delegation, Init
   ============================================================ */
'use strict';

/* ============================================================
   REMOTE — MariaDB-backed API (graceful fallback to demo mode)
   ============================================================ */
const Remote = {
  token: localStorage.getItem('mng_token') || null,
  on: false,
  clockSynced: false,
  async req(path, opts={}){
    const r = await fetch('/api'+path, {
      method: opts.method || 'GET',
      headers: { 'Content-Type':'application/json', ...(this.token?{Authorization:'Bearer '+this.token}:{}) },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      signal: opts.signal,
    });
    if(r.status===401 && !opts._skipAuthGuard){ App.forceLogin('เซสชันหมดอายุ — กรณาเข้าสู่ระบบใหม่'); throw new Error('401'); }
    const d = await r.json().catch(()=>({}));
    if(!r.ok) throw new Error(d.detail || d.error || ('HTTP '+r.status));
    return d;
  },
  async syncClock(){
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 5000) : null;
    try {
      const sentAt = Date.now();
      const r = await fetch('/api/clock', { cache:'no-store', signal:controller?.signal });
      const receivedAt = Date.now();
      const d = r.ok ? await r.json() : null;
      const synced = !!d && d.timezone === BangkokTime.timezone && BangkokTime.synchronize(d.serverTime, sentAt, receivedAt);
      if (synced) this.clockSynced = true; // หากครั้งต่อไปขัดข้อง ให้ใช้ offset ล่าสุดต่อไป
      return synced;
    } catch { return false; }
    finally { if (timer) clearTimeout(timer); }
  },
  async health(){
    try {
      const d = await (await fetch('/api/health')).json();
      const healthy = !!(d.auth && d.work);
      if (healthy) await this.syncClock();
      else { BangkokTime.reset(); this.clockSynced = false; }
      return healthy;
    } catch { BangkokTime.reset(); this.clockSynced = false; return false; }
  },
  async login(email, pw){
    const d = await this.req('/auth/login', {method:'POST', body:{email, password:pw}});
    this.token = d.token; localStorage.setItem('mng_token', d.token);
    this.user = d.user;
    return d.user;
  },
  push(path, method, body){          // fire-and-forget mutation
    if(!this.on) return;
    this.req(path, {method, body}).catch(e => toast('บันทึกเข้าฐานข้อมูลไม่สำเร็จ: '+e.message, 'err'));
  },
  async refreshAll(){                // refetch bootstrap (after CREATE — need real ids)
    if(!this.on) return false;
    try { Store.hydrate(await this.req('/bootstrap')); App.refresh(); return true; }
    catch {
      // หากโหลดล่าสุดไม่ได้ ห้ามแสดงสถานะลงเวลาจาก cache ว่าเป็นข้อมูลปัจจุบัน
      if (this.on) {
        Store.data.featureAvailability = { ...Store.data.featureAvailability, attendance:false };
        if (['hr','dashboard'].includes(Store.ui?.route)) App.refresh();
      }
      return false;
    }
  },
  async logout(){
    try { await this.req('/auth/logout', {method:'POST', _skipAuthGuard:true}); } catch {}
    this.token = null; this.user = null;
    localStorage.removeItem('mng_token');
    localStorage.removeItem('mng_erp_token');
  },
};

/* ============================================================
   STORE
   ============================================================ */
const Store = {
  KEY: 'mng_erp_v2',
  data: null,
  ui: null,

  load(){
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(this.KEY)); } catch(e){}
    this.data = saved && saved.tasks ? saved : JSON.parse(JSON.stringify(SEED));
    if(!this.data.projectFlows) this.data.projectFlows = {};
    if(!Array.isArray(this.data.customDocs)) this.data.customDocs = [];
    if(!this.data.settings) this.data.settings = {n1:true,n2:true,n3:false,theme:'#6C5CE7'};
    const catKeys = Object.keys(this.data.eventCats);
    const initialDate = todayS();
    this.ui = {
      route: null,
      q: {},                                  // search strings per view
      f: {                                    // filter sets per view
        dashProjects:new Set(), dashStatus:new Set(), dashBudget:0,
        taskStatus:new Set(), taskPrio:new Set(), taskProj:new Set(),
        projStatus:new Set(), invStatus:new Set(),
      },
      calCats: new Set(catKeys),
      calCursor: s2d(initialDate),            // วันที่ล้วนของวันปัจจุบันในกรุงเทพ
      calSel: initialDate,                    // selected day
      calView: this.data.settings.calView || 'month',
      taskMode: 'board',
      dashTab: 'work',
    };
    if (typeof ensureAgencyData === 'function') ensureAgencyData();
    // Backfill project codes & <CODE>-10xx task keys if upgrading from older localStorage
    const pMap = {};
    this.data.projects.forEach(p => {
      if (!p.code) p.code = String(p.short || p.name || 'MNG').replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 3) || 'MNG';
      pMap[p.id] = p.code;
    });
    this.data.tasks.forEach((t, i) => {
      if (!t.code || t.code.startsWith('MNG-')) {
        const num = (t.code || '').split('-')[1] || String(1001 + i);
        t.code = `${pMap[t.project] || 'MNG'}-${num}`;
      }
    });
  },
  // หากกำลังดู "วันนี้" ให้ติดตามวันใหม่; วันที่ที่ผู้ใช้เลือกเองไม่ถูกเปลี่ยน
  followToday(previous, next = todayS()){
    if (!this.ui || !previous || previous === next) return;
    const ui = this.ui;
    const cursor = d2s(ui.calCursor);
    if (ui.calSel === previous) {
      ui.calSel = next;
      if (cursor === previous || (['month','agenda'].includes(ui.calView) && cursor.slice(0,7) === previous.slice(0,7))) ui.calCursor = s2d(next);
    }
    if (ui.roomDate === previous) ui.roomDate = next;
  },
  save(){
    this.data.settings.calView = this.ui.calView;
    // บรีฟและคู่มือจริงอ่านจาก MariaDB หลังล็อกอินเสมอ ไม่ค้างเป็นข้อมูลสาธิตในเบราว์เซอร์
    const snapshot = Remote.on ? { ...this.data, projectFlows: {}, customDocs: [], taskManagementDemo:undefined, authUsers:undefined, _hermesPool:undefined, _dbAudit:undefined } : this.data;
    localStorage.setItem(this.KEY, JSON.stringify(snapshot));
  },

  /* hydrate from server bootstrap (real MariaDB data) */
  hydrate(d){
    const ui = this.ui;
    const cats = d.eventCats || {};
    Object.values(cats).forEach(c => c.on = true);
    this.data = { ...d, eventCats: cats, projectFlows: d.projectFlows || {}, customDocs: d.customDocs || [] };
    this.ui = ui;
    if(!this.ui.calCats || !this.ui.calCats.size) this.ui.calCats = new Set(Object.keys(cats));
    if (typeof ensureAgencyData === 'function') ensureAgencyData();
    this.save();
  },

  /* lookups */
  getTask(id){ return this.data.tasks.find(t=>t.id===id); },
  getEvent(id){ return this.data.events.find(e=>e.id===id); },
  userOf(id){ return this.data.team.find(u=>u.id===id) || {id:'?',name:'ไม่ระบุ',color:'#c3c7dd',role:''}; },
  projectOf(t){ return this.data.projects.find(p=>p.id===t.project) || {id:'',name:'—',short:'—',color:'#8a8fb1',grad:'g-slate',members:[]}; },
  clientOf(p){ if(!p) return null;
    return this.data.clients.find(c=>c.id===p.client) || this.data.clients.find(c=>c.name===p.client) || null; },
  catColor(cat){ return (this.data.eventCats[cat]||{color:'#8a8fb1'}).color; },

  /* calendar aggregation: events + task-dues on a date */
  eventsOn(ds){
    const out = this.data.events
      .filter(e=>e.date===ds)
      .map(e=>({kind:'event', ...e}));
    this.data.tasks
      .filter(t=>t.due===ds && t.status!=='done')
      .forEach(t=>out.push({kind:'task', id:t.id, title:t.title, cat:'task', allday:true, date:t.due, refCode:t.code}));
    out.sort((a,b)=>((a.allday?'0':'1')+(a.start||'')).localeCompare((b.allday?'0':'1')+(b.start||'')));
    return out;
  },
  upcoming(n=5){
    const clock = BangkokTime.current(), base = s2d(clock.date), out = [];
    for(let i=0;i<45;i++){
      const ds = d2s(addDays(base, i));
      this.eventsOn(ds).forEach(e=>{
        if (ds !== clock.date || e.allday || !e.start || (e.end ? e.end > clock.time : e.start >= clock.time)) out.push(e);
      });
      if(out.length>=n) break;
    }
    out.sort((a,b)=>(a.date+(a.start||'')).localeCompare(b.date+(b.start||'')));
    return out.slice(0,n);
  },
  async moveToDate(kind, id, ds){
    const item = kind==='event' ? this.getEvent(id) : kind==='task' ? this.getTask(id) : null;
    if (!item) return false;
    if (Remote.on) {
      try {
        await Remote.req(`/${kind==='event'?'events':'tasks'}/${id}`, {method:'PATCH', body:kind==='event'?{date:ds}:{due:ds}});
      } catch (err) { toast('ย้ายกำหนดการไม่สำเร็จ: '+err.message, 'err'); return false; }
    }
    if (kind==='event') item.date=ds; else item.due=ds;
    this.save();
    return true;
  },
  logActivity(text){
    const at = BangkokTime.current().dateTime;
    this.data.activity.unshift({at, u:'u1', text});
    this.data.activity = this.data.activity.slice(0,30);
  },

  /* notifications (computed) */
  notifs(){
    const n = [];
    this.data.tasks.filter(t=>t.status!=='done').forEach(t=>{
      const d = daysLeft(t.due);
      if(d<0)  n.push({color:'#FF5C7A', html:`<b>${t.code}</b> เกินกำหนดมา ${-d} วัน — ${esc(t.title)}`, sub:'งานคงค้าง', act:`open-task:${t.id}`});
      else if(d===0) n.push({color:'#FFB020', html:`<b>${t.code}</b> ครบกำหนด<b>วันนี้</b> — ${esc(t.title)}`, sub:'เดดไลน์', act:`open-task:${t.id}`});
    });
    this.data.invoices.filter(i=>i.status==='overdue').forEach(i=>{
      n.push({color:'#FF5C7A', html:`ใบแจ้งหนี้ <b>${i.no}</b> เกินกำหนดชำระ ${money(i.amount+i.vat)}`, sub:'การเงิน', act:`open-invoice:${i.id}`});
    });
    const todayEvts = this.data.events.filter(e=>e.date===todayS() && e.cat==='meeting');
    if(todayEvts.length) n.push({color:'#8E7CF3', html:`วันนี้มีประชุม <b>${todayEvts.length}</b> รอบ — ${esc(todayEvts[0].title)}`, sub:'ปฏิทิน', act:'nav:calendar'});
    return n;
  },
};

/* ============================================================
   APP / ROUTER
   ============================================================ */
const App = {
  routes: {
    dashboard:{ title:'ภาพรวมวันนี้',           sub:'MNG Workspace · ปฏิทิน · งาน · AI Workforce', icon:IC.dash,   label:'แดชบอร์ด', render:renderDashboard },
    calendar: { title:'ปฏิทินงาน',              sub:'ตารางนัดหมาย เดดไลน์งาน และคิวจองห้อง',       icon:IC.cal,    label:'ปฏิทิน',   render:renderCalendar,  badge:()=>Store.data.events.filter(e=>e.date===todayS()).length },
    tasks:    { title:'บอร์ดงาน',               sub:'ติดตามงานแบบ Kanban และตาราง',                icon:IC.task,   label:'งาน',      render:renderTasks,     badge:()=>Store.data.tasks.filter(t=>t.status!=='done').length },
    'task-management': { title:'Task Management', sub:'ไทม์ไลน์โครงการ · ทีม · ปัญหาและกำหนดส่ง', icon:IC.timeline, label:'ไทม์ไลน์', render:()=>{ if(typeof renderTaskManagement==='function') renderTaskManagement(); else { $('#side').innerHTML=''; $('#view').innerHTML='<div role="alert">ไม่สามารถโหลด Task Management ได้ กรุณารีเฟรช</div>'; } } },
    projects: { title:'โปรเจกต์ทั้งหมด',        sub:'ภาพรวมความคืบหน้าและงบประมาณ',                icon:IC.proj,   label:'โปรเจกต์', render:renderProjects },
    'project-flow': { title:'Project Flow & Mindmap', sub:'จากบรีฟสู่แผนงาน ทีม การขาย และการดูแลลูกค้า', icon:IC.flow, label:'ผังงาน', render:renderProjectFlow },
    docs:     { title:'คู่มือ & Docs',           sub:'คู่มือการใช้งานและคลังความรู้ของทีม',          icon:IC.book,   label:'คู่มือ',    render:renderDocs },
    ai:       { title:'AI Workforce',           sub:'เอเจนต์อัตโนมัติ · คำสั่งงาน · บันทึก Token',  icon:IC.bot,    label:'AI Hub',   render:renderAI,        badge:()=>(Store.data.aiAgents||[]).filter(a=>!a.paused).length },
    chat:     { title:'แชตทีม & #ai-feed',      sub:'ห้องสนทนาทีมและการแจ้งเตือนจาก AI',           icon:IC.chat,   label:'แชตทีม',   render:renderChat },
    hr:       { title:'ลงเวลาเข้างาน & ใบลา',    sub:'เช็กอินรายวัน · WFH · อนุมัติใบลา',           icon:IC.hr,     label:'ลงเวลา',   render:renderHR,        badge:()=>(Store.data.leaves||[]).filter(l=>l.status==='pending').length },
    office:   { title:'3D Office',               sub:'พื้นที่ทำงานของทีม · ออฟฟิศ · WFH · นัดหมาย', icon:IC.office, label:'ออฟฟิศ',  render:()=>{ if(typeof renderOffice==='function') renderOffice(); else { $('#side').innerHTML=''; $('#view').innerHTML='<div class="office-error" role="alert">ไม่สามารถโหลดหน้าออฟฟิศได้ กรุณารีเฟรชหรือติดต่อผู้ดูแลระบบ</div>'; } } },
    rooms:    { title:'จองห้องประชุม & สตูดิโอ', sub:'ตารางห้องประชุม สตูดิโอ และอุปกรณ์ออกกอง',    icon:IC.room,   label:'จองห้อง',  render:renderRooms },
    finance:  { title:'การเงิน & ใบแจ้งหนี้',   sub:'รายรับ · รอเก็บ · VAT 7%',                    icon:IC.money,  label:'การเงิน',  render:renderFinance },
    team:     { title:'ทีมงาน & ภาระงาน',       sub:'ทีมมนุษย์และ AI · สถานะสด · โหลดงาน',         icon:IC.team,   label:'ทีม',      render:renderTeam },
    clients:  { title:'ลูกค้า (CRM)',           sub:'ฐานข้อมูลลูกค้าและประวัติโครงการ',            icon:IC.client, label:'ลูกค้า',   render:renderClients },
    reports:  { title:'รายงานผู้บริหาร',        sub:'วิเคราะห์แนวโน้มงาน รายได้ และชั่วโมงทีม',    icon:IC.report, label:'รายงาน',   render:renderReports },
    profile:  { title:'โปรไฟล์ของฉัน',          sub:'ข้อมูลส่วนตัว · บัญชีที่เชื่อมต่อ',           icon:IC.user,   label:'โปรไฟล์', render:()=>{ if(typeof renderProfile==='function') renderProfile(); } },
    users:    { title:'ผู้ใช้และสิทธิ์',         sub:'จัดการบัญชีและสิทธิ์ · Admin เท่านั้น',       icon:IC.users,  label:'ผู้ใช้',   render:()=>{ if(typeof renderAdminUsers==='function') renderAdminUsers(); } },
    settings: { title:'ตั้งค่าระบบ',            sub:'องค์กร · ธีมสี · สำรองข้อมูล',               icon:IC.gear,   label:'ตั้งค่า',  render:renderSettings },
  },

  async init(){
    BangkokTime.reset();
    Remote.clockSynced = false;
    Store.load();
    const initialToday = Store.ui.calSel;
    // ลบสถานะ callback ออกจาก URL ก่อนโหลดหน้า ไม่เคยใส่ code หรือ session ใน URL ของ SPA
    const currentUrl = new URL(location.href);
    const oauthResult = currentUrl.searchParams.get('oauth');
    if (oauthResult) { currentUrl.searchParams.delete('oauth'); history.replaceState(null, '', currentUrl.pathname + currentUrl.search + currentUrl.hash); }
    const oauthMessages = {
      linked:'เชื่อมต่อบัญชีเรียบร้อยแล้ว',
      cancelled:'ยกเลิกการเชื่อมต่อหรือเข้าสู่ระบบแล้ว',
      expired:'คำขอเชื่อมต่อหมดอายุหรือไม่ตรงกับเบราว์เซอร์ กรุณาลองใหม่',
      conflict:'บัญชีภายนอกนี้ถูกผูกแล้ว หรือบัญชี ERP มีการเชื่อมต่อผู้ให้บริการนี้อยู่',
      not_linked:'บัญชีนี้ยังไม่ได้ผูกกับ ERP กรุณาเข้าสู่ระบบด้วยอีเมลและเชื่อมต่อในโปรไฟล์ก่อน',
      account_inactive:'บัญชี ERP นี้ไม่ได้เปิดใช้งาน กรุณาติดต่อผู้ดูแล',
      session_expired:'เซสชัน ERP หมดอายุ กรุณาเข้าสู่ระบบแล้วเชื่อมต่อใหม่',
      unavailable:'ผู้ดูแลยังไม่ได้ตั้งค่าการเชื่อมต่อนี้',
      failed:'เชื่อมต่อหรือยืนยันตัวตนไม่สำเร็จ กรุณาลองใหม่',
    };
    let oauthMessage = oauthMessages[oauthResult] || '';
    this.splash('กำลังเชื่อมต่อฐานข้อมูล MariaDB…');
    const healthy = await Remote.health();
    Store.followToday(initialToday);
    let needLogin = false;
    if (oauthResult === 'login' && healthy) {
      try {
        const result = await Remote.req('/oauth/complete', {method:'POST', body:{}, _skipAuthGuard:true});
        Remote.token = result.token; localStorage.setItem('mng_token', result.token);
        Remote.profile = null; Remote.connections = null;
        oauthMessage = 'เข้าสู่ระบบด้วยบัญชีที่เชื่อมต่อแล้ว';
      } catch { oauthMessage = 'การเข้าสู่ระบบหมดเวลาหรือไม่สำเร็จ กรุณาลองใหม่'; needLogin = true; }
    }
    if(!healthy){
      if (oauthResult) { needLogin = true; oauthMessage = 'ติดต่อฐานข้อมูลไม่ได้ กรุณาลองใหม่'; }
      else this._bootToast = ['ไม่พบเซิร์ฟเวอร์ API — ทำงานในโหมดสาธิต (localStorage)', 'warn'];
    } else if(Remote.token && !needLogin){
      try {
        Remote.on = true;
        Store.hydrate(await Remote.req('/bootstrap'));
        Remote.user = await Remote.req('/users/me');
      } catch(e){ needLogin = true; Remote.on = false; }
    } else needLogin = true;
    this.splash(false);
    if(needLogin){ this.showLogin(oauthMessage); return; }
    if (oauthMessage) this._bootToast = [oauthMessage, oauthResult === 'linked' || oauthResult === 'login' ? 'ok' : 'warn'];
    this.start();
  },

  start(){
    this.applyTheme();
    this.renderRail();
    this.bindGlobal();
    window.addEventListener('hashchange', ()=>this.route());
    if(!location.hash) location.hash = '#/dashboard';
    this.route();
    this.startClock();
    if (typeof TextSpeed !== 'undefined') TextSpeed.init();
    // โหลดรูป/โปรไฟล์ของบัญชีปัจจุบันไว้ในหน่วยความจำ เพื่อแสดง avatar ทุกหน้าหลังเข้าสู่ระบบ
    if (Remote.on && typeof loadMyProfile === 'function' && !Remote.profile && !Remote.profileLoading) loadMyProfile();
    if(this._bootToast){ toast(this._bootToast[0], this._bootToast[1]); this._bootToast = null; }
    if(Remote.on) {
      if (!Remote.clockSynced) toast('เทียบเวลาเซิร์ฟเวอร์ไม่สำเร็จ หน้าจอใช้เวลาอุปกรณ์ กรุณาตรวจสอบนาฬิกา', 'warn');
      else setTimeout(()=>toast('เชื่อมต่อฐานข้อมูลจริงแล้ว ✓ ข้อมูลจาก MariaDB pacific_mngworks'), 350);
    }
  },

  startClock(){
    this.stopClock();
    this._clockRunning = true;
    this._clockDate = todayS();
    this._clockVisibility = () => { if (document.visibilityState === 'visible') this.tickClock(); };
    document.addEventListener('visibilitychange', this._clockVisibility);
    this.scheduleClock();
  },
  stopClock(){
    this._clockRunning = false;
    clearTimeout(this._clockTimer);
    this._clockTimer = null;
    if (this._clockVisibility) document.removeEventListener('visibilitychange', this._clockVisibility);
    this._clockVisibility = null;
  },
  scheduleClock(){
    if (!this._clockRunning) return;
    clearTimeout(this._clockTimer);
    const delay = 60000 - (BangkokTime.now().getTime() % 60000) + 25;
    this._clockTimer = setTimeout(() => this.tickClock(), delay);
  },
  async retryAttendance(){
    const previous = todayS();
    if (!Remote.clockSynced && !await Remote.syncClock()) {
      toast('ยังเทียบเวลาเซิร์ฟเวอร์ไม่ได้ กรุณาตรวจสอบการเชื่อมต่อแล้วลองใหม่', 'warn');
      return;
    }
    Store.followToday(previous);
    this._clockDate = todayS();
    if (!await Remote.refreshAll() || !attendanceAvailable()) {
      toast('ยังโหลดรายการลงเวลาไม่ได้ กรุณาตรวจสอบฐานข้อมูลแล้วลองใหม่', 'warn');
      return;
    }
    toast('โหลดเวลาและรายการลงเวลาล่าสุดแล้ว');
  },
  async tickClock(){
    if (!this._clockRunning || this._clockTicking) return;
    clearTimeout(this._clockTimer);
    this._clockTicking = true;
    try {
      if (document.visibilityState === 'hidden') return;
      const wasClockSynced = Remote.clockSynced;
      if (Remote.on) await Remote.syncClock();
      if (!this._clockRunning) return;
      const clockBecameSynced = Remote.on && !wasClockSynced && Remote.clockSynced;
      const clock = BangkokTime.current(), previous = this._clockDate;
      this._clockDate = clock.date;
      if (clock.date !== previous) {
        Store.followToday(previous, clock.date);
        // ซ่อนยอดเก่าทันที แล้วโหลดวันใหม่ทั้งหน้า HR และทางลัดบนแดชบอร์ด
        if (Remote.on && ['hr','dashboard'].includes(Store.ui.route)) {
          this.refresh();
          if (!await Remote.refreshAll() || !attendanceAvailable()) {
            this.refresh();
            toast('โหลดรายการลงเวลาของวันใหม่ไม่สำเร็จ กรุณาลองเชื่อมต่ออีกครั้ง', 'warn');
          }
        } else if (['dashboard','calendar','hr','rooms'].includes(Store.ui.route)) this.refresh();
      } else if (clockBecameSynced && ['calendar','hr'].includes(Store.ui.route)) this.refresh();
      else if (Store.ui.route === 'calendar') {
        // อัปเดตรายการกำลังจะมาถึงโดยไม่เลื่อนกริดเวลาที่ผู้ใช้กำลังดู
        Store._refreshCalSide?.();
        const line = $('.wk-now');
        if (line) {
          const [h, m] = clock.time.split(':').map(Number);
          line.style.top = `${(h * 60 + m) / 60 * 52}px`;
          line.title = `เวลาไทย ${clock.time}`;
        }
      }
    } finally {
      this._clockTicking = false;
      this.scheduleClock();
    }
  },

  splash(msg){
    let s = $('#bootSplash');
    if(msg===false){ s?.remove(); return; }
    if(!s){
      s = document.createElement('div');
      s.id = 'bootSplash'; s.className = 'boot-splash';
      document.body.appendChild(s);
    }
    s.innerHTML = `<div class="lg-logo">MNG</div><p>${msg}</p>`;
  },

  forceLogin(msg){
    if(typeof Office3D !== 'undefined') Office3D.destroy();
    if(typeof TaskManagement !== 'undefined') TaskManagement.destroy();
    if(typeof TextSpeed !== 'undefined') TextSpeed.destroy();
    this.stopClock();
    Remote.on = false; Remote.token = null; Remote.user = null; Remote.profile = null; Remote.connections = null; localStorage.removeItem('mng_token');
    $('#appShell').style.display = 'none';
    closeModal();
    this.showLogin(msg);
  },

  showLogin(msg){
    if(typeof TextSpeed !== 'undefined') TextSpeed.destroy();
    if($('.login-ov')) { if(msg && $('.login-ov .login-err')) { $('.login-ov .login-err').innerHTML = IC.alarm+' '+esc(msg); $('.login-ov .login-err').style.display='flex'; } return; }
    const ov = document.createElement('div');
    ov.className = 'login-ov';
    ov.innerHTML = `
      <div class="login-card">
        <div class="lg-logo">MNG</div>
        <h2>MNG Groups</h2>
        <div class="lg-sub">ERP — Work Tracking Management · เข้าสู่ระบบด้วยบัญชีเดียวกับ MNG Hub</div>
        <div class="login-err" style="display:none" id="lgErr"></div>
        <form id="lgForm">
          <div class="f-group"><label>อีเมล</label><input type="email" id="lgEmail" value="worapot@outlook.com" autocomplete="username" required></div>
          <div class="f-group"><label>รหัสผ่าน</label><input type="password" id="lgPass" placeholder="••••••••" autocomplete="current-password" required></div>
          <button class="btn btn-primary lg-btn" type="submit" id="lgBtn">เข้าสู่ระบบ (เชื่อมฐานข้อมูลจริง)</button>
        </form>
        <div class="login-social-divider">หรือเข้าสู่ระบบด้วยบัญชีที่ผูกไว้</div>
        <div class="login-social"><button type="button" id="loginGoogle" disabled><span class="social-g">G</span> Google / Gmail</button><button type="button" id="loginLine" disabled><span class="social-line">LINE</span> LINE</button></div>
        <p class="login-social-hint" id="loginSocialHint">ต้องเข้าสู่ระบบด้วยอีเมลและผูกบัญชีในโปรไฟล์ก่อน · กำลังตรวจสอบการตั้งค่า…</p>
        <div class="login-db"><span class="dot ok"></span> MariaDB · pacific_mng (auth) + pacific_mngworks (data) · 203.146.252.149</div>
      </div>`;
    document.body.appendChild(ov);
    if(msg) { const e=$('#lgErr'); e.innerHTML = IC.alarm+' '+esc(msg); e.style.display='flex'; }
    $('#lgPass').focus();
    // ปุ่มจะแสดงเป็นปิดใช้งานจนกว่าผู้ดูแลตั้งค่า provider ฝั่งเซิร์ฟเวอร์จริง
    Remote.req('/oauth/providers', {_skipAuthGuard:true}).then(providers=>{
      if (!ov.isConnected) return;
      $('#loginGoogle').disabled = !providers.google?.enabled;
      $('#loginLine').disabled = !providers.line?.enabled;
      $('#loginSocialHint').textContent = providers.google?.enabled || providers.line?.enabled
        ? 'ต้องเข้าสู่ระบบด้วยอีเมลและผูกบัญชีในโปรไฟล์ก่อน · ไม่อ่านอีเมลหรือข้อความ'
        : 'ผู้ดูแลยังไม่ได้ตั้งค่า Google / LINE · ใช้อีเมลและรหัสผ่าน ERP ได้ตามปกติ';
    }).catch(()=>{ if (ov.isConnected) $('#loginSocialHint').textContent = 'ไม่สามารถตรวจสอบการเชื่อมต่อ Google / LINE ได้'; });
    for (const [provider, id] of [['google','loginGoogle'],['line','loginLine']]) {
      $('#'+id).addEventListener('click', async ()=>{
        const button = $('#'+id); button.disabled = true;
        try {
          const out = await Remote.req('/oauth/'+provider+'/start', {method:'POST', body:{}, _skipAuthGuard:true});
          if (typeof safeAuthorizationUrl !== 'function' || !safeAuthorizationUrl(out.url, provider)) throw new Error('ปลายทางยืนยันตัวตนไม่ถูกต้อง');
          location.assign(out.url);
        } catch (error) {
          button.disabled = false;
          const eb = $('#lgErr'); eb.innerHTML = IC.alarm+' '+esc(error.message || 'เข้าสู่ระบบไม่สำเร็จ'); eb.style.display='flex';
        }
      });
    }
    $('#lgForm').addEventListener('submit', async e=>{
      e.preventDefault();
      const btn = $('#lgBtn'); btn.disabled = true; btn.textContent = 'กำลังตรวจสอบ…';
      try {
        await Remote.login($('#lgEmail').value.trim(), $('#lgPass').value);
        Remote.profile = null; Remote.profileError = ''; Remote.connections = null;
        Remote.on = true;
        const previousToday = todayS();
        await Remote.syncClock();
        Store.followToday(previousToday);
        Store.hydrate(await Remote.req('/bootstrap'));
        ov.remove();
        $('#appShell').style.display = '';
        this._bootToast = ['ยินดีต้อนรับ — เข้าสู่ระบบสำเร็จ ข้อมูลจริงจาก MariaDB ✓','ok'];
        this.start();
      } catch(err){
        btn.disabled = false; btn.textContent = 'เข้าสู่ระบบ (เชื่อมฐานข้อมูลจริง)';
        const msg = err.message==='401' ? 'อีเมลหรือรหัสผ่านไม่ถูกต้อง — ลองใหม่อีกครั้ง'
          : err.message==='Failed to fetch' ? 'ติดต่อเซิร์ฟเวอร์ไม่ได้ กรุณาลองใหม่'
          : /^[45]\d\d$/.test(err.message||'') ? `เซิร์ฟเวอร์ตอบกลับผิดพลาด (HTTP ${err.message})`
          : (err.message||'เข้าสู่ระบบไม่สำเร็จ');
        const eb = $('#lgErr'); eb.innerHTML = IC.alarm+' '+esc(msg); eb.style.display='flex';
      }
    });
  },

  applyTheme(){
    const t = Store.data.settings.theme || '#6c5ce7';
    document.documentElement.style.setProperty('--purple', t);
    document.documentElement.style.setProperty('--violet', t);
  },

  go(name){ location.hash = '#/'+name; },
  refresh(){ this.renderRail(); this.route(); },

  route(){
    // คืน WebGL context, listener และตัวจับเวลาเมื่อเปลี่ยนหน้าหรือ render ใหม่
    if(typeof Office3D !== 'undefined') Office3D.destroy();
    const name = (location.hash.replace('#/','')||'dashboard').split('?')[0];
    if (name !== 'task-management' && typeof TaskManagement !== 'undefined') TaskManagement.destroy();
    const r = this.routes[name] || this.routes.dashboard;
    const previousRoute = Store.ui.route;
    Store.ui.route = name;
    const shell = $('#appShell');
    shell.classList.toggle('project-feature-route', ['task-management','project-flow','docs','office','hr','calendar','profile','users','settings'].includes(name));
    shell.classList.toggle('settings-route', name==='settings');
    shell.classList.toggle('hr-route', name==='hr');
    shell.classList.toggle('calendar-route', name==='calendar');
    if (name !== 'calendar') shell.classList.remove('cal-side-open');
    // reset view scroll mode
    const view = $('#view');
    view.classList.remove('no-scroll');
    view.scrollTop = 0;
    this.renderRail();
    this.renderTopbar(r);
    r.render();
    document.title = `MNG ERP — ${r.label}`;
    // หากเปิดหน้าอื่นค้างข้ามวัน ให้โหลดรายการวันใหม่เมื่อกลับมาหน้าลงเวลา/แดชบอร์ด
    if (['hr','dashboard'].includes(name) && name !== previousRoute && Remote.on && Remote.clockSynced &&
        Store.data.featureAvailability?.attendance === true && Store.data.attendanceDate !== todayS() && !this._attendanceRefresh) {
      this._attendanceRefresh = true;
      Remote.refreshAll().finally(() => { this._attendanceRefresh = false; });
    }
  },

  renderRail(){
    const rail = $('#rail');
    const cur = Store.ui.route;
    const coreOrder = ['dashboard','calendar','tasks','task-management','projects','project-flow','finance','team','clients','reports'];
    const osOrder   = ['office','ai','chat','hr','rooms','docs'];
    const btnHtml = k => {
      const r = this.routes[k];
      const b = r.badge ? r.badge() : 0;
      return `<button class="rail-btn ${cur===k?'active':''}" data-act="nav:${k}" title="${r.label}">
        ${r.icon}<span>${r.label}</span>${b?`<span class="rail-badge">${b}</span>`:''}</button>`;
    };
    const meName = Store.data?.user?.name || (typeof meMember === 'function' ? meMember().name : 'Worapot');
    rail.innerHTML = `<div class="logo" data-act="nav:dashboard" title="MNG ERP">M</div>` +
      coreOrder.map(btnHtml).join('') +
      `<div class="rail-sep"></div>` +
      osOrder.map(btnHtml).join('') +
      `<div class="spacer"></div>
       ${Remote.on && ['admin','super_admin'].includes(Remote.user?.role) ? `<button class="rail-btn ${cur==='users'?'active':''}" data-act="nav:users" title="ผู้ใช้และสิทธิ์">${IC.users}<span>ผู้ใช้</span></button>` : ''}
       <button class="rail-btn ${cur==='settings'?'active':''}" data-act="nav:settings" title="ตั้งค่า">${IC.gear}<span>ตั้งค่า</span></button>
       <button class="rail-avatar" data-act="nav:profile" title="โปรไฟล์ของฉัน — ${esc(meName)}" aria-label="โปรไฟล์ของฉัน">${typeof myAvatar==='function' ? myAvatar(meName) : esc(initials(meName))}</button>`;
  },

  renderTopbar(r){
    r = r || this.routes[Store.ui?.route] || this.routes.calendar;
    const tb = $('#topbar');
    const notifs = Store.notifs();
    const me = Store.data.user;
    const meName = me ? me.name : 'Worapot';
    const meRole = me ? (me.role === 'super_admin' ? 'Super Admin' : me.role) : 'Administrator';
    const meTeam = (typeof meMember === 'function') ? meMember() : { presence: 'online' };
    const pm = PRESENCE_META[meTeam.presence || 'online'] || PRESENCE_META.online;
    tb.innerHTML = `
      <div class="tb-title"><small>${r.sub}</small><h1>${r.title}
        <span class="db-pill ${Remote.on?'on':'off'}"><span class="dot"></span>${Remote.on?'MariaDB':'สาธิต'}</span></h1></div>
      <div class="tb-search">${IC.search}
        <input type="text" id="globalQ" placeholder="ค้นหาอะไรก็ได้ในระบบ… หรือกด Ctrl+K เปิด Command Palette">
        <kbd id="cmdKBtn" title="เปิด Command Palette (Ctrl+K)">⌘K</kbd>
        <div class="search-pop" id="searchPop"></div>
      </div>
      <div class="tb-actions">
        <button class="presence-pill" type="button" onclick="openPresencePicker()" title="ตั้งค่าสถานะการทำงาน">
          <span class="p-dot" style="background:${pm.color}"></span>
          <span class="p-txt">${pm.label}</span>
        </button>
        <button class="pomo-pill ${Pomo.running?'running':''}" type="button" id="pomoBtn" onclick="Pomo.toggle()" title="คลิกเพื่อจับเวลาโฟกัส Pomodoro 25 นาที">
          <span>${Pomo.running?'🎧':'⏱'}</span><span class="pomo-time">${Pomo.fmt()}</span>
        </button>
        <div style="position:relative">
          <button class="icon-btn" id="bellBtn">${IC.bell}${notifs.length?'<span class="ping"></span>':''}</button>
          <div class="notif-pop" id="notifPop">
            <header>การแจ้งเตือน <span class="badge ${notifs.length?'b-red':'b-grey'}">${notifs.length}</span></header>
            <div style="max-height:330px;overflow:auto">
              ${notifs.length? notifs.map(n=>`
                <div class="notif-item" data-act="${n.act}"><span class="n-dot" style="background:${n.color}"></span>
                  <p>${n.html}<br><small>${n.sub}</small></p></div>`).join('')
                : `<div class="empty-state" style="padding:26px">${IC.bell}<p>ไม่มีแจ้งเตือน — เยี่ยม!</p></div>`}
            </div>
          </div>
        </div>
        <div class="user-chip" id="userChip">
          <span class="uc-av">${typeof myAvatar==='function' ? myAvatar(meName) : esc(initials(meName))}</span>
          <span class="uc-name">${esc(meName)}<small>${esc(meRole)}</small></span>
          ${IC.chevD}
          <div class="user-menu" id="userMenu">
            <a data-act="nav:profile">${IC.user} โปรไฟล์ของฉัน</a>
            ${Remote.on && ['admin','super_admin'].includes(Remote.user?.role) ? `<a data-act="nav:users">${IC.users} ผู้ใช้และสิทธิ์</a>` : ''}
            <a data-act="nav:settings">${IC.gear} ตั้งค่าระบบ</a>
            <a href="https://mng.uarea.in/hub" target="_blank" rel="noopener">${IC.link} กลับสู่ MNG Hub</a>
            <a data-act="logout">${IC.logout} ออกจากระบบ</a>
          </div>
        </div>
      </div>`;

    // bell dropdown — อย่ากลืน click บน item ที่เป็น data-act (เดิมทำ logout/เมนูใช้ไม่ได้)
    $('#bellBtn').addEventListener('click', e=>{
      if(!e.target.closest('[data-act]')) e.stopPropagation();
      $('#notifPop')?.classList.toggle('open'); $('#userMenu')?.classList.remove('open');
    });
    // user menu
    $('#userChip').addEventListener('click', e=>{
      if(!e.target.closest('[data-act]')) e.stopPropagation();
      $('#userMenu')?.classList.toggle('open'); $('#notifPop')?.classList.remove('open');
    });
    // global search
    const gq = $('#globalQ'), pop = $('#searchPop');
    const doSearch = ()=>{
      const q = gq.value.trim().toLowerCase();
      if(q.length<2){ pop.classList.remove('open'); return; }
      const hits = [];
      Store.data.tasks.forEach(t=>{ if((t.title+t.code).toLowerCase().includes(q)) hits.push({type:'งาน',color:'#3BA7FF',title:t.title,sub:t.code+' · '+STATUS_META[t.status].label,act:`open-task:${t.id}`}); });
      Store.data.events.forEach(e=>{ if(e.title.toLowerCase().includes(q)) hits.push({type:'อีเวนต์',color:'#8E7CF3',title:e.title,sub:fmtD(e.date),act:`open-event:event:${e.id}`}); });
      Store.data.projects.forEach(p=>{ if(p.name.toLowerCase().includes(q)) hits.push({type:'โปรเจกต์',color:p.color,title:p.name,sub:p.client,act:`open-project:${p.id}`}); });
      pop.innerHTML = hits.slice(0,8).map(h=>`
        <div class="search-hit" data-act="${h.act}">
          <span class="sh-ico" style="background:${h.color}1c;color:${h.color}">${h.type==='งาน'?IC.task:h.type==='อีเวนต์'?IC.cal:IC.proj}</span>
          <span style="min-width:0"><b style="display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(h.title)}</b></span>
          <small>${esc(h.sub)}</small>
        </div>`).join('') || `<div class="empty-state" style="padding:18px"><p>ไม่พบ “${esc(gq.value)}”</p></div>`;
      pop.classList.add('open');
    };
    gq.addEventListener('input', debounce(doSearch,200));
    gq.addEventListener('focus', doSearch);
    const ck = $('#cmdKBtn');
    if (ck) ck.onclick = () => openCommandPalette(gq.value || '');
  },

  /* ---------- global delegation ---------- */
  bindGlobal(){
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && $('#appShell').classList.contains('cal-side-open')) {
        $('#appShell').classList.remove('cal-side-open');
        $('.cal-mobile-side-btn')?.setAttribute('aria-expanded', 'false');
        $('.cal-mobile-side-btn')?.focus();
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        openCommandPalette();
      }
    });
    document.addEventListener('click', e=>{
      // close popovers
      if(!e.target.closest('.notif-pop') && !e.target.closest('#bellBtn')) $('#notifPop')?.classList.remove('open');
      if(!e.target.closest('#userChip')) $('#userMenu')?.classList.remove('open');
      if(!e.target.closest('.tb-search')) $('#searchPop')?.classList.remove('open');
      if(!e.target.closest('.day-pop') && !e.target.closest('[data-act="cal-more"]')) $('.day-pop')?.remove();

      const elAct = e.target.closest('[data-act]');
      if(!elAct) return;
      const raw = elAct.dataset.act;
      const [act, arg] = raw.includes(':') ? [raw.slice(0,raw.indexOf(':')), raw.slice(raw.indexOf(':')+1)] : [raw, null];
      const id = elAct.dataset.id;

      switch(act){
        case 'nav': this.go(arg||id); break;
        case 'open-task': openTaskModal(arg||id); break;
        case 'open-event': { const [k,i]=(arg||id).split(':'); if(k==='task') openTaskModal(i); else openEventModal(i); break; }
        case 'open-project': openProjectModal(arg||id); break;
        case 'open-project-flow': closeModal(); this.go('project-flow?project='+encodeURIComponent(arg||id)); break;
        case 'open-invoice': openInvoiceModal(arg||id); break;
        case 'open-client':  openClientModal(arg||id); break;
        case 'edit-client':  { e.stopPropagation(); const c = Store.data.clients.find(x=>x.id===id); if(c) openClientForm(c); break; }
        case 'new-client':   openClientForm(); break;
        case 'open-member': Store.ui.q.tasks = Store.userOf(id).name.split(' ')[0]; Store.ui.f.taskProj.clear(); this.go('tasks'); break;
        case 'chip': {
          const g = elAct.dataset.group;
          const set = g==='calCats' ? Store.ui.calCats : Store.ui.f[g];
          set.has(id) ? set.delete(id) : set.add(id);
          this.refresh(); break;
        }
        case 'task-mode': Store.ui.taskMode = id; this.refresh(); break;
        case 'new-task': openTaskForm(null, id); break;
        case 'new-event': openEventForm(); break;
        case 'new-project': openProjectForm(); break;
        case 'new-invoice': openInvoiceForm(); break;
        case 'ai-dispatch': openAiDispatchModal(id||''); break;
        case 'new-leave': openLeaveForm(); break;
        case 'hr-retry-clock': this.retryAttendance(); break;
        case 'new-booking': openBookingForm(); break;
        case 'cmd-palette': openCommandPalette(); break;
        case 'mark-paid': markInvoicePaid(id); e.stopPropagation(); break;
        case 'cal-mobile-side': {
          const isOpen = $('#appShell').classList.toggle('cal-side-open');
          $('.cal-mobile-side-btn')?.setAttribute('aria-expanded', String(isOpen));
          break;
        }
        case 'cal-prev': shiftCal(-1); this.refresh(); break;
        case 'cal-next': shiftCal(1); this.refresh(); break;
        case 'cal-today': Store.ui.calSel=todayS(); Store.ui.calCursor=s2d(Store.ui.calSel); this.refresh(); break;
        case 'cal-view': Store.ui.calView=id; if(id==='day') Store.ui.calCursor=s2d(Store.ui.calSel); Store.save(); this.refresh(); break;
        case 'cal-view-btn': Store.ui.calView=id; this.refresh(); break;
        case 'cal-day': Store.ui.calSel=id; Store.ui.calCursor=s2d(id); Store.ui.calView='day'; this.refresh(); break;
        case 'cal-add': openEventForm(null, id); e.stopPropagation(); break;
        case 'cal-more': showDayPopover(id, e.clientX, e.clientY); break;
        case 'cal-mini-day': Store.ui.calSel=id; Store.ui.calCursor=s2d(id); $('#appShell').classList.remove('cal-side-open'); this.refresh(); break;
        case 'cal-mini-prev': Store.ui.calCursor=new Date(Date.UTC(Store.ui.calCursor.getUTCFullYear(),Store.ui.calCursor.getUTCMonth()-1,1)); this.refresh(); break;
        case 'cal-mini-next': Store.ui.calCursor=new Date(Date.UTC(Store.ui.calCursor.getUTCFullYear(),Store.ui.calCursor.getUTCMonth()+1,1)); this.refresh(); break;
        case 'cal-fullscreen': toggleFullscreen(); break;
        case 'dummy-switch': elAct.classList.toggle('on'); break;
        case 'export-csv': exportCSV(); break;
        case 'export-json': exportJSON(); break;
        case 'print': window.print(); break;
        case 'invite': openClientForm(); break;
        case 'run-db-audit': runDbAudit(false); break;
        case 'hermes-reveal': openHermesPasswordModal('reveal'); break;
        case 'hermes-rotate': openHermesPasswordModal('rotate'); break;
        case 'hermes-strict': toggleHermesStrictAuth(); break;
        case 'hermes-revoke': revokeHermesTokens(); break;
        case 'hermes-copy':   copyHermesTokens(arg || 'json'); break;
        case 'save-settings': {
          const st = Store.data.settings;
          if($('#setOrg')) st.orgName = $('#setOrg').value.trim() || 'MNG Groups';
          if($('#setDesc')) st.orgDesc = $('#setDesc').value.trim();
          if($('#setDriveFolder')) st.driveFolder = $('#setDriveFolder').value.trim();
          Store.save();
          if(Remote.on){
            Remote.req('/settings', {method:'PUT', body:st})
              .then(()=>{ toast('บันทึกการตั้งค่าลง MariaDB แล้ว ✓'); App.refresh(); })
              .catch(err=>toast('บันทึกไม่สำเร็จ: '+err.message, 'err'));
          } else {
            App.refresh();
            toast('บันทึกการตั้งค่าแล้ว');
          }
          break;
        }
        case 'user-new':    openUserForm(); break;
        case 'user-edit':   { const u = findAuthUser(+id); if(u) openUserForm(u); break; }
        case 'user-pass':   { const u = findAuthUser(+id); if(u) openUserPass(u); break; }
        case 'user-connections': { const u = findAuthUser(+id); if(u && typeof openAdminConnections==='function') openAdminConnections(u); break; }
        case 'user-toggle': { const u = findAuthUser(+id); if(u) toggleAuthUser(u); break; }
        case 'self-pass':   saveSelfPass(); break;
        case 'team-new':    openTeamForm(); break;
        case 'team-edit':   { const m = Store.data.team.find(x=>x.id===id); if(m) openTeamForm(m); break; }
        case 'team-del':    { const m = Store.data.team.find(x=>x.id===id); if(m) deleteTeamMember(m); break; }
        case 'proj-restore': restoreProject(id); break;
        case 'reset-data':
          if(Remote.on){ toast('ข้อมูลจริงอยู่ใน MariaDB — รีเซ็ตผ่าน seed ฝั่งเซิร์ฟเวอร์ (npm run seed)','warn'); break; }
          confirmDlg('รีเซ็ตข้อมูลตัวอย่าง','ข้อมูลทั้งหมดที่แก้ไขจะหายและกลับเป็นชุดตัวอย่างเริ่มต้น ยืนยัน?', ()=>{ localStorage.removeItem(Store.KEY); location.reload(); }, 'รีเซ็ต'); break;
        case 'logout':
          doLogout().catch(()=>location.replace(location.pathname + '#/login'));
          break;
      }
    });
  },
};

/* ---------- logout ---------- */
async function doLogout(){
  if(typeof Office3D !== 'undefined') Office3D.destroy();
  if(typeof TaskManagement !== 'undefined') TaskManagement.destroy();
  if(typeof TextSpeed !== 'undefined') TextSpeed.destroy();
  const tok = Remote.token;
  // แจ้งเซิร์ฟเวอร์ลบ session ก่อน (รอให้จบ — server เคลียร์ก่อน client)
  if(tok){
    try {
      await fetch('/api/auth/logout', {
        method:'POST',
        headers:{'Content-Type':'application/json', Authorization:'Bearer '+tok},
      });
    } catch {}
  }
  // ล้าง local ทั้งหมด
  Remote.token = null; Remote.user = null; Remote.on = false; Remote.profile = null; Remote.connections = null;
  localStorage.removeItem('mng_token');
  localStorage.removeItem('mng_erp_token');
  // รีเซ็ต UI state ฝั่ง client
  $('#appShell').style.display = 'none';
  closeModal();
  Store.ui = null;
  Store.data = null;
  // เปลี่ยนหน้าแบบบังคับ (ไม่พึ่ง hashchange — hash เดิมมีอยู่แล้วจะไม่ยิง)
  const base = location.pathname.replace(/\/$/, '');
  location.assign(base + '/?_t=' + Date.now());
}

/* ---------- calendar nav helpers ---------- */
function shiftCal(dir){
  const ui = Store.ui;
  if(ui.calView==='month'||ui.calView==='agenda') ui.calCursor = new Date(Date.UTC(ui.calCursor.getUTCFullYear(), ui.calCursor.getUTCMonth()+dir, 1));
  else if(ui.calView==='week') ui.calCursor = addDays(ui.calCursor, dir*7);
  else { ui.calSel = d2s(addDays(s2d(ui.calSel), dir)); ui.calCursor = s2d(ui.calSel); }
}
function toggleFullscreen(){
  const shell = $('#appShell');
  if(!document.fullscreenElement){ shell.requestFullscreen?.().catch(()=>{}); shell.style.maxWidth='none'; toast('โหมดเต็มจอ — กด Esc เพื่อออก'); }
  else document.exitFullscreen();
}
function showDayPopover(ds, x, y){
  $('.day-pop')?.remove();
  const evs = Store.eventsOn(ds).filter(e=>Store.ui.calCats.has(e.cat));
  const pop = document.createElement('div');
  pop.className = 'day-pop';
  pop.innerHTML = `<header>${fmtD(ds)} <span class="badge b-purple">${evs.length} รายการ</span></header>
    <div class="dp-list">${evs.map(e=>`
      <div class="dp-item" data-act="open-event" data-id="${e.kind}:${e.id}">
        <span class="dp-bar" style="background:${Store.catColor(e.cat)}"></span>
        <div style="min-width:0"><b style="display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(e.title)}</b>
        <small style="color:var(--muted)">${e.allday||!e.start?'ตลอดวัน':e.start+'–'+(e.end||'')} · ${Store.data.eventCats[e.cat].label}</small></div>
      </div>`).join('')}</div>
    <div style="padding:10px 14px;border-top:1px solid var(--line)">
      <button class="btn btn-primary btn-sm" style="width:100%;justify-content:center" data-act="cal-add" data-id="${ds}">${IC.plus} เพิ่มกิจกรรมวันนี้</button></div>`;
  document.body.appendChild(pop);
  const w=300, h=Math.min(420, pop.offsetHeight||300);
  pop.style.left = Math.min(x, innerWidth - w - 18) + 'px';
  pop.style.top  = Math.min(y, innerHeight - h - 18) + 'px';
}

/* ============================================================
   MODALS — task detail / form
   ============================================================ */
function openTaskModal(id){
  const t = Store.getTask(id); if(!t) return;
  const p = Store.projectOf(t), u = Store.userOf(t.assignee);
  const ag = t.aiAgentId && typeof aiAgentOf === 'function' ? aiAgentOf(t.aiAgentId) : null;
  const dl = daysLeft(t.due);
  openModal(`
    <div class="td-head-band ${p.grad}">
      <div class="code">${t.code} · ${esc(p.name)}</div>
      <h3>${esc(t.title)}</h3>
    </div>
    <div class="modal-body" style="padding-top:0">
      <div class="td-meta">
        <div class="m"><small>ผู้รับผิดชอบ</small><b>${avatar(u)} ${esc(u.name)}</b></div>
        <div class="m"><small>AI Co-pilot</small><b>${ag ? `<span class="ai-copilot-tag">🤖 ${esc(ag.code)}</span>` : '<span style="color:var(--muted)">— ไม่ได้ผูก</span>'}</b></div>
        <div class="m"><small>สถานะ</small><b>${statusBadge(t.status)}</b></div>
        <div class="m"><small>ความสำคัญ</small><b>${prioBadge(t.priority)}</b></div>
        <div class="m"><small>ครบกำหนด</small><b style="color:${dl<0&&t.status!=='done'?'var(--red)':'inherit'}">${fmtD(t.due)} (${relDay(t.due)})</b></div>
        <div class="m"><small>เวลาใช้จริง / ประเมิน</small><b>${t.spent||0} / ${t.est||'—'} ชม.</b></div>
      </div>
      <div class="td-sec"><h4>ความคืบหน้า — ${t.progress}%</h4>
        <div class="progress" style="height:9px"><div style="width:${t.progress}%;background:${STATUS_META[t.status].color}"></div></div></div>
      ${t.desc?`<div class="td-sec"><h4>รายละเอียด</h4><div class="html-render" style="font-size:13px;color:var(--ink-2);line-height:1.7">${HtmlEditor.render(t.desc||'')}</div></div>`:''}
      ${t.subtasks.length?`<div class="td-sec"><h4>งานย่อย (${t.subtasks.filter(s=>s.d).length}/${t.subtasks.length})</h4>
        <div class="sub-list">${t.subtasks.map((s,i)=>`
          <div class="sub-item ${s.d?'done':''}"><input type="checkbox" data-sub="${i}" ${s.d?'checked':''}><label>${esc(s.t)}</label></div>`).join('')}
        </div></div>`:''}
      <div class="td-sec"><h4>แท็ก</h4><div class="chips">${t.tags.map(tg=>`<span class="chip">${esc(tg)}</span>`).join('')||'<span style="color:var(--muted);font-size:12px">—</span>'}
        <span class="chip" style="background:${p.color}1c;color:${p.color}">${p.short}</span></div></div>
      <div class="td-sec"><h4>ความคิดเห็น (${t.comments.length})</h4>
        ${t.comments.map(c=>{const cu=Store.userOf(c.u);return `
          <div class="comment">${avatar(cu,'av-lg')}<div class="cb"><b style="font-size:11.5px">${esc(cu.name)}</b> — ${esc(c.text)}<small>${c.at}</small></div></div>`;}).join('')}
        <div style="display:flex;gap:8px;margin-top:6px">
          <input id="cmtInput" placeholder="เพิ่มความคิดเห็น…" style="flex:1;padding:9px 13px;border:1.5px solid var(--line-2);border-radius:11px;outline:none">
          <button class="btn btn-primary btn-sm" id="cmtBtn">ส่ง</button></div></div>
    </div>
    <div class="modal-foot">
      <button class="btn btn-danger" id="tdDel">${IC.trash} ลบงาน</button>
      <button class="btn btn-ghost" id="tdAiBtn">⚡ ให้ AI ช่วยงานนี้</button>
      <div style="flex:1"></div>
      <button class="btn btn-ghost" onclick="closeModal()">ปิด</button>
      <button class="btn btn-primary" id="tdEdit">${IC.edit} แก้ไขงาน</button>
    </div>`, {wide:true});

  $$('#modalRoot [data-sub]').forEach(cb=>cb.addEventListener('change',()=>{
    t.subtasks[+cb.dataset.sub].d = cb.checked; Store.save();
    Remote.push('/tasks/'+id, 'PATCH', {subtasks: t.subtasks});
    cb.closest('.sub-item').classList.toggle('done', cb.checked);
  }));
  $('#tdAiBtn').onclick = () => openAiDispatchModal(t.aiAgentId || '', t.id);
  $('#cmtBtn').onclick = ()=>{
    const v = $('#cmtInput').value.trim(); if(!v) return;
    t.comments.push({u:'u1', at:BangkokTime.current().dateTime, text:v});
    Store.logActivity(`คอมเมนต์ใน <b>${t.code}</b>: ${esc(v.slice(0,40))}`);
    Remote.push('/tasks/'+id, 'PATCH', {comments: t.comments});
    Store.save(); closeModal(); openTaskModal(id); toast('เพิ่มความคิดเห็นแล้ว');
  };
  $('#tdEdit').onclick = ()=>openTaskForm(id);
  $('#tdDel').onclick = ()=>confirmDlg('ลบงานนี้?',`ต้องการลบ <b>${t.code} — ${esc(t.title)}</b> ใช่ไหม`,()=>{
    Store.data.tasks = Store.data.tasks.filter(x=>x.id!==id);
    Store.logActivity(`ลบงาน <b>${t.code}</b>`); Store.save();
    Remote.push('/tasks/'+id, 'DELETE');
    App.refresh(); toast('ลบงานแล้ว (เก็บเข้าแฟ้มในฐานข้อมูล)','warn');
  });
}

function openTaskForm(id, presetStatus){
  if (typeof ensureAgencyData === 'function') ensureAgencyData();
  const defProj = Store.data.projects[0] || { id: 'p1', code: 'MNG' };
  const t = id ? Store.getTask(id) : {
    id:uid('t'), code:`${defProj.code||'MNG'}-${1040+Store.data.tasks.length}`, project:defProj.id,
    title:'', status:presetStatus||'todo', priority:'med', assignee:'u1', aiAgentId:'',
    start:todayS(), due:todayS(), progress:0, est:8, spent:0, tags:[], subtasks:[], comments:[], desc:''
  };
  openModal(`${modalHead(id?`แก้ไขงาน — ${esc(t.code)}`:'เพิ่มงานใหม่ (&lt;CODE&gt;-10xx)', id?'':'สร้างงานพร้อมรหัสโปรเจกต์อัตโนมัติ และผูกผู้ช่วย AI ได้ทันที')}
    <div class="modal-body"><div class="form-grid">
      <div class="f-group full"><label>ชื่องาน *</label><input id="fTitle" value="${esc(t.title)}" placeholder="เช่น พัฒนาหน้า checkout"></div>
      <div class="f-group"><label>โปรเจกต์</label><select id="fProj">${Store.data.projects.map(p=>`<option value="${p.id}" ${p.id===t.project?'selected':''}>[${esc(p.code||'PRJ')}] ${esc(p.short)}</option>`).join('')}</select></div>
      <div class="f-group"><label>ผู้รับผิดชอบ (Human)</label><select id="fUser">${Store.data.team.map(u=>`<option value="${u.id}" ${u.id===t.assignee?'selected':''}>${esc(u.name)} — ${esc(u.role)}</option>`).join('')}</select></div>
      <div class="f-group"><label>ผู้ช่วย AI Co-pilot</label><select id="fAiAgent">
        <option value="">— ไม่ผูก AI —</option>
        ${(Store.data.aiAgents||[]).map(a=>`<option value="${a.id}" ${a.id===(t.aiAgentId||'')?'selected':''}>🤖 ${esc(a.code)} — ${esc(a.role)}</option>`).join('')}
      </select></div>
      <div class="f-group"><label>สถานะ</label><select id="fStatus">${Object.entries(STATUS_META).map(([k,v])=>`<option value="${k}" ${k===t.status?'selected':''}>${v.label}</option>`).join('')}</select></div>
      <div class="f-group"><label>ความสำคัญ</label><select id="fPrio">${Object.entries(PRIO_META).map(([k,v])=>`<option value="${k}" ${k===t.priority?'selected':''}>${v.label}</option>`).join('')}</select></div>
      <div class="f-group"><label>ความคืบหน้า — <b id="progLbl">${t.progress}%</b></label><input type="range" id="fProg" min="0" max="100" value="${t.progress}" style="--p:${t.progress}%"></div>
      <div class="f-group"><label>วันเริ่ม</label><input type="date" id="fStart" value="${esc(t.start||'')}"></div>
      <div class="f-group"><label>กำหนดส่ง *</label><input type="date" id="fDue" value="${esc(t.due||'')}"></div>
      <div class="f-group"><label>ชั่วโมงประเมิน</label><input type="number" id="fEst" min="0" value="${t.est}"></div>
      <div class="f-group"><label>ชั่วโมงใช้จริง</label><input type="number" id="fSpent" min="0" step="0.5" value="${t.spent||0}"></div>
      <div class="f-group full"><label>แท็ก (คั่นด้วยจุลภาค)</label><input id="fTags" value="${esc(t.tags.join(', '))}" placeholder="Frontend, API"></div>
      <div class="f-group full"><label>รายละเอียด</label><textarea id="fDesc" data-html-editor placeholder="อธิบายขอบเขตงาน…">${esc(t.desc)}</textarea></div>
    </div></div>
    <div class="modal-foot">
      <button class="btn btn-ghost" onclick="closeModal()">ยกเลิก</button>
      <button class="btn btn-primary" id="fSave">${id?'บันทึกการแก้ไข':'สร้างงาน'}</button>
    </div>`);
  const pr = $('#fProg');
  pr.addEventListener('input',()=>{ $('#progLbl').textContent = pr.value+'%'; pr.style.setProperty('--p', pr.value+'%'); });
  $('#fSave').onclick = async ()=>{
    const title = $('#fTitle').value.trim();
    if(!title) return toast('กรุณาใส่ชื่องาน','err');
    const selProjId = $('#fProj').value;
    const selProj = Store.data.projects.find(p => p.id === selProjId);
    const pCode = selProj?.code || 'MNG';
    const payload = {
      title, project:selProjId, assignee:$('#fUser').value,
      aiAgentId:$('#fAiAgent').value || null,
      status:$('#fStatus').value, priority:$('#fPrio').value,
      start:$('#fStart').value||null, due:$('#fDue').value||null,
      progress:+pr.value, est:+$('#fEst').value||0, spent:+$('#fSpent').value||0,
      tags:$('#fTags').value.split(',').map(s=>s.trim()).filter(Boolean),
      desc:$('#fDesc').value.trim(),
    };
    if (!payload.due || (payload.start && payload.start > payload.due)) return toast('กรุณาตรวจสอบวันเริ่มและกำหนดส่ง','warn');
    if(payload.status==='done') payload.progress=100;
    if(!id) t.code = `${pCode}-${1040 + Store.data.tasks.length}`;
    const wasRemote=Remote.on, button=$('#fSave');
    button.disabled=true;
    if(wasRemote){
      try { await Remote.req(id ? '/tasks/'+t.id : '/tasks', {method:id?'PATCH':'POST', body:payload}); }
      catch(e){ if (button.isConnected) button.disabled=false; toast('บันทึกเข้าฐานข้อมูลไม่สำเร็จ: '+esc(e.message),'err'); return; }
      if (!Remote.on) return; // อย่าเปลี่ยนข้อมูลสาธิตหลัง session หมด
    }
    Object.assign(t, payload);
    if(!id){ Store.data.tasks.push(t); Store.logActivity(`สร้างงาน <b>${t.code}</b> — ${esc(title)}`); }
    else Store.logActivity(`แก้ไขงาน <b>${t.code}</b>`);
    Store.save(); closeModal();
    if(wasRemote){
      const refreshed=await Remote.refreshAll();
      if (!refreshed && Remote.on) { App.refresh(); toast('บันทึกแล้ว แต่ยังโหลดข้อมูลล่าสุดไม่ได้ กรุณาอัปเดตอีกครั้ง','warn'); return; }
    } else App.refresh();
    toast(id?'บันทึกงานแล้ว':`สร้างงาน ${esc(t.code)} แล้ว — เดดไลน์ขึ้นปฏิทินอัตโนมัติ${wasRemote?' (MariaDB ✓)':''}`);
  };
}

/* ============================================================
   MODALS — event detail / form
   ============================================================ */
function openEventModal(id){
  const e = Store.getEvent(id); if(!e) return;
  const cat = Store.data.eventCats[e.cat];
  const p = e.project ? Store.data.projects.find(x=>x.id===e.project) : null;
  openModal(`
    <div class="td-head-band" style="background:linear-gradient(120deg,${cat.color},${cat.color}cc)">
      <div class="code">${cat.label}${e.allday?' · ตลอดวัน':''}</div>
      <h3>${esc(e.title)}</h3>
    </div>
    <div class="modal-body" style="padding-top:0">
      <div class="td-meta">
        <div class="m"><small>วันที่</small><b>${fmtD(e.date)}<br><span style="font-weight:400;color:var(--muted);font-size:11px">${relDay(e.date)}</span></b></div>
        <div class="m"><small>เวลา</small><b>${e.allday?'ตลอดวัน':(e.start||'—')+' – '+(e.end||'—')}</b></div>
        <div class="m"><small>สถานที่</small><b>${esc(e.loc||'—')}</b></div>
        <div class="m"><small>ผู้เข้าร่วม</small><b>${avatarStack((e.members||[]).map(id=>Store.userOf(id)),5)} ${(e.members||[]).length} คน</b></div>
        <div class="m"><small>โปรเจกต์</small><b>${p?`<span class="badge" style="background:${p.color}1c;color:${p.color}">${p.short}</span>`:'—'}</b></div>
        <div class="m"><small>หมวด</small><b><span class="badge" style="background:${cat.color}1c;color:${cat.color}">${cat.label}</span></b></div>
      </div>
      ${e.desc?`<div class="td-sec"><h4>รายละเอียด</h4><div class="html-render" style="font-size:13px;color:var(--ink-2);line-height:1.7">${HtmlEditor.render(e.desc)}</div></div>`:''}
      ${e.task?`<div class="td-sec"><button class="btn btn-ghost btn-sm" data-act="open-task" data-id="${e.task}">${IC.task} เปิดงานที่เกี่ยวข้อง</button></div>`:''}
    </div>
    <div class="modal-foot">
      <button class="btn btn-danger" id="evDel">${IC.trash} ลบ</button>
      <div style="flex:1"></div>
      <button class="btn btn-ghost" onclick="closeModal()">ปิด</button>
      <button class="btn btn-primary" id="evEdit">${IC.edit} แก้ไข</button>
    </div>`);
  $('#evEdit').onclick = ()=>openEventForm(id);
  $('#evDel').onclick = ()=>confirmDlg('ลบกิจกรรม?',`ต้องการลบ “${esc(e.title)}” ใช่ไหม`,async ()=>{
    if (Remote.on) {
      try { await Remote.req('/events/'+id, {method:'DELETE'}); }
      catch (err) { toast('ลบกิจกรรมไม่สำเร็จ: '+err.message, 'err'); return; }
    }
    Store.data.events = Store.data.events.filter(x=>x.id!==id);
    Store.save();
    App.refresh(); toast('ลบกิจกรรมแล้ว','warn');
  });
}

function openEventForm(id, presetDate){
  const cats = Store.data.eventCats;
  const e = id ? Store.getEvent(id) : {
    id:uid('e'), title:'', cat:'meeting', date:presetDate||Store.ui.calSel||todayS(),
    start:'10:00', end:'11:00', allday:false, loc:'', members:['u1'], desc:''
  };
  if (!e) return;
  openModal(`${modalHead(id?'แก้ไขกิจกรรม':'เพิ่มกิจกรรมในปฏิทิน','วันที่และเวลาเป็นเวลาไทย Asia/Bangkok (UTC+7)')}
    <div class="modal-body"><div class="form-grid">
      <div class="f-group full"><label>ชื่อกิจกรรม *</label><input id="eTitle" value="${esc(e.title)}" placeholder="เช่น ประชุมรีวิว sprint"></div>
      <div class="f-group full"><label>หมวดหมู่</label>
        <div class="cat-pick" id="eCat">${Object.entries(cats).map(([k,v])=>`
          <span class="chip ${k===e.cat?'on':''}" data-cat="${k}"><span class="dot" style="background:${v.color}"></span>${v.label}</span>`).join('')}</div></div>
      <div class="f-group"><label>วันที่ *</label><input type="date" id="eDate" value="${e.date}"></div>
      <div class="f-group"><label>&nbsp;</label><label style="display:flex;align-items:center;gap:8px;font-weight:500;cursor:pointer"><input type="checkbox" id="eAllDay" ${e.allday?'checked':''} style="width:16px;height:16px;accent-color:var(--purple)"> ตลอดทั้งวัน</label></div>
      <div class="f-group"><label>เวลาเริ่ม</label><input type="time" id="eStart" value="${e.start||'10:00'}"></div>
      <div class="f-group"><label>เวลาสิ้นสุด</label><input type="time" id="eEnd" value="${e.end||'11:00'}"></div>
      <div class="f-group"><label>สถานที่ / ลิงก์ประชุม</label><input id="eLoc" value="${esc(e.loc||'')}" placeholder="ห้องประชุม หรือ https://meet.google.com/..."><small style="color:var(--muted)">3D Office เปิดลิงก์ HTTPS ของ Google Meet หรือ Zoom แยกต่างหาก</small></div>
      <div class="f-group"><label>โปรเจกต์ (ถ้ามี)</label><select id="eProj"><option value="">— ไม่ระบุ —</option>${Store.data.projects.map(p=>`<option value="${p.id}" ${p.id===e.project?'selected':''}>${esc(p.short)}</option>`).join('')}</select></div>
      <div class="f-group full"><label>ผู้เข้าร่วม</label><div class="chips" id="eMembers">
        ${Store.data.team.map(u=>`<span class="chip ${(e.members||[]).includes(u.id)?'on':''}" data-m="${u.id}">${avatar(u)} ${esc(u.name)}</span>`).join('')}</div></div>
      <div class="f-group full"><label>รายละเอียด</label><textarea id="eDesc" data-html-editor placeholder="วาระ / หมายเหตุ…">${esc(e.desc||'')}</textarea></div>
    </div></div>
    <div class="modal-foot">
      <button class="btn btn-ghost" onclick="closeModal()">ยกเลิก</button>
      <button class="btn btn-primary" id="eSave">${id?'บันทึก':'เพิ่มกิจกรรม'}</button>
    </div>`);
  let cat = e.cat;
  $$('#eCat .chip').forEach(c=>c.onclick=()=>{ cat=c.dataset.cat; $$('#eCat .chip').forEach(x=>x.classList.toggle('on', x===c)); });
  $$('#eMembers .chip').forEach(c=>c.onclick=()=>c.classList.toggle('on'));
  $('#eSave').onclick = async ()=>{
    const title = $('#eTitle').value.trim();
    if(!title) return toast('กรุณาใส่ชื่อกิจกรรม','err');
    if(!$('#eDate').value) return toast('กรุณาเลือกวันที่','err');
    const allday = $('#eAllDay').checked, start = $('#eStart').value, end = $('#eEnd').value;
    if (!allday && (!validAttendanceTime(start) || !validAttendanceTime(end) || end <= start))
      return toast('กรุณาระบุเวลาเริ่มและสิ้นสุดในวันเดียวกัน โดยเวลาสิ้นสุดต้องหลังเวลาเริ่ม', 'warn');
    const payload = {
      ...e, title, cat, date:$('#eDate').value, allday,
      start: allday ? '00:00' : start, end: allday ? '23:59' : end,
      loc:$('#eLoc').value.trim(), project:$('#eProj').value||undefined,
      members:$$('#eMembers .chip.on').map(c=>c.dataset.m),
      desc:$('#eDesc').value.trim(),
    };
    const btn = $('#eSave'); btn.disabled = true;
    if(Remote.on){
      try {
        const result = await Remote.req(id ? '/events/'+id : '/events', {method:id?'PATCH':'POST', body:payload});
        if (!id && result.id) payload.id = result.id;
      } catch(err){ toast('บันทึกเข้าฐานข้อมูลไม่สำเร็จ: '+err.message,'err'); btn.disabled=false; return; }
    }
    Object.assign(e, payload);
    if(!id){ Store.data.events.push(e); Store.logActivity(`สร้างกิจกรรม <b>${esc(title)}</b> วันที่ ${fmtD(e.date)}`); }
    Store.ui.calSel = e.date;
    Store.ui.calCursor = s2d(e.date);
    Store.save(); closeModal();
    if (Remote.on) {
      if (!await Remote.refreshAll()) { App.refresh(); toast('บันทึกกิจกรรมแล้ว แต่โหลดข้อมูลล่าสุดไม่สำเร็จ กรุณารีเฟรช', 'warn'); return; }
    } else App.refresh();
    toast(id?'บันทึกกิจกรรมแล้ว':`เพิ่มกิจกรรมลงปฏิทินแล้ว${Remote.on?' (MariaDB ✓)':''}`);
  };
}

/* ============================================================
   MODALS — project / invoice / quick forms
   ============================================================ */
function openProjectModal(pid){
  const p = Store.data.projects.find(x=>x.id===pid); if(!p) return;
  const c = Store.clientOf(p);
  const ts = Store.data.tasks.filter(t=>t.project===pid);
  const openT = ts.filter(t=>t.status!=='done');
  openModal(`
    <div class="td-head-band ${p.grad}">
      <div class="code">${esc(c?c.name:'')} · ${fmtD(p.start,{short:true})} – ${fmtD(p.end,{short:true})}</div>
      <h3>${esc(p.name)}</h3>
    </div>
    <div class="modal-body" style="padding-top:0">
      <div class="td-meta">
        <div class="m"><small>สถานะ</small><b>${statusBadge(p.status)}</b></div>
        <div class="m"><small>ความคืบหน้า</small><b>${p.progress}%</b></div>
        <div class="m"><small>ทีม</small><b>${avatarStack(p.members.map(id=>Store.userOf(id)),5)}</b></div>
        <div class="m"><small>งบประมาณ</small><b>${p.budget?money(p.budget):'In-house'}</b></div>
        <div class="m"><small>ใช้ไป</small><b style="color:${p.budget&&p.spent/p.budget>.9?'var(--red)':'inherit'}">${p.budget?money(p.spent)+' ('+Math.round(p.spent/p.budget*100)+'%)':'—'}</b></div>
        <div class="m"><small>ส่งมอบ</small><b>${fmtD(p.end)} (${relDay(p.end)})</b></div>
      </div>
      ${p.desc?`<div class="td-sec"><h4>ขอบเขตงาน</h4><div class="html-render" style="font-size:13px;color:var(--ink-2);line-height:1.7">${HtmlEditor.render(p.desc)}</div></div>`:''}
      <div class="td-sec"><h4>งานคงค้างในโปรเจกต์ (${openT.length})</h4>
        ${openT.slice(0,6).map(t=>`<div class="trow" style="padding-left:4px" data-act="open-task" data-id="${t.id}">
          <div class="tr-ico" style="background:${STATUS_META[t.status].color};border-radius:10px;font-size:9.5px">${STATUS_META[t.status].label.slice(0,2)}</div>
          <div class="tr-main"><b>${esc(t.title)}</b><small>${t.code} · ${Store.userOf(t.assignee).name}</small></div>
          <div class="tr-right"><b>${relDay(t.due)}</b><small>${prioBadge(t.priority)}</small></div></div>`).join('')||'<p style="color:var(--muted);font-size:12.5px">ปิดงานครบแล้ว 🎉</p>'}
      </div>
    </div>
    <div class="modal-foot">
      ${canLead() ? `<button class="btn btn-danger" id="pjDel" style="margin-right:auto">🗑 เก็บเข้าคลัง</button>` : ''}
      <button class="btn btn-ghost" onclick="closeModal()">ปิด</button>
      ${canLead() ? `<button class="btn" id="pjEdit">✏️ แก้ไขโปรเจกต์</button>` : ''}
      <button class="btn" data-act="open-project-flow" data-id="${esc(pid)}">${IC.flow} บรีฟ & ผังงาน</button>
      <button class="btn btn-primary" id="pjGo">${IC.task} ดูงานทั้งหมดของโปรเจกต์</button>
    </div>`, {wide:true});
  $('#pjGo').onclick = ()=>{ Store.ui.f.taskProj = new Set([pid]); closeModal(); App.go('tasks'); };
  if($('#pjEdit')) $('#pjEdit').onclick = ()=>openProjectForm(p);
  if($('#pjDel')) $('#pjDel').onclick = ()=>archiveProject(p);
}

const PROJ_COLORS = {'g-blue':'#2F6BF0','g-purple':'#6C5CE7','g-pink':'#F25C8B','g-green':'#14B890','g-orange':'#F2762E','g-teal':'#17A2B8','g-indigo':'#4B5ED9','g-slate':'#5A6280'};
const canLead = () => Remote.on && ['super_admin','admin','manager'].includes(Remote.user?.role);

function openProjectForm(p){
  if(!p){ openProjectWizard(); return; }
  const isEdit = !!p; p = p || {};
  const clientName = isEdit ? (Store.clientOf(p)?.name || p.clientName || '') : '';
  openModal(`${modalHead(isEdit ? `แก้ไขโปรเจกต์ — ${esc(p.name||'')}` : 'เพิ่มโปรเจกต์ใหม่', isEdit ? 'บันทึกแล้วลง MariaDB ทันที คนทั้งทีมเห็นพร้อมกัน' : 'กำหนดรหัสย่อ เช่น ERP, LVT เพื่อสร้างเลขงาน &lt;CODE&gt;-10xx อัตโนมัติ')}
    <div class="modal-body"><div class="form-grid">
      <div class="f-group"><label>ชื่อโปรเจกต์ *</label><input id="pName" value="${esc(p.name||'')}" placeholder="เช่น เว็บ e-commerce ร้าน X"></div>
      <div class="f-group"><label>รหัสโปรเจกต์ (2–4 ตัวอักษร)</label><input id="pCode" value="${esc(p.code||'')}" maxlength="5" placeholder="เช่น ECX, ERP"></div>
      <div class="f-group"><label>ลูกค้า</label><select id="pClient">${Store.data.clients.map(c=>`<option value="${esc(c.name)}" ${c.name===clientName?'selected':''}>${esc(c.name)}</option>`).join('')}<option value="Internal — MNG Groups" ${clientName==='Internal — MNG Groups'?'selected':''}>Internal</option></select></div>
      <div class="f-group"><label>งบประมาณ (บาท)</label><input type="number" id="pBudget" value="${isEdit? (p.budget??0) : 100000}" min="0" step="1000"></div>
      <div class="f-group"><label>เริ่ม</label><input type="date" id="pStart" value="${isEdit ? (p.start||todayS()) : todayS()}"></div>
      <div class="f-group"><label>ส่งมอบ</label><input type="date" id="pEnd" value="${isEdit ? (p.end||dateAfterDays(30)) : dateAfterDays(30)}"></div>
      ${isEdit ? `<div class="f-group"><label>สถานะ</label><select id="pStatus">
        ${Object.entries(STATUS_META).map(([k,v])=>`<option value="${k}" ${p.status===k?'selected':''}>${v.label}</option>`).join('')}</select></div>
      <div class="f-group full"><label>รายละเอียด/ขอบเขตงาน</label><textarea id="pDesc" data-html-editor rows="2">${esc(p.desc||'')}</textarea></div>` : ''}
      <div class="f-group full"><label>สีการ์ด</label><div class="chips" id="pGrad">
        ${Object.keys(PROJ_COLORS).map((g,i)=>`<span class="chip ${(isEdit?(p.grad===g):i===0)?'on':''}" data-g="${g}"><span class="dot" style="background:${PROJ_COLORS[g]}"></span>${g}</span>`).join('')}</div></div>
    </div></div>
    <div class="modal-foot"><button class="btn btn-ghost" onclick="closeModal()">ยกเลิก</button>
      <button class="btn btn-primary" id="pSave">${isEdit?'บันทึกการแก้ไข':'สร้างโปรเจกต์'}</button></div>`);
  let grad = isEdit ? (p.grad||'g-blue') : 'g-blue';
  $$('#pGrad .chip').forEach(c=>c.onclick=()=>{grad=c.dataset.g; $$('#pGrad .chip').forEach(x=>x.classList.toggle('on',x===c));});
  $('#pSave').onclick = async ()=>{
    const name=$('#pName').value.trim(); if(!name) return toast('กรุณาใส่ชื่อโปรเจกต์','err');
    const code=($('#pCode').value.trim().toUpperCase().replace(/[^A-Z0-9]/g,'') || name.replace(/[^A-Za-z0-9]/g,'').toUpperCase().slice(0,3) || 'PRJ').slice(0,5);
    const body = { name, code, clientName:$('#pClient').value, budget:+$('#pBudget').value||0,
      start:$('#pStart').value, end:$('#pEnd').value, grad, color:PROJ_COLORS[grad] };
    if(isEdit){ body.status = $('#pStatus').value; body.desc = $('#pDesc').value; }
    const btn = $('#pSave'); btn.disabled = true;
    if(Remote.on){
      try {
        if(isEdit) await Remote.req('/projects/'+p.id, {method:'PATCH', body});
        else       await Remote.req('/projects', {method:'POST', body});
        closeModal(); await Remote.refreshAll(); toast((isEdit?'บันทึกโปรเจกต์แล้ว ✓':'สร้างโปรเจกต์แล้ว ✓')+' (MariaDB)');
      } catch(e){ toast('บันทึกเข้าฐานข้อมูลไม่สำเร็จ: '+e.message,'err'); btn.disabled=false; }
      return;
    }
    if(isEdit){ Object.assign(p, {name, code, short:name.slice(0,14), client:body.clientName, grad, color:PROJ_COLORS[grad], budget:body.budget, start:body.start, end:body.end, status:body.status, desc:body.desc});
      Store.logActivity(`แก้ไขโปรเจกต์ <b>${esc(name)}</b>`);
    } else {
      Store.data.projects.push({id:uid('p'), code, name, short:name.slice(0,14), client:body.clientName, grad, color:PROJ_COLORS[grad],
        status:'todo', progress:0, budget:body.budget, spent:0, start:body.start, end:body.end, owner:'u1', members:['u1'], desc:''});
      Store.logActivity(`สร้างโปรเจกต์ <b>[${esc(code)}] ${esc(name)}</b>`);
    }
    Store.save(); closeModal(); App.refresh(); toast(isEdit?'บันทึกการแก้ไขแล้ว':`สร้างโปรเจกต์ [${code}] แล้ว`);
  };
}

/* เก็บโปรเจกต์เข้าคลัง (กู้คืนได้ ไม่ลบทำลายตารางเดิม) */
function archiveProject(p){
  const nTasks = Store.data.tasks.filter(t=>t.project===p.id).length;
  confirmDlg(`เก็บโปรเจกต์ "${esc(p.name)}" เข้าคลัง?`,
    `โปรเจกต์และงาน <b>${nTasks} ชิ้น</b> จะถูกซ่อนจากทุกหน้า — ไม่มีข้อมูลถูกลบจริง กู้คืนได้ที่ ตั้งค่า → คลังโปรเจกต์`,
    async ()=>{
      if(Remote.on){
        try{ await Remote.req('/projects/'+p.id, {method:'DELETE'}); await Remote.refreshAll();
          toast(`เก็บ "${esc(p.name)}" เข้าคลังแล้ว (งาน ${nTasks} ชิ้นถูกซ่อนด้วย)`, 'warn');
        }catch(e){ toast('เก็บเข้าคลังไม่สำเร็จ: '+e.message, 'err'); }
        return;
      }
      p.archived = true;
      Store.data.projects = Store.data.projects.filter(x=>x.id!==p.id);
      Store.data.tasks = Store.data.tasks.filter(t=>t.project!==p.id);
      Store.save(); App.refresh(); toast('เก็บโปรเจกต์เข้าคลังแล้ว (โหมดสาธิต)','warn');
    }, 'เก็บเข้าคลัง');
}

function openInvoiceModal(id){
  const i = Store.data.invoices.find(x=>x.id===id); if(!i) return;
  const cl = Store.data.clients.find(c=>c.id===i.client) || { id:'', name:'ไม่ระบุลูกค้า', short:'—', color:'#8a8fb1', contact:'' };
  openModal(`${modalHead(`ใบแจ้งหนี้ ${i.no}`, `${i.title} · ออก ${fmtD(i.issue)}`)}
    <div class="modal-body">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px">
        <div style="display:flex;gap:11px;align-items:center">
          <div class="cc-logo" style="width:42px;height:42px;border-radius:12px;background:${cl.color};color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700">${initials(cl.short||cl.name)}</div>
          <div><b>${esc(cl.name)}</b><div style="font-size:11.5px;color:var(--muted)">${esc(cl.contact)}</div></div>
        </div>${invBadge(i.status)}</div>
      <div class="tbl-wrap"><table class="tbl">
        <thead><tr><th>รายการ</th><th style="text-align:right">จำนวน</th><th style="text-align:right">ราคา</th></tr></thead>
        <tbody>${(i.items||[]).map(it=>`<tr><td>${esc(it.d)}</td><td style="text-align:right">${it.q}</td><td style="text-align:right" class="money">${money(it.p)}</td></tr>`).join('')}</tbody></table></div>
      <div style="text-align:right;margin-top:14px;line-height:2;font-size:13px">
        ยอดก่อน VAT <b class="money">${money(i.amount)}</b><br>
        VAT 7% <b class="money">${money(i.vat)}</b><br>
        <span style="font-size:16px">รวมสุทธิ <b class="money" style="color:var(--purple)">${money(i.amount+i.vat)}</b></span>
      </div>
      <div style="font-size:12px;color:var(--muted);margin-top:8px">ครบกำหนดชำระ ${fmtD(i.due)} ${i.paid?`· ชำระเมื่อ ${fmtD(i.paid)}`:''}</div>
    </div>
    <div class="modal-foot">
      <button class="btn btn-danger" id="invDelBtn">🗑 ลบ</button>
      <button class="btn btn-ghost" data-act="print">${IC.export} พิมพ์ / PDF</button>
      <div style="flex:1"></div>
      <button class="btn btn-ghost" id="invEditBtn">✏️ แก้ไข</button>
      ${i.status!=='paid'?`<button class="btn btn-primary" data-act="mark-paid" data-id="${i.id}">${IC.check} บันทึกรับชำระ</button>`:''}
      <button class="btn btn-ghost" onclick="closeModal()">ปิด</button>
    </div>`);
  $('#invEditBtn').onclick = () => openInvoiceForm(i);
  $('#invDelBtn').onclick = () => {
    confirmDlg(`ลบใบแจ้งหนี้ ${i.no}?`, 'ใบแจ้งหนี้นี้จะถูกลบออกจากฐานข้อมูล erp_invoices ทันที', async () => {
      if(Remote.on){
        try { await Remote.req('/invoices/'+i.id, {method:'DELETE'}); await Remote.refreshAll(); }
        catch(e){ toast('ลบไม่สำเร็จ: '+e.message,'err'); return; }
      } else {
        Store.data.invoices = Store.data.invoices.filter(x=>x.id!==i.id);
        Store.save();
      }
      closeModal(); App.refresh(); toast(`ลบ ${i.no} เรียบร้อย`);
    });
  };
}

function markInvoicePaid(id){
  const i = Store.data.invoices.find(x=>x.id===id); if(!i) return;
  i.status='paid'; i.paid=todayS();
  Store.logActivity(`รับชำระใบแจ้งหนี้ <b>${i.no}</b> ${money(i.amount+i.vat)}`);
  Store.save(); closeModal();
  Remote.push('/invoices/'+id+'/pay', 'POST');
  App.refresh(); toast(`รับชำระ ${i.no} แล้ว ✓${Remote.on?' (MariaDB)':''}`);
}

function openInvoiceForm(inv){
  const isEdit = !!inv; inv = inv || {};
  openModal(`${modalHead(isEdit ? `✏️ แก้ไขใบแจ้งหนี้ ${inv.no}` : 'สร้างใบแจ้งหนี้','ระบบคำนวณ VAT 7% ให้อัตโนมัติ และบันทึกลง MariaDB ทันที')}
    <div class="modal-body"><div class="form-grid">
      <div class="f-group"><label>ลูกค้า</label><select id="iClient">${Store.data.clients.map(c=>`<option value="${c.id}" ${inv.client===c.id?'selected':''}>${esc(c.name)}</option>`).join('')}</select></div>
      <div class="f-group"><label>ครบกำหนดชำระ</label><input type="date" id="iDue" value="${inv.due || dateAfterDays(7)}"></div>
      <div class="f-group full"><label>รายการ *</label><input id="iTitle" value="${esc(inv.title||'')}" placeholder="เช่น ค่าพัฒนางวด 2"></div>
      <div class="f-group"><label>ยอดก่อน VAT (บาท)</label><input type="number" id="iAmount" value="${isEdit ? inv.amount : 50000}" min="0" step="1000"></div>
      <div class="f-group"><label>สถานะ</label><select id="iStatus">
        <option value="draft" ${inv.status==='draft'?'selected':''}>ฉบับร่าง</option>
        <option value="pending" ${inv.status==='pending'?'selected':''}>รอชำระ (ออกเลย)</option>
        <option value="overdue" ${inv.status==='overdue'?'selected':''}>เกินกำหนด</option>
        <option value="paid" ${inv.status==='paid'?'selected':''}>ชำระแล้ว</option>
      </select></div>
    </div>
    <p style="font-size:12px;color:var(--muted);margin-top:10px">VAT 7% จะถูกบวกอัตโนมัติตอนออกบิล</p></div>
    <div class="modal-foot"><button class="btn btn-ghost" onclick="closeModal()">ยกเลิก</button>
      <button class="btn btn-primary" id="iSave">${isEdit?'บันทึกการแก้ไข':'สร้างใบแจ้งหนี้'}</button></div>`);
  $('#iSave').onclick = async ()=>{
    const amt=+$('#iAmount').value||0, title=$('#iTitle').value.trim()||'ค่าบริการ';
    const body = { client:$('#iClient').value, title, amount:amt, vat:Math.round(amt*.07), due:$('#iDue').value, status:$('#iStatus').value, items:[{d:title,q:1,p:amt}] };
    if(Remote.on){
      try {
        if(isEdit){
          await Remote.req('/invoices/'+inv.id, {method:'PATCH', body});
          closeModal(); await Remote.refreshAll(); toast(`อัปเดต ${inv.no} แล้ว ✓ (MariaDB)`);
        } else {
          const d = await Remote.req('/invoices', {method:'POST', body});
          closeModal(); await Remote.refreshAll(); toast(`สร้างใบแจ้งหนี้ ${d.no} แล้ว ✓ (MariaDB)`);
        }
      } catch(e){ toast('บันทึกเข้าฐานข้อมูลไม่สำเร็จ: '+e.message,'err'); }
      return;
    }
    if(isEdit){
      Object.assign(inv, body);
      Store.save(); closeModal(); App.refresh(); toast(`อัปเดต ${inv.no} แล้ว`);
      return;
    }
    const no='INV-2026-0'+(46+Store.data.invoices.length);
    Store.data.invoices.push({id:uid('i'), no, ...body, issue:todayS()});
    Store.logActivity(`สร้างใบแจ้งหนี้ <b>${no}</b> ${money(amt)}`); Store.save(); closeModal(); App.refresh(); toast(`สร้าง ${no} แล้ว`);
  };
}

/* ============================================================
   CLIENTS CRM — MariaDB erp_clients CRUD
   ============================================================ */
function openClientModal(cid){
  const c = Store.data.clients.find(x=>x.id===cid); if(!c) return;
  const projs = Store.data.projects.filter(p=>p.client===c.name || (Store.clientOf(p)||{}).id===c.id);
  const invs = Store.data.invoices.filter(i=>i.client===c.id);
  const paidSum = invs.filter(i=>i.status==='paid').reduce((s,i)=>s+i.amount+i.vat,0);
  openModal(`
    ${modalHead(`🏢 ${c.name}`, `รหัสย่อ: ${c.short||c.name} · ลูกค้าตั้งแต่ ${fmtD(c.since)}`)}
    <div class="modal-body">
      <div class="td-meta">
        <div class="m"><small>ผู้ติดต่อหลัก</small><b>${esc(c.contact||'—')}</b></div>
        <div class="m"><small>โทรศัพท์</small><b>${esc(c.phone||'—')}</b></div>
        <div class="m"><small>อีเมล</small><b>${esc(c.email||'—')}</b></div>
        <div class="m"><small>โปรเจกต์ทั้งหมด</small><b>${projs.length} โครงการ</b></div>
        <div class="m"><small>ใบแจ้งหนี้</small><b>${invs.length} ใบ</b></div>
        <div class="m"><small>ยอดรับชำระสะสม</small><b style="color:var(--violet)">${money(paidSum)}</b></div>
      </div>
      ${c.addr?`<div style="font-size:12.5px;color:var(--ink-2);margin-top:10px">📍 ${esc(c.addr)}</div>`:''}
    </div>
    <div class="modal-foot">
      ${canLead()?`<button class="btn btn-danger" id="clDelBtn" style="margin-right:auto">🗑 ลบลูกค้า</button>`:''}
      <button class="btn btn-ghost" onclick="closeModal()">ปิด</button>
      <button class="btn btn-ghost" id="clEditBtn">✏️ แก้ไขข้อมูลลูกค้า</button>
      <button class="btn btn-primary" id="clNewInvBtn">${IC.plus} ออกใบแจ้งหนี้</button>
    </div>`);
  $('#clEditBtn').onclick = () => openClientForm(c);
  $('#clNewInvBtn').onclick = () => openInvoiceForm({ client: c.id, status: 'pending' });
  if($('#clDelBtn')) $('#clDelBtn').onclick = () => {
    confirmDlg(`ลบข้อมูลลูกค้า "${c.name}"?`, 'ข้อมูลลูกค้าจะถูกลบออกจากตาราง erp_clients (โปรเจกต์และใบแจ้งหนี้เดิมจะยังคงอยู่)', async () => {
      if(Remote.on){
        try { await Remote.req('/clients/'+c.id, {method:'DELETE'}); await Remote.refreshAll(); }
        catch(e){ toast('ลบไม่สำเร็จ: '+e.message,'err'); return; }
      } else {
        Store.data.clients = Store.data.clients.filter(x=>x.id!==c.id);
        Store.save();
      }
      closeModal(); App.refresh(); toast(`ลบลูกค้า "${c.name}" แล้ว`);
    });
  };
}

function openClientForm(c){
  const isEdit = !!c; c = c || {};
  const COLORS = ['#6C5CE7','#2F6BF0','#14B890','#F25C8B','#17A2B8','#FFB020','#4B5ED9'];
  openModal(`
    ${modalHead(isEdit ? `✏️ แก้ไขลูกค้า — ${c.name}` : '🏢 เพิ่มลูกค้าใหม่ (CRM)', 'บันทึกเข้าฐานข้อมูลจริง erp_clients ทันที')}
    <div class="modal-body"><div class="form-grid">
      <div class="f-group"><label>ชื่อบริษัท / ลูกค้า *</label><input id="clName" value="${esc(c.name||'')}" placeholder="เช่น บริษัท เพลย์ดิจิทัล จำกัด"></div>
      <div class="f-group"><label>ชื่อย่อ</label><input id="clShort" value="${esc(c.short||'')}" placeholder="เช่น PlayDigital"></div>
      <div class="f-group"><label>ผู้ติดต่อ & ตำแหน่ง</label><input id="clContact" value="${esc(c.contact||'')}" placeholder="เช่น คุณแพรว — Marketing"></div>
      <div class="f-group"><label>เบอร์โทรศัพท์</label><input id="clPhone" value="${esc(c.phone||'')}" placeholder="02-xxx-xxxx"></div>
      <div class="f-group"><label>อีเมล</label><input type="email" id="clEmail" value="${esc(c.email||'')}" placeholder="contact@company.co.th"></div>
      <div class="f-group"><label>เริ่มเป็นลูกค้าเมื่อ</label><input type="date" id="clSince" value="${c.since || todayS()}"></div>
      <div class="f-group full"><label>ที่อยู่สำหรับออกใบแจ้งหนี้</label><input id="clAddr" value="${esc(c.addr||'')}" placeholder="เลขที่ อาคาร ถนน แขวง เขต จังหวัด"></div>
      <div class="f-group full"><label>สีแบรนด์ลูกค้า</label><div class="chips" id="clColor">
        ${COLORS.map((col,idx)=>`<span class="chip ${(c.color===col)||(!isEdit&&idx===0)?'on':''}" data-c="${col}"><span class="dot" style="background:${col}"></span>${col}</span>`).join('')}
      </div></div>
    </div></div>
    <div class="modal-foot"><button class="btn btn-ghost" onclick="closeModal()">ยกเลิก</button>
      <button class="btn btn-primary" id="clSave">${isEdit?'บันทึกการแก้ไข':'เพิ่มลูกค้า'}</button></div>`);
  let color = c.color || COLORS[0];
  $$('#clColor .chip').forEach(x=>x.onclick=()=>{ color=x.dataset.c; $$('#clColor .chip').forEach(y=>y.classList.toggle('on',y===x)); });
  $('#clSave').onclick = async () => {
    const name = $('#clName').value.trim();
    if(!name) return toast('กรุณาระบุชื่อบริษัท/ลูกค้า','warn');
    const body = {
      name,
      short: $('#clShort').value.trim() || name.slice(0,18),
      contact: $('#clContact').value.trim(),
      phone: $('#clPhone').value.trim(),
      email: $('#clEmail').value.trim(),
      since: $('#clSince').value || todayS(),
      addr: $('#clAddr').value.trim(),
      color,
    };
    if(Remote.on){
      try {
        if(isEdit) await Remote.req('/clients/'+c.id, {method:'PATCH', body});
        else       await Remote.req('/clients', {method:'POST', body});
        closeModal(); await Remote.refreshAll();
        toast((isEdit?'อัปเดตลูกค้าแล้ว ✓':'เพิ่มลูกค้าใหม่แล้ว ✓')+' (MariaDB)');
      } catch(e){ toast('บันทึกไม่สำเร็จ: '+e.message,'err'); }
      return;
    }
    if(isEdit) Object.assign(c, body);
    else Store.data.clients.push({id:uid('c'), ...body});
    Store.save(); closeModal(); App.refresh(); toast(isEdit?'บันทึกข้อมูลลูกค้าแล้ว':'เพิ่มลูกค้าใหม่แล้ว');
  };
}

async function runDbAudit(silent = false){
  if(!Remote.on) return;
  try {
    Store.data._dbAudit = await Remote.req('/db/audit');
    if(Store.ui?.route === 'settings') renderSettings();
    if(!silent) {
      const a = Store.data._dbAudit;
      if (a.ok) toast(`ตรวจสอบ MariaDB สำเร็จครบ ${a.modules.length} ตาราง (${a.latencyMs}ms) ✓`);
      else toast(`ตรวจสอบ MariaDB แล้วพบ ${a.modules.filter(m=>!m.ok).length} ตารางที่อ่านไม่ได้ กรุณาตรวจสอบ`, 'warn');
    }
  } catch(e){
    if(!silent) toast('ตรวจสอบฐานข้อมูลไม่สำเร็จ: '+e.message, 'err');
  }
}

/* ============================================================
   EXPORTS
   ============================================================ */
function download(name, content, type){
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([content], {type}));
  a.download = name; a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href), 800);
}
function exportCSV(){
  const rows = [['รหัส','ชื่องาน','โปรเจกต์','สถานะ','ความสำคัญ','ผู้รับผิดชอบ','เริ่ม','กำหนดส่ง','คืบหน้า %','ชม.ประเมิน']];
  Store.data.tasks.forEach(t=>rows.push([t.code, t.title, Store.projectOf(t).short, STATUS_META[t.status].label,
    PRIO_META[t.priority].label, Store.userOf(t.assignee).name, t.start, t.due, t.progress, t.est]));
  const csv = '\ufeff' + rows.map(r=>r.map(c=>`"${String(c).replace(/"/g,'""')}"`).join(',')).join('\n');
  download(`mng-tasks-${todayS()}.csv`, csv, 'text/csv;charset=utf-8');
  toast('ส่งออก CSV แล้ว');
}
function exportJSON(){
  download(`mng-erp-backup-${todayS()}.json`, JSON.stringify(Store.data, null, 2), 'application/json');
  toast('ส่งออกข้อมูลสำรองแล้ว');
}

/* ============================================================
   USER MANAGEMENT (Admin) — pacific_mng.users via /api/users
   ============================================================ */
const ROLE_TH = { super_admin:'Super Admin', admin:'Admin', manager:'Manager', user:'User', viewer:'Viewer' };
const UST_TH  = { active:'ใช้งาน', inactive:'ปิดไว้', suspended:'ระงับ', pending:'รอยืนยัน' };

async function loadAuthUsers(reload){
  if(!Remote.on || Store.ui?._authUsersLoading) return;
  Store.ui._authUsersLoading = true; Store.ui._authUsersError = '';
  const token = Remote.token;
  try {
    const list = await Remote.req('/users');
    if (Remote.token !== token || !Remote.on) return;
    Store.data.authUsers = list;
  } catch(e) {
    if (Store.ui && Remote.token === token) Store.ui._authUsersError = e.message || 'โหลดรายชื่อไม่สำเร็จ';
    throw e;
  } finally {
    if (Store.ui && Remote.token === token) {
      Store.ui._authUsersLoading = false;
      if(Store.ui.route === 'users') App.refresh();
    }
  }
}
function findAuthUser(authId){ return (Store.data.authUsers||[]).find(u=>u.authId===authId); }

function openUserForm(u){
  const isEdit = !!u; u = u || {};
  const meId = Remote.user?.authId;
  const canSuper = Remote.user?.role === 'super_admin';
  openModal(`
    <div class="modal-head"><h3>${isEdit ? '✏️ แก้ไขผู้ใช้ — '+esc(u.name||'') : '👤 เพิ่มผู้ใช้ใหม่'}</h3><button class="modal-x" onclick="closeModal()">✕</button></div>
    <div class="modal-body">
      <div class="f-group"><label>ชื่อ-สกุล *</label><input id="ufName" value="${esc(u.name||'')}" placeholder="เช่น สมชาย ใจดี" autocomplete="off"></div>
      <div class="f-group"><label>อีเมล (ใช้ login ร่วมกับ MNG Hub) *</label><input id="ufEmail" type="email" value="${esc(u.email||'')}" placeholder="user@mng.co.th" autocomplete="off"></div>
      <div class="f-group"><label>เบอร์โทร</label><input id="ufPhone" value="${esc(u.phone||'')}" placeholder="08x-xxx-xxxx"></div>
      <div class="form-grid">
        <div class="f-group"><label>สิทธิ์</label><select id="ufRole">
          ${['viewer','user','manager','admin','super_admin'].map(r=>`<option value="${r}" ${u.role===r||(!isEdit&&r==='user')?'selected':''} ${r==='super_admin'&&!canSuper?'disabled':''}>${ROLE_TH[r]}</option>`).join('')}
        </select></div>
        ${isEdit ? `<div class="f-group"><label>สถานะ</label><select id="ufStatus" ${u.authId===meId?'disabled':''}>
          ${['active','pending','inactive','suspended'].map(s=>`<option value="${s}" ${u.status===s?'selected':''}>${UST_TH[s]}</option>`).join('')}
        </select></div>` : ''}
      </div>
      ${!isEdit ? `<div class="f-group"><label>รหัสผ่านเริ่มต้น * (อย่างน้อย 6 ตัวอักษร)</label><input id="ufPass" type="password" autocomplete="new-password"></div>` : ''}
      <p style="font-size:11px;color:var(--muted);margin-top:8px">ข้อมูลบันทึกลง <b>pacific_mng.users</b> และมีผลกับ MNG Hub ตามนโยบายของแต่ละระบบ${isEdit?' · เปลี่ยนอีเมลจะล้างสถานะยืนยันเดิม ระบบนี้ยังไม่ส่งอีเมลยืนยันใหม่':''}${isEdit&&u.authId===meId?' · <b>หมายเหตุ:</b> เปลี่ยนสถานะ/สิทธิ์ของตัวเองไม่ได้ (server บล็อกไว้กันหลงล็อก)':''}</p>
    </div>
    <div class="modal-foot"><button class="btn" onclick="closeModal()">ยกเลิก</button>
      <button class="btn btn-primary" id="ufSave">${isEdit?'บันทึกการแก้ไข':'สร้างผู้ใช้'}</button></div>`);
  $('#ufSave').onclick = async ()=>{
    const body = {
      name:  $('#ufName').value.trim(),
      email: $('#ufEmail').value.trim(),
      phone: $('#ufPhone').value.trim(),
      role:  $('#ufRole').value,
    };
    if(!body.name)  return toast('กรุณากรอกชื่อ','warn');
    if(!body.email) return toast('กรุณากรอกอีเมล','warn');
    if(isEdit){ body.status = $('#ufStatus')?.value; }
    else {
      body.password = $('#ufPass').value;
      if(body.password.length < 6) return toast('รหัสผ่านอย่างน้อย 6 ตัวอักษร','warn');
    }
    const btn = $('#ufSave'); btn.disabled = true; btn.textContent = 'กำลังบันทึก…';
    try {
      const result = isEdit ? await Remote.req('/users/' + u.authId, { method:'PATCH', body })
        : await Remote.req('/users', { method:'POST', body });
      closeModal();
      if (result.teamSync === false) toast('บันทึกบัญชีแล้ว แต่ซิงก์อีเมลสมาชิกทีมไม่สำเร็จ กรุณาตรวจสอบ', 'warn');
      else toast(isEdit ? 'บันทึกผู้ใช้แล้ว ✓' : `สร้างผู้ใช้ <b>${esc(body.name)}</b> สำเร็จ — login ได้ทันที ✓`, 'ok');
      await loadAuthUsers(true);
    } catch(e){
      toast(e.message || 'บันทึกไม่สำเร็จ', 'error');
      btn.disabled = false; btn.textContent = isEdit ? 'บันทึกการแก้ไข' : 'สร้างผู้ใช้';
    }
  };
}

function openUserPass(u){
  openModal(`
    <div class="modal-head"><h3>🔑 รีเซ็ตรหัสผ่าน — ${esc(u.name)}</h3><button class="modal-x" onclick="closeModal()">✕</button></div>
    <div class="modal-body">
      <div class="f-group"><label>รหัสผ่านใหม่ * (อย่างน้อย 6 ตัวอักษร)</label><input id="upPass" type="password" autocomplete="new-password"></div>
      <div class="f-group"><label>ยืนยันรหัสผ่านใหม่ *</label><input id="upPass2" type="password" autocomplete="new-password"></div>
      <p style="font-size:11px;color:var(--muted)">บันทึกแล้ว session ทั้งหมดของ ${esc(u.name)} จะถูกเด้งออก บัญชี Google / LINE ที่ผูกไว้ยังใช้เข้าสู่ระบบได้ หากบัญชีภายนอกมีปัญหา ให้ผู้ดูแลยกเลิกจากปุ่ม 🔗 หรือให้เจ้าของยกเลิกในโปรไฟล์</p>
    </div>
    <div class="modal-foot"><button class="btn" onclick="closeModal()">ยกเลิก</button>
      <button class="btn btn-primary" id="upSet">ตั้งรหัสใหม่</button></div>`);
  $('#upSet').onclick = async ()=>{
    const p1 = $('#upPass').value, p2 = $('#upPass2').value;
    if(p1.length < 6) return toast('รหัสผ่านอย่างน้อย 6 ตัวอักษร','warn');
    if(p1 !== p2)     return toast('รหัสผ่านยืนยันไม่ตรงกัน','warn');
    const btn = $('#upSet'); btn.disabled = true;
    try {
      await Remote.req('/users/' + u.authId + '/password', { method:'POST', body:{ password: p1 } });
      closeModal(); toast(`ตั้งรหัสผ่านใหม่ให้ <b>${esc(u.name)}</b> แล้ว ✓ (เด้ง session เก่าออกแล้ว)`, 'ok');
      await loadAuthUsers(true);
    } catch(e){ toast(e.message || 'ไม่สำเร็จ', 'error'); btn.disabled = false; }
  };
}

function toggleAuthUser(u){
  const toSuspend = u.status === 'active';
  const next = toSuspend ? 'suspended' : 'active';
  confirmDlg(
    toSuspend ? `ระงับการใช้งาน ${u.name}?` : `เปิดใช้งาน ${u.name}?`,
    toSuspend ? `${esc(u.name)} จะ login ไม่ได้ทันที และ session ปัจจุบันจะถูกเด้งออก` : `${esc(u.name)} จะกลับมา login ได้เหมือนเดิม`,
    async ()=>{
      try {
        await Remote.req('/users/' + u.authId, { method:'PATCH', body:{ status: next } });
        toast((toSuspend?'ระงับ ⚠ ':'เปิดใช้งาน ✓ ') + esc(u.name), toSuspend?'warn':'ok');
        await loadAuthUsers(true);
      } catch(e){ toast(e.message || 'ไม่สำเร็จ', 'error'); }
    },
    toSuspend ? 'ระงับ' : 'เปิดใช้งาน');
}

async function saveSelfPass(){
  const cur = $('#pwCur')?.value || '', nw = $('#pwNew')?.value || '', nw2 = $('#pwNew2')?.value || '';
  if(!cur) return toast('กรอกรหัสผ่านปัจจุบันด้วย','warn');
  if(nw.length < 6) return toast('รหัสผ่านใหม่อย่างน้อย 6 ตัวอักษร','warn');
  if(nw !== nw2) return toast('รหัสผ่านใหม่ยืนยันไม่ตรงกัน','warn');
  try {
    await Remote.req('/users/me/password', { method:'POST', body:{ current: cur, password: nw } });
    $('#pwCur').value = $('#pwNew').value = $('#pwNew2').value = '';
    toast('เปลี่ยนรหัสผ่านของคุณแล้ว ✓ — session อื่นถ้ามีจะถูกเด้งออก','ok');
  } catch(e){ toast(e.message || 'เปลี่ยนไม่สำเร็จ', 'error'); }
}

/* ============================================================
   TEAM MANAGEMENT — erp_team CRUD (+ ผูกสิทธิ์ login ถ้ามีบัญชี)
   ============================================================ */
function openTeamForm(u){
  const isEdit = !!u; u = u || {};
  openModal(`${modalHead(isEdit ? `✏️ แก้ไขสมาชิก — ${esc(u.name||'')}` : '➕ เพิ่มสมาชิกทีม',
      'อีเมลที่กรอกจะถูกผูกกับบัญชี pacific_mng อัตโนมัติ (ถ้ามี) — ใช้ login ร่วมกันทั้ง Hub')}
    <div class="modal-body"><div class="form-grid">
      <div class="f-group"><label>ชื่อ-สกุล *</label><input id="tmName" value="${esc(u.name||'')}" placeholder="เช่น น้ำฝน แสงจันทร์"></div>
      <div class="f-group"><label>ชื่อเล่น (Nickname)</label><input id="tmNick" value="${esc(u.nickname||'')}" placeholder="เช่น ฝน, เอก"></div>
      <div class="f-group"><label>ตำแหน่ง/สายงาน</label><input id="tmRole" value="${esc(u.role||'')}" placeholder="เช่น Frontend Dev"></div>
      <div class="f-group"><label>แผนก (สำหรับ 3D Office)</label><input id="tmDepartment" list="tmDepartments" maxlength="80" value="${esc(u.department||'')}" placeholder="เช่น Creative หรือ Development"><datalist id="tmDepartments">${[...new Set((Store.data.team||[]).map(m=>m.department).filter(Boolean))].map(d=>`<option value="${esc(d)}"></option>`).join('')}</datalist><small style="color:var(--muted)">เว้นว่างหากยังไม่ระบุ · ใช้ชื่อเดียวกันเพื่อจัดให้อยู่แผนกเดียวกัน</small></div>
      <div class="f-group"><label>เบอร์โทร</label><input id="tmPhone" value="${esc(u.phone||'')}"></div>
      <div class="f-group full"><label>ทักษะ (Skills คั่นด้วยจุลภาค ,)</label><input id="tmSkills" value="${esc((u.skills||[]).join(', '))}" placeholder="เช่น Node.js, UX/UI, QA"></div>
      <div class="f-group full"><label>อีเมล (ผูกบัญชี login ให้เห็นงานทั้ง Hub)</label><input id="tmEmail" type="email" value="${esc(u.email||'')}" placeholder="name@mng.co.th"></div>
      ${isEdit && u.authUserId ? `<div class="f-group full"><small style="color:var(--muted)">บัญชีนี้มีสิทธิ์ ${esc(ROLE_TH[u.authRole] || 'ผู้ใช้')} · ผู้ดูแลจัดการสิทธิ์ได้จากหน้า ผู้ใช้และสิทธิ์</small></div>` : ''}
      ${isEdit && !u.authUserId ? `<div class="f-group full"><small style="color:var(--muted)">ยังไม่มีบัญชี login กับอีเมลนี้ — ให้ผู้ดูแลเพิ่มที่หน้า ผู้ใช้และสิทธิ์ แล้วกลับมากรอกอีเมลให้ตรงกัน</small></div>` : ''}
      <div class="f-group full"><label>สีโปรไฟล์</label><div class="chips" id="tmColor">
        ${['#6C5CE7','#3BA7FF','#F25C8B','#14B890','#F2994A','#17A2B8','#4B5ED9','#5A6280'].map(c=>`<span class="chip ${(u.color===c)||(!isEdit&&c==='#6C5CE7')?'on':''}" data-c="${c}"><span class="dot" style="background:${c}"></span>${c}</span>`).join('')}</div></div>
    </div></div>
    <div class="modal-foot"><button class="btn btn-ghost" onclick="closeModal()">ยกเลิก</button>
      <button class="btn btn-primary" id="tmSave">${isEdit?'บันทึกการแก้ไข':'เพิ่มสมาชิก'}</button></div>`);
  let color = u.color || '#6C5CE7';
  $$('#tmColor .chip').forEach(x=>x.onclick=()=>{color=x.dataset.c; $$('#tmColor .chip').forEach(y=>y.classList.toggle('on',y===x));});
  $('#tmSave').onclick = async ()=>{
    const body = {
      name:$('#tmName').value.trim(),
      nickname:$('#tmNick').value.trim(),
      role:$('#tmRole').value.trim(),
      department:$('#tmDepartment').value.trim().replace(/\s+/g, ' '),
      phone:$('#tmPhone').value.trim(),
      email:$('#tmEmail').value.trim(),
      skills:$('#tmSkills').value.split(',').map(s=>s.trim()).filter(Boolean),
      color,
    };
    if(!body.name) return toast('กรุณากรอกชื่อ','warn');
    const btn = $('#tmSave'); btn.disabled = true;
    if(Remote.on){
      try {
        if(isEdit) await Remote.req('/teams/'+u.id, {method:'PATCH', body});
        else await Remote.req('/teams', {method:'POST', body});
        closeModal(); await Remote.refreshAll();
        toast((isEdit?'บันทึกสมาชิกแล้ว ✓':'เพิ่มสมาชิก ✓') + ' (MariaDB)');
      } catch(e){ toast('บันทึกไม่สำเร็จ: '+e.message,'err'); btn.disabled=false; }
      return;
    }
    if(isEdit) Object.assign(u, body); else Store.data.team.push({id:uid('u'), ...body, me:false});
    Store.save(); closeModal(); App.refresh(); toast(isEdit?'บันทึกแล้ว':'เพิ่มสมาชิกแล้ว (สาธิต)');
  };
}

function deleteTeamMember(u){
  const n = Store.data.tasks.filter(t=>t.assignee===u.id).length;
  confirmDlg(`ลบ ${u.name} ออกจากทีม?`,
    (n? `งาน <b>${n} ชิ้น</b> ของเขาจะกลายเป็น "ไม่มีผู้รับผิดชอบ" · `:'') + `บัญชี login เดิม (ถ้ามี) จะยังอยู่ — ผู้ดูแลจัดการสถานะบัญชีได้ที่หน้า ผู้ใช้และสิทธิ์`,
    async ()=>{
      if(Remote.on){
        try {
          const r = await Remote.req('/teams/'+u.id, {method:'DELETE'});
          await Remote.refreshAll();
          toast(`ลบ ${esc(u.name)} แล้ว${r.unassigned?` · งาน ${r.unassigned} ชิ้นกลับสู่ว่าง`:''}`, 'warn');
        } catch(e){ toast('ลบไม่สำเร็จ: '+e.message,'err'); }
        return;
      }
      Store.data.tasks.forEach(t=>{ if(t.assignee===u.id) t.assignee = null; });
      Store.data.team = Store.data.team.filter(x=>x.id!==u.id);
      Store.save(); App.refresh(); toast('ลบสมาชิกแล้ว (สาธิต)','warn');
    }, 'ลบสมาชิก');
}

/* ---------- คลังโปรเจกต์ (เก็บถาวร/กู้คืน) ---------- */
async function loadArchivedProjects(){
  if(!Remote.on) return;
  Store.data.archProjects = await Remote.req('/projects/archived');
  if(location.hash.includes('settings')) App.refresh();
}
async function restoreProject(pid){
  try {
    await Remote.req('/projects/'+pid+'/restore', {method:'POST'});
    toast('กู้คืนโปรเจกต์แล้ว ✓ กลับมาแสดงทุกหน้า');
    Store.data.archProjects = (Store.data.archProjects||[]).filter(x=>x.id!==pid);
    await Remote.refreshAll();
  } catch(e){ toast('กู้คืนไม่สำเร็จ: '+e.message,'err'); }
}

/* ---------- Hermes & AI 20-Token Rotating Pool ---------- */
async function loadHermesTokens(silent = false){
  if(!Remote.on) return;
  try {
    Store.data._hermesPool = await Remote.req('/hermes/tokens');
    if(location.hash.includes('settings')) App.refresh();
    if(!silent) toast('อัปเดตสถานะชุด 20 API Tokens แล้ว ✓');
  } catch(e){
    Store.data._hermesPool = { ok:false, poolTarget:20, activeCount:0, totalUses:0, strictDualAuth:false, slots:[] };
  }
}

function openHermesPasswordModal(mode = 'reveal'){
  if(!Remote.on) return toast('กรุณาเข้าสู่ระบบด้วยบัญชีจริงก่อน', 'warn');
  const isRot = mode === 'rotate';
  openModal(`
    <div class="modal-head">
      <h3>${isRot ? '🔄 หมุนเปลี่ยน (Rotate) 20 API Tokens ใหม่' : '🔑 ยืนยันรหัสผ่านเพื่อสร้าง / ดู 20 API Tokens'}</h3>
      <button class="modal-x" onclick="closeModal()">✕</button>
    </div>
    <div class="modal-body">
      <div class="f-group">
        <label>รหัสผ่านปัจจุบันของบัญชี ${esc(Remote.user?.email || '')} *</label>
        <input type="password" id="hmPass" autocomplete="current-password" placeholder="กรอกรหัสผ่านเพื่อยืนยันตัวตน">
      </div>
      <p style="font-size:11.5px;color:var(--muted);line-height:1.6;margin-top:8px">
        ${isRot
          ? '⚠️ การหมุนเปลี่ยนจะยกเลิกชุด 20 Tokens เดิมทันที และสร้างชุดใหม่ทั้ง 20 ตัว (Hermes ที่ล็อกอินด้วย <code>POST /api/hermes/login</code> จะดึงชุดใหม่ไปใช้อัตโนมัติ)'
          : 'ระบบบังคับยืนยันรหัสผ่านจริงกับฐานข้อมูล <b>pacific_mng.users</b> ก่อนแสดงหรือออกชุด API Token ทั้ง 20 ตัว'}
      </p>
    </div>
    <div class="modal-foot">
      <button class="btn btn-ghost" onclick="closeModal()">ยกเลิก</button>
      <button class="btn btn-primary" id="hmSubmit">${isRot ? 'ยืนยันและหมุนเปลี่ยน 20 ตัวใหม่' : 'ยืนยันรหัสผ่าน'}</button>
    </div>`);
  setTimeout(() => $('#hmPass')?.focus(), 50);
  $('#hmSubmit').onclick = async ()=>{
    const password = $('#hmPass')?.value || '';
    if(!password) return toast('กรุณากรอกรหัสผ่านปัจจุบัน', 'warn');
    const btn = $('#hmSubmit'); btn.disabled = true; btn.textContent = 'กำลังตรวจสอบ…';
    try {
      const ep = isRot ? '/hermes/tokens/rotate' : '/hermes/tokens/reveal';
      const out = await Remote.req(ep, { method:'POST', body:{ password, poolSize:20 } });
      Store.ui._revealedHermesTokens = out.tokens || [];
      closeModal();
      await loadHermesTokens(true);
      toast(isRot ? 'หมุนเปลี่ยนชุด 20 API Tokens ใหม่เรียบร้อย ✓' : 'พร้อมใช้งานชุด 20 API Tokens แล้ว ✓', 'ok');
    } catch(e){
      toast(e.message || 'รหัสผ่านไม่ถูกต้อง', 'err');
      btn.disabled = false;
      btn.textContent = isRot ? 'ยืนยันและหมุนเปลี่ยน 20 ตัวใหม่' : 'ยืนยันรหัสผ่าน';
    }
  };
}

function toggleHermesStrictAuth(){
  if(!Remote.on) return;
  const next = !(Store.data._hermesPool?.strictDualAuth);
  openModal(`
    <div class="modal-head">
      <h3>${next ? '🔒 เปิดโหมด Strict Dual-Auth' : '🔓 ปิดโหมด Strict Dual-Auth'}</h3>
      <button class="modal-x" onclick="closeModal()">✕</button>
    </div>
    <div class="modal-body">
      <div class="f-group">
        <label>รหัสผ่านปัจจุบันของ ${esc(Remote.user?.email || '')} *</label>
        <input type="password" id="hmStrictPass" autocomplete="current-password" placeholder="กรอกรหัสผ่านเพื่อเปลี่ยนนโยบายความปลอดภัย">
      </div>
      <p style="font-size:11.5px;color:var(--muted);line-height:1.6;margin-top:8px">
        ${next
          ? 'เมื่อเปิดโหมดนี้ ทุก API Request ที่ใช้ Token จะต้องแนบ <code>X-Auth-Email</code> และ <code>X-Auth-Password</code> คู่กับ Token ทุกครั้ง (Python Client ของระบบรองรับอัตโนมัติ)'
          : 'เมื่อปิดโหมดนี้ AI จะยืนยัน <code>email + password</code> ตอนเรียก <code>POST /api/hermes/login</code> เพื่อรับ 20 Tokens แล้วหมุนเวียนแนบเฉพาะ Token ใน Header ได้ตามปกติ'}
      </p>
    </div>
    <div class="modal-foot">
      <button class="btn btn-ghost" onclick="closeModal()">ยกเลิก</button>
      <button class="btn btn-primary" id="hmStrictSave">บันทึกนโยบาย</button>
    </div>`);
  $('#hmStrictSave').onclick = async ()=>{
    const password = $('#hmStrictPass')?.value || '';
    if(!password) return toast('กรุณากรอกรหัสผ่าน', 'warn');
    try {
      await Remote.req('/hermes/tokens/policy', { method:'POST', body:{ password, strictDualAuth: next } });
      closeModal();
      await loadHermesTokens(true);
      toast(next ? 'เปิดโหมด Strict Dual-Auth แล้ว ✓' : 'กลับสู่โหมด Token Pool มาตรฐานแล้ว ✓');
    } catch(e){ toast(e.message || 'บันทึกไม่สำเร็จ', 'err'); }
  };
}

function revokeHermesTokens(){
  confirmDlg('เพิกถอน 20 API Tokens ทั้งหมด?',
    'API Token ทั้ง 20 ตัวของบัญชีนี้จะถูกยกเลิกทันที (Hermes จะต้องล็อกอินด้วย User/Password ใหม่อีกครั้งจึงจะใช้งานต่อได้)',
    async ()=>{
      try {
        await Remote.req('/hermes/tokens', { method:'DELETE' });
        Store.ui._revealedHermesTokens = null;
        await loadHermesTokens(true);
        toast('เพิกถอน API Tokens ทั้งหมดแล้ว', 'warn');
      } catch(e){ toast('เพิกถอนไม่สำเร็จ: '+e.message, 'err'); }
    }, 'เพิกถอนทั้งหมด');
}

function copyHermesTokens(fmt = 'json'){
  const list = Store.ui._revealedHermesTokens || [];
  if(!list.length) return toast('กรุณากดยืนยันรหัสผ่านเพื่อดูชุด 20 Tokens ก่อน', 'warn');
  const origin = location.origin || 'https://mng.uarea.in';
  const email = Remote.user?.email || 'ai@mng.co.th';
  const txt = fmt === 'env'
    ? [
        `MNG_ERP_URL="${origin}"`,
        `MNG_ERP_EMAIL="${email}"`,
        `MNG_ERP_PASSWORD="<ใส่รหัสผ่านบัญชี AI>"`,
        `MNG_ERP_TOKENS="${list.map(t => t.token).join(',')}"`,
      ].join('\n')
    : JSON.stringify({
        baseUrl: origin,
        email,
        rotationPolicy: 'round-robin-20',
        tokens: list.map(t => t.token),
      }, null, 2);
  navigator.clipboard?.writeText(txt).then(
    () => toast(fmt === 'env' ? 'คัดลอกค่า .env สำหรับ Hermes แล้ว ✓' : 'คัดลอก JSON ทั้ง 20 Tokens แล้ว ✓'),
    () => toast('เบราว์เซอร์ไม่อนุญาตให้คัดลอกอัตโนมัติ — คัดลอกจากกล่องด้านล่างได้เลย', 'warn')
  );
}

/* ---------- boot ---------- */
document.addEventListener('DOMContentLoaded', ()=>App.init());
