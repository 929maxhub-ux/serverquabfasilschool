const express = require('express');
const path = require('path');
const os = require('os');
const fs = require('fs');
const app = express();

const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || '0.0.0.0'; // يسمح بالدخول عبر الـIP من الأجهزة الأخرى

// فقط هذه الملفات تُقدَّم للمتصفح. باقي الملفات (teacher-accounts.json فيها كلمات مرور
// صريحة، وserver.js، والسكربتات، وسجلات الطلاب...) لا تُقدَّم أبداً.
const PUBLIC_FILES = new Set([
    'login.html', 'index.html', 'admin.html', 'reserve.html', 'account.html', 'redirect.html',
    'students-data.js', 'sha256.js', 'users.csv', 'teacher-directory.json', 'schedules.json'
]);

app.disable('x-powered-by');
app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    next();
});

app.get('/', (req, res) => res.redirect('/login.html'));

// ---- الحضور والغياب: يُحفظ على الخادم حتى تراه الإدارة من أي جهاز ----
// الشكل: { "التاريخ|المرحلة|الفئة|المعلم|رقم الحصة": { savedAt, records: { اسم الطالب: present|absent|late|full } } }
// التسجيل لكل حصة (1 إلى 8). السجلات القديمة المحفوظة بدون رقم حصة (يوم كامل) تبقى مقروءة كما هي.
const ATT_FILE = path.join(__dirname, 'attendance.json');
const STATUSES = new Set(['present', 'absent', 'late', 'full']); // full = غائب يوم كامل
let attendance = {};
try { attendance = JSON.parse(fs.readFileSync(ATT_FILE, 'utf8')); } catch (e) { attendance = {}; }
function persistAttendance() {
    const tmp = ATT_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(attendance));
    fs.renameSync(tmp, ATT_FILE);
}

app.get('/api/attendance', (req, res) => {
    res.set('Cache-Control', 'no-store');
    const date = String(req.query.date || '');
    if (!date) return res.json(attendance);
    const out = {};
    for (const k of Object.keys(attendance)) if (k.startsWith(date + '|')) out[k] = attendance[k];
    res.json(out);
});

app.post('/api/attendance', express.json({ limit: '200kb' }), (req, res) => {
    const b = req.body || {};
    const date = String(b.date || ''), grade = String(b.grade || ''), cls = String(b.cls || ''), teacher = String(b.teacher || ''), period = String(b.period || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !grade || grade.length > 20 || !cls || cls.length > 10 || !teacher || teacher.length > 60 || grade.includes('|') || cls.includes('|') || teacher.includes('|'))
        return res.status(400).json({ error: 'bad request' });
    if (!/^[1-8]$/.test(period))
        return res.status(400).json({ error: 'bad period' });
    if (!b.records || typeof b.records !== 'object' || Array.isArray(b.records))
        return res.status(400).json({ error: 'bad records' });
    const records = {};
    for (const [name, status] of Object.entries(b.records).slice(0, 200)) {
        if (name.length <= 120 && STATUSES.has(status)) records[name] = status;
    }
    attendance[[date, grade, cls, teacher, period].join('|')] = { savedAt: new Date().toISOString(), records };
    try { persistAttendance(); } catch (e) { return res.status(500).json({ error: 'write failed' }); }
    try {
        const pu = teacher.toLowerCase();
        if (/^[a-z0-9._-]{1,60}$/i.test(pu) && pu !== 'admin') {
            presence[pu] = Object.assign({}, presence[pu] || {}, { lastRecordAt: Date.now(), lastRecord: { date, grade, cls, period } });
            presenceDirty = true;
        }
    } catch (e) {}
    res.json({ ok: true });
});


// ---- أسماء المعلمين المعروضة ----
// المعلم يقدر يغيّر اسمه من صفحة الحساب. اسم الدخول (username) لا يتغير أبداً؛ فقط الاسم المعروض في قوائم الإدارة.
// الشكل: { username: { name, updatedAt } } — إن لم يوجد اسم هنا يُستخدم الاسم الأصلي من teacher-directory.json.
const PROFILES_FILE = path.join(__dirname, 'profiles.json');
let profiles = {};
try { profiles = JSON.parse(fs.readFileSync(PROFILES_FILE, 'utf8')); } catch (e) { profiles = {}; }
function persistProfiles() {
    const tmp = PROFILES_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(profiles));
    fs.renameSync(tmp, PROFILES_FILE);
}
function cleanName(v) {
    // يزيل المحارف الخفية/التحكمية والرموز المسببة لمشاكل العرض، ويوحّد المسافات
    return String(v == null ? '' : v)
        .normalize('NFC')
        .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff<>|]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

app.get('/api/profiles', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ profiles });
});

app.post('/api/profile', express.json({ limit: '5kb' }), (req, res) => {
    const b = req.body || {};
    const u = String(b.username || '').toLowerCase();
    if (!/^[a-z0-9._-]{1,60}$/i.test(u) || u === 'admin') return res.status(400).json({ error: 'bad username' });
    const name = cleanName(b.name);
    if (name === '') {                       // اسم فارغ = رجوع للاسم الأصلي
        delete profiles[u];
    } else {
        if (name.length < 2 || name.length > 60) return res.status(400).json({ error: 'bad name' });
        profiles[u] = { name, updatedAt: new Date().toISOString() };
    }
    try { persistProfiles(); } catch (e) { return res.status(500).json({ error: 'write failed' }); }
    res.json({ ok: true, name: profiles[u] ? profiles[u].name : '' });
});


// ---- حالة اتصال المعلمين (heartbeat) ----
// كل معلم يرسل نبضة كل ~20 ثانية من صفحة التسجيل (حتى لو التبويب في الخلفية، والمتصفح قد يبطّئها إلى مرة في الدقيقة).
// المعلم "متصل" إذا كانت آخر نبضة خلال ONLINE_MS. كل شيء هنا فعلي من الخادم ولا يمكن تغييره يدوياً من لوحة الإدارة.
// activity: 'idle' (في الصفحة الرئيسية) | 'recording' (فاتح قائمة طلاب فئة ويسجّل حصة)
const PRESENCE_FILE = path.join(__dirname, 'presence.json');
const ONLINE_MS = 90 * 1000;
const USER_RE = /^[a-z0-9._-]{1,60}$/i;
let presence = {};
try { presence = JSON.parse(fs.readFileSync(PRESENCE_FILE, 'utf8')); } catch (e) { presence = {}; }
let presenceDirty = false;
function persistPresence() {
    if (!presenceDirty) return;
    presenceDirty = false;
    try { fs.writeFileSync(PRESENCE_FILE + '.tmp', JSON.stringify(presence)); fs.renameSync(PRESENCE_FILE + '.tmp', PRESENCE_FILE); } catch (e) {}
}
setInterval(persistPresence, 30000).unref();
['SIGINT', 'SIGTERM'].forEach(sig => process.on(sig, () => { persistPresence(); process.exit(0); }));

function isOnline(p, now) { return !!p && p.online !== false && !!p.lastSeen && now - p.lastSeen <= ONLINE_MS; }

app.post('/api/presence', express.json({ limit: '5kb' }), (req, res) => {
    const b = req.body || {};
    const u = String(b.username || '').toLowerCase();
    if (!USER_RE.test(u) || u === 'admin') return res.status(400).json({ error: 'bad username' });
    const now = Date.now();
    const old = presence[u] || {};
    if (b.offline === true) {
        presence[u] = Object.assign({}, old, { lastSeen: now, online: false, activity: 'idle', grade: '', cls: '', period: '', visible: false, lastLogout: now });
    } else {
        const activity = b.activity === 'recording' ? 'recording' : 'idle';
        const wasOnline = isOnline(old, now);
        presence[u] = Object.assign({}, old, {
            lastSeen: now, online: true, activity,
            visible: b.visible !== false,
            grade: activity === 'recording' ? String(b.grade || '').slice(0, 20) : '',
            cls: activity === 'recording' ? String(b.cls || '').slice(0, 10) : '',
            period: activity === 'recording' && /^[1-8]$/.test(String(b.period || '')) ? String(b.period) : '',
            sessionStart: wasOnline && old.sessionStart ? old.sessionStart : now,
            lastLogin: wasOnline && old.lastLogin ? old.lastLogin : now
        });
    }
    presenceDirty = true;
    res.json({ ok: true });
});

app.get('/api/presence', (req, res) => {
    res.set('Cache-Control', 'no-store');
    const now = Date.now(), out = {};
    for (const [u, p] of Object.entries(presence)) {
        const online = isOnline(p, now);
        out[u] = {
            online,
            activity: online ? p.activity : 'idle',
            visible: online ? p.visible !== false : false,
            grade: online ? p.grade : '', cls: online ? p.cls : '', period: online ? p.period : '',
            lastSeen: p.lastSeen || null,
            sessionStart: online ? p.sessionStart : null,
            lastLogin: p.lastLogin || null,
            lastLogout: p.lastLogout || null,
            lastRecordAt: p.lastRecordAt || null,
            lastRecord: p.lastRecord || null
        };
    }
    res.json({ now, presence: out });
});


// ---- تفضيلات المعلم: المادة التي يدرّسها + أيام الاحتياط التي يرغب بها ----
// الشكل: { username: { subject, reserveDays: ['الأحد', ...], updatedAt } }
const PREFS_FILE = path.join(__dirname, 'teacher-prefs.json');
const PREF_DAYS = new Set(['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس']);
let prefs = {};
try { prefs = JSON.parse(fs.readFileSync(PREFS_FILE, 'utf8')); } catch (e) { prefs = {}; }
function atomicWrite(file, data) { fs.writeFileSync(file + '.tmp', JSON.stringify(data)); fs.renameSync(file + '.tmp', file); }

app.get('/api/prefs', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ prefs });
});

app.post('/api/prefs', express.json({ limit: '5kb' }), (req, res) => {
    const b = req.body || {};
    const u = String(b.username || '').toLowerCase();
    if (!USER_RE.test(u) || u === 'admin') return res.status(400).json({ error: 'bad username' });
    const subject = cleanName(b.subject);
    if (subject.length > 60) return res.status(400).json({ error: 'bad subject' });
    const days = Array.isArray(b.reserveDays) ? [...new Set(b.reserveDays.map(String).filter(d => PREF_DAYS.has(d)))] : [];
    if (!subject && !days.length) delete prefs[u];
    else prefs[u] = { subject, reserveDays: days, updatedAt: new Date().toISOString() };
    try { atomicWrite(PREFS_FILE, prefs); } catch (e) { return res.status(500).json({ error: 'write failed' }); }
    res.json({ ok: true, prefs: prefs[u] || { subject: '', reserveDays: [] } });
});

// ---- حصص الاحتياط المعيَّنة (تُحفظ على الخادم ليصل إشعارها للمعلم) ----
// عنصر: { id, date, day, period, teacher, gradeClass, startTime, endTime, note, status: active|cancelled, createdAt, seenAt, cancelledAt, cancelSeenAt }
const RES_FILE = path.join(__dirname, 'reserves.json');
let reserves = [];
try { reserves = JSON.parse(fs.readFileSync(RES_FILE, 'utf8')); if (!Array.isArray(reserves)) reserves = []; } catch (e) { reserves = []; }
const persistReserves = () => atomicWrite(RES_FILE, reserves);

app.get('/api/reserves', (req, res) => {
    res.set('Cache-Control', 'no-store');
    const t = String(req.query.teacher || '').toLowerCase(), from = String(req.query.from || '');
    if (t && !USER_RE.test(t)) return res.status(400).json({ error: 'bad teacher' });
    if (from && !/^\d{4}-\d{2}-\d{2}$/.test(from)) return res.status(400).json({ error: 'bad date' });
    res.json({ reserves: reserves.filter(r => (!t || r.teacher === t) && (!from || r.date >= from)) });
});

app.post('/api/reserves', express.json({ limit: '5kb' }), (req, res) => {
    const b = req.body || {};
    const id = String(b.id || ''), date = String(b.date || ''), period = String(b.period || ''), teacher = String(b.teacher || '').toLowerCase();
    const gradeClass = cleanName(b.gradeClass), note = cleanName(b.note), time = v => (/^\d{2}:\d{2}$/.test(String(v || '')) ? String(v) : '');
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(id) || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^[1-8]$/.test(period) || !USER_RE.test(teacher) || teacher === 'admin' || !gradeClass || gradeClass.length > 20 || note.length > 200)
        return res.status(400).json({ error: 'bad request' });
    if (reserves.some(r => r.id === id)) return res.json({ ok: true, duplicate: true });
    reserves.push({ id, date, day: cleanName(b.day).slice(0, 12), period, teacher, gradeClass, startTime: time(b.startTime), endTime: time(b.endTime), note, status: 'active', createdAt: new Date().toISOString() });
    if (reserves.length > 5000) reserves = reserves.slice(-5000);
    try { persistReserves(); } catch (e) { return res.status(500).json({ error: 'write failed' }); }
    res.json({ ok: true });
});

app.post('/api/reserves/cancel', express.json({ limit: '2kb' }), (req, res) => {
    const r = reserves.find(x => x.id === String((req.body || {}).id || ''));
    if (!r) return res.status(404).json({ error: 'not found' });
    if (r.status !== 'cancelled') { r.status = 'cancelled'; r.cancelledAt = new Date().toISOString(); }
    try { persistReserves(); } catch (e) { return res.status(500).json({ error: 'write failed' }); }
    res.json({ ok: true });
});

app.post('/api/reserves/seen', express.json({ limit: '5kb' }), (req, res) => {
    const b = req.body || {}, u = String(b.username || '').toLowerCase(), ids = Array.isArray(b.ids) ? b.ids.map(String).slice(0, 200) : [];
    if (!USER_RE.test(u)) return res.status(400).json({ error: 'bad username' });
    const now = new Date().toISOString();
    reserves.forEach(r => {
        if (r.teacher !== u || !ids.includes(r.id)) return;
        if (r.status === 'cancelled') r.cancelSeenAt = r.cancelSeenAt || now; else r.seenAt = r.seenAt || now;
    });
    try { persistReserves(); } catch (e) { return res.status(500).json({ error: 'write failed' }); }
    res.json({ ok: true });
});

app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(405).end();
    let p;
    try { p = decodeURIComponent(req.path).replace(/^\/+/, ''); }
    catch (e) { return res.status(400).end(); }
    if (PUBLIC_FILES.has(p) || p.startsWith('assets/')) return next();
    res.status(404).send('Not found');
});

// ملفات الدخول يجب ألا تُخزَّن مؤقتاً حتى لا يبقى المتصفح على نسخة قديمة من المستخدمين
app.use((req, res, next) => {
    if (/\.(csv|json|html)$/.test(req.path)) res.set('Cache-Control', 'no-store');
    next();
});

app.use(express.static(__dirname, { dotfiles: 'deny', index: false }));

app.listen(PORT, HOST, () => {
    console.log(`Server is running on port ${PORT}`);
    for (const list of Object.values(os.networkInterfaces())) {
        for (const i of list || []) {
            if (i.family === 'IPv4' && !i.internal) console.log(`  http://${i.address}:${PORT}`);
        }
    }
});
