import {
  APP_VERSION,
  DATA_VERSION,
  DEFAULT_SETTINGS,
  createSnapshot,
  parseBackup,
  reminderLeadMinutes
} from "./src/data.js";
import {
  formatDate as fmtDate,
  formatTime as fmtTime,
  holidayFor,
  monthKey,
  todayString as todayStr,
  ymd
} from "./src/calendar.js";
import { buildLessonIndex, debtAgeWeeks, findConflicts, findFreeSlots, slotKey, summarizeMonth } from "./src/selectors.js";
import { AppStorage } from "./src/storage.js";
import {
  createLessonsCalendar,
  lessonsAwaitingConfirmation,
  paymentSignature,
  reminderSignature,
  upcomingReminderLessons
} from "./src/reminders.js";
import { enablePush, pushSupported, pushSubscribed, clientId, currentSub, syncPush, sendClosedAppTest, plannedReminders, pageDueItems, shownSigs, markShown, pruneShown, PUSH_SERVER } from "./src/push.js";
import { automationItems } from "./src/automation.js";
import { newCode, validCode, formatCode, fingerprint, cloudSave, cloudLoad } from "./src/cloud.js";
import { mergeSnapshots, sameSnapshot } from "./src/sync.js";
import {
  onAuth, signInEmail, signUpEmail, resetPassword, signInGoogle, signInFacebook, signOutUser, deleteFirebaseUser,
  getAccountData, putAccountData, getAccountWaKey, putAccountWaKey, getMeet, putMeetDevice, deleteAccountData, authErrorText
} from "./src/account.js";
import { whatsappLinks, normalizePhone, fillTemplate, shortcutRunUrl } from "./src/whatsapp.js";
import { cleanMeetLink, meetLines, meetText, planChange } from "./src/meet.js";

/* =========================================================
   "המורה שלי" – אפליקציה לניהול שיעורים פרטיים
   כל הנתונים נשמרים מקומית בטלפון (localStorage).
   ========================================================= */

const App = (() => {
  "use strict";

  // ----- מערכת אייקונים וקטוריים -----
  const SVG = {
    calendar: '<rect x="3" y="4.5" width="18" height="16" rx="2"/><path d="M16 2.5v4M8 2.5v4M3 9.5h18"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7.5V12l3 2"/>',
    note: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/><path d="M9 13h6M9 17h4"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    close: '<path d="M18 6 6 18M6 6l12 12"/>',
    checkCircle: '<circle cx="12" cy="12" r="9"/><path d="m8.5 12 2.5 2.5L16 9"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    userPlus: '<path d="M15 20v-1.5a4 4 0 0 0-4-4H6.5a4 4 0 0 0-4 4V20"/><circle cx="8.75" cy="8" r="3.5"/><path d="M19 8v6M22 11h-6"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-1a8 8 0 0 1 16 0v1"/>',
    edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
    whatsapp: '<path d="M21 11.5a8.5 8.5 0 0 1-12.6 7.5L3 21l2-5.4A8.5 8.5 0 1 1 21 11.5z"/><path d="M8.6 9.6c0 3.8 2 5.8 5.8 6.3"/>',
    send: '<path d="m22 2-7 20-4-9-9-4z"/><path d="M22 2 11 13"/>',
    repeat: '<path d="m17 2 4 4-4 4"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/>',
    bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9z"/><path d="M10.5 21a2 2 0 0 0 3 0"/>',
    chevron: '<path d="m6 9 6 6 6-6"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/>',
    warn: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>'
  };
  const icon = (name, cls) =>
    `<svg class="${cls || "ic"}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${SVG[name]}</svg>`;

  // ----- שכבת נתונים -----
  const clone = value => JSON.parse(JSON.stringify(value));
  const DB = new AppStorage(localStorage);

  const HORIZON_WEEKS = 52; // כמה שבועות קדימה לממש לשיעור חוזר קבוע
  const loaded = DB.load();
  let students = loaded.state.students;
  let lessons = loaded.state.lessons;
  let settings = loaded.state.settings;
  let lastSavedState = clone(loaded.state);
  let startupDataError = loaded.error;
  let lessonIndex = buildLessonIndex(students, lessons);

  let viewMonth = new Date();      // החודש שמוצג בסיכום הכנסות
  let calMonth  = new Date();      // החודש שמוצג בלוח החודשי
  let selectedDay = null;          // יום נבחר בלוח החודשי
  // day | 3d | week | month | list — תצוגת היומן בבית. טלפון נפתח על היום (קריא), מסך רחב על השבוע
  let homeCalMode = localStorage.getItem("mt_home_cal") || (matchMedia("(min-width: 640px)").matches ? "week" : "day");
  let moneyTab = "payments";       // payments | income
  let showPast = false;

  // ----- מיגרציית נתונים -----
  function migrate() {
    if (loaded.needsPersist) persistSnapshot();
  }

  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  function restoreLastSavedState() {
    const restored = clone(lastSavedState);
    students = restored.students;
    lessons = restored.lessons;
    settings = restored.settings;
    refreshIndex();
  }
  const refreshIndex = () => { lessonIndex = buildLessonIndex(students, lessons); };
  function persistSnapshot() {
    try {
      const snapshot = createSnapshot(students, lessons, settings);
      DB.save(snapshot);
      lastSavedState = clone(snapshot);
      refreshIndex();
      scheduleCloudBackup();
      scheduleAccountSync();
      return true;
    } catch (error) {
      restoreLastSavedState();
      toast("השמירה נכשלה. הנתונים הקודמים נשמרו ולא נפגעו.", "err");
      return false;
    }
  }
  const save = () => {
    const saved = persistSnapshot();
    if (saved) reschedule();
    return saved;
  };
  const saveSettings = () => persistSnapshot();

  // ----- עזרי כסף ותצוגה -----
  const cur = n => `${settings.currency}${n}`;
  const escapeHtml = s => String(s ?? "").replace(/[&<>"']/g, c =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const initials = name => String(name || "?").trim().split(/\s+/).slice(0, 2).map(part => part[0] || "").join("");

  const studentById = id => lessonIndex.studentsById.get(id);
  // מחיר שיעור: עדיפות למחיר ששמור על השיעור, אחרת מחיר התלמיד
  const lessonPrice = l => {
    if (typeof l.price === "number") return l.price;
    const s = studentById(l.studentId);
    return s ? (s.price || 0) : 0;
  };

  // שורת קשר לכרטיס ולפרופיל: הורה (+טלפון), אחרת טלפון התלמיד — תלמיד עם מספר משלו אינו "בלי איש קשר"
  function contactLine(s) {
    if (s.parentName || s.phone) return `${escapeHtml(s.parentName || "הורה")}${s.phone ? ` · ${escapeHtml(s.phone)}` : ""}`;
    if (s.studentPhone) return `טלפון התלמיד · ${escapeHtml(s.studentPhone)}`;
    return "אין מספר טלפון";
  }

  // ----- הודעות צפות (toast) -----
  function toast(msg, type = "", action = null, duration = 3000) {
    const wrap = document.getElementById("toastWrap");
    if (!wrap) return alert(msg);
    const el = document.createElement("div");
    el.className = "toast" + (type ? " " + type : "");
    const ico = type === "ok" ? "checkCircle" : type === "err" ? "warn" : "info";
    el.innerHTML = icon(ico) + "<span>" + escapeHtml(msg) + "</span>";
    if (action) {
      el.classList.add("has-action");
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = action.label;
      button.addEventListener("click", () => {
        clearTimeout(timer);
        action.run();
        el.remove();
      }, { once: true });
      el.appendChild(button);
    }
    wrap.appendChild(el);
    const timer = setTimeout(() => {
      el.classList.add("out");
      setTimeout(() => el.remove(), 260);
    }, duration);
  }

  // החלפת innerHTML מוחקת את הפוקוס מהמקלדת. שליחת תזכורת מרנדרת מחדש, ולכן
  // הפוקוס היה קופץ ל-body אחרי כל לחיצה. משחזרים לפי המזהה של הכפתור.
  function renderKeepFocus(el, html) {
    const id = document.activeElement && el.contains(document.activeElement)
      ? document.activeElement.id : "";
    el.innerHTML = html;
    if (id) document.getElementById(id)?.focus({ preventScroll: true });
  }

  // ----- ניווט -----
  function go(view, after) {
    const target = document.getElementById("view-" + view);
    if (!target) return;
    const apply = () => {
      document.querySelectorAll(".view").forEach(v => v.classList.remove("active"));
      target.classList.add("active");
      document.querySelectorAll(".nav-btn").forEach(b => {
        const active = b.dataset.view === view;
        b.classList.toggle("active", active);
        if (active) b.setAttribute("aria-current", "page");
        else b.removeAttribute("aria-current");
      });
      render(view);
      if (view === "settings") refreshMeetStatus();
      updateChrome(view);
      window.scrollTo(0, 0);
      // Move focus to the new view's heading so screen readers announce the change.
      const heading = target.querySelector("h2");
      if (heading) { heading.setAttribute("tabindex", "-1"); heading.focus({ preventScroll: true }); }
      if (after) after();
    };
    // מעבר מסך חלק דרך View Transitions API — רק כשנתמך, כשבאמת מחליפים מסך, ובלי תנועה מופחתת
    if (document.startViewTransition && !target.classList.contains("active") &&
        !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      // מעבר שנקטע (שתי לחיצות ניווט מהירות) דוחה את ready/finished — בלי catch זו שגיאה בקונסול
      const transition = document.startViewTransition(apply);
      transition.ready.catch(() => {});
      transition.finished.catch(() => {});
    } else {
      apply();
    }
  }

  // ----- מודאל -----
  let modalReturnFocus = null;
  const modalSiblings = () => document.querySelectorAll("body > header, body > main, body > nav");
  let modalCloseGuard = null; // () => true כשיש שינויים שלא נשמרו בחלון הפתוח
  function openModal(html) {
    modalCloseGuard = null;
    modalReturnFocus = document.activeElement;
    document.getElementById("modalBody").innerHTML = html;
    document.getElementById("modal").classList.remove("hidden");
    document.body.classList.add("modal-open");
    modalSiblings().forEach(element => { element.inert = true; });
    setTimeout(() => {
      const preferred = document.getElementById("f-name");
      const fallback = document.querySelector("#modalBody input, #modalBody button, .modal-close");
      (preferred || fallback)?.focus({ preventScroll: true });
    }, 60);
  }
  function closeModal() {
    document.getElementById("modal").classList.add("hidden");
    document.body.classList.remove("modal-open");
    modalSiblings().forEach(element => { element.inert = false; });
    if (modalReturnFocus && document.contains(modalReturnFocus)) modalReturnFocus.focus({ preventScroll: true });
    modalReturnFocus = null;
  }
  function modalOpen() {
    return !document.getElementById("modal").classList.contains("hidden");
  }
  // סגירה ביוזמת המשתמש (X, רקע, Esc): אם יש שינויים שלא נשמרו — שואלים קודם
  async function requestCloseModal() {
    if (modalCloseGuard && modalCloseGuard() &&
      !await askConfirmation("יש שינויים שלא נשמרו. לצאת בלי לשמור?", "יציאה בלי שמירה")) return;
    closeModal();
  }
  const askConfirmation = (message, confirmLabel = "אישור") =>
    askChoice(message, { confirm: confirmLabel }).then(v => v === "confirm");
  // דיאלוג בחירה: מחזיר "confirm" | "alt" | "cancel". alt = כפתור שלישי (למשל "רק השיעור הזה")
  function askChoice(message, { confirm = "אישור", alt = "", title = "אישור פעולה", tone = "danger" } = {}) {
    const dialog = document.getElementById("confirmDialog");
    document.getElementById("confirmMessage").textContent = message;
    document.getElementById("confirmTitle").textContent = title;
    const submit = dialog.querySelector(".confirm-submit");
    submit.textContent = confirm;
    submit.className = `btn btn-${tone} confirm-submit`;
    const altBtn = dialog.querySelector(".confirm-alt");
    altBtn.textContent = alt;
    altBtn.hidden = !alt;
    dialog.querySelector(".confirm-actions").classList.toggle("three", !!alt);
    dialog.returnValue = "cancel";
    dialog.showModal();
    // לא מסתמכים על אירוע close בלבד — יש סביבות שבהן הוא לא נורה (הדיאלוג נסגר
    // אבל ה-Promise נתקע). מאזינים לכל מקורות הסגירה וסוגרים ידנית.
    return new Promise(resolve => {
      const form = dialog.querySelector("form");
      let settled = false;
      const finish = choice => {
        if (settled) return;
        settled = true;
        form.removeEventListener("submit", onSubmit);
        dialog.removeEventListener("cancel", onCancel);
        dialog.removeEventListener("close", onClose);
        dialog.removeEventListener("keydown", onKey);
        if (dialog.open) dialog.close();
        resolve(choice);
      };
      const pick = v => (v === "confirm" || v === "alt" ? v : "cancel");
      const onSubmit = e => { e.preventDefault(); finish(pick(e.submitter?.value)); };
      const onCancel = () => finish("cancel");
      const onClose = () => finish(pick(dialog.returnValue));
      const onKey = e => { if (e.key === "Escape") finish("cancel"); };
      form.addEventListener("submit", onSubmit);
      dialog.addEventListener("cancel", onCancel);
      dialog.addEventListener("close", onClose);
      dialog.addEventListener("keydown", onKey);
    });
  }
  // סגירה בלחיצה על הרקע, ב-Esc, ושמירה ב-Enter
  function initModalControls() {
    const modal = document.getElementById("modal");
    modal.addEventListener("click", e => { if (e.target === modal) requestCloseModal(); });
    document.addEventListener("keydown", e => {
      if (!modalOpen() || document.getElementById("confirmDialog").open) return;
      if (e.key === "Escape") { requestCloseModal(); return; }
      if (e.key === "Tab") {
        const focusable = [...modal.querySelectorAll("button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex='-1'])")]
          .filter(element => element.offsetParent !== null);
        if (!focusable.length) return;
        const first = focusable[0], last = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
      if (e.key === "Enter" && e.target.tagName === "INPUT" && e.target.type !== "checkbox") {
        const primary = document.querySelector("#modalBody .modal-actions .btn-primary");
        if (primary) { e.preventDefault(); primary.click(); }
      }
    });
  }

  // ========== תלמידים ==========
  // focus: "schedule" פותח ישר את כרטיס השיעורים הקבועים (מהפרופיל)
  function openStudentForm(id, focus) {
    const s = id ? studentById(id) : { name: "", parentName: "", phone: "", studentPhone: "", price: settings.defaultPrice };
    const hasParent = !!(s.parentName || s.phone);
    openModal(`
      <div class="modal-title-block">
        ${id ? `<span class="student-avatar profile-avatar" aria-hidden="true">${escapeHtml(initials(s.name))}</span>` : `<span class="modal-title-icon">${icon("plus")}</span>`}
        <div><h3 id="modalTitle">${id ? escapeHtml(s.name) : "תלמיד חדש"}</h3><p>${id ? "פרטים, תעריף ושיעורים קבועים" : "שם ומחיר מספיקים כדי להתחיל"}</p></div>
      </div>
      <div class="form-section student-form">
        <fieldset class="form-card">
          <legend>פרטי התלמיד</legend>
          <label for="f-name">שם <span class="required-note">חובה</span></label>
          <input id="f-name" value="${escapeHtml(s.name)}" placeholder="לדוגמה: דנה כהן" autocomplete="off" autocapitalize="words" enterkeyhint="next" aria-describedby="err-name" required>
          <div id="err-name" class="field-error" role="alert" hidden>צריך לכתוב שם תלמיד</div>
          <div class="row">
            <div>
              <label for="f-student-phone">טלפון התלמיד</label>
              <input id="f-student-phone" type="tel" inputmode="tel" value="${escapeHtml(s.studentPhone || "")}" placeholder="05X-XXXXXXX" aria-describedby="err-student-phone">
            </div>
            <div>
              <label for="f-price">מחיר לשיעור</label>
              <div class="input-suffix"><input id="f-price" type="number" inputmode="numeric" min="0" value="${escapeHtml(s.price)}" placeholder="${escapeHtml(settings.defaultPrice)}"><span aria-hidden="true">${escapeHtml(settings.currency)}</span></div>
            </div>
          </div>
          <div id="err-student-phone" class="field-error" role="alert" hidden>מספר הטלפון קצר מדי</div>
          <p class="field-hint">טלפון התלמיד משמש לתזכורות שיעור. בלי טלפון, התזכורת תגיע להורה.</p>
          ${isMeetOwner() ? meetFieldHtml(s) : ""}
        </fieldset>
        <details class="form-card form-disclosure"${hasParent ? " open" : ""}>
          <summary><span>הורה</span><small>${hasParent ? contactLine(s) : "לתזכורות תשלום · לא חובה"}</small>${icon("chevron", "ic disclosure-chev")}</summary>
          <div class="row">
            <div><label for="f-parent">שם ההורה</label><input id="f-parent" value="${escapeHtml(s.parentName)}" placeholder="לדוגמה: רונית"></div>
            <div><label for="f-phone">טלפון ההורה</label><input id="f-phone" type="tel" inputmode="tel" value="${escapeHtml(s.phone)}" placeholder="05X-XXXXXXX" aria-describedby="err-phone"></div>
          </div>
          <div id="err-phone" class="field-error" role="alert" hidden>מספר הטלפון קצר מדי</div>
        </details>
        ${id ? `<section class="form-card" id="scheduleCard" aria-labelledby="scheduleTitle">${studentScheduleHtml(id)}</section>` : ""}
      </div>
      <div class="modal-actions">
        ${id
          ? `<button id="studentSaveBtn" class="btn btn-primary btn-block" onclick="App.saveStudent('${id}')">${icon("check")} שמירה</button>`
          : `<button class="btn btn-primary btn-block" onclick="App.saveStudent('', true)">${icon("calendar")} הוספה וקביעת שיעור</button>
             <button class="btn btn-light btn-block" onclick="App.saveStudent('')">הוספה בלבד</button>`}
      </div>
      ${id ? `
        ${studentSummaryLine(id)}
        <div class="danger-zone"><div><strong>מחיקת תלמיד</strong><span>כולל כל השיעורים והיסטוריית התשלומים</span></div><button class="btn btn-danger" onclick="App.deleteStudent('${id}')">מחיקה</button></div>
      ` : ""}
    `);
    noteMeetLink(id);
    // סגירה (X / רקע / Esc) עם שינויים שלא נשמרו — שואלים במקום לזרוק בשקט
    const fieldsAtOpen = studentFieldValues();
    modalCloseGuard = () => studentFieldValues() !== fieldsAtOpen || pendingSlotChanges().length > 0;
    if (focus === "schedule") {
      setTimeout(() => document.getElementById("scheduleCard")?.scrollIntoView({ block: "start", behavior: "smooth" }), 80);
    }
  }
  const studentFieldValues = () => ["f-name", "f-student-phone", "f-price", "f-meet", "f-parent", "f-phone"]
    .map(f => document.getElementById(f)?.value ?? "").join("|");

  // תלמיד עם קישור = תלמיד אונליין. השדה מוצג רק לבעל החשבון (ראו "שיעורי אונליין")
  function meetFieldHtml(s) {
    return `<label for="f-meet">קישור Meet</label>
          <input id="f-meet" type="url" inputmode="url" dir="ltr" autocomplete="off" value="${escapeHtml(s.meetLink || "")}" placeholder="https://meet.google.com/abc-defg-hij" aria-describedby="err-meet hint-meet note-meet" oninput="App.noteMeetLink('${s.id || ""}')">
          <div id="err-meet" class="field-error" role="alert" hidden>צריך קישור מהצורה <span dir="ltr">https://meet.google.com/abc-defg-hij</span></div>
          <p id="hint-meet" class="field-hint">${!s.id && settings.meetAuto ? "לתלמיד חדש עם טלפון מתווסף קישור לבד תוך דקה, והוא מקבל אותו בוואטסאפ בשעת השיעור." : "תלמיד עם קישור מקבל אותו בוואטסאפ בשעת השיעור, והפגישה נפתחת במחשב."}</p>
          <p id="note-meet" class="field-hint" role="status" hidden></p>`;
  }
  // אותו קישור אצל שני תלמידים הוא לא שגיאה (אחים שלומדים יחד), אבל כדאי לדעת
  function noteMeetLink(id) {
    const field = document.getElementById("f-meet"), note = document.getElementById("note-meet");
    if (!field) return;
    const link = cleanMeetLink(field.value), other = link && students.find(s => s.id !== id && s.meetLink === link);
    note.hidden = !other;
    note.textContent = other ? `הקישור הזה כבר אצל ${other.name}. שניהם ייכנסו לאותה פגישה.` : "";
  }

  // ----- שיעורים קבועים: קבוצות של שיעורים עתידיים לפי יום בשבוע + שעה -----
  let scheduleSlots = []; // נבנה מחדש בכל ציור של הכרטיס; onclick מפנה לאינדקס
  const DAY_LETTERS = ["א׳", "ב׳", "ג׳", "ד׳", "ה׳", "ו׳", "ש׳"];
  function studentSlots(id) {
    const today = todayStr();
    const groups = new Map();
    lessonIndex.forStudent(id).filter(l => l.date >= today && !l.done).forEach(l => {
      const dow = new Date(l.date + "T00:00").getDay();
      const key = slotKey(l);
      if (!groups.has(key)) groups.set(key, { studentId: id, dow, time: l.time || "", duration: l.duration ?? settings.defaultDuration, ids: [], first: l.date, biweekly: Number(l.intervalDays) === 14 });
      groups.get(key).ids.push(l.id);
    });
    return [...groups.values()].sort((a, b) => a.dow - b.dow || (a.time < b.time ? -1 : 1));
  }
  function studentScheduleHtml(id) {
    scheduleSlots = studentSlots(id);
    const head = `<div class="card-head"><h4 id="scheduleTitle">שיעורים קבועים</h4><small>שינוי יום, שעה או משך לכל השיעורים הבאים</small></div>`;
    if (!scheduleSlots.length) {
      return `${head}<div class="slot-empty"><span>אין שיעורים קרובים</span><button type="button" class="btn btn-light" onclick="App.scheduleForStudent('${id}')">${icon("calendar")} קביעת שיעור</button></div>`;
    }
    return head + scheduleSlots.map((slot, k) => `
      <div class="slot" id="slot-${k}">
        <div class="slot-row">
          <span class="slot-day" aria-hidden="true">${DAY_LETTERS[slot.dow]}</span>
          <span class="slot-main">
            <strong>יום ${WEEKDAYS[slot.dow]} · ${fmtTime(slot.time)}</strong>
            <span>${slot.duration} דק׳ · ${slot.ids.length > 4 ? (slot.biweekly ? "כל שבועיים" : "כל שבוע") : slot.ids.length === 1 ? "שיעור אחד" : `${slot.ids.length} שיעורים`} · הבא ${slot.first.slice(8)}.${slot.first.slice(5, 7)}</span>
          </span>
          <button type="button" class="btn btn-light slot-edit-btn" aria-expanded="false" aria-controls="slot-editor-${k}" onclick="App.toggleSlotEditor(${k})">${icon("edit", "ic-sub")} שינוי</button>
        </div>
        <div class="slot-editor" id="slot-editor-${k}" hidden>
          <input type="hidden" id="slot-dow-${k}" value="${slot.dow}">
          <label>יום בשבוע</label>
          <div class="day-picker" role="group" aria-label="יום בשבוע">
            ${WEEKDAYS.map((d, i) => `<button type="button" class="day-btn${i === slot.dow ? " active" : ""}" aria-pressed="${i === slot.dow}" aria-label="יום ${d}" onclick="App.pickSlotDay(${k}, ${i})">${DAY_LETTERS[i]}</button>`).join("")}
          </div>
          <div class="row">
            <div><label for="slot-time-${k}">שעה</label><select id="slot-time-${k}" onchange="App.updateStudentSaveLabel()">${timeOptions(slot.time)}</select></div>
            <div><label for="slot-dur-${k}">משך (דקות)</label><input id="slot-dur-${k}" type="number" inputmode="numeric" min="0" step="15" value="${slot.duration}" oninput="App.updateStudentSaveLabel()"></div>
          </div>
          <p class="field-hint slot-hint">השינוי יחול על כל השיעורים הבאים בשעה הזו. שיעורים שכבר התקיימו לא ישתנו.</p>
        </div>
      </div>`).join("");
  }
  // פתיחה = עריכה; סגירה = ביטול השינוי (מחזיר את הערכים המקוריים) — אין שמירה נסתרת בכפתור הזה
  function toggleSlotEditor(k) {
    const ed = document.getElementById(`slot-editor-${k}`);
    const slot = scheduleSlots[k];
    if (!ed || !slot) return;
    const open = ed.hidden;
    if (!open) {
      pickSlotDay(k, slot.dow);
      document.getElementById(`slot-time-${k}`).value = slot.time;
      document.getElementById(`slot-dur-${k}`).value = slot.duration;
    }
    ed.hidden = !open;
    const btn = document.querySelector(`#slot-${k} .slot-edit-btn`);
    btn.setAttribute("aria-expanded", String(open));
    btn.innerHTML = open ? "ביטול שינוי" : `${icon("edit", "ic-sub")} שינוי`;
    document.getElementById(`slot-${k}`)?.classList.toggle("open", open);
    updateStudentSaveLabel();
  }
  function pickSlotDay(k, dow) {
    document.getElementById(`slot-dow-${k}`).value = dow;
    document.querySelectorAll(`#slot-editor-${k} .day-btn`).forEach((b, i) => {
      b.classList.toggle("active", i === dow);
      b.setAttribute("aria-pressed", String(i === dow));
    });
    updateStudentSaveLabel();
  }
  // כל השינויים שממתינים בעורכי השעות הפתוחים: [{ lesson, next }]
  function pendingSlotChanges() {
    return scheduleSlots.flatMap((slot, k) => {
      const ed = document.getElementById(`slot-editor-${k}`);
      if (!ed || ed.hidden) return [];
      const dow = Number(document.getElementById(`slot-dow-${k}`).value);
      const time = document.getElementById(`slot-time-${k}`).value;
      const durRaw = document.getElementById(`slot-dur-${k}`).value.trim();
      const duration = durRaw === "" ? slot.duration : Math.max(0, parseInt(durRaw) || 0);
      const affected = lessons.filter(l => slot.ids.includes(l.id));
      // מעבר יום בתוך אותו שבוע (א׳–ש׳); אם זה מקדים שיעור לעבר — שבוע קדימה
      let shift = dow - slot.dow;
      if (shift && affected.some(l => shiftDate(l.date, shift) < todayStr())) shift += 7;
      return affected.map(l => {
        const next = {};
        if (shift) next.date = shiftDate(l.date, shift);
        if (time !== slot.time) next.time = time;
        if (duration !== Number(slot.duration)) next.duration = duration;
        return { lesson: l, next };
      }).filter(c => Object.keys(c.next).length);
    });
  }
  // הכפתור הראשי אומר בדיוק מה יקרה — אין "נשמר" כשהשעות לא השתנו
  function updateStudentSaveLabel() {
    const btn = document.getElementById("studentSaveBtn");
    if (!btn) return;
    const n = pendingSlotChanges().length;
    btn.innerHTML = `${icon("check")} ${n ? `שמירה ועדכון ${n === 1 ? "שיעור אחד" : `${n} שיעורים`}` : "שמירה"}`;
  }
  // שמירת השעות שבעורכים הפתוחים. מחזיר מספר שיעורים שעודכנו, או null אם המשתמש ביטל בגלל חפיפה.
  async function commitSlotChanges(studentName) {
    const changes = pendingSlotChanges();
    if (!changes.length) return { count: 0 };
    const moving = new Set(changes.map(c => c.lesson.id));
    const others = lessons.filter(l => !moving.has(l.id));
    const conflicts = changes.flatMap(({ lesson, next }) => {
      const r = { ...lesson, ...next };
      return findConflicts(others, { dates: [r.date], time: r.time, duration: r.duration });
    });
    if (conflicts.length) {
      const first = conflicts[0];
      const who = studentById(first.studentId)?.name || "שיעור אחר";
      const more = conflicts.length > 1 ? ` ועוד ${conflicts.length - 1}` : "";
      if (!await askConfirmation(`השעה החדשה של ${studentName} חופפת לשיעור של ${who} ${dayLabelPlain(first.date)} בשעה ${first.time}${more}. לעדכן בכל זאת?`, "עדכון בכל זאת")) return null;
    }
    const before = changes.map(({ lesson }) => ({ lesson, prev: { date: lesson.date, time: lesson.time, duration: lesson.duration } }));
    changes.forEach(({ lesson, next }) => Object.assign(lesson, next));
    const sample = changes[0].lesson;
    return {
      count: changes.length,
      summary: `יום ${WEEKDAYS[new Date(sample.date + "T00:00").getDay()]} ${fmtTime(sample.time)}`,
      undo: () => before.forEach(({ lesson, prev }) => Object.assign(lesson, prev))
    };
  }

  // שורת סיכום מהירה בכרטיס תלמיד: שיעורים קרובים + חוב פתוח
  function studentSummaryLine(id) {
    const today = todayStr();
    const upcoming = lessonIndex.forStudent(id).filter(l => l.date >= today && !l.done).length;
    const owed = lessonIndex.unpaidForStudent(id)
      .reduce((sum, l) => sum + lessonPrice(l), 0);
    return `<div class="profile-summary" aria-label="סיכום תלמיד">
      <span><b>${upcoming}</b> שיעורים קרובים</span>
      <span class="${owed > 0 ? "has-debt" : ""}"><b>${cur(owed)}</b> יתרה פתוחה</span>
    </div>`;
  }

  function scheduleForStudent(id) {
    closeModal();
    openLessonForm(null, id);
  }

  // "עוד שיעור כמו הקודם": משכפל את השיעור האחרון של התלמיד שבוע קדימה (לשבוע הקרוב), בלי טופס
  function repeatLastLesson(studentId) {
    const all = lessonIndex.forStudent(studentId); // ממוין כרונולוגית באינדקס
    const last = all[all.length - 1];
    if (!last) { scheduleForStudent(studentId); return; }
    const today = todayStr();
    const d = new Date(`${last.date}T00:00:00`);
    do { d.setDate(d.getDate() + 7); } while (ymd(d) < today);
    const copy = {
      id: uid(), studentId, date: ymd(d), time: last.time,
      duration: last.duration, topic: last.topic || "", done: false, paid: false
    };
    if (typeof last.price === "number") copy.price = last.price;
    lessons.push(copy);
    if (!save()) { lessons.pop(); render(); return; }
    closeModal();
    render();
    toast(`נקבע שיעור ${dayLabelPlain(copy.date)} בשעה ${fmtTime(copy.time)}`, "ok", {
      label: "ביטול",
      run: () => {
        const i = lessons.findIndex(x => x.id === copy.id);
        if (i > -1) { lessons.splice(i, 1); save(); render(); }
      }
    });
  }

  // פרופיל תלמיד: תמונת מצב, נושא הבא, הערות פרטיות והיסטוריית שיעורים
  function openStudentProfile(id) {
    const s = studentById(id);
    if (!s) return openStudentForm(id);
    const today = todayStr();
    const all = lessonIndex.forStudent(id);
    const upcoming = all.filter(l => l.date >= today && !l.done); // כבר ממוין באינדקס
    const next = upcoming[0];
    const done = all.filter(l => l.done)
      .sort((a, b) => (b.date + b.time < a.date + a.time ? -1 : 1));
    const owed = lessonIndex.unpaidForStudent(id).reduce((sum, l) => sum + lessonPrice(l), 0);
    const totalPaid = done.filter(l => l.paid).reduce((sum, l) => sum + lessonPrice(l), 0);
    const contact = contactLine(s);

    const history = done.length ? `<ul class="profile-lessons" aria-label="היסטוריית שיעורים">
      ${done.slice(0, 15).map(l => `<li class="profile-lesson">
        <span class="profile-lesson-date">${fmtDate(l.date)}</span>
        <span class="profile-lesson-topic">${l.topic ? escapeHtml(l.topic) : '<i class="muted-note">ללא נושא</i>'}</span>
        <span class="profile-pill ${l.paid ? "paid" : "due"}">${l.paid ? "שולם" : "חוב"}</span>
      </li>`).join("")}
    </ul>${done.length > 15 ? `<p class="muted-note profile-more">מוצגים 15 מתוך ${done.length} שיעורים</p>` : ""}`
      : `<p class="muted-note">עדיין לא התקיימו שיעורים.</p>`;

    openModal(`
      <div class="modal-title-block">
        <span class="student-avatar profile-avatar" aria-hidden="true">${escapeHtml(initials(s.name))}</span>
        <div><h3 id="modalTitle">${escapeHtml(s.name)}</h3><p>${contact} · ${cur(s.price)} לשיעור</p></div>
      </div>
      <div class="profile-summary" aria-label="סיכום תלמיד">
        <span><b>${upcoming.length}</b> שיעורים קרובים</span>
        <span class="${owed > 0 ? "has-debt" : ""}"><b>${cur(owed)}</b> יתרה פתוחה</span>
        <span><b>${cur(totalPaid)}</b> נגבה בסך הכול</span>
      </div>
      ${next ? `<div class="profile-next">${icon("calendar", "ic-sub")} <span>השיעור הבא · ${dayLabelPlain(next.date)} ${fmtTime(next.time)}</span><strong>${next.topic ? escapeHtml(next.topic) : "טרם נקבע נושא"}</strong></div>` : ""}
      <div class="modal-actions profile-quick">
        <button class="btn btn-primary btn-block" onclick="App.scheduleForStudent('${id}')">${icon("calendar")} קביעת שיעור</button>
        <button class="btn btn-light btn-block" onclick="App.openStudentForm('${id}')">${icon("edit")} עריכה</button>
      </div>
      <div class="profile-more-actions">
        ${owed > 0 && payPhone(s) ? `<button type="button" class="list-action is-due" onclick="App.sendWhatsApp('${id}')">${icon("whatsapp")}<span>תזכורת תשלום בוואטסאפ</span><b>${cur(owed)}</b></button>` : ""}
        ${upcoming.length ? `<button type="button" class="list-action" onclick="App.openStudentForm('${id}', 'schedule')">${icon("calendar")}<span>שינוי יום ושעה לשיעורים הקבועים</span></button>` : ""}
        ${all.length ? `<button type="button" class="list-action" onclick="App.repeatLastLesson('${id}')">${icon("repeat")}<span>עוד שיעור כמו הקודם</span></button>` : ""}
        ${payPhone(s) ? `<button type="button" class="list-action" onclick="App.sendReceipt('${id}')">${icon("note")}<span>סיכום חודשי ${payToStudent(s) ? "לתלמיד" : "להורה"}</span></button>` : ""}
      </div>
      <div class="form-section profile-notes">
        <label for="f-notes">הערות פרטיות</label>
        <textarea id="f-notes" rows="3" placeholder="חוזקות, קשיים, סגנון למידה, מה לתרגל בפעם הבאה…">${escapeHtml(s.notes || "")}</textarea>
        <button class="btn btn-light" onclick="App.saveStudentNotes('${id}')">${icon("check")} שמירת הערה</button>
      </div>
      <div class="profile-section-head">${icon("note", "ic-sub")} היסטוריית שיעורים</div>
      ${history}
    `);
  }

  function saveStudentNotes(id) {
    const s = studentById(id);
    const el = document.getElementById("f-notes");
    if (!s || !el) return;
    s.notes = el.value.trim().slice(0, 2000);
    if (!save()) { render(); return; }
    toast("ההערה נשמרה", "ok");
  }

  async function saveStudent(id, andSchedule) {
    const name = document.getElementById("f-name").value.trim();
    const phone = document.getElementById("f-phone").value.trim();
    const studentPhone = document.getElementById("f-student-phone").value.trim();
    const badPhone = p => p && p.replace(/[^0-9]/g, "").length < 6;
    // השדה לא מוצג, או שלא נגעו בו = הקישור השמור לא משתנה. לתלמיד חדש הוא מגיע מהשרת, אולי בזמן שהכרטיס פתוח
    const meetField = document.getElementById("f-meet"), meetLink = cleanMeetLink(meetField?.value);
    // שגיאה ליד השדה עצמו + פוקוס לשדה הראשון שצריך תיקון
    const checks = [
      ["f-name", "err-name", !name],
      ["f-student-phone", "err-student-phone", badPhone(studentPhone)],
      ...(meetField ? [["f-meet", "err-meet", meetLink === null]] : []),
      ["f-phone", "err-phone", badPhone(phone)]
    ];
    let firstBad = null;
    for (const [field, err, bad] of checks) {
      document.getElementById(err).hidden = !bad;
      document.getElementById(field).setAttribute("aria-invalid", String(!!bad));
      if (bad && !firstBad) firstBad = field;
    }
    if (firstBad) {
      const el = document.getElementById(firstBad);
      el.closest("details")?.setAttribute("open", "");
      el.focus();
      return;
    }
    const data = {
      name,
      parentName: document.getElementById("f-parent").value.trim(),
      phone,
      studentPhone,
      price: Math.max(0, parseFloat(document.getElementById("f-price").value) || 0),
      ...(meetField && meetField.value !== meetField.defaultValue && { meetLink })
    };
    // שינויי שעות מהכרטיס "שיעורים קבועים" נשמרים באותה לחיצה — אין כפתור שמירה שני
    const slots = id ? await commitSlotChanges(name) : { count: 0 };
    if (!slots) return; // ביטל בגלל חפיפה — החלון נשאר פתוח עם השינוי
    let newId = null;
    if (id) {
      Object.assign(studentById(id), data);
    } else {
      newId = uid();
      students.push({ id: newId, ...data });
    }
    if (!save()) { slots.undo?.(); render(); return; }
    render();
    if (slots.count) {
      toast(`נשמר · ${slots.count === 1 ? "שיעור אחד עבר" : `${slots.count} שיעורים עברו`} ל${slots.summary}`, "ok", {
        label: "ביטול",
        run: () => { slots.undo(); save(); render(); }
      });
    } else {
      toast(id ? "פרטי התלמיד נשמרו" : "התלמיד נוסף", "ok");
    }
    // ליד חדש → ישר לקביעת שיעור, בלי לחפש שוב את התלמיד. אחרת סוגרים.
    if (newId && andSchedule) openLessonForm(null, newId);
    else closeModal();
  }

  async function deleteStudent(id) {
    if (!await askConfirmation("מחיקת התלמיד תמחק גם את כל השיעורים והיסטוריית התשלומים שלו. אין אפשרות לבטל פעולה זו.", "מחיקת תלמיד")) return;
    students = students.filter(s => s.id !== id);
    lessons = lessons.filter(l => l.studentId !== id);
    if (!save()) { render(); return; }
    closeModal(); render();
    toast("התלמיד נמחק");
  }

  function renderStudents() {
    const el = document.getElementById("studentsList");
    const paint = html => renderKeepFocus(el, html);
    if (!students.length) { paint( `<div class="empty empty-action">${icon("plus")}<h3>עדיין אין תלמידים</h3><p>מוסיפים תלמיד ראשון כדי לקבוע שיעורים ולעקוב אחר תשלומים.</p><button class="btn btn-primary" onclick="App.openStudentForm()">הוספת תלמיד</button></div>`); return; }
    const searchEl = document.getElementById("studentSearch");
    const q = searchEl ? searchEl.value.trim().toLowerCase() : "";
    const filtered = q
      ? students.filter(s => (s.name + " " + (s.parentName || "")).toLowerCase().includes(q))
      : students;
    if (!filtered.length) { paint(`<div class="empty empty-action"><h3>לא נמצאו תלמידים</h3><p>אפשר לחפש לפי שם תלמיד או שם הורה.</p></div>`); return; }
    const today = todayStr();
    paint(filtered.map(s => {
      const upcoming = lessonIndex.forStudent(s.id).filter(l => l.date >= today && !l.done);
      const next = upcoming[0];
      const unpaid = lessonIndex.unpaidForStudent(s.id);
      const owed = unpaid.reduce((sum, lesson) => sum + lessonPrice(lesson), 0);
      const name = escapeHtml(s.name);
      const phone = s.phone || s.studentPhone;
      // פעולות מהירות על הכרטיס: וואטסאפ (תזכורת חוב אם יש, אחרת צ'אט) וקביעת שיעור — בלי לפתוח פרופיל
      const waAction = phone
        ? `<button type="button" class="student-quick ${owed > 0 ? "is-debt" : ""}" onclick="${owed > 0 ? "App.sendWhatsApp" : "App.openWhatsAppChat"}('${s.id}')" aria-label="${owed > 0 ? `תזכורת תשלום בוואטסאפ ל-${name}` : `פתיחת וואטסאפ עם ${name}`}" title="${owed > 0 ? "תזכורת תשלום" : "וואטסאפ"}">${icon("whatsapp")}</button>`
        : "";
      return `
        <article class="student-card"${owed > 0 ? " data-debt=\"1\"" : ""}>
          <button type="button" class="student-open" onclick="App.openStudentProfile('${s.id}')" aria-label="פתיחת הפרופיל של ${name}">
            <span class="student-avatar" aria-hidden="true">${escapeHtml(initials(s.name))}</span>
            <span class="student-card-main">
              <span class="student-card-top"><strong>${name}</strong><span>${cur(s.price)} לשיעור</span></span>
              <span class="student-contact">${contactLine(s)}</span>
              <span class="student-insights">
                <span>${icon("calendar", "ic-sub")} ${next ? `${dayLabelPlain(next.date)} · ${fmtTime(next.time)}` : "אין שיעור קרוב"}</span>
                <span class="${owed > 0 ? "debt" : "clear"}">${owed > 0 ? `${icon("warn", "ic-sub")} חוב ${cur(owed)}` : `${icon("checkCircle", "ic-sub")} אין חוב`}</span>
              </span>
            </span>
          </button>
          <span class="student-quick-actions">
            ${waAction}
            <button type="button" class="student-quick" onclick="App.scheduleForStudent('${s.id}')" aria-label="קביעת שיעור ל-${name}" title="קביעת שיעור">${icon("calendar")}</button>
          </span>
        </article>`;
    }).join(""));
  }

  // ========== שיעורים / יומן ==========
  let lessonFormEditing = false; // בעריכה לא ממלאים אוטומטית לפי התלמיד
  // שעה שנבחרה במפורש בלחיצה על היומן — בחירת תלמיד לא תדרוס אותה
  let lessonTimePinned = false;
  function openLessonForm(id, presetStudentId) {
    lessonFormEditing = !!id;
    lessonTimePinned = !id && !!quickAddTime;
    const l = id
      ? lessons.find(x => x.id === id)
      : { studentId: presetStudentId || "", date: selectedDay || todayStr(), time: quickAddTime || settings.defaultTime, topic: "", duration: settings.defaultDuration, price: undefined };
    const priceVal = (typeof l.price === "number") ? l.price : "";
    // כמה שיעורים עתידיים יש לתלמיד הזה — לכפתור "מחיקת כל העתידיים"
    const futureCount = id
      ? lessons.filter(x => x.studentId === l.studentId && x.date >= todayStr() && !x.done).length
      : 0;
    // כמה שיעורים עתידיים באים אחרי זה — לבחירה "שיעור זה וכל הבאים"
    const followCount = id ? followingLessons(l).length : 0;
    openModal(`
      <div class="modal-title-block">
        <span class="modal-title-icon">${icon("calendar")}</span>
        <div><h3 id="modalTitle">${id ? "עריכת שיעור" : "שיעור חדש"}</h3><p>${id ? "עדכון מועד, תוכן ופרטי תשלום" : "קביעת מועד חדש ביומן"}</p></div>
      </div>
      <div class="form-section">
      <label for="f-student-search">תלמיד <span class="required-note">בחירה נדרשת</span></label>
      <input id="f-student-search" placeholder="חיפוש תלמיד לפי שם" autocomplete="off" oninput="App.renderStudentPicker()">
      <input type="hidden" id="f-student" value="${l.studentId}">
      <div id="studentPicker" class="student-picker"></div>
      <label>בחירה מהירה</label>
      <div class="quick-dates">
        <button type="button" class="quick-date" onclick="App.setLessonDate(0,this)">היום</button>
        <button type="button" class="quick-date" onclick="App.setLessonDate(1,this)">מחר</button>
        <button type="button" class="quick-date" onclick="App.setLessonDate(7,this)">בעוד שבוע</button>
      </div>
      <div class="row">
        <div><label for="f-date">תאריך</label><input id="f-date" type="date" value="${l.date}" onchange="App.renderFreeSlots()"></div>
        <div><label for="f-time">שעה</label><select id="f-time">${timeOptions(l.time)}</select></div>
      </div>
      <div id="freeSlots" class="free-slots"></div>
      <label for="f-topic">נושא / הערות (לא חובה)</label>
      <input id="f-topic" value="${escapeHtml(l.topic || "")}" placeholder="לדוגמה: גיאומטריה — משפט פיתגורס">

      <button type="button" class="adv-toggle" onclick="App.toggleAdvanced(this)">
        עוד אפשרויות (משך, מחיר${!id ? ", חזרה" : ""}) ${icon("chevron", "ic")}
      </button>
      <div id="advWrap" style="display:none">
        <div class="row">
          <div><label for="f-duration">משך (דקות)</label><input id="f-duration" type="number" inputmode="numeric" min="0" step="15" value="${l.duration ?? settings.defaultDuration}"></div>
          <div><label for="f-price">מחיר לשיעור זה (${escapeHtml(settings.currency)})</label><input id="f-price" type="number" inputmode="numeric" min="0" value="${priceVal}" placeholder="ברירת מחדל"></div>
        </div>
        ${!id ? `
          <div class="checkbox-row">
            <input type="checkbox" id="f-repeat" onchange="App.toggleRepeat(this.checked)">
            <label for="f-repeat">שיעור חוזר</label>
          </div>
          <div id="repeatWrap" style="display:none">
            <input type="hidden" id="f-interval" value="7">
            <label>תדירות</label>
            <div class="seg-toggle">
              <button type="button" class="seg-btn active" data-interval="7" aria-pressed="true" onclick="App.setRecurInterval(7)">כל שבוע</button>
              <button type="button" class="seg-btn" data-interval="14" aria-pressed="false" onclick="App.setRecurInterval(14)">כל שבועיים</button>
            </div>
            <input type="hidden" id="f-recur-mode" value="open">
            <label>עד מתי</label>
            <div class="seg-toggle">
              <button type="button" class="seg-btn active" data-recur="open" aria-pressed="true" onclick="App.setRecurMode('open')">קבוע, ללא סיום</button>
              <button type="button" class="seg-btn" data-recur="count" aria-pressed="false" onclick="App.setRecurMode('count')">מספר מוגדר</button>
            </div>
            <div id="weeksWrap" style="display:none">
              <label for="f-weeks">כמה פעמים?</label>
              <input id="f-weeks" type="number" value="8" min="2" max="52">
            </div>
          </div>
        ` : ""}
      </div>
      ${followCount ? `<p class="field-hint">אם תשנו יום, שעה, משך או מחיר — נשאל בשמירה אם לשנות גם את ${followCount === 1 ? "השיעור הבא" : `${followCount} השיעורים הבאים`} באותו יום ושעה.</p>` : ""}
      </div>
      <div class="modal-actions">
      <button class="btn btn-primary btn-block" onclick="App.saveLesson('${id || ""}')">${icon("check")} ${id ? "שמירת שינויים" : "קביעת שיעור"}</button>
      ${id && studentById(l.studentId) && (studentById(l.studentId).studentPhone || studentById(l.studentId).phone)
        ? `<button class="btn btn-wa btn-block" onclick="App.sendLessonReminder('${id}')">${icon("whatsapp")} שליחת תזכורת בוואטסאפ</button>` : ""}
      ${id && studentById(l.studentId)
        ? `<button class="btn btn-light btn-block" onclick="App.openStudentForm('${l.studentId}')">${icon("edit")} עריכת פרטי התלמיד</button>` : ""}
      </div>
      ${id ? (l.seriesId ? `
        <div class="series-note">${icon("repeat", "ic-sub")} שיעור חוזר ${Number(l.intervalDays) === 14 ? "דו-שבועי" : "שבועי"}</div>
        <div class="danger-zone lesson-danger"><div><strong>מחיקת שיעור</strong><span>אפשר למחוק רק את המועד הזה או את כל ההמשך</span></div><div><button class="btn btn-danger" onclick="App.deleteLesson('${id}')">מועד זה</button><button class="btn btn-danger" onclick="App.deleteSeriesFuture('${id}')">כל ההמשך</button></div></div>
      ` : `
        <div class="danger-zone"><div><strong>מחיקת שיעור</strong><span>השיעור יוסר מהיומן</span></div><button class="btn btn-danger" onclick="App.deleteLesson('${id}')">מחיקה</button></div>
      `) : ""}
      ${id && futureCount > 1 ? `
        <div class="danger-zone"><div><strong>כל השיעורים העתידיים של התלמיד</strong><span>${futureCount} שיעורים שטרם התקיימו יימחקו מהיומן</span></div><button class="btn btn-danger" onclick="App.deleteStudentFuture('${id}')">מחיקת הכול</button></div>
      ` : ""}
    `);
    renderStudentPicker();
    renderFreeSlots();
  }

  // שעות ברבעי שעה — select נפתח באייפון כגלגלת, בניגוד ל-input type=time שמתעלם מ-step.
  // שעה קיימת שלא על רבע שעה (נתונים ישנים) נוספת לרשימה כדי לא לאבד אותה.
  const QUARTER_TIMES = Array.from({ length: 96 }, (_, i) =>
    `${String(Math.floor(i / 4)).padStart(2, "0")}:${String((i % 4) * 15).padStart(2, "0")}`);
  function timeOptions(value) {
    const list = value && !QUARTER_TIMES.includes(value) ? [...QUARTER_TIMES, value].sort() : QUARTER_TIMES;
    return list.map(t => `<option value="${t}"${t === value ? " selected" : ""}>${t}</option>`).join("");
  }
  function setTimeSelect(el, value) {
    if (!el || !value) return;
    if (![...el.options].some(o => o.value === value)) el.innerHTML = timeOptions(value);
    el.value = value;
  }

  // השיעורים הקבועים הבאים של אותו תלמיד באותו "משבצת" (אותו יום בשבוע ואותה שעה) — כמו "האירועים הבאים" בסדרה ביומן.
  // תלמיד עם שני שיעורים בשבוע (ג׳ וה׳): שינוי של יום ה׳ לא נוגע ביום ג׳.
  function followingLessons(l) {
    const from = l.date > todayStr() ? l.date : todayStr();
    const key = slotKey(l);
    return lessons.filter(x => x.id !== l.id && x.studentId === l.studentId && !x.done && x.date >= from && slotKey(x) === key);
  }
  function shiftDate(date, days) {
    const d = new Date(date + "T00:00");
    d.setDate(d.getDate() + days);
    return ymd(d);
  }

  // מועדים פנויים ביום הנבחר — לחיצה ממלאת את השעה. חוסך תיאום ידני מול הורה.
  function renderFreeSlots() {
    const box = document.getElementById("freeSlots");
    if (!box) return;
    const date = document.getElementById("f-date")?.value;
    const durEl = document.getElementById("f-duration");
    const dur = durEl && durEl.value ? Math.max(0, parseInt(durEl.value) || 0) : settings.defaultDuration;
    if (!date) { box.innerHTML = ""; return; }
    const slots = findFreeSlots(lessons, { date, duration: dur, limit: 3 });
    box.innerHTML = slots.length
      ? `<label>מועדים פנויים ביום זה</label><div class="quick-dates">${slots.map(t => `<button type="button" class="quick-date" onclick="App.pickFreeSlot('${t}',this)">${t}</button>`).join("")}</div>`
      : "";
  }
  function pickFreeSlot(t, btn) {
    setTimeSelect(document.getElementById("f-time"), t);
    document.querySelectorAll("#freeSlots .quick-date").forEach(b => b.classList.remove("sel"));
    if (btn) btn.classList.add("sel");
  }
  function setRecurInterval(days) {
    document.getElementById("f-interval").value = days;
    document.querySelectorAll("[data-interval]").forEach(b => {
      const active = Number(b.dataset.interval) === days;
      b.classList.toggle("active", active);
      b.setAttribute("aria-pressed", String(active));
    });
  }

  // בורר תלמיד עם חיפוש (בתוך טופס שיעור)
  function renderStudentPicker() {
    const pick = document.getElementById("studentPicker");
    if (!pick) return;
    const searchEl = document.getElementById("f-student-search");
    const term = (searchEl ? searchEl.value : "").trim().toLowerCase();
    const selId = document.getElementById("f-student").value;
    const matches = students.filter(s => s.name.toLowerCase().includes(term));
    // הוספה מהירה: אם השם שהוקלד לא קיים בדיוק — מציעים ליצור תלמיד חדש מתוך הטופס
    const exact = matches.some(s => s.name.toLowerCase() === term);
    const addRow = term && !exact
      ? `<button type="button" class="picker-row picker-add" onclick="App.quickAddStudent()">+ הוספת "${escapeHtml(searchEl.value.trim())}" כתלמיד חדש</button>`
      : "";
    if (!matches.length && !addRow) { pick.innerHTML = `<div class="picker-empty">לא נמצא תלמיד</div>`; return; }
    pick.innerHTML = matches.map(s => `
      <button type="button" class="picker-row ${s.id === selId ? "sel" : ""}" onclick="App.pickStudent('${s.id}')" aria-pressed="${s.id === selId}">
        <span>${escapeHtml(s.name)}</span>
        ${s.id === selId ? icon("check") : ""}
      </button>`).join("") + addRow;
  }

  // יצירת תלמיד חדש מתוך טופס השיעור, בלי לצאת מהטופס
  function quickAddStudent() {
    const searchEl = document.getElementById("f-student-search");
    const name = (searchEl ? searchEl.value : "").trim();
    if (!name) return;
    const s = { id: uid(), name, parentName: "", phone: "", studentPhone: "", price: settings.defaultPrice };
    students.push(s);
    if (!save()) { students.pop(); renderStudentPicker(); return; }
    pickStudent(s.id);
    toast(`${name} נוסף — אפשר להשלים טלפון ומחיר דרך כרטיס התלמיד`, "ok");
  }

  function pickStudent(id) {
    const h = document.getElementById("f-student");
    if (h) h.value = id;
    if (!lessonFormEditing) applyStudentDefaults(id);
    renderStudentPicker();
  }

  // מילוי אוטומטי לפי השיעור האחרון של התלמיד — שעה/משך/מחיר חוזרים על עצמם
  function applyStudentDefaults(id) {
    const all = lessonIndex.forStudent(id); // ממוין כרונולוגית
    const last = all[all.length - 1];
    if (!last) return;
    const set = (elId, val) => { const e = document.getElementById(elId); if (e && val != null && val !== "") e.value = val; };
    // שעה שנבחרה בלחיצה על היומן נשמרת — רק כשלא נבחרה, ממלאים לפי השיעור האחרון
    if (!lessonTimePinned) setTimeSelect(document.getElementById("f-time"), last.time);
    set("f-duration", last.duration);
    if (typeof last.price === "number") set("f-price", last.price);
    renderFreeSlots();
  }

  function toggleAdvanced(btn) {
    const w = document.getElementById("advWrap");
    const open = w.style.display === "block";
    w.style.display = open ? "none" : "block";
    btn.classList.toggle("open", !open);
  }

  function toggleRepeat(checked) {
    document.getElementById("repeatWrap").style.display = checked ? "block" : "none";
  }
  function setRecurMode(mode) {
    document.getElementById("f-recur-mode").value = mode;
    document.querySelectorAll("[data-recur]").forEach(b => {
      const active = b.dataset.recur === mode;
      b.classList.toggle("active", active);
      b.setAttribute("aria-pressed", String(active));
    });
    document.getElementById("weeksWrap").style.display = mode === "count" ? "block" : "none";
  }

  async function saveLesson(id) {
    const priceRaw = document.getElementById("f-price").value.trim();
    const durRaw = document.getElementById("f-duration").value.trim();
    const data = {
      studentId: document.getElementById("f-student").value,
      date: document.getElementById("f-date").value,
      time: document.getElementById("f-time").value,
      topic: document.getElementById("f-topic").value.trim(),
      duration: durRaw === "" ? settings.defaultDuration : Math.max(0, parseInt(durRaw) || 0),
      price: priceRaw === "" ? undefined : Math.max(0, parseFloat(priceRaw) || 0)
    };
    if (!data.studentId) { toast("נא לבחור תלמיד", "err"); return; }
    if (!data.date) { toast("נא לבחור תאריך", "err"); return; }
    // אילו תאריכים השמירה תופסת — מועד בודד או סדרה שבועית
    let dates = [data.date];
    let repeatInfo = null;
    if (!id) {
      const repeat = document.getElementById("f-repeat");
      if (repeat && repeat.checked) {
        const mode = document.getElementById("f-recur-mode").value;
        const openEnded = mode === "open";
        const interval = Number(document.getElementById("f-interval")?.value) === 14 ? 14 : 7;
        const count = openEnded
          ? Math.ceil(HORIZON_WEEKS * 7 / interval) // ממלאים עד אופק קבוע, ללא קשר לתדירות
          : Math.max(1, parseInt(document.getElementById("f-weeks").value) || 1);
        repeatInfo = { openEnded, interval };
        dates = Array.from({ length: count }, (_, i) => {
          const d = new Date(data.date + "T00:00");
          d.setDate(d.getDate() + i * interval);
          return ymd(d);
        });
      }
    }
    // כמו ביומן של האייפון: שינוי מועד/משך/מחיר לשיעור שיש אחריו שיעורים קבועים → שואלים בשמירה
    // "רק השיעור הזה" או "גם כל הבאים". רק השדות ששונו עוברים; שינוי תאריך מזיז את כולם באותו מספר ימים.
    let bulk = [];
    if (id) {
      const orig = lessons.find(x => x.id === id);
      const dayShift = Math.round((new Date(data.date + "T00:00") - new Date(orig.date + "T00:00")) / 86400000);
      const patch = {};
      for (const k of ["time", "duration", "price"]) if (data[k] !== orig[k]) patch[k] = data[k];
      const following = followingLessons(orig);
      if (following.length && (dayShift || Object.keys(patch).length)) {
        const who = studentById(orig.studentId)?.name || "התלמיד";
        const rest = following.length === 1 ? "השיעור הבא" : `${following.length} השיעורים הבאים`;
        const choice = await askChoice(`לשנות רק את השיעור הזה, או גם את ${rest} של ${who} באותו יום ושעה?`, {
          title: "שיעור קבוע", tone: "primary",
          confirm: "השיעור הזה וכל הבאים", alt: "רק השיעור הזה"
        });
        if (choice === "cancel") return;
        if (choice === "confirm") bulk = following.map(x => ({
          lesson: x,
          next: { ...patch, ...(dayShift ? { date: shiftDate(x.date, dayShift) } : {}) }
        }));
      }
    }
    // התרעה על חפיפה ביומן לפני שמירה — המורה מחליטה אם לקבוע בכל זאת
    let conflicts;
    if (bulk.length) {
      const moving = new Set([id, ...bulk.map(b => b.lesson.id)]);
      const others = lessons.filter(x => !moving.has(x.id));
      const checks = [{ date: data.date, time: data.time, duration: data.duration },
        ...bulk.map(({ lesson, next }) => ({ ...lesson, ...next }))];
      conflicts = checks.flatMap(c => findConflicts(others, { dates: [c.date], time: c.time, duration: c.duration }));
    } else {
      conflicts = findConflicts(lessons, { dates, time: data.time, duration: data.duration, excludeId: id });
    }
    if (conflicts.length) {
      const first = conflicts[0];
      const who = studentById(first.studentId)?.name || "שיעור אחר";
      const more = conflicts.length === 2 ? " ועוד שיעור אחד" : conflicts.length > 2 ? ` ועוד ${conflicts.length - 1} שיעורים` : "";
      const proceed = await askConfirmation(
        `חופף לשיעור של ${who} ${dayLabelPlain(first.date)} בשעה ${first.time}${more}. לקבוע בכל זאת?`,
        "קביעה בכל זאת"
      );
      if (!proceed) return;
    }
    let successMessage = "";
    if (id) {
      Object.assign(lessons.find(x => x.id === id), data);
      bulk.forEach(({ lesson, next }) => Object.assign(lesson, next));
      successMessage = bulk.length ? `עודכנו ${bulk.length + 1} שיעורים` : "השיעור עודכן";
    } else if (repeatInfo) {
      const seriesId = uid();
      for (const date of dates) {
        lessons.push({ id: uid(), paid: false, done: false, seriesId, recur: "weekly", intervalDays: repeatInfo.interval, openEnded: repeatInfo.openEnded, ...data, date });
      }
      const freq = repeatInfo.interval === 14 ? "דו-שבועי" : "שבועי";
      successMessage = repeatInfo.openEnded ? `נקבע שיעור ${freq} קבוע` : `נקבעו ${dates.length} שיעורים`;
    } else {
      lessons.push({ id: uid(), paid: false, done: false, ...data });
      successMessage = "השיעור נקבע";
    }
    if (!save()) { render(); return; }
    closeModal(); render();
    // נדנוד עדין: רענון היומן שומר על תזכורות אמינות גם כשהאפליקציה סגורה.
    // ייבוא חוזר מעדכן לפי UID, בלי כפילויות.
    const hasFuture = lessons.some(l => !l.done && new Date(`${l.date}T${l.time || "00:00"}:00`).getTime() >= Date.now());
    toast(successMessage, "ok", hasFuture ? { label: "הוספה ליומן הטלפון", run: exportCalendar } : null);
  }

  function setLessonDate(offset, btn) {
    const d = new Date();
    d.setDate(d.getDate() + offset);
    const el = document.getElementById("f-date");
    if (el) el.value = ymd(d);
    document.querySelectorAll(".quick-dates .quick-date").forEach(b => b.classList.remove("sel"));
    if (btn) btn.classList.add("sel");
    renderFreeSlots();
  }

  async function deleteLesson(id) {
    if (!await askConfirmation("השיעור יימחק מהיומן וממעקב התשלומים.", "מחיקת שיעור")) return;
    lessons = lessons.filter(l => l.id !== id);
    if (!save()) { render(); return; }
    closeModal(); render();
    toast("השיעור נמחק");
  }

  // מחיקת השיעור הנוכחי וכל החזרות שאחריו (כמו "אירוע זה ואילך" ביומן גוגל)
  async function deleteSeriesFuture(id) {
    const l = lessons.find(x => x.id === id);
    if (!l) return;
    if (!await askConfirmation("השיעור הנוכחי וכל החזרות הבאות בסדרה יימחקו. שיעורים קודמים יישארו.", "מחיקת ההמשך")) return;
    const removed = lessons.filter(x => x.seriesId === l.seriesId && x.date >= l.date).length;
    lessons = lessons.filter(x => !(x.seriesId === l.seriesId && x.date >= l.date));
    // עצירת הסדרה — שלא תורחב שוב אוטומטית
    lessons.forEach(x => { if (x.seriesId === l.seriesId) x.openEnded = false; });
    if (!save()) { render(); return; }
    closeModal(); render();
    toast(removed === 1 ? "נמחק שיעור אחד" : `נמחקו ${removed} שיעורים`);
  }

  // מחיקת כל השיעורים העתידיים של התלמיד — מכל הסדרות והמועדים הבודדים יחד
  async function deleteStudentFuture(lessonId) {
    const l = lessons.find(x => x.id === lessonId);
    if (!l) return;
    const s = studentById(l.studentId);
    const today = todayStr();
    const future = lessons.filter(x => x.studentId === l.studentId && x.date >= today && !x.done);
    if (!future.length) return;
    if (!await askConfirmation(
      `${future.length} השיעורים העתידיים של ${s?.name || "התלמיד"} יימחקו מהיומן. שיעורים שכבר התקיימו יישארו במעקב התשלומים.`,
      "מחיקת כל השיעורים העתידיים")) return;
    const ids = new Set(future.map(x => x.id));
    lessons = lessons.filter(x => !ids.has(x.id));
    // עצירת סדרות פתוחות של התלמיד — שלא ייווצרו שיעורים חדשים אוטומטית
    lessons.forEach(x => { if (x.studentId === l.studentId) x.openEnded = false; });
    if (!save()) { render(); return; }
    closeModal(); render();
    toast(`נמחקו ${ids.size} שיעורים עתידיים`);
  }

  // הארכה אוטומטית של סדרות "כל שבוע" כדי שתמיד יהיו שיעורים עתידיים (תחושת אינסוף)
  function maintainSeries() {
    const horizon = ymd((() => { const d = new Date(); d.setDate(d.getDate() + HORIZON_WEEKS * 7); return d; })());
    const groups = {};
    lessons.forEach(l => { if (l.seriesId && l.openEnded) (groups[l.seriesId] = groups[l.seriesId] || []).push(l); });
    let added = false;
    Object.values(groups).forEach(arr => {
      arr.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
      const last = arr[arr.length - 1];
      const step = Number(last.intervalDays) === 14 ? 14 : 7;
      const d = new Date(last.date + "T00:00");
      while (true) {
        d.setDate(d.getDate() + step);
        const ds = ymd(d);
        if (ds > horizon) break;
        lessons.push({
          id: uid(), paid: false, done: false,
          seriesId: last.seriesId, recur: "weekly", intervalDays: step, openEnded: true,
          studentId: last.studentId, time: last.time, topic: last.topic,
          duration: last.duration, price: last.price, date: ds
        });
        added = true;
      }
    });
    if (added) persistSnapshot();
  }

  function toggleDone(id) {
    const l = lessons.find(x => x.id === id);
    l.done = !l.done;
    if (!save()) { render(); return; }
    render();
    toast(l.done ? "השיעור סומן כבוצע" : "סימון הביצוע בוטל", "ok", {
      label: "ביטול",
      run: () => toggleDone(id)
    });
  }

  function lessonSorted() {
    return lessonIndex.sortedLessons;
  }

  // תווית יום יחסית ("היום", "מחר", שם היום)
  function dayLabel(dateStr) {
    const d = new Date(dateStr + "T00:00");
    const t = new Date(); t.setHours(0, 0, 0, 0);
    const diff = Math.round((d - t) / 86400000);
    const wd = d.toLocaleDateString("he-IL", { weekday: "long" });
    const dm = d.toLocaleDateString("he-IL", { day: "numeric", month: "long" });
    if (diff === 0) return `<span class="rel">היום</span> · ${dm}`;
    if (diff === 1) return `<span class="rel">מחר</span> · ${dm}`;
    if (diff === -1) return `אתמול · ${dm}`;
    if (diff > 1 && diff < 7) return `${wd} · ${dm}`;
    return `${wd}, ${dm}`;
  }

  // גרסת טקסט נקי (להודעות וואטסאפ)
  // ref — היום שממנו נמדד "היום/מחר" (הודעה אוטומטית נכתבת מראש ליום השליחה)
  function dayLabelPlain(dateStr, ref = new Date()) {
    const d = new Date(dateStr + "T00:00");
    const t = new Date(ref); t.setHours(0, 0, 0, 0);
    const diff = Math.round((d - t) / 86400000);
    const wd = d.toLocaleDateString("he-IL", { weekday: "long" });
    const dm = d.toLocaleDateString("he-IL", { day: "numeric", month: "long" });
    if (diff === 0) return `היום (${dm})`;
    if (diff === 1) return `מחר (${dm})`;
    return `ב${wd} (${dm})`;
  }

  function groupByDate(list) {
    const map = new Map();
    list.forEach(l => {
      if (!map.has(l.date)) map.set(l.date, []);
      map.get(l.date).push(l);
    });
    return map;
  }

  function lessonRow(l) {
    const s = studentById(l.studentId) || { name: "תלמיד שנמחק" };
    const isToday = l.date === todayStr();
    const canRemind = !l.done && (s.studentPhone || s.phone);
    return `
      <div class="lesson-row ${l.done ? "is-done" : ""} ${isToday ? "is-today" : ""}" data-id="${l.id}">
        <button type="button" class="lesson-open" onclick="App.openLessonForm('${l.id}')" aria-label="עריכת שיעור עם ${escapeHtml(s.name)} בשעה ${fmtTime(l.time)}">
          <span class="time-chip">${fmtTime(l.time) || "—"}${l.duration ? `<span class="dur">${l.duration}׳</span>` : ""}</span>
          <span class="lesson-body">
            <span class="lesson-name">${escapeHtml(s.name)}${l.done && !l.paid && lessonPrice(l) > 0 ? `<span class="tag tag-due lesson-unpaid">${icon("warn", "ic-sub")} לא שולם</span>` : ""}</span>
            ${l.topic ? `<span class="lesson-topic">${icon("note", "ic-sub")} ${escapeHtml(l.topic)}</span>` : ""}
          </span>
        </button>
        ${canRemind ? `<button class="lesson-check lesson-wa" onclick="App.sendLessonReminder('${l.id}')" aria-label="שליחת תזכורת וואטסאפ ל-${escapeHtml(s.name)}" title="תזכורת בוואטסאפ">${icon("whatsapp")}</button>` : ""}
        <button class="lesson-check ${l.done ? "done" : ""}" onclick="App.toggleDone('${l.id}')" aria-label="${l.done ? "ביטול סימון שיעור כבוצע" : "סימון שיעור כבוצע"}" aria-pressed="${l.done}" title="${l.done ? "בוצע" : "סימון כבוצע"}">${icon("check")}</button>
      </div>`;
  }

  function dayGroupHtml(date, dayLessons) {
    const count = dayLessons.length;
    const h = holidayFor(date);
    return `
      <section class="day-group" aria-labelledby="day-${date}">
        <div class="day-head">
          <h3 class="day-label" id="day-${date}">${dayLabel(date)} ${h ? `<span class="holiday-tag">${icon("info", "ic-sub")} ${escapeHtml(h.name)}</span>` : ""}</h3>
          <span class="day-count">${count} ${count === 1 ? "שיעור" : "שיעורים"}</span>
        </div>
        <div class="day-lessons">${dayLessons.map(lessonRow).join("")}</div>
      </section>`;
  }

  // היומן חי רק בבית — כל רענון של הלוח עובר דרך המסך הראשי
  function refreshCalendarSurface() {
    renderHome();
  }

  // ציר שעות של יממה מלאה נגלל בתוך הרשת; זוכרים את המיקום בין רינדורים.
  // ברירת מחדל: פתיחה על 07:00.
  let calScroll = null;
  // נקודת פתיחה חכמה: שעה לפני השיעור הראשון שעל המסך (או לפני "עכשיו" אם היום מוצג) —
  // כך השיעורים של אחר הצהריים לא מסתתרים מתחת לשבע שעות ריקות.
  function smartCalTop(el, hourPx) {
    const tops = [...el.querySelectorAll(".wg-block, .agenda-block, .now-line")]
      .map(b => parseFloat(b.style.top)).filter(Number.isFinite);
    if (!tops.length) return 7 * hourPx;
    return Math.max(0, Math.min(...tops) - hourPx);
  }
  function applyCalScroll() {
    const el = document.querySelector(".week-grid, .day-agenda");
    if (!el) return;
    const hourPx = el.classList.contains("week-grid") ? wgHourPx() : 64;
    el.scrollTop = calScroll ?? smartCalTop(el, hourPx);
    el.onscroll = () => { calScroll = el.scrollTop; };
  }

  // ניווט מודע-מצב: שבוע קדימה/אחורה, או חודש במצב חודשי
  function calShift(delta) {
    const weekMode = homeCalMode !== "month";
    if (weekMode) {
      const base = new Date((selectedDay || todayStr()) + "T00:00");
      base.setDate(base.getDate() + delta * (homeCalMode === "3d" ? 3 : 7));
      selectedDay = ymd(base);
      calMonth = new Date(base.getFullYear(), base.getMonth(), 1);
    } else {
      calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() + delta, 1);
    }
    refreshCalendarSurface();
  }

  const toMinutes = t => { const [h, m] = String(t || "0:0").split(":").map(Number); return (h || 0) * 60 + (m || 0); };
  // "17:00" + 60 דק' → "18:00"
  const addMinutes = (time, mins) => {
    const m = (toMinutes(time) + mins) % (24 * 60);
    return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  };
  // גובה שעה ברשת השבוע: במסך רחב שיעור גבוה מספיק לשם, לשעה ולאווטאר
  const WIDE = "(min-width: 760px)";
  const wgHourPx = () => (matchMedia(WIDE).matches ? 80 : 48);
  function weekDaysFor(dateStr) {
    const start = new Date(dateStr + "T00:00");
    start.setDate(start.getDate() - start.getDay()); // ראשון = תחילת שבוע
    return Array.from({ length: 7 }, (_, i) => { const d = new Date(start); d.setDate(start.getDate() + i); return ymd(d); });
  }

  function selectCalDay(dateStr) {
    selectedDay = dateStr;
    refreshCalendarSurface();
  }

  function calToday() {
    calMonth = new Date();
    selectedDay = todayStr();
    refreshCalendarSurface();
  }

  // סרגל ניווט משותף לשבוע/חודש (הלוח LTR — ‹ אחורה, › קדימה)
  function calToolbarHtml(label) {
    return `<div class="cal-toolbar">
      <div class="cal-toolbar-nav">
        <button type="button" class="cal-nav" aria-label="הקודם" onclick="App.calShift(-1)">‹</button>
        <button type="button" class="cal-nav" aria-label="הבא" onclick="App.calShift(1)">›</button>
      </div>
      <span class="cal-toolbar-label">${label}</span>
      <button type="button" class="btn-today" onclick="App.calToday()">היום</button>
      <button type="button" class="btn btn-light cal-add-student" onclick="App.openStudentForm()" aria-label="הוספת תלמיד חדש" title="תלמיד חדש">${icon("userPlus")}<span>תלמיד</span></button>
    </div>`;
  }

  // רצועת שבוע בסגנון יומן — 7 ימים, בחירה מהירה
  function renderWeekStrip(day) {
    const days = weekDaysFor(day);
    const dows = ["א", "ב", "ג", "ד", "ה", "ו", "ש"];
    const cells = days.map(ds => {
      const d = new Date(ds + "T00:00");
      // דרך האינדקס: שבע קריאות מפה במקום סריקה של כל השיעורים בכל החלקה
      const n = lessonIndex.onDate(ds).length;
      const isToday = ds === todayStr();
      const isSel = ds === day;
      const cls = ["week-day", isToday ? "today" : "", isSel ? "sel" : ""].filter(Boolean).join(" ");
      const label = `${d.toLocaleDateString("he-IL", { weekday: "long", day: "numeric", month: "long" })}${n === 1 ? ", שיעור אחד" : n ? `, ${n} שיעורים` : ", אין שיעורים"}`;
      return `<button type="button" class="${cls}" data-day="${ds}" aria-pressed="${isSel}"${isToday ? ' aria-current="date"' : ""} aria-label="${escapeHtml(label)}" onclick="App.selectCalDay('${ds}')">
        <span class="week-dow">${dows[d.getDay()]}</span>
        <span class="week-num">${d.getDate()}</span>
        <span class="week-dot ${n ? "" : "is-empty"}" aria-hidden="true">${n > 1 ? `<i>${n}</i>` : ""}</span>
      </button>`;
    }).join("");
    const monthLabel = new Date(day + "T00:00").toLocaleDateString("he-IL", { month: "long", year: "numeric" });
    return calToolbarHtml(monthLabel) + `<div class="week-strip" role="group" aria-label="בחירת יום">${cells}</div>`;
  }

  // אג'נדת יום עם ציר שעות — תחושת יומן אמיתי
  function renderDayAgenda(day) {
    const h = holidayFor(day);
    const banner = h ? `<div class="holiday-banner">${icon("info")} ${escapeHtml(h.name)}</div>` : "";
    const addBtn = `<button class="btn btn-light btn-block agenda-add" onclick="App.openLessonForm()">${icon("plus")} קביעת שיעור ב-${escapeHtml(fmtDate(day))}</button>`;
    const dayLessons = [...lessonIndex.onDate(day)].sort((a, b) => ((a.time || "") < (b.time || "") ? -1 : 1));
    const HOUR_PX = 64;
    const startH = 0, endH = 24; // יממה מלאה — אפשר לגרור שיעור לכל שעה
    const rows = [];
    for (let hr = startH; hr <= endH; hr++) {
      rows.push(`<div class="hour-row"><span class="hour-label">${String(hr % 24).padStart(2, "0")}:00</span><span class="hour-line"></span></div>`);
    }
    const blocks = dayLessons.map(l => {
      const s = studentById(l.studentId) || { name: "תלמיד שנמחק" };
      const dur = Number(l.duration) || 60;
      const top = (toMinutes(l.time) - startH * 60) / 60 * HOUR_PX;
      const height = Math.max(40, dur / 60 * HOUR_PX - 4);
      const price = lessonPrice(l);
      const status = l.done && !l.paid && price > 0
        ? `<span class="agenda-status unpaid">${icon("warn", "ic-sub")} לא שולם</span>`
        : l.done
          ? `<span class="agenda-status done">${icon("check", "ic-sub")} בוצע</span>`
          : "";
      const aria = `${fmtTime(l.time)} ${s.name}${l.topic ? ", " + l.topic : ""}, ${dur} דקות`;
      return `<button type="button" class="agenda-block ${lessonStateClass(l)}" data-id="${l.id}" style="top:${Math.round(top)}px;height:${Math.round(height)}px" onclick="App.openLessonForm('${l.id}')" aria-label="עריכת שיעור: ${escapeHtml(aria)}">
        <span class="agenda-time">${fmtTime(l.time)}</span>
        <span class="agenda-info"><span class="agenda-name">${escapeHtml(s.name)}</span>${l.topic ? `<span class="agenda-topic">${escapeHtml(l.topic)}</span>` : ""}</span>
        ${status}
      </button>`;
    }).join("");
    const railH = (endH - startH + 1) * HOUR_PX;
    const nowLine = day === todayStr() ? nowLineHtml(startH, endH, HOUR_PX) : "";
    return banner + `<div class="day-agenda" data-day="${day}" data-start="${startH}" style="--rail-h:${railH}px">
      <div class="hour-rail">${rows.join("")}</div>
      <div class="agenda-events">${nowLine}${blocks}</div>
    </div>` + addBtn;
  }

  // מצב שיעור לצבע: עתידי / בוצע ושולם / בוצע וטרם שולם. הסטטוס גם בטקסט (aria) — לא צבע בלבד.
  const lessonStateClass = l => !l.done ? "" : l.paid || lessonPrice(l) <= 0 ? "is-done is-paid" : "is-done is-unpaid";

  // תצוגת שבוע מלאה — 7 עמודות על ציר שעות, כמו יומן גוגל.
  // לחיצה על שיעור = עריכה; לחיצה על עמודה ריקה = שיעור חדש באותו יום.
  function renderWeekGrid(day, span = 7) {
    const days = span === 7 ? weekDaysFor(day) : Array.from({ length: span }, (_, i) => {
      const d = new Date(day + "T00:00"); d.setDate(d.getDate() + i); return ymd(d);
    });
    const byDay = new Map(days.map(ds => [ds, []]));
    lessonSorted().forEach(l => { if (byDay.has(l.date)) byDay.get(l.date).push(l); });
    const HOUR_PX = wgHourPx();
    const startH = 0, endH = 24; // יממה מלאה, כמו יומן גוגל
    weekGridStartH = startH;
    const railH = (endH - startH) * HOUR_PX;
    const dows = ["א", "ב", "ג", "ד", "ה", "ו", "ש"];
    const heads = days.map(ds => {
      const d = new Date(ds + "T00:00");
      const cls = ["wg-head", ds === todayStr() ? "today" : ""].filter(Boolean).join(" ");
      const dow = span === 7 ? dows[d.getDay()] : d.toLocaleDateString("he-IL", { weekday: "short" });
      return `<button type="button" class="${cls}" onclick="App.selectCalDay('${ds}')" aria-label="${escapeHtml(d.toLocaleDateString("he-IL", { weekday: "long", day: "numeric", month: "long" }))}"><span>${dow}</span><b>${String(d.getDate()).padStart(2, "0")}</b></button>`;
    }).join("");
    let rail = "";
    for (let hr = startH; hr < endH; hr++) rail += `<div class="wg-hour">${String(hr).padStart(2, "0")}:00</div>`;
    const cols = days.map(ds => {
      const blocks = byDay.get(ds).map(l => {
        const s = studentById(l.studentId);
        const top = (toMinutes(l.time) - startH * 60) / 60 * HOUR_PX;
        const h = Math.max(26, (Number(l.duration) || 60) / 60 * HOUR_PX - 2);
        const aria = `${fmtTime(l.time)} ${s?.name || "תלמיד"}`;
        const name = s?.name || "תלמיד";
        // ברשת של 3 ימים יש מקום לשם מלא ולנושא; בשבוע מלא רק שם פרטי
        const label = span === 7 ? name.split(" ")[0] : name;
        const topic = span !== 7 && l.topic ? `<i>${escapeHtml(l.topic)}</i>` : "";
        return `<button type="button" class="wg-block ${lessonStateClass(l)}" data-id="${l.id}" style="top:${Math.round(top)}px;height:${Math.round(h)}px" onclick="App.openLessonForm('${l.id}')" aria-label="עריכת שיעור: ${escapeHtml(aria)}"><span>${escapeHtml(label)}</span><b>${fmtTime(l.time)}<span class="wg-end">–${addMinutes(l.time, Number(l.duration) || 60)}</span></b>${topic}<span class="wg-ava" aria-hidden="true">${escapeHtml(initials(name))}</span></button>`;
      }).join("");
      const isToday = ds === todayStr();
      return `<div class="wg-col ${isToday ? "today" : ""}" data-day="${ds}">
        <button type="button" class="wg-add" onclick="App.quickAddLesson('${ds}', event)" aria-label="קביעת שיעור ב-${escapeHtml(fmtDate(ds))}"></button>
        ${isToday ? nowLineHtml(startH, endH, HOUR_PX) : ""}${blocks}
      </div>`;
    }).join("");
    // כמו "January 05 - 2024" במקור: טווח הימים שעל המסך
    const first = new Date(days[0] + "T00:00"), last = new Date(days[days.length - 1] + "T00:00");
    const rangeLabel = first.getMonth() === last.getMonth()
      ? `${first.getDate()}-${last.getDate()} ${first.toLocaleDateString("he-IL", { month: "long", year: "numeric" })}`
      : `${first.toLocaleDateString("he-IL", { day: "numeric", month: "short" })} - ${last.toLocaleDateString("he-IL", { day: "numeric", month: "short", year: "numeric" })}`;
    return calToolbarHtml(rangeLabel) + `<div class="week-grid ${span === 3 ? "is-3d" : ""}" data-start="${startH}" style="--wg-h:${railH}px;--wg-cols:${span};--wg-hour:${HOUR_PX}px">
      <div class="wg-corner"></div><div class="wg-heads">${heads}</div>
      <div class="wg-rail">${rail}</div>
      <div class="wg-cols">${cols}</div>
    </div>`;
  }

  // לחיצה על משבצת ריקה ברשת השבוע — שיעור חדש באותו יום ובאותה שעה (כמו יומן גוגל)
  let quickAddTime = "";
  let weekGridStartH = 8; // ponytail: שעת הפתיחה של הרשת האחרונה שצוירה; מספיק כי יש רשת אחת על המסך
  function quickAddLesson(dateStr, ev) {
    selectedDay = dateStr;
    const y = ev && typeof ev.offsetY === "number" ? ev.offsetY : null;
    // קפיצה ל-15 דק' לפי מיקום הלחיצה — לא רק שעות עגולות
    if (y === null) {
      quickAddTime = "";
    } else {
      const raw = weekGridStartH * 60 + (y / wgHourPx()) * 60;
      const m = Math.max(0, Math.min(23 * 60 + 45, Math.round(raw / 15) * 15));
      quickAddTime = `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
    }
    openLessonForm();
    quickAddTime = "";
  }

  // קו "עכשיו" אדום — רק על היום הנוכחי, רק כשהשעה בטווח הרשת
  function nowLineHtml(startH, endH, hourPx) {
    const now = new Date();
    const min = now.getHours() * 60 + now.getMinutes();
    if (min < startH * 60 || min > endH * 60) return "";
    return `<span class="now-line" style="top:${Math.round((min - startH * 60) / 60 * hourPx)}px" aria-hidden="true"></span>`;
  }

  function monthGridHtml() {
    const year = calMonth.getFullYear(), month = calMonth.getMonth();
    const first = new Date(year, month, 1);
    const startDow = first.getDay(); // 0=ראשון
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const counts = {}, firstTime = {};
    lessons.forEach(l => {
      if (!l.date.startsWith(monthKey(calMonth))) return;
      counts[l.date] = (counts[l.date] || 0) + 1;
      if (!firstTime[l.date] || (l.time || "") < firstTime[l.date]) firstTime[l.date] = l.time || "";
    });

    const dows = ["א", "ב", "ג", "ד", "ה", "ו", "ש"];
    let cells = dows.map(d => `<div class="cal-dow">${d}</div>`).join("");
    for (let i = 0; i < startDow; i++) cells += `<div class="cal-cell empty"></div>`;
    for (let day = 1; day <= daysInMonth; day++) {
      const ds = `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      const has = counts[ds] > 0;
      const h = holidayFor(ds);
      const cls = ["cal-cell",
        ds === todayStr() ? "today" : "",
        ds === selectedDay ? "sel" : "",
        h ? "holiday" : "",
        has ? "has-lessons" : ""].filter(Boolean).join(" ");
      const title = [h ? h.name : "", has ? (counts[ds] === 1 ? "שיעור אחד" : counts[ds] + " שיעורים") : ""].filter(Boolean).join(" · ");
      // שיעור בודד — מציגים את השעה שלו (כמו יומן גוגל); כמה שיעורים — מונה
      const marker = has
        ? (counts[ds] === 1 && firstTime[ds]
          ? `<span class="cal-time">${fmtTime(firstTime[ds])}</span>`
          : `<span class="cal-count">${counts[ds]}</span>`)
        : (h ? '<span class="cal-dot holiday-dot"></span>' : "");
      cells += `<button type="button" class="${cls}" data-day="${ds}" aria-label="${escapeHtml(`${day} ${calMonth.toLocaleDateString("he-IL", { month: "long" })}${title ? `, ${title}` : ""}`)}" onclick="App.selectCalDay('${ds}')">${day}${marker}</button>`;
    }

    // אותו סרגל כמו בשבוע וביום, כך שהחודש לא מקבל כותרת וכפתור "היום" משלו
    return calToolbarHtml(calMonth.toLocaleDateString("he-IL", { month: "long", year: "numeric" })) +
      `<div class="cal-grid">${cells}</div>`;
  }

  // פירוט היום הנבחר מתחת ללוח החודשי
  function monthDayDetailHtml(day) {
    const h = holidayFor(day);
    const dayLessons = lessonSorted().filter(l => l.date === day);
    return (h ? `<div class="holiday-banner">${icon("info")} ${escapeHtml(h.name)}</div>` : "") +
      (dayLessons.length
        ? dayGroupHtml(day, dayLessons)
        : `<div class="empty empty-action">${icon("calendar")}<h3>היום הזה פנוי</h3><p>אין שיעורים ב-${fmtDate(day)}.</p></div>`) +
      `<button class="btn btn-light btn-block" onclick="App.openLessonForm()">${icon("plus")} קביעת שיעור ב-${fmtDate(day)}</button>`;
  }

  // מצב רשימה בלוח הבית — כל השיעורים הקרובים לפי ימים, ועבר בקיפול
  // כמה שיעורים מוצגים ברשימה בבת אחת. יומן של שנה קדימה הוא אלפי שורות,
  // וכולן ביחד היו ~11,000 צמתי DOM וגלילה כבדה. מרחיבים לפי בקשה.
  const LIST_PAGE = 40;
  let listLimit = LIST_PAGE;
  function showMoreLessons() { listLimit += LIST_PAGE; renderHome(); }

  function listViewHtml() {
    const list = lessonSorted();
    if (!list.length) {
      return `<div class="empty empty-action">${icon("calendar")}<h3>היומן עדיין ריק</h3><p>קובעים שיעור ראשון ומתחילים לבנות את השבוע.</p><button class="btn btn-primary" onclick="App.openLessonForm()">קביעת שיעור</button></div>`;
    }
    const today = todayStr();
    const upcoming = list.filter(l => l.date >= today);
    const past = list.filter(l => l.date < today).reverse();

    const more = (rest, label) =>
      `<button type="button" class="past-toggle" onclick="App.showMoreLessons()">${label} (${rest})</button>`;

    let html = "";
    if (upcoming.length) {
      const shown = upcoming.slice(0, listLimit);
      groupByDate(shown).forEach((ls, date) => { html += dayGroupHtml(date, ls); });
      if (upcoming.length > shown.length) html += more(upcoming.length - shown.length, "הצגת עוד שיעורים");
    } else {
      html += `<div class="empty empty-action"><h3>אין שיעורים קרובים</h3><p>אפשר לקבוע עכשיו את המועד הבא.</p><button class="btn btn-primary" onclick="App.openLessonForm()">קביעת שיעור</button></div>`;
    }
    if (past.length) {
      html += `<button type="button" class="past-toggle" onclick="App.togglePast()" aria-expanded="${showPast}">${showPast ? "הסתרת" : "הצגת"} שיעורים שעברו (${past.length})</button>`;
      if (showPast) {
        const shownPast = past.slice(0, listLimit);
        groupByDate(shownPast).forEach((ls, date) => { html += dayGroupHtml(date, ls); });
        if (past.length > shownPast.length) html += more(past.length - shownPast.length, "הצגת עוד שיעורים שעברו");
      }
    }
    return html;
  }

  function togglePast() { showPast = !showPast; renderHome(); }

  function setHomeCalMode(mode) {
    homeCalMode = mode;
    try { localStorage.setItem("mt_home_cal", mode); } catch { /* אין אחסון — המתג פשוט לא יישמר */ }
    renderHome();
  }

  // ========== מסך בית ==========
  // כרטיס הכוונה — מראה למשתמש מה הצעד הבא
  function renderOnboard() {
    const onb = document.getElementById("onboard");
    if (!onb) return;
    const hasStudents = students.length > 0;
    const hasLessons = lessons.length > 0;
    if (hasStudents && hasLessons) { onb.innerHTML = ""; return; }
    const step = (n, txt, done) =>
      `<div class="onboard-step ${done ? "done" : ""}"><span class="num">${done ? "✓" : n}</span><span>${txt}</span></div>`;
    const cta = !hasStudents
      ? `<button class="btn btn-primary btn-block" onclick="App.openStudentForm()">הוספת תלמיד ראשון</button>`
      : `<button class="btn btn-primary btn-block" onclick="App.openLessonForm()">קביעת שיעור ראשון</button>`;
    onb.innerHTML = `
      <div class="onboard-card">
        <h4>${hasStudents ? "עוד צעד אחד" : "ברוכים הבאים"}</h4>
        <p>שלושה צעדים קטנים כדי להתחיל לנהל את השיעורים:</p>
        <div class="onboard-steps">
          ${step(1, "הוספת תלמיד", hasStudents)}
          ${step(2, "קביעת שיעור ביומן", hasLessons)}
          ${step(3, "מעקב ותזכורת תשלום בוואטסאפ", false)}
        </div>
        ${cta}
      </div>`;
  }

  // ----- אישור שיעורים שעברו: "השיעור התקיים?" -----
  const pendingConfirmations = () => lessonsAwaitingConfirmation(lessonSorted());

  function confirmLesson(id, paid) {
    const l = lessons.find(x => x.id === id);
    if (!l) return;
    l.done = true;
    if (paid) { l.paid = true; l.paidAt = todayStr(); }
    if (!save()) { render(); return; }
    render();
    toast(paid ? "סומן: התקיים ושולם" : "סומן: השיעור התקיים", "ok", {
      label: "ביטול",
      run: () => { l.done = false; if (paid) { l.paid = false; delete l.paidAt; } save(); render(); }
    });
  }

  // "טרם שולם + תזכורת": סימון שהתקיים ולא שולם, ומיד תזכורת תשלום בוואטסאפ —
  // בלי לחפש את התלמיד אחר כך בקבוצת התשלומים
  function confirmAndRemind(id) {
    const l = lessons.find(x => x.id === id);
    if (!l) return;
    confirmLesson(id, false);
    if (l.done) sendWhatsApp(l.studentId);
  }

  // "בוצע + עוד אחד": מסמן שבוצע ושולם, ומיד קובע שיעור המשך בשבוע הבא לפי האחרון
  function confirmAndRepeat(id) {
    const l = lessons.find(x => x.id === id);
    if (!l) return;
    const studentId = l.studentId;
    l.done = true; l.paid = true; l.paidAt = todayStr();
    if (!save()) { render(); return; }
    repeatLastLesson(studentId);
  }

  // דחייה מהירה בשבוע: אותו יום ושעה, שבוע קדימה. אם המועד תפוס — נפתח הטופס לבחירה ידנית.
  function postponeLesson(id) {
    const l = lessons.find(x => x.id === id);
    if (!l) return;
    const d = new Date(`${l.date}T00:00:00`);
    d.setDate(d.getDate() + 7);
    const date = ymd(d);
    const conflicts = findConflicts(lessons, { dates: [date], time: l.time, duration: l.duration, excludeId: id });
    if (conflicts.length) {
      openLessonForm(id);
      toast("המועד בעוד שבוע תפוס — צריך לבחור מועד אחר", "err");
      return;
    }
    const prev = l.date;
    l.date = date;
    if (!save()) { l.date = prev; render(); return; }
    render();
    toast(`השיעור נדחה — ${dayLabelPlain(date)} בשעה ${fmtTime(l.time)}`, "ok", {
      label: "ביטול",
      run: () => { l.date = prev; save(); render(); }
    });
  }

  // "לא התקיים" — מסירים מהיומן, עם ביטול מיידי בטוסט (בלי חלון אישור)
  function skipLesson(id) {
    const idx = lessons.findIndex(x => x.id === id);
    if (idx === -1) return;
    const [removed] = lessons.splice(idx, 1);
    if (!save()) { render(); return; }
    render();
    toast("השיעור הוסר — לא התקיים", "ok", {
      label: "ביטול",
      run: () => { lessons.push(removed); save(); render(); }
    });
  }

  // שיעורים שכבר הסתיימו וטרם אושרו. זו הקבוצה שהמורה מחפשת אחרי יום עבודה:
  // מכאן מסמנים "בוצע ושולם", ומכאן שיעור לא-משולם ממשיך לקבוצת הגבייה.
  function confirmRowsHtml(pending) {
    return pending.map(l => {
      const s = studentById(l.studentId);
      const price = lessonPrice(l);
      const name = escapeHtml(s?.name || "תלמיד");
      const priceText = price > 0 ? ` · ${cur(price)}` : "";
      // שתי שאלות: קרה או לא, ואם כן — שולם או לא. שלוש התוצאות הראשיות בשורה אחת,
      // והפעולות הנוספות (עוד שיעור, דחייה) כקישורים דקים מתחת שלא יתחרו עליהן.
      return `<article class="confirm-row${s?.phone ? " has-remind" : ""}">
        <div class="confirm-lead">
          <span class="student-avatar confirm-avatar" aria-hidden="true">${escapeHtml(initials(s?.name || "?"))}</span>
          <div class="confirm-info">
            <strong>${name}</strong>
            <span>${escapeHtml(dayLabelPlain(l.date))} · ${fmtTime(l.time)}${priceText}</span>
          </div>
        </div>
        <div class="confirm-outcomes">
          <button class="btn btn-green confirm-paid" onclick="App.confirmLesson('${l.id}', true)" aria-label="השיעור של ${name} התקיים ושולם">${icon("check")} התקיים ושולם</button>
          ${s?.phone ? `<button class="btn btn-wa confirm-remind" onclick="App.confirmAndRemind('${l.id}')" aria-label="השיעור של ${name} התקיים וטרם שולם — שליחת תזכורת תשלום בוואטסאפ">${icon("whatsapp")} טרם שולם · תזכורת</button>` : ""}
          <button class="btn btn-light confirm-unpaid" onclick="App.confirmLesson('${l.id}', false)" aria-label="השיעור של ${name} התקיים אך טרם שולם">התקיים · טרם שולם</button>
          <button class="btn confirm-skip" onclick="App.skipLesson('${l.id}')" aria-label="השיעור של ${name} לא התקיים — הסרה מהיומן">${icon("close")} לא התקיים</button>
        </div>
        <div class="confirm-extra">
          <button type="button" onclick="App.confirmAndRepeat('${l.id}')" aria-label="סימון שבוצע ושולם וקביעת עוד שיעור בשבוע הבא">${icon("repeat", "ic-sub")} התקיים ושולם · עוד שיעור</button>
          <button type="button" onclick="App.postponeLesson('${l.id}')" aria-label="דחיית השיעור בשבוע, לאותו יום ושעה">${icon("calendar", "ic-sub")} דחייה בשבוע</button>
        </div>
      </article>`;
    }).join("");
  }

  // ברכה לפי שעת היום — הרצועה העליונה של מסך "היום"
  function greetingWord() {
    const h = new Date().getHours();
    return h < 5 ? "לילה טוב" : h < 12 ? "בוקר טוב" : h < 17 ? "צהריים טובים" : h < 22 ? "ערב טוב" : "לילה טוב";
  }

  // כותרת מסך "היום": ברכה ותאריך, שני מדדים ו"+ שיעור" (כמו הכותרת של המקור),
  // והשיעור הבא בכרטיס נפרד. מתרעננת כל 30 שניות (startInterval).
  function renderTodayStrip() {
    const el = document.getElementById("todayStrip");
    if (!el) return;
    const now = new Date();
    const count = lessonIndex.onDate(todayStr()).length;
    const monthDone = lessonIndex.sortedLessons.filter(l => l.done && l.date.startsWith(monthKey(now)));
    const earned = summarizeMonth(monthDone, lessonIndex.studentsById, lessonPrice).earned;
    const dateLabel = now.toLocaleDateString("he-IL", { weekday: "long", day: "numeric", month: "long" });
    const greet = settings.teacherName ? `${greetingWord()}, ${escapeHtml(settings.teacherName)}` : greetingWord();
    renderKeepFocus(el, `
      <div class="today-head">
        <div class="today-lead">
          <h2 class="today-greeting">${greet}</h2>
          <p class="today-date">${dateLabel}</p>
        </div>
        <div class="today-stats">
          <div class="today-stat"><span>שיעורים היום</span><b>${count}</b></div>
          <div class="today-stat"><span>הכנסה החודש</span><b>${cur(earned)}</b></div>
        </div>
        <button type="button" id="todayAdd" class="today-add" onclick="App.openLessonForm()">${icon("plus")} שיעור</button>
      </div>`);
    renderNextLesson(now);
  }

  function renderNextLesson(now) {
    const el = document.getElementById("nextLesson");
    if (!el) return;
    const today = todayStr();
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const next = lessonSorted().find(l => !l.done && (l.date > today || (l.date === today && toMinutes(l.time) + (Number(l.duration) || 60) > nowMin)));
    if (!next) { el.innerHTML = ""; return; }
    const name = escapeHtml(studentById(next.studentId)?.name || "תלמיד");
    const dur = Number(next.duration) || 60;
    const inMin = next.date === today ? toMinutes(next.time) - nowMin : Infinity;
    // מה שקורה עכשיו או בשעה הקרובה מקבל את הליים; זמנים רחוקים נשארים שקטים
    const when = inMin <= 0 ? `עד ${addMinutes(next.time, dur)}`
      : inMin < 60 ? `בעוד ${inMin} דק׳`
      : next.date === today ? "היום"
      : escapeHtml(dayLabelPlain(next.date));
    renderKeepFocus(el, `<button type="button" id="todayNext" class="today-next${inMin < 60 ? " is-soon" : ""}" onclick="App.openLessonForm('${next.id}')" aria-label="השיעור הבא: ${name} ${escapeHtml(dayLabelPlain(next.date))} בשעה ${fmtTime(next.time)}">
        <span class="today-next-top"><span class="today-next-label">${inMin <= 0 ? "עכשיו" : "השיעור הבא"}</span><span class="today-next-when">${when}</span></span>
        <span class="today-next-main">
          <span class="today-next-time">${fmtTime(next.time)}</span>
          <span class="today-next-copy"><strong>${name}</strong><span>${next.topic ? `${escapeHtml(next.topic)} · ` : ""}${dur} דק׳</span></span>
          <span class="today-next-go" aria-hidden="true">‹</span>
        </span>
      </button>`);
  }

  // מסך "היום" = ברכה + "צריך טיפול" + היומן. הכול במסך אחד, היומן מתחיל כמה שיותר גבוה.
  function renderHome() {
    const calDay = selectedDay || todayStr();
    renderOnboard();
    renderTodayStrip();
    renderMiniCal();
    const seg = (m, label) =>
      `<button type="button" class="seg-btn ${homeCalMode === m ? "active" : ""}" aria-pressed="${homeCalMode === m}" onclick="App.setHomeCalMode('${m}')">${label}</button>`;
    const modeBar = `<div class="home-cal-bar">
      <div class="seg-toggle home-cal-seg" role="group" aria-label="תצוגת יומן">${seg("day", "יום")}${seg("3d", "3 ימים")}${seg("week", "שבוע")}${seg("month", "חודש")}${seg("list", "רשימה")}</div>
    </div>`;
    const body = homeCalMode === "week"
      ? renderWeekGrid(calDay)
      : homeCalMode === "3d"
        ? renderWeekGrid(calDay, 3)
        : homeCalMode === "month"
          ? monthGridHtml() + monthDayDetailHtml(calDay)
          : homeCalMode === "list"
            ? listViewHtml()
            : renderWeekStrip(calDay) + renderDayAgenda(calDay);
    document.getElementById("homeCalendar").innerHTML = modeBar + `<div class="cal-slide" id="homeCalSlide">${body}</div>`;
    applyCalScroll();
    renderReminderHub();
    renderBackupNudge();
    updateChrome("home");
  }

  // מתג התצוגות בכותרת (מסך רחב), כמו Daily / Weekly / Monthly במקור
  const HOME_MODES = [["day", "יום"], ["week", "שבוע"], ["month", "חודש"], ["list", "רשימה"]];
  const homeModePills = () => `<div class="topbar-pills" role="group" aria-label="תצוגת יומן">${HOME_MODES.map(([m, label]) =>
    `<button type="button" class="tb-pill${homeCalMode === m ? " active" : ""}" aria-pressed="${homeCalMode === m}" onclick="App.setHomeCalMode('${m}')">${label}</button>`).join("")}</div>`;

  // לוח החודש בעמודת הצד (מסך רחב): בחירת יום מזיזה את היומן הגדול, והשבוע שמוצג בו מסומן ברצועה
  function renderMiniCal() {
    const el = document.getElementById("miniCal");
    if (!el) return;
    const year = calMonth.getFullYear(), month = calMonth.getMonth();
    const startDow = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const week = new Set(weekDaysFor(selectedDay || todayStr()));
    let cells = ["א", "ב", "ג", "ד", "ה", "ו", "ש"].map(d => `<span class="mini-cal-dow">${d}</span>`).join("");
    for (let i = 0; i < startDow; i++) cells += "<span></span>";
    for (let day = 1; day <= daysInMonth; day++) {
      const date = new Date(year, month, day);
      const ds = ymd(date);
      const cls = ["mini-cal-day", ds === todayStr() ? "today" : "", week.has(ds) ? "in-week" : "",
        date.getDay() === 0 ? "row-start" : "", date.getDay() === 6 ? "row-end" : ""].filter(Boolean).join(" ");
      cells += `<button type="button" class="${cls}" onclick="App.selectCalDay('${ds}')" aria-label="${escapeHtml(date.toLocaleDateString("he-IL", { weekday: "long", day: "numeric", month: "long" }))}"><span>${day}</span></button>`;
    }
    el.innerHTML = `<div class="mini-cal-head"><h3>${calMonth.toLocaleDateString("he-IL", { month: "long", year: "numeric" })}</h3>
      <div class="mini-cal-nav"><button type="button" aria-label="החודש הקודם" onclick="App.miniShift(-1)">‹</button><button type="button" aria-label="החודש הבא" onclick="App.miniShift(1)">›</button></div></div>
      <div class="mini-cal-grid">${cells}</div>`;
  }
  function miniShift(delta) {
    calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() + delta, 1);
    renderMiniCal();
  }

  // הפעמון בכותרת: פותח את "לטיפול" במסך הבית
  function openHub() {
    const open = () => {
      const box = document.querySelector("#reminderHub .hub-box");
      if (box) box.open = true;
      document.getElementById("reminderHub")?.scrollIntoView({ block: "start", behavior: "smooth" });
    };
    if (activeViewName() === "home") open(); else go("home", open);
  }

  // ----- כרום קבוע: הכותרת ההקשרית וכפתור הפעולה הצף -----
  // הכותרת מציגה הקשר של המסך (לא לוגו), וה-FAB הופך לפעולה הראשית של המסך הנוכחי.
  const FAB_BY_VIEW = {
    home: { label: "שיעור", aria: "קביעת שיעור", run: () => openLessonForm() },
    students: { label: "תלמיד", aria: "הוספת תלמיד", run: () => openStudentForm() }
  };
  function updateChrome(view = activeViewName()) {
    const ctx = document.getElementById("topbarContext");
    if (ctx) {
      const openCount = lessons.filter(l => l.done && !l.paid).length;
      ctx.innerHTML = view === "home"
        ? homeModePills() // במסך רחב: מתג התצוגות בראש העמוד, כמו Daily / Weekly / Monthly במקור
        : view === "students"
          ? `<b>${students.length}</b><span>${students.length === 1 ? "תלמיד" : "תלמידים"}</span>`
          : view === "money"
            ? `<b>${new Date().toLocaleDateString("he-IL", { month: "long" })}</b><span>${openCount === 1 ? "שיעור אחד לא שולם" : openCount ? `${openCount} לא שולמו` : "הכול שולם"}</span>`
            : `<b>v${APP_VERSION}</b>`;
    }
    // פעמון עם נקודה כשמשהו ממתין; האווטאר מציג ראשי תיבות של המורה, או אייקון כשאין שם
    const bell = document.getElementById("topbarBell");
    if (bell) bell.classList.toggle("has-dot", pendingConfirmations().length > 0 || pendingLessons().length > 0 || lessons.some(l => l.done && !l.paid));
    const avatar = document.getElementById("topbarAvatar");
    if (avatar) avatar.innerHTML = settings.teacherName ? escapeHtml(initials(settings.teacherName)) : icon("user");
    const fab = document.getElementById("fab");
    if (fab) {
      const spec = FAB_BY_VIEW[view];
      fab.hidden = !spec;
      if (spec) {
        fab.setAttribute("aria-label", spec.aria);
        fab.querySelector(".fab-label").textContent = spec.label;
      }
    }
  }
  function fabAction() {
    const spec = FAB_BY_VIEW[activeViewName()];
    if (spec) spec.run();
  }

  // ----- מרכז התזכורות -----
  // יושב בראש היומן: שיעורים וכסף באותו כרטיס, בלי לעבור מסך.
  // מקופל כברירת מחדל כדי שהלוח יישאר גלוי — הכותרת לבדה מספרת כמה ממתין,
  // ופתיחה אחת חושפת את שתי הקבוצות. המצב נשמר, כך שמי שרוצה אותו פתוח מקבל אותו פתוח.
  const HUB_OPEN_KEY = "mt_hub_open";
  let hubOpen = localStorage.getItem(HUB_OPEN_KEY) === "1";
  function setHubOpen(open) {
    hubOpen = !!open;
    try { localStorage.setItem(HUB_OPEN_KEY, hubOpen ? "1" : "0"); }
    catch (error) { console.warn("Could not persist reminder hub state", error); }
  }

  // תזכורת שיעור נשלחת לטלפון התלמיד; אם אין — לטלפון ההורה
  const reminderPhone = student => student.studentPhone || student.phone;
  // תשלום/ריכוז להורה; תלמיד בוגר בלי טלפון הורה — אליו
  const payPhone = student => student.phone || student.studentPhone;
  const payToStudent = student => !student.phone && !!student.studentPhone;
  // שיעורים קרובים שאפשר לתזכר: היום ומחר, טרם התחילו.
  // גם שיעור של תלמיד בלי טלפון נשאר ברשימה — עם כפתור שמוסיף מספר, במקום להיעלם בשקט.
  function hubLessons() {
    const tomorrow = (() => { const d = new Date(); d.setDate(d.getDate() + 1); return ymd(d); })();
    return upcomingReminderLessons(lessonSorted(), [todayStr(), tomorrow])
      .filter(l => studentById(l.studentId));
  }
  // כמה עוד ממתינים לשליחה — המונה שבכותרת
  const pendingLessons = () => hubLessons()
    .filter(l => reminderPhone(studentById(l.studentId)) && !waSent.has(reminderSignature(l)) && !autoSent(l));
  // לשליחה בבת אחת: הממתינות; אם הכול כבר סומן כנשלח — כולן שוב (למשל אחרי קיצור שנכשל)
  const bulkLessons = () => {
    const pending = pendingLessons();
    return pending.length ? pending : hubLessons().filter(l => reminderPhone(studentById(l.studentId)));
  };

  // שלד שורה משותף לשיעורים ולגבייה — אווטאר, שם, שורת פירוט, פעולה אחת
  function remindRow({ name, meta, action }) {
    return `<li class="remind-row">
        <span class="student-avatar remind-avatar" aria-hidden="true">${escapeHtml(initials(name))}</span>
        <span class="remind-info"><strong>${escapeHtml(name)}</strong><span>${meta}</span></span>
        ${action}
      </li>`;
  }

  // כפתור שליחה, או כפתור שמשלים את הטלפון החסר כשאי אפשר לשלוח
  function remindAction({ id, studentId, phone, sendCall, sendLabel, resentLabel, sent, stale = false }) {
    if (!phone) {
      return `<button type="button" id="${id}" class="remind-btn remind-btn-fix" onclick="App.openStudentForm('${studentId}')" aria-label="${sendLabel} — חסר מספר טלפון, הוספה עכשיו">${icon("plus")} טלפון</button>`;
    }
    const cls = stale ? "remind-btn remind-btn-again" : sent ? "remind-btn is-sent" : "remind-btn";
    return `<button type="button" id="${id}" class="${cls}" onclick="${sendCall}" aria-label="${sent ? resentLabel : sendLabel}">${icon("whatsapp")} ${sent ? "שוב" : "תזכורת"}</button>`;
  }

  function lessonReminderRow(l) {
    const s = studentById(l.studentId);
    const signature = reminderSignature(l);
    const byHand = waSent.has(signature);
    const sent = byHand || autoSent(l);
    const name = escapeHtml(s.name);
    const meta = `<span class="remind-when">${dayLabelPlain(l.date)} · ${fmtTime(l.time)}</span>${l.topic ? ` · ${escapeHtml(l.topic)}` : ""}` +
      (sent ? ` · <b class="remind-sent">${icon("check", "ic-sub")} ${byHand ? sentAgoLabel(signature) : "נשלח אוטומטית"}</b>` : "");
    return remindRow({
      name: s.name,
      meta,
      action: remindAction({
        id: `remind-${l.id}`,
        studentId: s.id,
        phone: reminderPhone(s),
        sendCall: `App.sendLessonReminder('${l.id}')`,
        sendLabel: `שליחת תזכורת ל-${name}`,
        resentLabel: `שליחה חוזרת של תזכורת ל-${name}`,
        sent
      })
    });
  }

  function hubGroup({ id, title, count, countClass = "", note = "", rows, body, empty, footer = "" }) {
    const content = body ?? (rows ? `<ul class="remind-list">${rows}</ul>` : "");
    return `<section class="hub-group" aria-labelledby="${id}">
      <div class="hub-group-head">
        <h4 id="${id}">${title}</h4>
        <span class="hub-count ${countClass}">${count}</span>
      </div>
      ${note ? `<p class="hub-note">${note}</p>` : ""}
      ${content ? content + footer : `<p class="hub-empty">${empty}</p>`}
    </section>`;
  }

  // אריח מונה בכותרת המקופלת. מצב תקין מסומן גם באייקון ולא בצבע בלבד.
  const hubStat = (kind, value, label) =>
    `<span class="hub-stat hub-stat-${kind}">${kind === "ok" ? icon("check", "ic-sub") : `<b>${value}</b>`}<span>${label}</span></span>`;

  function renderReminderHub() {
    const el = document.getElementById("reminderHub");
    if (!el) return;
    // ה-DOM החי הוא מקור האמת למצב הפתיחה. אירוע toggle מגיע בתור נפרד, ורינדור
    // שנכנס באמצע (טיימר תזכורות, שליחה) היה סוגר בחזרה כרטיס שהמשתמשת בדיוק פתחה.
    const live = el.querySelector(".hub-box");
    if (live) hubOpen = live.open;

    const lessonList = hubLessons();
    const lessonsToSend = pendingLessons().length;
    const bulkCount = bulkLessons().length;
    const pending = pendingConfirmations();
    const debtors = debtorList();
    const unpaidAll = lessons.filter(l => l.done && !l.paid);
    const totalOwed = unpaidAll.reduce((sum, l) => sum + lessonPrice(l), 0);
    // גיל החוב הוותיק ביותר — מוצג רק כשהוא כבר מדאיג (שבועיים ומעלה)
    const oldestAge = debtAgeWeeks(unpaidAll, todayStr());

    if (!lessonList.length && !debtors.length && !pending.length) {
      renderKeepFocus(el, `<section class="reminder-hub hub-clear" aria-labelledby="hubTitle">
        ${icon("checkCircle")}
        <span><h3 id="hubTitle">הכול מטופל</h3><span>אין שיעורים לאשר, אין תזכורות לשלוח ואין חוב פתוח.</span></span>
      </section>`);
      return;
    }

    // ראשונה בתור: מה שכבר קרה וממתין להחלטה. בלי זה שיעור שלימדת היום נעלם
    // מהמרכז — הוא כבר לא "קרוב", ועדיין לא "חוב" — ורק שיעורי מחר נשארו לעין.
    const confirmGroup = pending.length ? hubGroup({
      id: "hubConfirmTitle",
      title: "שיעורים שהסתיימו",
      count: `${pending.length} לאישור`,
      countClass: "hub-count-due",
      body: `<div class="hub-confirm">${confirmRowsHtml(pending.slice(0, 5))}</div>`,
      footer: pending.length > 5
        ? `<p class="hub-empty">${pending.length === 6 ? "ועוד שיעור אחד ממתין" : `ועוד ${pending.length - 5} ממתינים`} — אישור אחד חושף את הבא.</p>`
        : ""
    }) : "";

    const lessonsGroup = hubGroup({
      id: "hubLessonsTitle",
      title: "שיעורים קרובים",
      count: lessonsToSend ? `${lessonsToSend} לשליחה` : "הכול נשלח",
      countClass: lessonsToSend ? "" : "hub-count-done",
      rows: lessonList.map(lessonReminderRow).join(""),
      empty: "אין שיעורים היום או מחר שממתינים לתזכורת.",
      footer: isIOS() && bulkCount
        ? `<button type="button" class="btn btn-wa btn-block hub-send-all" onclick="App.sendAllViaShortcut()">${icon("whatsapp")} ${lessonsToSend ? (bulkCount === 1 ? "שליחת התזכורת" : `שליחה לכל ה-${bulkCount} בבת אחת`) : (bulkCount === 1 ? "שליחה שוב" : `שליחה שוב לכל ה-${bulkCount}`)}</button>`
        : ""
    });

    const debtGroup = hubGroup({
      id: "hubMoneyTitle",
      title: "תשלומים פתוחים",
      count: debtors.length ? cur(totalOwed) : "הכול שולם",
      countClass: debtors.length ? "hub-count-due" : "hub-count-done",
      note: oldestAge >= 2 ? `${icon("warn", "ic-sub")} החוב הוותיק ביותר מחכה כבר ${debtAgeLabel(oldestAge)}` : "",
      // כרטיס תשלום מלא לכל תלמיד — פתיחה חושפת כל שיעור עם כפתור "סימון כשולם",
      // בדיוק כמו במסך כספים, כדי שאפשר לגבות ישירות מהתזכורות בלי לעבור מסך.
      body: debtors.length
        ? `<div class="payment-queue hub-payment-queue">${debtors.map(d => paymentAccountCard(d, "hub-payment-student")).join("")}</div>`
        : "",
      empty: "אין כרגע תשלומים פתוחים.",
      footer: `<button type="button" class="debt-summary-link" onclick="App.go('money')" aria-label="מעבר למסך כספים למעקב מלא">מעקב מלא במסך כספים ‹</button>`
    });

    const stats =
      (pending.length
        ? hubStat("due", pending.length, "לאישור")
        : "") +
      (lessonsToSend
        ? hubStat("live", lessonsToSend, "לתזכורת")
        : hubStat("ok", "", "תזכורות נשלחו")) +
      (totalOwed
        ? hubStat("due", cur(totalOwed), `לגבייה · ${debtors.length}`)
        : hubStat("ok", "", "אין חוב פתוח"));

    renderKeepFocus(el, `<section class="reminder-hub" aria-labelledby="hubTitle">
      <details class="hub-box"${hubOpen ? " open" : ""} ontoggle="App.setHubOpen(this.open)">
        <summary class="hub-summary">
          <span class="hub-lead"><h3 id="hubTitle">לטיפול</h3><span class="hub-chevron" aria-hidden="true">${icon("chevron")}</span></span>
          <span class="hub-stats">${stats}</span>
        </summary>
        <div class="hub-body">
          ${confirmGroup}
          ${lessonsGroup}
          ${debtGroup}
        </div>
      </details>
    </section>`);
  }

  // ========== כספים: מעבר בין תשלומים לסיכום ==========
  function applyMoneyTab() {
    document.querySelectorAll(".seg-btn[data-money]").forEach(b => {
      const active = b.dataset.money === moneyTab;
      b.classList.toggle("active", active);
      b.setAttribute("aria-pressed", String(active));
    });
    document.getElementById("money-payments").classList.toggle("hidden", moneyTab !== "payments");
    document.getElementById("money-income").classList.toggle("hidden", moneyTab !== "income");
    if (moneyTab === "income") drawChart();
  }
  function renderMoney() {
    if (moneyTab === "payments") renderPayments();
    else renderIncome();
    applyMoneyTab();
  }
  function setMoneyTab(tab) {
    moneyTab = tab;
    renderMoney();
  }

  // ========== תשלומים ==========
  // כל החייבים, מהחוב הגדול לקטן — מקור אחד ליומן, לסיכום ולמסך כספים
  function debtorList() {
    const today = todayStr();
    return students.map(student => {
      const unpaid = lessonIndex.unpaidForStudent(student.id);
      return {
        student,
        unpaid,
        owed: unpaid.reduce((sum, l) => sum + lessonPrice(l), 0),
        age: debtAgeWeeks(unpaid, today)
      };
    }).filter(item => item.unpaid.length).sort((a, b) => b.owed - a.owed);
  }

  // מי מהחייבים פתוח כרגע. הפירוט נבנה רק בפתיחה — סגור הוא אפס צמתי DOM,
  // והסט שורד רינדור מחדש כדי שסימון תשלום לא יסגור את הרשימה שעובדים בה.
  const openDebtors = new Set();
  function togglePaymentBox(box, studentId) {
    if (box.open) openDebtors.add(studentId); else openDebtors.delete(studentId);
    const list = box.querySelector(".payment-lessons");
    if (box.open && list && !list.children.length) {
      const student = studentById(studentId);
      if (student) list.innerHTML = paymentLessonRows(student);
    }
  }

  function paymentLessonRows(student) {
    return lessonIndex.unpaidForStudent(student.id).map(l => `
      <li class="payment-lesson">
        <div class="payment-lesson-info">
          <span class="payment-lesson-date">${icon("calendar", "ic-sub")} ${fmtDate(l.date)}</span>
          ${l.topic ? `<span class="payment-lesson-topic">${escapeHtml(l.topic)}</span>` : ""}
        </div>
        <strong class="payment-lesson-price">${cur(lessonPrice(l))}</strong>
        <button class="payment-mark" onclick="App.togglePaid('${l.id}')" aria-label="סימון השיעור של ${escapeHtml(student.name)} מ-${fmtDate(l.date)} בסך ${cur(lessonPrice(l))} כשולם">
          ${icon("check")} <span>סימון כשולם</span>
        </button>
      </li>`).join("");
  }

  // כרטיס חשבון תלמיד: מקופל לפירוט השיעורים שטרם שולמו, כל שיעור עם כפתור "סימון כשולם".
  // מקור אחד למסך כספים ולקבוצת "תשלומים פתוחים" שבמרכז התזכורות. idPrefix מבדיל בין
  // שני המופעים כדי שלא ייווצרו מזהי id כפולים כששני המסכים חיים יחד ב-DOM.
  function paymentAccountCard({ student, unpaid, owed, age }, idPrefix = "payment-student") {
    const open = openDebtors.has(student.id);
    const headingId = `${idPrefix}-${student.id}`;
    return `
      <article class="payment-account" aria-labelledby="${headingId}">
        <details class="payment-box"${open ? " open" : ""} ontoggle="App.togglePaymentBox(this, '${student.id}')">
          <summary class="payment-account-head">
            <span class="student-avatar payment-avatar" aria-hidden="true">${escapeHtml(initials(student.name))}</span>
            <span class="payment-account-copy">
              <h3 id="${headingId}">${escapeHtml(student.name)}</h3>
              <span>${unpaid.length === 1 ? "שיעור אחד ממתין" : `${unpaid.length} שיעורים ממתינים`}${debtAgeLabel(age) ? ` · <span class="debt-age${age >= 3 ? " debt-age-old" : ""}">מחכה כבר ${debtAgeLabel(age)}</span>` : ""}</span>
            </span>
            <span class="payment-account-total">
              <b>${cur(owed)}</b>
              <span class="payment-expand">${icon("chevron", "ic-sub")} פירוט</span>
            </span>
          </summary>
          <ul class="payment-lessons" aria-label="שיעורים שטרם שולמו">${open ? paymentLessonRows(student) : ""}</ul>
        </details>
        <footer class="payment-actions">
          ${payPhone(student)
            ? (waSent.has(debtSignature(student.id, unpaid))
              ? `<button class="btn btn-light" onclick="App.sendWhatsApp('${student.id}')">${icon("check")} ${sentAgoLabel(debtSignature(student.id, unpaid))} · שוב?</button>`
              : `<button class="btn btn-wa" onclick="App.sendWhatsApp('${student.id}')">${icon("whatsapp")} שליחת תזכורת</button>`)
            : `<button class="btn btn-light" onclick="App.openStudentForm('${student.id}')">הוספת מספר טלפון</button>`}
          <button class="btn btn-green" onclick="App.markAllPaid('${student.id}')">${icon("check")} סימון ${unpaid.length === 1 ? "השיעור" : "הכול"} כשולם</button>
        </footer>
      </article>`;
  }

  function renderPayments() {
    const el = document.getElementById("paymentsList");
    const paint = html => renderKeepFocus(el, html);
    if (!students.length) {
      paint(`<div class="empty">כדי לעקוב אחר תשלומים, צריך קודם להוסיף תלמיד ושיעור.</div>`);
      return;
    }
    const totalUnpaid = lessons.filter(lesson => lesson.done && !lesson.paid);
    const totalOwed = totalUnpaid.reduce((sum, lesson) => sum + lessonPrice(lesson), 0);
    const debtors = debtorList();

    // פירוט השיעורים מקופל: חשבון של מורה ותיקה הוא עשרות שורות לתלמיד, וכולן פרושות
    // היו אלפי צמתי DOM ורינדור של ~33ms בכל סימון תשלום. מה שצריך כדי להחליט —
    // שם, כמה, כמה כסף וכמה זמן זה מחכה — נשאר גלוי; הפירוט נפתח בלחיצה.
    const queue = debtors.length ? debtors.map(d => paymentAccountCard(d)).join("") : `
      <div class="payment-empty">
        <span class="payment-empty-icon">${icon("checkCircle")}</span>
        <div><h3>אין תשלומים פתוחים</h3><p>כל השיעורים שבוצעו מסומנים כשולמו.</p></div>
      </div>`;

    const settledStudents = students.length - debtors.length;
    paint(`
      <section class="payment-summary" aria-label="סיכום תשלומים פתוחים">
        <div class="payment-summary-main">
          <span>יתרה לגבייה</span>
          <strong>${cur(totalOwed)}</strong>
        </div>
        <div class="payment-summary-meta">
          <span>${icon("note")} <b>${totalUnpaid.length}</b> ${totalUnpaid.length === 1 ? "שיעור פתוח" : "שיעורים פתוחים"}</span>
          <span>${icon("checkCircle")} <b>${settledStudents}</b> ללא חוב</span>
        </div>
      </section>
      <div class="payment-queue-head">
        <h3>ממתינים לטיפול</h3>
        <span>${debtors.length === 0 ? "הכול מעודכן" : debtors.length === 1 ? "תלמיד אחד" : `${debtors.length} תלמידים`}</span>
      </div>
      <div class="payment-queue">${queue}</div>`);
  }

  // "שבוע" / "שבועיים" / "X שבועות" — תווית גיל חוב; ריק כשהחוב בן פחות משבוע
  function debtAgeLabel(weeks) {
    if (weeks < 1) return "";
    return weeks === 1 ? "שבוע" : weeks === 2 ? "שבועיים" : `${weeks} שבועות`;
  }

  function togglePaid(id, showUndo = true) {
    const l = lessons.find(x => x.id === id);
    if (!l) return;
    l.paid = !l.paid;
    if (l.paid) l.paidAt = todayStr(); else delete l.paidAt;
    if (!save()) { render(); return; }
    render();
    toast(l.paid ? "סומן כשולם" : "בוטל סימון התשלום", "ok", showUndo ? {
      label: "ביטול",
      run: () => togglePaid(id, false)
    } : null);
  }

  async function markAllPaid(studentId) {
    const unpaid = [...lessonIndex.unpaidForStudent(studentId)];
    if (!unpaid.length) return;
    if (!await askConfirmation(unpaid.length === 1 ? "לסמן שיעור אחד כשולם?" : `לסמן ${unpaid.length} שיעורים כשולמו?`, "סימון כשולם")) return;
    const paidAt = todayStr();
    unpaid.forEach(l => { l.paid = true; l.paidAt = paidAt; });
    if (!save()) { render(); return; }
    render();
    toast("כל השיעורים סומנו כשולמו", "ok", {
      label: "ביטול",
      run: () => {
        const ids = new Set(unpaid.map(lesson => lesson.id));
        lessons.filter(lesson => ids.has(lesson.id)).forEach(lesson => { lesson.paid = false; delete lesson.paidAt; });
        if (save()) render();
      }
    });
  }

  // ----- וואטסאפ: הודעה מוכנה + קישור לשליחה בלחיצה -----
  // פרטי תשלום (קישור ביט/פייבוקס או מספר להעברה) שנדבקים לסוף הודעת גבייה
  const payInfoLine = () => settings.payInfo ? `\n\nלתשלום: ${settings.payInfo}` : "";

  // פתיחת וואטסאפ עם הודעה מוכנה. בטלפון מנווטים באותו הקשר (whatsapp:// / intent://): הדפדפן
  // מעביר לוואטסאפ והדף נשאר בדיוק איפה שהיה. window.open(wa.me) פתח חלון דפדפן מעל האפליקציה
  // המותקנת, שנשאר לבן אחרי החזרה. בדסקטופ טאב חדש הוא ההתנהגות הרצויה.
  // ponytail: באייפון מניחים שוואטסאפ מותקן — בלי fallback (בלעדיו iOS מציג "כתובת לא תקינה").
  const isMobile = () => /Android/i.test(navigator.userAgent) || isIOS();
  function waOpen(rawPhone, msg) {
    if (!normalizePhone(rawPhone)) { toast("לתלמיד אין מספר טלפון. אפשר להוסיף אותו במסך התלמידים.", "err"); return false; }
    const links = whatsappLinks(rawPhone, msg);
    if (!isMobile()) { window.open(links.web, "_blank", "noopener"); return true; }
    // אנדרואיד: intent:// עם fallback מובנה לאתר כשוואטסאפ לא מותקן — בלי טיימרים ובלי חלון נוסף
    location.href = /Android/i.test(navigator.userAgent) ? links.intent : links.scheme;
    return true;
  }

  // ----- מעקב "נשלח": איזו תזכורת וואטסאפ כבר יצאה ומתי (נשמר מקומית) -----
  // Map<חתימה, חותמת-זמן>. תמיכה לאחור: מערך חתימות ישן נטען עם זמן 0 (לא ידוע).
  const WA_SENT_KEY = "mt_wa_sent";
  function loadWaSent() {
    try {
      const raw = JSON.parse(localStorage.getItem(WA_SENT_KEY) || "[]");
      if (!Array.isArray(raw)) return new Map();
      return new Map(raw.map(v => Array.isArray(v) ? v : [v, 0]));
    } catch {
      return new Map();
    }
  }
  const waSent = loadWaSent();
  // "נשלח לפני N ימים" — לתת למורה לדעת אם כדאי לשלוח שוב
  function sentAgoLabel(signature) {
    const ts = waSent.get(signature);
    if (!ts) return "נשלח";
    const days = Math.floor((Date.now() - ts) / 86400000);
    if (days <= 0) return "נשלח היום";
    if (days === 1) return "נשלח אתמול";
    return days === 2 ? "נשלח לפני יומיים" : `נשלח לפני ${days} ימים`;
  }
  // חתימת חוב: משתנה כשהחוב משתנה — תזכורת שנשלחה על חוב ישן לא חוסמת חוב חדש
  const debtSignature = (studentId, unpaid) =>
    `paydebt:${studentId}:${unpaid.length}:${unpaid.reduce((sum, l) => sum + lessonPrice(l), 0)}`;
  function rememberWaSent(signature) {
    waSent.set(signature, Date.now());
    const activeSignatures = new Set(lessons.map(reminderSignature));
    for (const s of students) {
      const unpaid = lessonIndex.unpaidForStudent(s.id);
      if (unpaid.length) activeSignatures.add(debtSignature(s.id, unpaid));
    }
    for (const key of [...waSent.keys()]) {
      if (!activeSignatures.has(key)) waSent.delete(key);
    }
    try { localStorage.setItem(WA_SENT_KEY, JSON.stringify([...waSent])); }
    catch (error) { console.warn("Could not persist WhatsApp reminder history", error); }
  }

  // תזכורת תשלום מוכנה לשליחה. מחזירה true רק אם וואטסאפ באמת נפתח — התור מסתמך על זה.
  function sendWhatsApp(studentId) {
    const s = studentById(studentId);
    if (!s) return false;
    const unpaid = lessonIndex.unpaidForStudent(studentId);
    const owed = unpaid.reduce((sum, l) => sum + lessonPrice(l), 0);
    const msg = (settings.payMessage
      ? fillTemplate(settings.payMessage, { הורה: s.parentName, תלמיד: s.name, שיעורים: unpaid.length, סכום: `${owed} ${settings.currency}` })
      : `${hi(payToStudent(s) ? s.name : s.parentName)}\n` +
        `תזכורת קטנה לגבי התשלום על ${unpaid.length === 1 ? "השיעור" : "השיעורים"}${payToStudent(s) ? "" : ` של ${first(s.name)}`}: ` +
        `${unpaid.length === 1 ? "שיעור אחד" : `${unpaid.length} שיעורים`}, סה״כ ${owed} ${settings.currency}.`) +
      payInfoLine() + `\n\nתודה!`;
    if (!unpaid.length || !waOpen(payPhone(s), msg)) return false;
    rememberWaSent(debtSignature(studentId, unpaid));
    render();
    return true;
  }

  // קבלה/ריכוז חודשי לשליחה להורה: שיעורים שבוצעו החודש + סכום ומצב תשלום
  // פתיחת צ'אט וואטסאפ בלי הודעה מוכנה — לתלמיד בלי חוב
  function openWhatsAppChat(studentId) {
    const s = studentById(studentId);
    if (!s) return;
    const phone = s.phone || s.studentPhone;
    if (!phone) { toast("לתלמיד אין מספר טלפון. אפשר להוסיף אותו במסך התלמידים.", "err"); return; }
    waOpen(phone, "");
  }

  function sendReceipt(studentId) {
    const s = studentById(studentId);
    if (!s) return;
    const mkey = monthKey(new Date());
    const monthLessons = lessonIndex.forStudent(studentId)
      .filter(l => l.done && l.date.startsWith(mkey))
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    if (!monthLessons.length) { toast("אין שיעורים שבוצעו החודש", "err"); return; }
    const total = monthLessons.reduce((sum, l) => sum + lessonPrice(l), 0);
    const paid = monthLessons.filter(l => l.paid).reduce((sum, l) => sum + lessonPrice(l), 0);
    const monthName = new Date().toLocaleDateString("he-IL", { month: "long", year: "numeric" });
    const lines = monthLessons.map(l => `• ${fmtDate(l.date)}${l.topic ? ` – ${l.topic}` : ""} (${cur(lessonPrice(l))})`);
    const msg =
      `${hi(s.parentName)}\n` +
      `סיכום השיעורים של ${first(s.name)} ב${monthName}:\n` +
      `${lines.join("\n")}\n\n` +
      `סה״כ ${monthLessons.length} ${monthLessons.length === 1 ? "שיעור" : "שיעורים"} · ${cur(total)}` +
      (paid < total ? `\nשולם ${cur(paid)} · נשאר לתשלום ${cur(total - paid)}` + payInfoLine() : `\nהכול שולם, תודה!`);
    waOpen(payPhone(s), msg);
  }

  // תזכורת שיעור מוכנה לשליחה לתלמיד/הורה
  // מחזירה true רק אם וואטסאפ באמת נפתח — התור מעל מסתמך על זה
  function sendLessonReminder(lessonId) {
    const l = lessons.find(x => x.id === lessonId);
    if (!l) return false;
    const s = studentById(l.studentId);
    if (!s) return false;
    if (!waOpen(reminderPhone(s), lessonReminderText(l, s))) return false;
    rememberWaSent(reminderSignature(l));
    render();
    return true;
  }

  // נוסח ההודעות: כמו שמורה כותב בוואטסאפ — קצר, חם, בלי "בסך" ובלי תאריך בסוגריים.
  // ניטרלי במגדר (מורה או מורה) — "רק להזכיר", "רק לכתוב לי".
  // בהודעה פונים בשם הפרטי בלבד — "היי איתי", לא "היי איתי לוי"
  const first = name => String(name || "").trim().split(/\s+/)[0];
  const hi = name => first(name) ? `היי ${first(name)},` : "היי,";
  // יום בהודעה: "היום", "מחר", "ביום שלישי, 10.11". ref — היום שממנו נמדד (הודעה אוטומטית נכתבת מראש)
  function msgDay(dateStr, ref = new Date()) {
    const d = new Date(dateStr + "T00:00");
    const t = new Date(ref); t.setHours(0, 0, 0, 0);
    const diff = Math.round((d - t) / 86400000);
    if (diff === 0) return "היום";
    if (diff === 1) return "מחר";
    return `ב${d.toLocaleDateString("he-IL", { weekday: "long" })}, ${d.getDate()}.${d.getMonth() + 1}`;
  }

  function lessonReminderText(l, s, when = msgDay(l.date)) {
    const toStudent = !!s.studentPhone;
    if (settings.lessonMessage) {
      return fillTemplate(settings.lessonMessage, { שם: toStudent ? s.name : s.parentName, תלמיד: s.name, הורה: s.parentName, יום: when, שעה: l.time, נושא: l.topic });
    }
    return (toStudent
      ? `${hi(s.name)}\nרק להזכיר — נתראה ${when} ב-${l.time}.`
      : `${hi(s.parentName)}\nרק להזכיר — ל${first(s.name)} יש שיעור ${when} ב-${l.time}.`) +
      (l.topic ? `\nנעבוד על ${l.topic}.` : "") +
      `\nאם משהו משתנה, רק לכתוב לי.`;
  }

  // שליחה לכולם באייפון: וואטסאפ לא נותן לאתר לשלוח לבד, אבל קיצור דרך של אפל כן. האפליקציה
  // מעבירה לקיצור את כל התזכורות שממתינות בבת אחת, והוא שולח אותן בוואטסאפ אחת אחרי השנייה.
  // שום דבר לא עובר דרך שרת. ponytail: מסמנים "נשלח" ברגע ההעברה — לקיצור אין דרך לדווח חזרה
  // ל-PWA (x-success נפתח בספארי, לא באפליקציה המותקנת). מה שנכשל נשלח שוב מהשורה ("שוב").
  // שם באנגלית: שם בעברית לא נמצא באייפון (כיווניות/הקלדה/קידוד) — "Shortcut not found"
  const SHORTCUT_NAME = "TutorSend";
  // כשהשליחה האוטומטית פעילה, "שליחה לכולם" עובדת דרך TutorAuto — אותו קיצור של האוטומציות,
  // כך שאין קיצור שני להתקין (TutorSend שלא הותקן = "לא נמצא"): ההודעות עולות לשרת עם חלון
  // של "עכשיו" ו-TutorAuto מושך אותן. בלי שליחה אוטומטית — TutorSend עם הרשימה בקישור, כמו קודם.
  let waNowItems = [];
  let sendingAll = false;
  async function sendAllViaShortcut() {
    if (sendingAll) return; // לחיצה כפולה בזמן הסנכרון
    const list = bulkLessons();
    if (!list.length) { toast("אין שיעורים קרובים עם מספר טלפון", "err"); return; }
    if (settings.waAuto) {
      const now = Date.now();
      // תזכורת רגילה = אותו מזהה כמו תזכורת הבוקר האוטומטית (d:...), כך שהשרת שולח לכל שיעור פעם אחת:
      // מה שהבוקר כבר שלח לא יוצא שוב, ומה שנשלח עכשיו לא יוצא שוב בבוקר. "שליחה שוב" — מזהה חדש בכוונה.
      const again = !pendingLessons().length;
      waNowItems = list.map((l, i) => {
        const s = studentById(l.studentId);
        const id = again ? `n:${now}:${i}` : `d:${l.id}:${l.date}:${l.time}`;
        return { id, after: now - 60e3, until: now + 20 * 60e3, phone: waPhone(reminderPhone(s)), text: lessonReminderText(l, s) };
      });
      // קודם השרת, אחר כך הקיצור — אחרת הקיצור עלול למשוך לפני שההודעות הגיעו
      sendingAll = true;
      let ok = false;
      try { ok = await trySyncPush(); } finally { sendingAll = false; }
      if (!ok) { waNowItems = []; toast("אין חיבור לשרת. אפשר לנסות שוב.", "err"); return; }
      location.href = `shortcuts://run-shortcut?name=${encodeURIComponent(AUTO_SHORTCUT)}`;
    } else {
      const items = list.map(l => {
        const s = studentById(l.studentId);
        // name = מי שמקבל את ההודעה (כמו {שם}), לחיפוש באנשי הקשר אם וואטסאפ לא מקבל מספר
        const name = s.studentPhone ? s.name : (s.parentName || s.name);
        return { name, phone: `+${normalizePhone(reminderPhone(s))}`, text: lessonReminderText(l, s) };
      });
      location.href = shortcutRunUrl(SHORTCUT_NAME, items);
    }
    const signatures = list.map(reminderSignature);
    signatures.forEach(rememberWaSent);
    render();
    // קיצור חסר/שגוי לא מדווח חזרה — "לא נשלחו" מחזיר את כולם לתור
    toast(signatures.length === 1 ? "תזכורת אחת הועברה לקיצור הדרך" : `${signatures.length} תזכורות הועברו לקיצור הדרך`, "ok", {
      label: "סימון כלא נשלחו",
      run: () => {
        signatures.forEach(sig => waSent.delete(sig));
        try { localStorage.setItem(WA_SENT_KEY, JSON.stringify([...waSent])); } catch { /* לא קריטי */ }
        render();
      }
    }, 15000);
  }

  // ----- שליחה אוטומטית (קיצור TutorAuto + אוטומציות 10:00/20:00 באייפון) -----
  // מפתח סודי במכשיר הזה — הקישור שהקיצור מושך ממנו. נוצר רק כשמפעילים.
  // ponytail: מפתח לכל מכשיר; מחיקת נתוני הדפדפן = מפתח חדש = להדביק קישור חדש בקיצור.
  const WA_KEY_STORE = "mt_wa_key";
  const waKey = (create = false) => {
    try {
      let k = localStorage.getItem(WA_KEY_STORE);
      if (!k && create) { k = crypto.randomUUID(); localStorage.setItem(WA_KEY_STORE, k); }
      return k;
    } catch { return null; }
  };
  const waAutoUrl = () => `${PUSH_SERVER}/wa?key=${waKey(true)}`;
  const waPhone = raw => normalizePhone(raw) ? `+${normalizePhone(raw)}` : "";
  const AUTO_SHORTCUT = "TutorAuto";
  // התקנה כמו שעבדה: הקובץ החתום נפתח בספארי עצמו, שמציג "הוספת קיצור". מתוך האפליקציה המותקנת
  // הקישור מציג "ג'יבריש" (החלון לא מוריד קבצים) ו-shortcuts://import-shortcut דוחה כל קישור שאינו
  // iCloud. לכן: מעתיקים את הקישור האישי (הקיצור יבקש אותו) ופותחים את הקובץ בספארי (x-safari-, iOS 17+).
  // דרך השרת — שם הקובץ נשלח כהורדה (GitHub Pages שולח בלי Content-Disposition וספארי מציג "ג'יבריש")
  const shortcutFileUrl = name => `${PUSH_SERVER}/shortcut/${name}`;
  async function installAutoShortcut() {
    try { await navigator.clipboard.writeText(waAutoUrl()); } catch { /* בלי הרשאה — מעתיקים בשלב 1 */ }
    toast("הקישור האישי הועתק. בספארי: \"הוספת קיצור\" ומדביקים אותו כשהוא מבקש.", "ok");
    setTimeout(() => { location.href = `x-safari-${shortcutFileUrl(AUTO_SHORTCUT)}`; }, 600);
  }

  const autoTexts = {
    daily: (l, s) => ({ phone: waPhone(reminderPhone(s)), text: lessonReminderText(l, s, msgDay(l.date, new Date(`${l.date}T12:00`))) }),
    pay: (l, s) => {
      const price = lessonPrice(l);
      if (!price || settings.payReminderMode === "off") return null;
      const amount = `${price} ${settings.currency}`;
      const text = (settings.payMessage
        ? fillTemplate(settings.payMessage, { הורה: s.parentName, תלמיד: s.name, שיעורים: 1, סכום: amount })
        : payToStudent(s)
          ? `${hi(s.name)}\nתודה על השיעור 🙂\nהתשלום הפעם: ${amount}.`
          : `${hi(s.parentName)}\nתודה על השיעור עם ${first(s.name)} 🙂\nהתשלום הפעם: ${amount}.`) +
        payInfoLine() + `\n\nאם כבר שילמתם — אפשר להתעלם.`;
      // להורה; תלמיד בלי טלפון הורה (בוגר) — אליו
      return { phone: waPhone(s.phone || s.studentPhone), text };
    },
    weekly: (s, list, saturday) => {
      const toStudent = !!s.studentPhone;
      const name = toStudent ? s.name : s.parentName;
      const ref = new Date(`${saturday}T12:00`);
      const lines = list.map(l => `• ${msgDay(l.date, ref)} ב-${l.time}${l.topic ? ` · ${l.topic}` : ""}`);
      return {
        phone: waPhone(reminderPhone(s)),
        text: `${hi(name)}\n${toStudent ? "השיעורים שלך" : `השיעורים של ${first(s.name)}`} בשבוע הקרוב:\n${lines.join("\n")}\nנתראה!`
      };
    }
  };

  // מה נשלח לשרת בסנכרון: כבוי עם מפתח קיים — רשימה ריקה (מנקה את השרת); כבוי בלי מפתח — כלום
  function waAutoPayload() {
    if (!settings.waAuto) { const key = waKey(); return key ? { key, items: [] } : undefined; }
    const times = { daily: settings.autoDaily, weekDay: settings.autoWeekDay, weekly: settings.autoWeekly };
    const now = Date.now();
    const items = automationItems({ lessons, studentsById: lessonIndex.studentsById, now, texts: autoTexts, times });
    // "עכשיו" קודם: השרת חותך ב-500 לפי הסדר, ושליחה ידנית לא אמורה ליפול בחיתוך
    return { key: waKey(true), items: [...waNowItems.filter(i => i.until > now), ...items] };
  }

  // מה הקיצור עשה בפועל (מהשרת, קריאה בלבד): מתי רץ לאחרונה ואילו הודעות כבר נמסרו —
  // כדי שמרכז התזכורות לא יציע לשלוח שוב ידנית, ושיהיה ברור כשהקיצור לא רץ או מחובר לקישור ישן
  let waStatus = null;
  let waStatusAt = 0;
  async function loadWaStatus() {
    const key = waKey();
    if (!settings.waAuto || !key || Date.now() - waStatusAt < 20e3) return;
    waStatusAt = Date.now();
    try {
      const res = await fetch(`${PUSH_SERVER}/wa/status?key=${key}`, { cache: "no-store" });
      if (!res.ok) return;
      const s = await res.json();
      waStatus = { lastRun: s.lastRun, sent: new Set(s.sent) };
      render();
    } catch { /* בלי רשת — בלי סטטוס */ }
  }
  const autoSent = l => !!waStatus?.sent.has(`d:${reminderSignature(l)}`);

  function waRunStatusHtml() {
    if (!waStatus) return "";
    const r = waStatus.lastRun;
    const when = at => new Date(at).toLocaleString("he-IL", { weekday: "short", hour: "2-digit", minute: "2-digit" });
    if (!r) {
      const hhmm = new Date().toTimeString().slice(0, 5);
      const next = autoRunTimes().find(t => t > hhmm) || autoRunTimes()[0];
      return `<p class="push-status warn">עוד אין ריצה של הקיצור עם הקישור הזה. אחרי הריצה הבאה (${next}) יופיע כאן אישור. אם לא יופיע — הקישור בקיצור ישן: מעתיקים אותו מחדש (שלב 1 למטה).</p>`;
    }
    if (Date.now() - r.at > 26 * 3600e3) {
      return `<p class="push-status err">הקיצור לא רץ מאז ${when(r.at)}. כדאי לבדוק באייפון שהאוטומציות פעילות ושהקישור בקיצור עדכני.</p>`;
    }
    return `<p class="push-status ok">✓ הקיצור רץ לאחרונה ${when(r.at)} · ${r.n > 1 ? `נשלחו ${r.n} הודעות` : r.n ? "נשלחה הודעה אחת" : "לא היה מה לשלוח"}</p>`;
  }

  function setWaAuto(on) {
    settings.waAuto = !!on;
    if (!saveSettings()) { render(); return; }
    render();
    // מאשרים רק אחרי שהשרת עודכן — כיבוי שלא הגיע לשרת עדיין ישלח
    trySyncPush().then(ok => ok
      ? toast(on ? "השליחה האוטומטית הופעלה" : "השליחה האוטומטית כובתה", "ok")
      : toast("לא ניתן לעדכן את השרת. כדאי לבדוק את החיבור לאינטרנט ולנסות שוב.", "err"));
  }

  const WEEKDAYS = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];
  // השעות שצריך אוטומציה "שעה ביום" לכל אחת (השבועי רץ רק ביום שלו, אבל אוטומציה יומית בשעה הזו לא מזיקה)
  // הודעת התשלום מוכנה בשרת ברגע שהשיעור נגמר, אבל יוצאת רק כשהקיצור רץ — ואוטומציה באייפון רצה
  // בשעה קבועה. לכן אוטומציה לכל שעת סיום של שיעור בשבוע הקרוב (+2 דק', שהאוטומציה לא תקדים את הסוף).
  // ponytail: שינוי בלו"ז = שעות חדשות; הרשימה בהגדרות מתעדכנת לבד, את האוטומציות מעדכנים ידנית.
  const lessonEndRunTimes = () => {
    if (settings.payReminderMode === "off") return [];
    const today = todayStr(), weekEnd = ymd(new Date(Date.now() + 7 * 86400e3));
    return [...new Set(lessons.filter(l => !l.done && l.date >= today && l.date <= weekEnd)
      .map(l => addMinutes(l.time, (Number(l.duration) || 60) + 2)))].sort();
  };
  const autoRunTimes = () => [...new Set([settings.autoDaily, ...lessonEndRunTimes(), settings.autoWeekly])].sort();

  function waAutoSettingsHtml() {
    const row = (id, label, sub, control) => `<div class="setting-row">
        <div><label class="setting-label" for="${id}">${label}</label>${sub ? `<div class="setting-sub">${sub}</div>` : ""}</div>${control}</div>`;
    const timeInput = (id, key) => `<input type="time" id="${id}" value="${settings[key]}" onblur="App.updateSetting('${key}', this.value)">`;
    const payOff = settings.payReminderMode === "off";
    return `<div class="settings-panel">
      <div class="setting-row">
        <div><label class="setting-label" for="set-waauto">שליחה אוטומטית</label><div class="setting-sub">האייפון שולח לבד בוואטסאפ בשעות שבחרת — בלי לגעת בטלפון</div></div>
        <label class="setting-inline"><input type="checkbox" id="set-waauto" ${settings.waAuto ? "checked" : ""} onchange="App.setWaAuto(this.checked)"> ${settings.waAuto ? "פעיל" : "כבוי"}</label>
      </div>
      ${settings.waAuto ? `
      ${waRunStatusHtml()}
      ${row("set-auto-daily", "תזכורת לשיעורי היום", "לכל תלמיד שיש לו שיעור באותו יום", timeInput("set-auto-daily", "autoDaily"))}
      ${row("set-auto-pay", "הודעת תשלום להורה", payOff
        ? "כבוי — \"תזכורת תשלום להורה\" כבויה בהתראות"
        : "נשלחת להורה מיד בסוף השיעור, אם לא סומן כשולם — עם פרטי התשלום ו\"אם כבר שילמתם — אפשר להתעלם\"", `<span class="setting-inline">בסוף השיעור</span>`)}
      ${row("set-auto-weekday", "סיכום השבוע הקרוב", "הודעה אחת לכל תלמיד עם השיעורים של 7 הימים הבאים",
        `<div class="setting-inline"><select id="set-auto-weekday" onchange="App.updateSetting('autoWeekDay', this.value)" aria-label="יום הסיכום השבועי">
          ${WEEKDAYS.map((d, i) => `<option value="${i}" ${settings.autoWeekDay === i ? "selected" : ""}>${d}</option>`).join("")}
        </select>${timeInput("set-auto-weekly", "autoWeekly")}</div>`)}
      <details class="shortcut-help" open>
        <summary class="setting-label">הגדרה חד-פעמית באייפון</summary>
        <ol class="setting-sub">
          <li><button type="button" class="btn btn-wa" onclick="App.installAutoShortcut()">${icon("whatsapp")} התקנת קיצור ${AUTO_SHORTCUT}</button> — מעתיק את הקישור האישי שלך ופותח את הקיצור בספארי ← "הוספת קיצור" <span dir="ltr">(Add Shortcut)</span> ← כשהוא מבקש קישור, מדביקים. הקישור הוא המפתח שלך — לא לשתף.
            <div class="setting-sub">ספארי לא נפתח? <button type="button" class="btn btn-light" onclick="App.copyWaAutoUrl()">העתקת הקישור האישי</button> ואז בספארי פותחים את <span dir="ltr">${shortcutFileUrl(AUTO_SHORTCUT).replace(/^https?:\/\//, "")}</span></div>
          </li>
          <li>אם ההתקנה לא הצליחה — <details class="shortcut-manual"><summary>בונים את הקיצור ידנית (כ-3 דקות)</summary> בקיצורים ← ‏+ ← שם: <b dir="ltr">${AUTO_SHORTCUT}</b>. מוסיפים פעולות דרך שורת החיפוש:
            <ol class="shortcut-build">
              <li>חיפוש <b>URL</b> ← "קבלת תוכן של URL" <span dir="ltr">(Get Contents of URL)</span> ← בשדה הכתובת מדביקים את הקישור שהעתקת.</li>
              <li>חיפוש <b>מילון</b> ← "קבלת מילון מקלט" <span dir="ltr">(Get Dictionary from Input)</span>.</li>
              <li>חיפוש <b>חזר</b> ← "חזרה עם כל אחד" <span dir="ltr">(Repeat with Each)</span>. שלוש הפעולות הבאות נכנסות בתוך החזרה:</li>
              <li>"קבלת ערך מילון" <span dir="ltr">(Get Dictionary Value)</span> ← מפתח <b dir="ltr">phone</b>, במילון: "פריט חזרה" <span dir="ltr">(Repeat Item)</span>.</li>
              <li>שוב "קבלת ערך מילון" ← מפתח <b dir="ltr">text</b>, במילון: "פריט חזרה".</li>
              <li>חיפוש <b>WhatsApp</b> ← "שליחת הודעה" ← ההודעה: ערך המילון של <b dir="ltr">text</b>, הנמען: ערך המילון של <b dir="ltr">phone</b> ← בחץ של הפעולה מכבים "הצגה בעת הרצה" <span dir="ltr">(Show When Run)</span>.</li>
            </ol></details>
          </li>
          <li><button type="button" class="btn btn-light" onclick="App.testAutoShortcut()">בדיקה שהקיצור נמצא</button> — אם מופיע "לא נמצא": בקיצורים, לחיצה ארוכה על הקיצור ← "שינוי שם" ← <b dir="ltr">${AUTO_SHORTCUT}</b> בדיוק (בלי "1" בסוף). קיצור כפול מהתקנה קודמת — למחוק.</li>
          <li>בקיצורים ← "אוטומציה" ← ‏+ ← "שעה ביום" ← בוחרים שעה, "כל יום" ← "הרצה מיידית" ← "הבא" ← ${AUTO_SHORTCUT}.</li>
          <li>אוטומציה כזו לכל אחת מהשעות:
            <ul class="shortcut-build">
              <li><b>${settings.autoDaily}</b> — תזכורת לתלמידים שיש להם שיעור באותו יום</li>
              ${lessonEndRunTimes().length ? `<li><b dir="ltr">${lessonEndRunTimes().join(" · ")}</b> — סוף השיעורים שלך: הודעת תשלום להורה</li>` : ""}
              <li><b>${settings.autoWeekly}</b> — סיכום שבועי (נשלח רק ב${WEEKDAYS[settings.autoWeekDay]})</li>
            </ul>
            בכל ריצה נשלח רק מה שהגיע זמנו, ולכל אחד פעם אחת. ביום בלי שיעורים לא נשלח כלום. כדאי לכבות בכל אוטומציה "התראה בעת הרצה" <span dir="ltr">(Notify When Run)</span>.</li>
        </ol>
        <p class="setting-sub">שינית שעה כאן? לעדכן גם את האוטומציה באייפון. הודעה שלא נשלחה (למשל טלפון נעול) לא נשלחת שוב לבד — שולחים אותה ידנית ממרכז התזכורות.</p>
      </details>` : ""}
    </div>`;
  }

  // מריץ את TutorAuto בלי כלום לשלוח: אם השם לא תואם, האייפון מציג "לא נמצא" — בדיקה בלי תופעות לוואי
  function testAutoShortcut() {
    location.href = `shortcuts://run-shortcut?name=${encodeURIComponent(AUTO_SHORTCUT)}`;
  }

  async function copyWaAutoUrl() {
    try { await navigator.clipboard.writeText(waAutoUrl()); toast("הקישור הועתק", "ok"); }
    catch { prompt("העתקת הקישור:", waAutoUrl()); }
  }

  // מה שתיבת העריכה בהגדרות מציגה כשאין תבנית שמורה. שמירה בלי שינוי (או תיבה ריקה) חוזרת
  // להודעה המובנית, שיודעת יותר מתבנית: יחיד/רבים בחוב, ושורת נושא רק כשיש נושא.
  const MESSAGE_DEFAULTS = {
    payMessage: `היי {הורה},\nתזכורת קטנה לגבי התשלום על השיעורים של {תלמיד}. סה״כ לתשלום: {סכום}.`,
    lessonMessage: `היי {שם},\nרק להזכיר — יש שיעור {יום} ב-{שעה}.\nאם משהו משתנה, רק לכתוב לי.`,
    meetMessage: `היי {שם}, אפשר להיכנס לשיעור: {קישור}`
  };

  // ========== שיעורי אונליין (Google Meet) ==========
  // המחשב של בעל החשבון פותח את הפגישה בשעת השיעור ושולח את הקישור לתלמיד. השרת מזהה את החשבון;
  // אצל כל השאר השדה והכרטיס לא קיימים.
  const MEET_OWNER_KEY = "mt_meet_owner";
  let meetStatus = null; // התשובה האחרונה של השרת, ומתי הגיעה: { seen, last, failed, phones, at }
  const isMeetOwner = () => lsGet(MEET_OWNER_KEY) === "1";
  async function loadMeetStatus() {
    const uid = user?.uid;
    if (!uid) return;
    try {
      const r = await getMeet();
      if (user?.uid !== uid || ![200, 404].includes(r.status)) return; // תקלה לא משנה את מה שידוע
      const status = r.status === 200 ? { ...r.json, at: Date.now() } : null;
      meetStatus = status;
      lsSet(MEET_OWNER_KEY, status ? "1" : "");
      // הטלפון של בעל החשבון מקבל התראה כשקישור לא נשלח
      const sub = status && isMobile() && await currentSub();
      if (sub && (await putMeetDevice({ id: clientId(), sub: sub.toJSON() })).status === 200) status.phones ||= 1;
    } catch (error) { console.warn("Meet status failed", error); }
    if (activeViewName() === "settings") renderSettings();
  }
  // "" = השרת אמר שזה לא בעל החשבון. בלי רישום (לא היה חיבור בפתיחה הראשונה) שואלים שוב
  const refreshMeetStatus = () => { if (lsGet(MEET_OWNER_KEY) !== "") void loadMeetStatus(); };

  async function setMeetAuto(on) {
    settings.meetAuto = on;
    if (!saveSettings()) { render(); return; }
    render();
    // מאשרים רק אחרי שהחשבון עודכן: המחשב עובד לפיו, וכיבוי שלא הגיע לשם עדיין ישלח
    await syncAccount();
    if (syncState?.ok) toast(on ? "שיעורי האונליין הופעלו" : "שיעורי האונליין כובו", "ok");
    else toast("לא ניתן לעדכן את החשבון. כדאי לבדוק את החיבור לאינטרנט ולנסות שוב.", "err");
  }

  function meetSettingsHtml() {
    const on = settings.meetAuto === true;
    const lines = [
      ...(meetStatus ? meetLines(meetStatus, meetStatus.at) : []),
      ...(students.some(s => s.meetLink) ? [] : [["warn", "לאף תלמיד אין עדיין קישור Meet. מוסיפים אותו בכרטיס התלמיד."]])
    ];
    const noPhone = meetStatus?.phones !== 0 ? "" : `<div class="meet-phone"><p class="push-status err">אף טלפון לא מקבל התראה כשקישור לא נשלח.</p>${isMobile()
      ? `<button type="button" class="btn btn-light" onclick="App.enableNotifications()">${icon("bell")} הפעלת התראות</button>`
      : `<p class="setting-sub">פותחים את האפליקציה בטלפון ומפעילים שם התראות.</p>`}</div>`;
    const state = lines.map(([tone, text]) => `<p class="push-status ${tone}">${escapeHtml(text)}</p>`).join("") + noPhone;
    return `<div class="settings-panel">
      <div class="setting-row">
        <div><label class="setting-label" for="set-meetauto">שיעורי אונליין</label><div class="setting-sub">בשעת השיעור הקישור נשלח לתלמיד והפגישה נפתחת במחשב</div></div>
        <label class="setting-inline"><input type="checkbox" id="set-meetauto" ${on ? "checked" : ""} onchange="App.setMeetAuto(this.checked)"> ${on ? "פעיל" : "כבוי"}</label>
      </div>
      ${on && state ? `<div class="setting-row setting-row-wide meet-state">${state}</div>` : ""}
      ${on ? `<div class="setting-row setting-row-wide">
        <div><label class="setting-label" for="set-meetmsg">נוסח ההודעה</label><div class="setting-sub">אפשר לשלב: {שם} (מי שמקבל את ההודעה) {תלמיד} {הורה} {יום} {שעה} {נושא} {קישור}</div></div>
        <textarea id="set-meetmsg" rows="3" maxlength="1000" onchange="App.updateSetting('meetMessage', this.value)">${escapeHtml(settings.meetMessage || MESSAGE_DEFAULTS.meetMessage)}</textarea>
      </div>` : ""}
    </div>`;
  }

  // הגעה מהתראה על קישור שלא נשלח: ההודעה מוכנה, ונשאר ללחוץ. השיעור אולי נכתב במכשיר אחר,
  // לכן כשהוא לא נמצא כאן מחכים לסנכרון הראשון.
  let meetToOpen = null;
  function openMeetSend(key, synced = false) {
    const lesson = lessons.find(l => reminderSignature(l) === key), student = lesson && studentById(lesson.studentId);
    if (!lesson && !synced) { meetToOpen = key; return; }
    meetToOpen = null;
    if (!lesson) { toast(syncState?.ok ? "השיעור כבר לא ביומן" : "אין חיבור לחשבון, ולכן השיעור לא נמצא", "err"); return; }
    if (!student.meetLink) { toast(`אין קישור Meet בכרטיס של ${student.name}`, "err"); return; }
    openModal(`
      <div class="modal-title-block">
        <span class="modal-title-icon">${icon("send")}</span>
        <div><h3 id="modalTitle">שליחת הקישור ל${escapeHtml(student.name)}</h3><p>${dayLabelPlain(lesson.date)} בשעה ${fmtTime(lesson.time)}</p></div>
      </div>
      <p class="message-preview">${escapeHtml(meetText(lesson, student, settings.meetMessage))}</p>
      <div class="modal-actions"><button type="button" class="btn btn-wa btn-block" onclick="App.sendMeetLink('${lesson.id}')">${icon("whatsapp")} שליחה בוואטסאפ</button></div>`);
  }
  function sendMeetLink(lessonId) {
    const lesson = lessons.find(l => l.id === lessonId), student = lesson && studentById(lesson.studentId);
    if (student && waOpen(reminderPhone(student), meetText(lesson, student, settings.meetMessage))) closeModal();
  }

  // ========== גיבוי ושחזור ==========
  function exportData() {
    const data = { ...createSnapshot(students, lessons, settings), exportedAt: new Date().toISOString() };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `גיבוי-המורה-שלי-${todayStr()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    try { localStorage.setItem(BACKUP_STAMP_KEY, String(Date.now())); } catch { /* לא קריטי */ }
    toast("הגיבוי הורד", "ok");
    render();
  }

  // תזכורת גיבוי: הנתונים חיים רק במכשיר — אחרי שבועיים בלי גיבוי מציעים אחד בלחיצה
  const BACKUP_STAMP_KEY = "mt_last_backup";
  function renderBackupNudge() {
    const el = document.getElementById("backupNudge");
    if (!el) return;
    if (isDemo()) {
      el.innerHTML = `<div class="backup-nudge demo-nudge">${icon("info")}
          <div><strong>מצב ניסיון עם נתוני דוגמה</strong><span>אפשר ללחוץ על הכול. שום דבר לא נשמר ולא נשלח.</span></div>
          <button class="btn btn-primary" onclick="App.endDemo()">מתחילים באמת</button>
        </div>`;
      return;
    }
    const hasData = students.length || lessons.length;
    // גיבוי ענן פעיל — התזכורת היחידה היא לשמור את קוד השחזור (בלעדיו הגיבוי לא שווה כלום)
    if (hasData && cloudCode() && lsGet(CLOUD_SAVED_KEY) !== "1") {
      el.innerHTML = `<div class="backup-nudge">${icon("warn")}
          <div><strong>קוד השחזור עוד לא נשמר</strong><span>הנתונים מגובים בענן. בלי הקוד אי אפשר לשחזר אותם.</span></div>
          <button class="btn btn-light" onclick="App.shareCloudCode()">שמירת הקוד</button>
        </div>`;
      return;
    }
    if (lsJson(CLOUD_STATE_KEY)?.state === "ok") { el.innerHTML = ""; return; }
    const last = Number(localStorage.getItem(BACKUP_STAMP_KEY)) || 0;
    const stale = Date.now() - last > 14 * 24 * 60 * 60 * 1000;
    el.innerHTML = stale && hasData
      ? `<div class="backup-nudge">${icon("warn")}
          <div><strong>${last ? "עברו יותר משבועיים מהגיבוי האחרון" : "עוד לא נעשה גיבוי"}</strong><span>הנתונים שמורים רק במכשיר הזה.</span></div>
          <button class="btn btn-light" onclick="App.exportData()">גיבוי עכשיו</button>
        </div>`
      : "";
  }

  function importData(event) {
    const file = event.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async e => {
      try {
        const data = parseBackup(JSON.parse(e.target.result));
        if (!await askConfirmation("השחזור יחליף את כל התלמידים, השיעורים וההגדרות הקיימים.", "שחזור מגיבוי")) { event.target.value = ""; return; }
        students = data.students;
        lessons = data.lessons;
        settings = data.settings;
        if (!save()) { render(); return; }
        applyTheme(); render();
        toast("השחזור הושלם בהצלחה", "ok");
      } catch (err) {
        toast("הקובץ אינו קובץ גיבוי תקין.", "err");
      }
      event.target.value = "";
    };
    reader.readAsText(file);
  }

  // ========== גיבוי ענן אוטומטי ==========
  // כל שמירה מגובה מוצפנת לשרת כמה שניות אחריה. הגיבוי רק מעלה; שחזור — רק כשמבקשים, עם אישור.
  // שלא יאבד מידע: נתונים ריקים לא מועלים (מחיקה/מכשיר חדש לא דורסים גיבוי מלא), מכשיר חדש מקבל
  // קוד חדש = מקום חדש בשרת, השרת שומר גם את גרסת היום הקודם, ושחזור שומר בצד את מה שהיה במכשיר.
  // ponytail: שני מכשירים עם אותו קוד — השמירה האחרונה גוברת (אין מיזוג).
  const CLOUD_CODE_KEY = "mt_cloud_code";
  const CLOUD_SAVED_KEY = "mt_cloud_code_saved"; // המורה שמרה את הקוד (שיתוף/העתקה)
  const CLOUD_STATE_KEY = "mt_cloud_state";      // { state: ok|fail, at, sum }
  const BEFORE_RESTORE_KEY = "mt_before_restore"; // מה שהיה במכשיר לפני השחזור האחרון מהענן
  const lsGet = k => { try { return localStorage.getItem(k); } catch { return null; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); return true; } catch { return false; } };
  const lsJson = k => { try { return JSON.parse(lsGet(k)) || null; } catch { return null; } };
  function cloudCode(create = false) {
    let code = lsGet(CLOUD_CODE_KEY);
    if (!code && create) { code = newCode(); lsSet(CLOUD_CODE_KEY, code); }
    return code;
  }
  let cloudTimer = null;
  function scheduleCloudBackup(delay = 4000) {
    clearTimeout(cloudTimer);
    cloudTimer = setTimeout(() => void backupToCloud(), delay);
  }
  async function backupToCloud() {
    if (isDemo()) return;
    const snap = lastSavedState;
    if (!snap.students.length && !snap.lessons.length) return;
    const code = cloudCode(true);
    const value = { ...snap, waKey: waKey() }; // גם הקישור של קיצור הדרך חוזר בשחזור
    const sum = await fingerprint(code + JSON.stringify(value));
    const last = lsJson(CLOUD_STATE_KEY);
    if (last?.state === "ok" && last.sum === sum) return;
    try {
      lsSet(CLOUD_STATE_KEY, JSON.stringify({ state: "ok", at: await cloudSave(code, value), sum }));
    } catch (error) {
      console.warn("Cloud backup failed", error);
      lsSet(CLOUD_STATE_KEY, JSON.stringify({ state: "fail", at: Date.now() }));
    }
    if (activeViewName() === "settings") renderSettings();
    renderBackupNudge();
  }

  function cloudBackupHtml() {
    const code = cloudCode();
    const s = lsJson(CLOUD_STATE_KEY);
    const when = at => new Date(at).toLocaleString("he-IL", { day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" });
    const status = !code ? `<p class="push-status warn">הגיבוי יתחיל אחרי שמוסיפים תלמיד.</p>`
      : s?.state === "ok" ? `<p class="push-status ok">✓ מגובה בענן · עודכן ${when(s.at)}</p>`
      : s?.state === "fail" ? `<p class="push-status err">הגיבוי לענן נכשל — אין חיבור? ננסה שוב בשמירה הבאה.</p>`
      : `<p class="push-status warn">מגבה…</p>`;
    const undo = lsJson(BEFORE_RESTORE_KEY);
    return `
      <div class="cloud-backup">
        <div class="setting-label">גיבוי אוטומטי בענן</div>
        ${status}
        ${code ? `<div class="cloud-code" dir="ltr">${escapeHtml(code)}</div>
        <p class="settings-help">זה קוד השחזור. בלעדיו אי אפשר לשחזר את הגיבוי, וגם אנחנו לא יכולים לקרוא אותו. כדאי לשמור אותו בפתקים או לשלוח לעצמך.</p>` : ""}
        <div class="settings-action-stack settings-data-actions">
          ${code ? `<button class="btn btn-light btn-block" onclick="App.shareCloudCode()">${icon("note")} שמירת קוד השחזור</button>` : ""}
          <button class="btn btn-light btn-block" onclick="App.openCloudRestore()">${icon("repeat")} שחזור מהענן עם קוד</button>
          ${undo ? `<button class="btn btn-light btn-block" onclick="App.undoCloudRestore()">ביטול השחזור מ-${when(undo.at)}</button>` : ""}
        </div>
      </div>`;
  }

  async function shareCloudCode() {
    const code = cloudCode();
    if (!code) return;
    const text = `קוד השחזור של "המורה שלי": ${code}\nבמכשיר חדש: הגדרות ← שחזור מהענן עם קוד.`;
    try {
      if (navigator.share) await navigator.share({ title: "קוד שחזור — המורה שלי", text });
      else { await navigator.clipboard.writeText(text); toast("הקוד הועתק", "ok"); }
    } catch (error) {
      if (error?.name === "AbortError") return; // ביטול השיתוף — הקוד עוד לא נשמר
      prompt("העתקת קוד השחזור:", code);
    }
    lsSet(CLOUD_SAVED_KEY, "1");
    renderBackupNudge();
  }

  function openCloudRestore() {
    openModal(`
      <div class="modal-title-block">
        <div><h3 id="modalTitle">שחזור מהענן</h3><p>מקלידים את קוד השחזור ששמרת (20 תווים)</p></div>
      </div>
      <div class="form-section">
        <label for="f-cloud-code">קוד השחזור</label>
        <input id="f-cloud-code" dir="ltr" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX-XXXX-XXXX-XXXX">
        <button class="btn btn-primary btn-block" onclick="App.restoreFromCloud()">חיפוש הגיבוי</button>
      </div>`);
  }

  async function restoreFromCloud() {
    const input = document.getElementById("f-cloud-code")?.value || "";
    if (!validCode(input)) { toast("הקוד צריך להיות 20 תווים — אותיות ומספרים", "err"); return; }
    let found;
    try { found = await cloudLoad(input); }
    catch (error) { console.warn(error); toast("אין חיבור לשרת. אפשר לנסות שוב.", "err"); return; }
    if (!found) { toast("לא נמצא גיבוי לקוד הזה. כדאי לבדוק שהוקלד נכון.", "err"); return; }
    closeModal();
    const when = at => new Date(at).toLocaleString("he-IL", { day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" });
    const what = v => `${v.students?.length || 0} תלמידים ו-${v.lessons?.length || 0} שיעורים`;
    let pick = null;
    if (await askConfirmation(`נמצא גיבוי מ-${when(found.latest.at)}: ${what(found.latest.value)}. השחזור יחליף את מה שיש עכשיו במכשיר (מה שיש עכשיו נשמר בצד).`, "שחזור")) {
      pick = found.latest.value;
    } else if (found.previous && await askConfirmation(`יש גם גרסה קודמת מ-${when(found.previous.at)}: ${what(found.previous.value)}. לשחזר אותה?`, "שחזור הגרסה הקודמת")) {
      pick = found.previous.value;
    }
    if (!pick) return;
    let data;
    try { data = parseBackup(pick); } catch (error) { toast("הגיבוי פגום ואי אפשר לשחזר אותו.", "err"); return; }
    if (students.length || lessons.length) {
      // עם הקוד שלו — ביטול השחזור חוזר למקום שלו בשרת ולא דורס את הגיבוי ששוחזר
      lsSet(BEFORE_RESTORE_KEY, JSON.stringify({ ...lastSavedState, code: cloudCode(true), saved: lsGet(CLOUD_SAVED_KEY) === "1", waKey: waKey(), at: Date.now() }));
    }
    applyRestored(data, formatCode(input), pick.waKey, true);
    toast("השחזור הושלם", "ok");
  }

  // המכשיר מאמץ את הקוד והקישור של הגיבוי — הגיבויים הבאים ממשיכים לאותו מקום, והקיצור באייפון ממשיך לעבוד
  function applyRestored(data, code, key, saved) {
    students = data.students; lessons = data.lessons; settings = data.settings;
    lsSet(CLOUD_CODE_KEY, code);
    lsSet(CLOUD_SAVED_KEY, saved ? "1" : "");
    if (typeof key === "string" && key) lsSet(WA_KEY_STORE, key);
    lsSet(CLOUD_STATE_KEY, "");
    if (!save()) { render(); return; }
    applyTheme(); render();
  }

  async function undoCloudRestore() {
    const before = lsJson(BEFORE_RESTORE_KEY);
    if (!before) return;
    if (!await askConfirmation(`לחזור למה שהיה במכשיר לפני השחזור: ${before.students.length} תלמידים ו-${before.lessons.length} שיעורים?`, "ביטול השחזור")) return;
    let data;
    try { data = parseBackup(before); } catch (error) { toast("העותק פגום ואי אפשר לחזור אליו.", "err"); return; }
    applyRestored(data, before.code, before.waKey, before.saved);
    try { localStorage.removeItem(BEFORE_RESTORE_KEY); } catch { /* לא קריטי */ }
    toast("חזרת לנתונים שהיו לפני השחזור", "ok");
  }

  // ========== חשבון וסנכרון בין מכשירים ==========
  // מחובר: כל שמירה עולה לחשבון מיד, ובכל פתיחה/חזרה לאפליקציה נמשכים שינויים ממכשירים אחרים.
  // מיזוג שלושה כיוונים מול מה שסונכרן לאחרונה (src/sync.js): מחיקה לא חוזרת, הוספה לא נעלמת.
  // הנתונים נשמרים גם במכשיר — האפליקציה עובדת בלי רשת ומסתנכרנת כשיש.
  const SYNC_KEY = "mt_sync";           // { uid, version, base } — הגרסה והתוכן של הסנכרון האחרון
  const AUTH_SKIP_KEY = "mt_auth_skip"; // בחרו "המשך בלי חשבון"
  let user = null, syncTimer = null, syncRun = null, syncAgain = false, applyingRemote = false, syncState = null, lastPull = 0;
  let lastSync = 0, retryIn = 0, warnedStart = 0; // warnedStart = שעת השיעור שהזהרנו שהביטול שלו עוד לא נשמר
  const snap = () => ({ students: lastSavedState.students, lessons: lastSavedState.lessons, settings: lastSavedState.settings });
  const syncMeta = () => { const m = lsJson(SYNC_KEY); return m?.uid === user?.uid ? m : { version: 0, base: null }; };
  const setSyncMeta = (version, base) => lsSet(SYNC_KEY, JSON.stringify({ uid: user.uid, version, base }));

  // המחשב שולח קישורים לפי החשבון, ולכן ביטול או הזזה של שיעור אונליין עולים מיד.
  // שינויים אחרים עולים מיד אם לא היה סנכרון ב-2 השניות האחרונות, וצפופים מתאחדים
  const unsavedPlan = () => user && planChange(syncMeta().base, snap(), Date.now());
  function scheduleAccountSync(delay) {
    if (!user || applyingRemote) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => { syncTimer = null; void syncAccount(); }, delay ?? (unsavedPlan() ? 0 : lastSync + 2000 - Date.now()));
    setTimeout(warnUnsaved, 5000); // גם קליטה שנתקעה בלי להיכשל
  }
  // עד שהחשבון עודכן הקישור עלול להישלח, ואחרי זה אומרים שלא
  function warnUnsaved() {
    const change = unsavedPlan();
    if (!change || change.start === warnedStart) return;
    warnedStart = change.start;
    toast("השינוי עוד לא נשמר בחשבון, והקישור עלול להישלח. כדאי להשאיר את האפליקציה פתוחה עד שיופיע אישור.", "err", null, 10_000);
  }
  function confirmSaved(change) {
    const late = warnedStart && Date.now() >= warnedStart;
    warnedStart = 0;
    if (late) toast("השינוי נשמר רק אחרי שעת השיעור. כדאי לבדוק בצ'אט אם הקישור נשלח.", "err", null, 10_000);
    else if (change) toast(change.cancelled ? "הביטול נשמר, והקישור לא יישלח." : "השינוי נשמר, והקישור יישלח לפיו.", "ok");
  }
  // יוצאים מהאפליקציה עם שינוי שממתין: עולה עכשיו, כי באייפון הטיימר נעצר ברקע
  function flushAccountSync() {
    if (!syncTimer) return;
    clearTimeout(syncTimer);
    syncTimer = null;
    void syncAccount();
  }

  // נתונים שהגיעו מהחשבון (אחרי מיזוג) — נשמרים במכשיר בלי להפעיל סנכרון נוסף
  function applyRemote(data) {
    const d = parseBackup(data);
    applyingRemote = true;
    try {
      students = d.students; lessons = d.lessons; settings = d.settings;
      if (save()) { applyTheme(); render(); }
    } finally { applyingRemote = false; }
  }

  // שינוי שנשמר באמצע סנכרון נכנס לסבב נוסף, ומי שקרא באמצע מחכה גם לו (מתג שמאשר, התנתקות שמוחקת)
  function syncAccount() {
    if (!user) return Promise.resolve();
    if (syncRun) { syncAgain = true; return syncRun; }
    syncRun = (async () => {
      try { do { syncAgain = false; await syncOnce(); } while (syncAgain && user); }
      finally { syncRun = null; }
    })();
    return syncRun;
  }

  async function syncOnce() {
    lastSync = Date.now();
    try {
      let change; // מה שהמכשיר הזה שינה בתוכנית של המחשב, לפני שנכנסים שינויים ממכשירים אחרים
      for (let round = 0; ; round++) {
        const meta = syncMeta();
        const got = await getAccountData();
        if (got.status !== 200) throw new Error(`get ${got.status}`);
        const { data, version } = got.json;
        if (!round) change = planChange(meta.base, snap(), Date.now());
        // גם כשהגרסה לא השתנתה: אחרי עדכון האפליקציה, הבסיס כאן הוא עותק של הגרסה הישנה, בלי שדות שהשרת שמר
        if (data) {
          const merged = mergeSnapshots(meta.base, snap(), data);
          if (!sameSnapshot(merged, snap())) applyRemote(merged);
        }
        const local = snap();
        if (data ? sameSnapshot(local, data) : !local.students.length && !local.lessons.length) {
          setSyncMeta(version, data);
          break;
        }
        const put = await putAccountData(local, version);
        if (put.status === 200) { setSyncMeta(put.json.version, local); break; }
        // 409: מכשיר אחר שמר בדיוק עכשיו — סיבוב נוסף ממזג מול הגרסה שלו
        if (put.status !== 409 || round === 2) throw new Error(`put ${put.status}`);
      }
      syncState = { ok: true, at: Date.now() };
      retryIn = 0;
      confirmSaved(change);
      if (lastPushSync()?.state === "fail") void trySyncPush(); // התזכורות נפלו באותו ניתוק
    } catch (error) {
      console.warn("Account sync failed", error);
      syncState = { ok: false, at: Date.now() };
      warnUnsaved();
      retryIn = Math.min(60e3, retryIn * 2 || 3000);
      scheduleAccountSync(retryIn);
    } finally {
      if (activeViewName() === "settings") renderSettings();
    }
  }

  // הקיצור באייפון שייך לחשבון: המכשיר הראשון מוסר את הקישור שלו, מכשיר נוסף מקבל אותו
  async function linkWaKey() {
    try {
      const r = await getAccountWaKey();
      if (r.status !== 200) return;
      const local = waKey();
      if (!r.json.key) { if (local) await putAccountWaKey(local); return; }
      if (r.json.key !== local) { lsSet(WA_KEY_STORE, r.json.key); trySyncPush(); }
    } catch (error) { console.warn("WhatsApp key link failed", error); }
  }

  const GOOGLE_ICON = `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M22.6 12.3c0-.8-.1-1.5-.2-2.3H12v4.3h5.9a5 5 0 0 1-2.2 3.3v2.7h3.6c2.1-1.9 3.3-4.8 3.3-8z"/><path fill="#34A853" d="M12 23c3 0 5.5-1 7.3-2.7l-3.6-2.7c-1 .7-2.2 1-3.7 1-2.9 0-5.3-1.9-6.2-4.5H2.1v2.8A11 11 0 0 0 12 23z"/><path fill="#FBBC05" d="M5.8 14.1a6.6 6.6 0 0 1 0-4.2V7.1H2.1a11 11 0 0 0 0 9.8l3.7-2.8z"/><path fill="#EA4335" d="M12 5.4c1.6 0 3 .6 4.2 1.6l3.1-3.1A11 11 0 0 0 2.1 7.1l3.7 2.8C6.7 7.3 9.1 5.4 12 5.4z"/></svg>`;

  // ponytail: Facebook עובד (נבדק), אבל עד ש-Meta מאשרת את האפליקציה (אימות עסק + App Review) הוא פתוח
  // רק למנהל האפליקציה — מורה אחר היה מקבל שגיאה. כשמאושר: true.
  const FACEBOOK_READY = false;
  const FACEBOOK_ICON = `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path fill="#1877F2" d="M24 12a12 12 0 1 0-13.9 11.9v-8.4h-3V12h3V9.4c0-3 1.8-4.7 4.5-4.7 1.3 0 2.7.2 2.7.2v3h-1.5c-1.5 0-2 .9-2 1.9V12h3.4l-.5 3.5h-2.9v8.4A12 12 0 0 0 24 12z"/></svg>`;

  function showAuthScreen() {
    let el = document.getElementById("authScreen");
    if (!el) {
      el = document.createElement("div");
      el.id = "authScreen";
      el.className = "auth-screen";
      document.body.appendChild(el);
    }
    const hasData = students.length || lessons.length;
    el.innerHTML = `
      <div class="auth-card" role="dialog" aria-modal="true" aria-labelledby="authTitle">
        <img src="icon-192.png" alt="" class="auth-logo" width="64" height="64">
        <h1 id="authTitle">המורה שלי</h1>
        <p class="auth-sub">${hasData
          ? "בהתחברות, התלמידים והשיעורים שכבר במכשיר נשמרים בחשבון — ונפתחים מכל מכשיר."
          : "תלמידים, שיעורים ותשלומים במקום אחד — מכל מכשיר."}</p>
        <button type="button" class="btn btn-block auth-google" onclick="App.authGoogle()">${GOOGLE_ICON} המשך עם Google</button>
        ${FACEBOOK_READY ? `<button type="button" class="btn btn-block auth-google auth-facebook" onclick="App.authFacebook()">${FACEBOOK_ICON} המשך עם Facebook</button>` : ""}
        <div class="auth-or"><span>או עם מייל</span></div>
        <form class="auth-form" onsubmit="event.preventDefault(); App.authEmail('signin')">
          <label for="auth-email">מייל</label>
          <input id="auth-email" type="email" autocomplete="email" inputmode="email" dir="ltr" required>
          <label for="auth-pass">סיסמה</label>
          <input id="auth-pass" type="password" autocomplete="current-password" dir="ltr" required>
          <p id="auth-error" class="field-error" role="alert" hidden></p>
          <button type="submit" class="btn btn-primary btn-block">כניסה</button>
          <button type="button" class="btn btn-light btn-block" onclick="App.authEmail('signup')">יצירת חשבון חדש</button>
          <button type="button" class="auth-link" onclick="App.authReset()">שכחתי סיסמה</button>
        </form>
        <button type="button" class="btn btn-light btn-block auth-demo" onclick="App.startDemo()">לנסות עם נתוני דוגמה, בלי הרשמה</button>
        <button type="button" class="auth-link auth-skip" onclick="App.authSkip()">המשך בלי חשבון (הנתונים יישארו רק במכשיר הזה)</button>
        <p class="auth-legal">בהתחברות מסכימים ל<a href="terms.html">תנאי השימוש</a> ול<a href="privacy.html">מדיניות הפרטיות</a>.</p>
      </div>`;
    el.hidden = false;
    document.body.classList.add("auth-open");
  }
  function hideAuthScreen() {
    const el = document.getElementById("authScreen");
    if (el) el.hidden = true;
    document.body.classList.remove("auth-open");
  }
  function authFail(error) {
    const text = authErrorText(error);
    const el = document.getElementById("auth-error");
    if (el) { el.textContent = text; el.hidden = !text; }
  }
  async function authGoogle() {
    try { await signInGoogle(); } catch (error) { authFail(error); }
  }
  async function authFacebook() {
    try { await signInFacebook(); } catch (error) { authFail(error); }
  }
  async function authEmail(mode) {
    const email = document.getElementById("auth-email")?.value.trim() || "";
    const password = document.getElementById("auth-pass")?.value || "";
    try { await (mode === "signup" ? signUpEmail(email, password) : signInEmail(email, password)); }
    catch (error) { authFail(error); }
  }
  async function authReset() {
    const email = document.getElementById("auth-email")?.value.trim() || "";
    if (!email) { authFail({ code: "auth/invalid-email" }); return; }
    try { await resetPassword(email); toast("נשלח מייל לאיפוס הסיסמה", "ok"); }
    catch (error) { authFail(error); }
  }
  function authSkip() { lsSet(AUTH_SKIP_KEY, "1"); hideAuthScreen(); }

  // ניסיון עם נתוני דוגמה, בלי הרשמה. הנתונים נשארים במכשיר — לא מסונכרנים, לא מגובים ולא נשלחים לשרת;
  // "מתחילים באמת" מוחק אותם ופותח את ההתחברות. הטלפונים: 050-000000X — מספרים שלא קיימים בוואטסאפ,
  // כך שכפתורי השליחה נראים ועובדים בניסיון, אבל שום הודעה לא מגיעה לאדם אמיתי.
  const DEMO_KEY = "mt_demo";
  const isDemo = () => lsGet(DEMO_KEY) === "1";
  function startDemo() {
    const day = n => { const d = new Date(); d.setDate(d.getDate() + n); return ymd(d); };
    const kid = (id, name, parentName, price) => ({ id, name, parentName, phone: `050000000${id.slice(-1)}`, studentPhone: "", price, notes: "" });
    const lesson = (id, studentId, n, time, duration, topic, done, paid) =>
      ({ id, studentId, date: day(n), time, duration, topic, done, paid, ...(paid ? { paidAt: day(n) } : {}) });
    students = [kid("demo1", "נועה", "מיכל", 130), kid("demo2", "איתי", "רונן", 120), kid("demo3", "מאיה", "דנה", 140)];
    lessons = [
      lesson("demol1", "demo2", -7, "17:00", 45, "שברים", true, true),
      lesson("demol2", "demo1", -2, "16:00", 60, "משוואות", true, false),
      lesson("demol3", "demo2", 0, "17:00", 45, "אחוזים", false, false),
      lesson("demol4", "demo3", 1, "18:30", 60, "גאומטריה", false, false),
      lesson("demol5", "demo1", 5, "16:00", 60, "", false, false)
    ];
    lsSet(DEMO_KEY, "1");
    lsSet(AUTH_SKIP_KEY, "1");
    hideAuthScreen();
    if (save()) render();
  }
  function clearDemo() {
    lsSet(DEMO_KEY, "");
    students = []; lessons = []; settings = { ...DEFAULT_SETTINGS };
    persistSnapshot();
  }
  function endDemo() {
    clearDemo();
    try { localStorage.removeItem(AUTH_SKIP_KEY); } catch { /* לא קריטי */ }
    render();
    showAuthScreen();
  }

  // ההתנתקות מנקה את המכשיר (מכשיר משותף/שאול) — הכול שמור בחשבון וחוזר בהתחברות הבאה
  function clearDeviceData() {
    students = []; lessons = []; settings = { ...DEFAULT_SETTINGS };
    persistSnapshot();
    meetStatus = null;
    for (const k of [SYNC_KEY, WA_KEY_STORE, WA_SENT_KEY, CLOUD_CODE_KEY, CLOUD_STATE_KEY, CLOUD_SAVED_KEY, BEFORE_RESTORE_KEY, MEET_OWNER_KEY]) {
      try { localStorage.removeItem(k); } catch { /* לא קריטי */ }
    }
    applyTheme(); render();
  }
  async function authSignOut() {
    if (!await askConfirmation("הנתונים שמורים בחשבון. בהתנתקות הם יימחקו מהמכשיר הזה ויחזרו בהתחברות הבאה.", "התנתקות")) return;
    await syncAccount();
    if (!syncState?.ok && !await askConfirmation("השינויים האחרונים עוד לא נשמרו בחשבון (אין חיבור?). להתנתק בכל זאת?", "התנתקות בכל זאת")) return;
    // ההתראות על קישור שלא נשלח כוללות שמות של תלמידים, ולכן הן נפסקות לפני ההתנתקות
    if (isMeetOwner()) await putMeetDevice({ id: clientId(), sub: null }).catch(error => console.warn(error));
    await signOutUser();
    clearDeviceData();
  }
  async function authDelete() {
    if (!await askConfirmation("החשבון וכל הנתונים שבו יימחקו לצמיתות — מהשרת ומהמכשיר הזה. אי אפשר לבטל את זה.", "מחיקת החשבון")) return;
    try {
      const r = await deleteAccountData();
      if (r.status !== 200) throw new Error(`delete ${r.status}`);
      await deleteFirebaseUser();
    } catch (error) {
      toast(authErrorText(error), "err");
      return;
    }
    clearDeviceData();
    toast("החשבון נמחק", "ok");
  }

  // משוב ישירות למייל (אותה כתובת שבדף הפרטיות), עם גרסה ומכשיר — עוזר לשחזר תקלה
  const FEEDBACK_HREF = () => `mailto:aruitkh11@gmail.com?subject=${encodeURIComponent("משוב — המורה שלי")}&body=${encodeURIComponent(`\n\n—\nגרסה ${APP_VERSION} · ${navigator.userAgent}`)}`;
  const LEGAL_LINKS_HTML = () => `<p class="settings-help"><a href="${FEEDBACK_HREF()}">שליחת משוב</a> · <a href="privacy.html">מדיניות פרטיות</a> · <a href="terms.html">תנאי שימוש</a></p>`;
  function accountSettingsHtml() {
    const LEGAL_LINKS = LEGAL_LINKS_HTML();
    const head = `<div class="settings-group-head"><span>${icon("user")}</span><div><h3>חשבון</h3><p>הנתונים נשמרים בחשבון ונפתחים מכל מכשיר</p></div></div>`;
    if (!user) {
      return `<section class="settings-group">${head}
        <div class="settings-action-stack"><button class="btn btn-primary btn-block" onclick="App.openAuth()">התחברות או הרשמה</button></div>
        ${LEGAL_LINKS}
      </section>`;
    }
    const when = syncState && new Date(syncState.at).toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit" });
    const status = !syncState ? `<p class="push-status warn">מסנכרן…</p>`
      : syncState.ok ? `<p class="push-status ok">✓ מסונכרן עם החשבון · ${when}</p>`
      : `<p class="push-status err">הסנכרון נכשל — אין חיבור? האפליקציה תנסה שוב לבד.</p>`;
    return `<section class="settings-group">${head}
      <div class="settings-panel">
        <div class="setting-row"><div><div class="setting-label">מחובר בתור</div><div class="setting-sub" dir="ltr">${escapeHtml(user.email || "")}</div></div></div>
        ${status}
      </div>
      <div class="settings-action-stack settings-data-actions">
        <button class="btn btn-light btn-block" onclick="App.authSignOut()">התנתקות</button>
        <button class="btn btn-danger btn-block" onclick="App.authDelete()">מחיקת החשבון</button>
      </div>
      ${LEGAL_LINKS}
    </section>`;
  }

  function initAccount() {
    onAuth(u => {
      user = u;
      if (u) {
        if (isDemo()) clearDemo(); // נתוני הדוגמה לא עולים לחשבון
        hideAuthScreen();
        void loadMeetStatus();
        void syncAccount().then(() => { if (meetToOpen) openMeetSend(meetToOpen, true); return linkWaKey(); });
      } else if (lsGet(AUTH_SKIP_KEY) !== "1") {
        showAuthScreen();
      }
      if (activeViewName() === "settings") renderSettings();
    }).catch(error => console.warn("Accounts unavailable", error)); // בלי רשת בפתיחה הראשונה — האפליקציה עובדת מקומית
    addEventListener("online", () => { if (syncState?.ok === false) void syncAccount(); });
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) { flushAccountSync(); return; }
      // סנכרון שנכשל (למשל האייפון הקפיא אותו באמצע) מנסים שוב מיד בחזרה, בלי לחכות 15 שניות
      if (!user || (syncState?.ok !== false && Date.now() - lastPull < 15e3)) return;
      lastPull = Date.now();
      void syncAccount();
      refreshMeetStatus();
    });
  }

  // ========== סיכום הכנסות ==========
  function changeMonth(delta) {
    viewMonth = new Date(viewMonth.getFullYear(), viewMonth.getMonth() + delta, 1);
    renderIncome();
  }

  function renderIncome() {
    const key = monthKey(viewMonth);
    document.getElementById("currentMonthLabel").textContent =
      viewMonth.toLocaleDateString("he-IL", { month: "long", year: "numeric" });

    const monthLessons = lessonIndex.sortedLessons.filter(l => l.date.startsWith(key) && l.done);
    const summary = summarizeMonth(monthLessons, lessonIndex.studentsById, lessonPrice);
    const { earned, pending, students: perStudent } = summary;

    const total = earned + pending;
    const collectionRate = total > 0 ? Math.round((earned / total) * 100) : 0;
    // השוואה לחודש הקודם — כיוון + אחוז, מספר לפני צבע
    const prevDate = new Date(viewMonth.getFullYear(), viewMonth.getMonth() - 1, 1);
    const prevKey = monthKey(prevDate);
    const prevTotal = lessons.filter(l => l.date.startsWith(prevKey) && l.done).reduce((sum, l) => sum + lessonPrice(l), 0);
    const prevLabel = prevDate.toLocaleDateString("he-IL", { month: "long" });
    const delta = prevTotal > 0 ? Math.round(((total - prevTotal) / prevTotal) * 100) : null;
    const trend = delta === null
      ? (total > 0 && prevTotal === 0 ? `<span class="income-trend up">▲ חודש ראשון עם הכנסות</span>` : "")
      : delta === 0
        ? `<span class="income-trend flat">= כמו ${prevLabel}</span>`
        : `<span class="income-trend ${delta > 0 ? "up" : "down"}">${delta > 0 ? "▲" : "▼"} ${Math.abs(delta)}% לעומת ${prevLabel}</span>`;
    const breakdown = perStudent.length ? `
      <section class="income-breakdown" aria-labelledby="incomeBreakdownTitle">
        <div class="income-section-head"><div><h3 id="incomeBreakdownTitle">פירוט לפי תלמיד</h3><p>${perStudent.length} ${perStudent.length === 1 ? "תלמיד" : "תלמידים"} החודש</p></div></div>
        <div class="income-students">
          ${perStudent.map(x => `
            <button type="button" class="income-student" onclick="App.openStudentProfile('${x.student.id}')" aria-label="פתיחת הפרופיל של ${escapeHtml(x.student.name)}">
              <span class="student-avatar" aria-hidden="true">${escapeHtml(initials(x.student.name))}</span>
              <div><strong>${escapeHtml(x.student.name)}</strong><span>${x.count} ${x.count === 1 ? "שיעור" : "שיעורים"} · התקבל ${cur(x.earned)}</span></div>
              <div class="income-student-total"><b>${cur(x.earned + x.pending)}</b>${x.pending > 0 ? `<span>ממתין ${cur(x.pending)}</span>` : `<span class="paid">שולם</span>`}</div>
            </button>`).join("")}
        </div>
      </section>` : `<div class="empty empty-action"><h3>אין הכנסות בחודש הזה</h3><p>שיעורים שסומנו כבוצעו יופיעו כאן.</p></div>`;

    document.getElementById("incomeSummary").innerHTML = `
      <section class="income-overview" aria-label="סיכום הכנסות לחודש">
        <div class="income-total"><span>מחזור החודש</span><strong>${cur(total)}</strong><small>${monthLessons.length} ${monthLessons.length === 1 ? "שיעור שבוצע" : "שיעורים שבוצעו"}</small>${trend}</div>
        <div class="income-metrics">
          <div><span>התקבל</span><strong>${cur(earned)}</strong></div>
          <div class="pending"><span>ממתין</span><strong>${cur(pending)}</strong></div>
        </div>
        <div class="collection-rate"><div><span>אחוז גבייה</span><b>${collectionRate}%</b></div><span class="rate-track" aria-hidden="true"><i style="width:${collectionRate}%"></i></span></div>
      </section>
      ${breakdown}`;

    drawChart();
  }

  // גרף עמודות של 6 החודשים האחרונים — SVG שצבוע דרך טוקני ה-CSS (מצב כהה חינם),
  // עם tooltip במגע/ריחוף ותווית ערך רק על החודש הנבחר; שאר הערכים בטבלה נגישה.
  function drawChart() {
    const el = document.getElementById("incomeChart");
    if (!el) return;
    const months = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date(viewMonth.getFullYear(), viewMonth.getMonth() - i, 1);
      const k = monthKey(d);
      const total = lessons.filter(l => l.date.startsWith(k) && l.done)
        .reduce((sum, l) => sum + lessonPrice(l), 0);
      months.push({ label: d.toLocaleDateString("he-IL", { month: "short" }), full: d.toLocaleDateString("he-IL", { month: "long", year: "numeric" }), total, current: k === monthKey(viewMonth) });
    }
    const max = Math.max(...months.map(m => m.total), 1);
    const W = 600, H = 220, padX = 8, top = 44, base = H - 30, gap = 10;
    const bw = (W - padX * 2 - gap * 5) / 6;
    const gridLines = [0.5, 1].map(f => {
      const y = base - f * (base - top);
      return `<line x1="${padX}" x2="${W - padX}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" class="chart-grid"/>`;
    }).join("");
    const bars = months.map((m, i) => {
      const x = padX + i * (bw + gap);
      const h = Math.max(m.total > 0 ? 4 : 0, (m.total / max) * (base - top));
      const y = base - h;
      const r = 4;
      // עמודה עם קצה עליון מעוגל שיושבת על קו הבסיס
      const path = h > 0
        ? `M${x} ${base} V${y + r} Q${x} ${y} ${x + r} ${y} H${x + bw - r} Q${x + bw} ${y} ${x + bw} ${y + r} V${base} Z`
        : "";
      const value = m.current ? `<text x="${x + bw / 2}" y="${y - 9}" class="chart-value">${cur(m.total)}</text>` : "";
      return `<g class="chart-bar ${m.current ? "is-current" : ""}" tabindex="0" role="listitem" aria-label="${escapeHtml(m.full)}: ${cur(m.total)}">
        <rect x="${x - gap / 2}" y="${top - 10}" width="${bw + gap}" height="${base - top + 10}" class="chart-hit"/>
        ${path ? `<path d="${path}"/>` : `<line x1="${x}" x2="${x + bw}" y1="${base}" y2="${base}" class="chart-zero"/>`}
        ${value}
        <text x="${x + bw / 2}" y="${H - 9}" class="chart-label">${m.label}</text>
        <g class="chart-tip" aria-hidden="true"><rect x="${x + bw / 2 - 52}" y="${Math.max(0, y - 40)}" width="104" height="30" rx="8"/><text x="${x + bw / 2}" y="${Math.max(0, y - 40) + 21}">${cur(m.total)}</text></g>
      </g>`;
    }).join("");
    el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" class="chart-svg" role="list" aria-label="הכנסות לפי חודש, ששת החודשים האחרונים">
      ${gridLines}<line x1="${padX}" x2="${W - padX}" y1="${base}" y2="${base}" class="chart-axis"/>${bars}
    </svg>`;
  }

  // ========== הגדרות ==========
  function renderSettings() {
    const body = document.getElementById("settingsBody");
    renderKeepFocus(body, `
      ${accountSettingsHtml()}
      <section class="settings-group">
        <div class="settings-group-head"><span>${icon("edit")}</span><div><h3>פרופיל</h3><p>הפרטים שמופיעים באפליקציה</p></div></div>
        <div class="settings-panel">
        <div class="setting-row">
          <div><label class="setting-label" for="set-name">שם המורה</label><div class="setting-sub">יופיע בברכה במסך הבית</div></div>
          <input type="text" id="set-name" value="${escapeHtml(settings.teacherName)}" placeholder="שמך" onchange="App.updateSetting('teacherName', this.value)">
        </div>
        <div class="setting-row">
          <div><label class="setting-label" for="set-cur">מטבע</label></div>
          <input type="text" id="set-cur" value="${escapeHtml(settings.currency)}" maxlength="3" onchange="App.updateSetting('currency', this.value)">
        </div>
        <div class="setting-row setting-row-wide">
          <div><label class="setting-label" for="set-payinfo">פרטים לתשלום</label><div class="setting-sub">קישור ביט/פייבוקס או מספר להעברה — יתווסף לתזכורות התשלום בוואטסאפ</div></div>
          <input type="text" id="set-payinfo" value="${escapeHtml(settings.payInfo || "")}" placeholder="לדוגמה: bit.ly/pay או העברה ל-050…" onchange="App.updateSetting('payInfo', this.value)">
        </div>
        </div>
      </section>

      <section class="settings-group">
        <div class="settings-group-head"><span>${icon("calendar")}</span><div><h3>ברירות מחדל לשיעור</h3><p>חוסך הקלדה בכל שיעור חדש</p></div></div>
        <div class="settings-panel">
        <div class="setting-row">
          <div><label class="setting-label" for="set-price">מחיר ברירת מחדל</label></div>
          <input id="set-price" type="number" inputmode="numeric" min="0" value="${settings.defaultPrice}" onchange="App.updateSetting('defaultPrice', this.value)">
        </div>
        <div class="setting-row">
          <div><label class="setting-label" for="set-time">שעת התחלה</label></div>
          <select id="set-time" onchange="App.updateSetting('defaultTime', this.value)">${timeOptions(settings.defaultTime)}</select>
        </div>
        <div class="setting-row">
          <div><label class="setting-label" for="set-duration">משך (דקות)</label></div>
          <input id="set-duration" type="number" inputmode="numeric" min="0" step="15" value="${settings.defaultDuration}" onchange="App.updateSetting('defaultDuration', this.value)">
        </div>
        </div>
      </section>

      <section class="settings-group settings-wide">
        <div class="settings-group-head"><span>${icon("bell")}</span><div><h3>התראות ותזכורות</h3><p>הכנה לקראת שיעורים קרובים</p></div></div>
        <div class="reminder-status-card">
          <div>
            <span class="status-pill">${notifStatusText()}</span>
            <h4>תזכורת ${settings.remindMinutes} דקות לפני שיעור</h4>
            <p>${notifHelpText()}</p>
            ${pushStatusHtml()}
            <p id="pushDiag" class="push-diag" aria-live="polite"></p>
          </div>
          <input type="number" inputmode="numeric" min="0" value="${settings.remindMinutes}" onchange="App.updateSetting('remindMinutes', this.value)" aria-label="דקות לפני שיעור">
        </div>
        <div class="settings-panel">
          <div class="setting-row">
            <div><label class="setting-label" for="set-morning">תזכורת בוקר</label><div class="setting-sub">התראה עם מספר השיעורים של היום — משם שולחים תזכורות לתלמידים</div></div>
            <div class="setting-inline">
              <input type="time" id="set-morning" value="${settings.morningReminderTime}" onblur="App.updateSetting('morningReminderTime', this.value)">
              ${settings.morningReminderTime
                ? `<button type="button" class="btn btn-light" onclick="App.updateSetting('morningReminderTime', '')" aria-label="כיבוי תזכורת הבוקר">כבוי</button>`
                : `<span class="settings-help">כבוי</span>`}
            </div>
          </div>
          <div class="setting-row">
            <div><label class="setting-label" for="set-paymode">תזכורת תשלום להורה</label><div class="setting-sub">התראה אחרי השיעור — לחיצה פותחת את ההודעה מוכנה לוואטסאפ</div></div>
            <select id="set-paymode" onchange="App.updateSetting('payReminderMode', this.value)">
              <option value="afterLesson" ${settings.payReminderMode === "afterLesson" ? "selected" : ""}>אחרי כל שיעור</option>
              <option value="nextMorning" ${settings.payReminderMode === "nextMorning" ? "selected" : ""}>למחרת בבוקר</option>
              <option value="off" ${settings.payReminderMode === "off" ? "selected" : ""}>כבוי</option>
            </select>
          </div>
        </div>
        <div class="settings-action-stack reminder-actions">
          <button class="btn btn-primary btn-block" onclick="App.exportCalendar()">${icon("calendar")} הוספת השיעורים ליומן הטלפון</button>
          <button class="btn btn-light btn-block" onclick="App.testClosedPush()">${icon("bell")} בדיקה: התראה כשהאפליקציה סגורה</button>
          ${notifSupported && Notification.permission === "granted"
            ? `<button class="btn btn-light btn-block" onclick="App.testNotification()">${icon("bell")} שליחת התראת בדיקה באפליקציה</button>`
            : `<button class="btn btn-light btn-block" onclick="App.enableNotifications()">${icon("bell")} הפעלת התראות באפליקציה</button>`}
        </div>
      </section>

      <section class="settings-group settings-wide">
        <div class="settings-group-head"><span>${icon("whatsapp")}</span><div><h3>וואטסאפ</h3><p>שליחה אוטומטית, נוסח ההודעות ושליחה לכולם בלחיצה</p></div></div>
        ${waAutoSettingsHtml()}
        ${isMeetOwner() ? meetSettingsHtml() : ""}
        <details class="settings-panel settings-fold">
        <summary class="setting-label">נוסח ההודעות</summary>
        <p class="setting-sub">מחיקת כל הטקסט מחזירה את הנוסח המקורי.</p>
        <div class="setting-row setting-row-wide">
          <div><label class="setting-label" for="set-paymsg">נוסח הודעת התשלום</label><div class="setting-sub">אפשר לשלב: {הורה} {תלמיד} {שיעורים} {סכום}. פרטי התשלום מתווספים בסוף</div></div>
          <textarea id="set-paymsg" rows="5" maxlength="1000" onchange="App.updateSetting('payMessage', this.value)">${escapeHtml(settings.payMessage || MESSAGE_DEFAULTS.payMessage)}</textarea>
        </div>
        <div class="setting-row setting-row-wide">
          <div><label class="setting-label" for="set-lessonmsg">תזכורת שיעור</label><div class="setting-sub">אפשר לשלב: {שם} (מי שמקבל את ההודעה) {תלמיד} {הורה} {יום} {שעה} {נושא}</div></div>
          <textarea id="set-lessonmsg" rows="4" maxlength="1000" onchange="App.updateSetting('lessonMessage', this.value)">${escapeHtml(settings.lessonMessage || MESSAGE_DEFAULTS.lessonMessage)}</textarea>
        </div>
        </details>
        <details class="settings-panel settings-fold">
          <summary class="setting-label">שליחה לכולם בלחיצה אחת (אייפון)</summary>
          ${settings.waAuto
            ? `<p class="setting-sub">כפתור "שליחה לכל…" במרכז התזכורות שולח בוואטסאפ את כל התזכורות של היום ומחר דרך אותו קיצור ${AUTO_SHORTCUT} של השליחה האוטומטית — אין צורך בקיצור נוסף.</p>`
            : `<p class="setting-sub">כפתור "שליחה לכל…" במרכז התזכורות שולח בוואטסאפ את כל התזכורות של היום ומחר דרך קיצור הדרך באייפון. הדרך הפשוטה: מפעילים "שליחה אוטומטית" למעלה ובונים את הקיצור ${AUTO_SHORTCUT} לפי ההוראות שם — הוא משמש גם לשליחה לכולם.</p>`}
        </details>
      </section>

      <section class="settings-group">
        <div class="settings-group-head"><span>${icon("info")}</span><div><h3>מראה</h3><p>התאמה לתאורה ולהעדפה שלך</p></div></div>
        <div class="settings-panel">
        <div class="setting-row">
          <div><div class="setting-label">ערכת נושא</div></div>
          <div class="theme-seg">
            <button class="${settings.theme === "auto" ? "active" : ""}" aria-pressed="${settings.theme === "auto"}" onclick="App.setTheme('auto')">אוטומטי</button>
            <button class="${settings.theme === "light" ? "active" : ""}" aria-pressed="${settings.theme === "light"}" onclick="App.setTheme('light')">בהיר</button>
            <button class="${settings.theme === "dark" ? "active" : ""}" aria-pressed="${settings.theme === "dark"}" onclick="App.setTheme('dark')">כהה</button>
          </div>
        </div>
        </div>
      </section>

      <section class="settings-group">
        <div class="settings-group-head"><span>${icon("checkCircle")}</span><div><h3>התקנה</h3><p>גישה מהירה ממסך הבית</p></div></div>
        <div class="settings-action-stack compact">
          ${isStandalone()
            ? `<div class="install-status">${icon("checkCircle")}<div><strong>האפליקציה מותקנת</strong><span>הגרסה מתעדכנת אוטומטית</span></div></div>`
            : canInstall()
              ? `<button class="btn btn-primary btn-block" onclick="App.promptInstall()">התקנת האפליקציה למסך הבית</button>`
              : `<p class="settings-help">להתקנה: בתפריט הדפדפן בוחרים <b>"הוספה למסך הבית"</b>.</p>`}
        </div>
      </section>

      <section class="settings-group settings-wide">
        <div class="settings-group-head"><span>${icon("note")}</span><div><h3>נתונים וגיבוי</h3><p>המידע נשמר במכשיר ומגובה מוצפן לענן</p></div></div>
        ${cloudBackupHtml()}
        <div class="setting-label">גיבוי לקובץ</div>
        <div class="settings-action-stack settings-data-actions">
          <button class="btn btn-light btn-block" onclick="App.exportData()">${icon("note")} ייצוא גיבוי לקובץ</button>
          <button class="btn btn-light btn-block" onclick="document.getElementById('importFile').click()">${icon("repeat")} שחזור מקובץ גיבוי</button>
        </div>
        <div class="settings-danger">
          <p>מחיקה היא סופית ואי אפשר לבטל אותה. כדאי לייצא גיבוי קודם.</p>
          <button class="btn btn-danger btn-block" onclick="App.clearAll()">${icon("warn")} מחיקת כל הנתונים</button>
        </div>
        <div class="app-version">המורה שלי · גרסה ${APP_VERSION}</div>
      </section>
    `);
    fillPushDiag();
  }

  // שורת אבחון התראות — עוזרת להבין למה התראות רקע לא נרשמות במכשיר
  function fillPushDiag() {
    const el = document.getElementById("pushDiag");
    if (!el) return;
    const perm = !notifSupported ? "אין תמיכה"
      : Notification.permission === "granted" ? "אושרה"
      : Notification.permission === "denied" ? "חסומה" : "טרם נשאלה";
    pushSubscribed().then(sub => {
      el.textContent = `אבחון: הרשאה: ${perm} · מותקנת למסך הבית: ${isStandalone() ? "כן" : "לא"} · תמיכת רקע: ${pushSupported() ? "כן" : "לא"} · רישום בשרת: ${sub ? "כן" : "לא"}`;
    });
  }

  function updateSetting(key, value) {
    if (["defaultPrice", "defaultDuration", "remindMinutes", "autoWeekDay"].includes(key)) {
      value = Math.max(0, parseInt(value) || 0);
    } else {
      value = String(value).trim();
    }
    if (key === "currency" && !value) value = "₪";
    if (key === "payInfo") value = value.slice(0, 300); // גבול האימות ב-normalizeSettings
    if (["autoDaily", "autoPay", "autoWeekly"].includes(key) && !value) value = DEFAULT_SETTINGS[key];
    if (key in MESSAGE_DEFAULTS) value = value === MESSAGE_DEFAULTS[key] ? "" : value.slice(0, 1000);
    // בורר שעה נשמר ב-blur (כשסוגרים אותו ב"סיום"), וסגירה בלי שינוי לא שומרת ולא מקפיצה "נשמר"
    if (settings[key] === value) return;
    settings[key] = value;
    if (!saveSettings()) { render(); return; }
    if (["remindMinutes", "morningReminderTime", "payReminderMode", "payInfo", "payMessage", "lessonMessage", "currency", "autoDaily", "autoPay", "autoWeekDay", "autoWeekly"].includes(key)) reschedule();
    render();
    toast("נשמר", "ok");
  }

  function setTheme(theme) {
    settings.theme = theme;
    if (!saveSettings()) { renderSettings(); return; }
    applyTheme();
    renderSettings();
  }

  async function clearAll() {
    if (!await askConfirmation("כל התלמידים, השיעורים וההגדרות יימחקו מהמכשיר. אפשר לשחזר מהגיבוי בענן (עם קוד השחזור) או מקובץ גיבוי.", "מחיקת כל הנתונים")) return;
    students = []; lessons = [];
    settings = Object.assign({}, DEFAULT_SETTINGS);
    if (!save()) { render(); return; }
    applyTheme(); render();
    toast("כל הנתונים נמחקו");
  }

  // ----- מצב כהה -----
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  function resolveTheme() {
    if (settings.theme === "auto") return mq.matches ? "dark" : "light";
    return settings.theme;
  }
  let appliedTheme = null;
  function applyTheme() {
    const t = resolveTheme();
    const root = document.documentElement;
    // מכבים מעברים רק כשבאמת מחליפים ערכה — בטעינה ראשונה אין ממה להנפיש, ובלי
    // ההחלפה כל אלמנט עם transition על background היה מנסה להנפיש את החלפת הטוקן
    // וחלקם נתקעו על צבע הערכה הקודמת. שומרים את הערכה שהוחלה כדי לזהות שינוי.
    const changed = appliedTheme !== null && appliedTheme !== t;
    appliedTheme = t;
    root.setAttribute("data-theme", t);
    document.querySelectorAll("[data-theme-choice]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.themeChoice === t)));
    if (changed) {
      root.classList.add("theme-switch");
      void root.offsetWidth; // מאלץ חישוב סגנון לפני שהמעברים חוזרים
      // rAF לא נורה בלשונית ברקע; setTimeout מבטיח שהמחלקה תוסר בכל מקרה, אחרת
      // כלל ה-!important היה מכבה לצמיתות כל אנימציה באפליקציה.
      const clear = () => root.classList.remove("theme-switch");
      requestAnimationFrame(clear);
      setTimeout(clear, 120);
    }
    const meta = document.getElementById("themeColorMeta");
    if (meta) meta.setAttribute("content", t === "dark" ? "#14171f" : "#f6f1e7");
    // ציור מחדש של הגרף כדי שצבעי הטקסט יתעדכנו
    // ציור מחדש של הגרף רק אם מסך הכספים פעיל ולשונית הסיכום פתוחה
    const moneyView = document.getElementById("view-money");
    if (moneyView && moneyView.classList.contains("active") && moneyTab === "income") drawChart();
  }
  mq.addEventListener && mq.addEventListener("change", () => { if (settings.theme === "auto") applyTheme(); });

  // ========== תזכורות / התראות ==========
  const notifSupported = "Notification" in window;
  const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  let intervalStarted = false;
  let reminderCheckRunning = false;
  let reminderTimer = 0;

  function notifStatusText() {
    // בלי הגנת notifSupported הגישה ל-Notification זורקת ומרוקנת את כל מסך ההגדרות
    if (!notifSupported) return "הדפדפן הזה לא תומך בהתראות";
    if (Notification.permission === "granted" && pushSupported()) return "מופעל — התראות מגיעות גם כשהאפליקציה סגורה";
    return "כדאי להפעיל התראות כדי לקבל תזכורות גם כשהאפליקציה סגורה";
  }
  function notifHelpText() {
    return "כל תזכורת שיעור מופיעה כהתראה בזמן, גם כשהטלפון נעול והאפליקציה סגורה. לשם כך צריך שהאפליקציה תותקן למסך הבית ושההתראות יאושרו. אפשר בנוסף להוסיף את השיעורים ליומן.";
  }

  function initReminders() {
    // סנכרון תזכורות לשרת ה-push תמיד — לא תלוי בהרשאת התראות (חשוב באייפון)
    trySyncPush();
    void pruneShown();
    if (notifSupported && Notification.permission === "granted") startInterval();
    // focus + pageshow + visibilitychange יורים יחד בחזרה לאפליקציה — סנכרון אחד מספיק
    let lastResume = 0;
    const resume = () => {
      if (Date.now() - lastResume < 2000) return;
      lastResume = Date.now();
      trySyncPush();
      if (!notifSupported || Notification.permission !== "granted") return;
      startInterval();
      void checkReminders();
      if (document.getElementById("view-settings")?.classList.contains("active")) renderSettings();
    };
    window.addEventListener("focus", resume);
    window.addEventListener("pageshow", resume);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) resume(); });
  }

  function startInterval() {
    if (intervalStarted) return;
    intervalStarted = true;
    // גם "השיעור הבא" מתיישן: שיעור שנגמר מפנה מקום לבא, ו"בעוד X דק׳" צריך לרדת
    setInterval(() => { void checkReminders(); if (activeViewName() === "home") renderTodayStrip(); }, 30 * 1000);
    scheduleNextReminder();
    void checkReminders();
    trySyncPush();
  }

  function scheduleNextReminder() {
    clearTimeout(reminderTimer);
    if (!notifSupported || Notification.permission !== "granted") return;
    const now = Date.now();
    const next = plannedReminders(lessons, lessonIndex.studentsById, settings, now).find(i => i.t > now && !notified.has(i.sig));
    if (!next) return;
    // ponytail: normal web notifications cannot wake a closed app; this only tightens timing while it is open.
    const delay = Math.min(Math.max(30 * 1000, next.t - now), 2147483647);
    reminderTimer = setTimeout(() => void checkReminders(), delay);
  }

  async function enableNotifications() {
    if (isIOS() && !isStandalone()) {
      toast("באייפון: קודם מוסיפים את האפליקציה למסך הבית, פותחים אותה משם ואז מפעילים התראות", "err");
      return;
    }
    if (!notifSupported) { toast("הדפדפן לא תומך בהתראות", "err"); return; }
    if (Notification.permission === "denied") {
      toast("ההתראות חסומות — יש לאפשר בהגדרות הדפדפן", "err");
      return;
    }
    const p = await Notification.requestPermission();
    if (p === "granted") {
      startInterval();
      let pushOk = false, pushErr = "";
      if (pushSupported()) {
        try {
          await enablePush();
          trySyncPush();
          refreshMeetStatus();
          pushOk = true;
        } catch (error) {
          console.warn("Push subscribe failed", error);
          pushErr = `${error?.name || ""}: ${error?.message || error}`;
        }
      }
      if (pushOk) toast("התראות הופעלו — כולל כשהאפליקציה סגורה", "ok");
      else if (pushErr) toast(`ההתראות פועלות רק כשהאפליקציה פתוחה — רישום ברקע נכשל (${pushErr})`, "err");
      else toast("התראות הופעלו — רק כשהאפליקציה פתוחה", "ok");
      await testNotification();
    } else {
      toast("ההרשאה לא ניתנה", "err");
    }
    renderSettings();
  }

  async function testNotification() {
    if (!notifSupported || Notification.permission !== "granted") return enableNotifications();
    try {
      await showAppNotification("בדיקת התראה ✓", {
        body: "מצוין — ההתראות עובדות!", icon: "icon-192.png", badge: "icon-192.png"
      });
    } catch (error) {
      console.warn("Could not show test notification", error);
      toast("לא ניתן להציג התראה. כדאי לבדוק את ההרשאה בהגדרות הטלפון.", "err");
    }
  }

  async function showAppNotification(title, options, url = "./") {
    if ("serviceWorker" in navigator) {
      const reg = await navigator.serviceWorker.ready;
      return reg.showNotification(title, { ...options, data: { url } });
    }
    return new Notification(title, options);
  }

  function reschedule() {
    trySyncPush(); // תמיד מסנכרן את התזכורות המעודכנות לשרת ה-push, גם בלי הרשאת התראות
    if (notifSupported && Notification.permission === "granted") {
      scheduleNextReminder();
      void checkReminders();
    }
  }

  // סנכרון תזכורות לשרת ה-push — רץ ברקע אחרי כל שמירה, כשלון לא מפריע לאפליקציה.
  // התוצאה נשמרת כדי שמסך ההגדרות יראה אם התראות ברקע באמת עובדות.
  const PUSH_SYNC_KEY = "mt_push_sync";
  function rememberPushSync(state, at = Date.now()) {
    try { localStorage.setItem(PUSH_SYNC_KEY, JSON.stringify({ state, at })); } catch { /* אין אחסון */ }
    if (document.getElementById("view-settings")?.classList.contains("active")) renderSettings();
  }
  function lastPushSync() {
    try { return JSON.parse(localStorage.getItem(PUSH_SYNC_KEY)); } catch { return null; }
  }
  function trySyncPush() {
    if (isDemo()) return Promise.resolve(true); // נתוני דוגמה לא נשלחים לשרת
    // רץ תמיד — הסנכרון לא תלוי בתמיכת push בדפדפן (חשוב באייפון שאינו מותקן למסך הבית).
    // החותמת היא הזמן שהסנכרון סינן איתו (כך ש-pageDueItems רואה בדיוק מה השרת השמיט), והבדיקה
    // המיידית מציגה פריט שהסנכרון הזה בדיוק השמיט במקום לחכות לטיימר של 30 שניות.
    return syncPush(lessons, lessonIndex.studentsById, settings, waAutoPayload())
      .then(at => {
        rememberPushSync("ok", at);
        if (notifSupported && Notification.permission === "granted") void checkReminders();
        return true;
      })
      .catch(error => { rememberPushSync("fail"); console.warn("Push sync failed", error); return false; });
  }

  // שורת סטטוס לתזכורות רקע (push) במסך ההגדרות
  function pushStatusHtml() {
    const s = lastPushSync();
    if (!s) return "";
    if (s.state === "ok") {
      const when = new Date(s.at).toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit" });
      return `<p class="push-status ok">✓ התזכורות מסונכרנות לשרת ההתראות (עודכן ${when})</p>`;
    }
    return `<p class="push-status err">סנכרון התזכורות נכשל. כדאי לבדוק את החיבור לאינטרנט — ננסה שוב אוטומטית.</p>`;
  }

  // בדיקה אמיתית של תזכורת כשהאפליקציה סגורה — עוברת דרך השרת וה-cron, כמו תזכורת אמיתית
  async function testClosedPush() {
    try {
      await sendClosedAppTest(lessons, lessonIndex.studentsById, settings);
      rememberPushSync("ok");
      toast("נשלח. עכשיו סוגרים את האפליקציה — ההתראה תגיע תוך 2–7 דקות", "ok");
    } catch (error) {
      console.warn("Closed-app reminder test failed", error);
      rememberPushSync("fail");
      toast("השליחה לשרת נכשלה. כדאי לבדוק את החיבור לאינטרנט.", "err");
      renderSettings();
    }
  }

  const NOTIFIED_KEY = "mt_notified_lessons";
  function loadNotified() {
    try {
      const values = JSON.parse(localStorage.getItem(NOTIFIED_KEY) || "[]");
      return new Set(Array.isArray(values) ? values : []);
    } catch {
      return new Set();
    }
  }
  const notified = loadNotified();
  function rememberNotification(signature) {
    notified.add(signature);
    const activeSignatures = new Set();
    for (const l of lessons) {
      activeSignatures.add(reminderSignature(l));
      activeSignatures.add(paymentSignature(l));
      activeSignatures.add(`morning:${l.date}`);
    }
    for (const value of notified) {
      if (!activeSignatures.has(value)) notified.delete(value);
    }
    try { localStorage.setItem(NOTIFIED_KEY, JSON.stringify([...notified])); }
    catch (error) { console.warn("Could not persist reminder history", error); }
  }
  async function checkReminders() {
    if (!notifSupported || Notification.permission !== "granted" || reminderCheckRunning) return;
    reminderCheckRunning = true;
    try {
      // מה שה-service worker כבר הציג (push) נכנס ל-notified דרך המטמון המשותף — לא מציגים שוב.
      for (const sig of await shownSigs()) notified.add(sig);
      // כשה-push בריא (מנוי + הסנכרון האחרון הצליח) השרת הוא הבעלים של התזכורות, גם כשהאפליקציה
      // פתוחה — שני מסלולים שמציגים את אותה תזכורת = פעמיים. חריג: פריט שזמנו עבר לפני הסנכרון
      // האחרון כבר ירד מרשומת השרת (הסנכרון שולח רק עתיד), ואם ה-SW לא הציג אותו — רק הדף יכול.
      const sync = lastPushSync();
      const pushHealthy = sync?.state === "ok" && await pushSubscribed();
      const now = Date.now();
      const due = pageDueItems(plannedReminders(lessons, lessonIndex.studentsById, settings, now), now, notified, pushHealthy, sync?.at || 0);
      for (const item of due) {
        await showAppNotification(item.title, {
          tag: item.tag,
          body: item.body,
          icon: "icon-192.png",
          badge: "icon-192.png"
        }, item.url);
        rememberNotification(item.sig);
        await markShown(item.sig); // שגם ה-service worker ידע, אם push בכל זאת יגיע
      }
    } catch (error) {
      console.warn("Could not show reminder", error);
    } finally {
      reminderCheckRunning = false;
      scheduleNextReminder();
    }
  }

  function exportCalendar() {
    const now = Date.now();
    const upcoming = lessonSorted().filter(l => !l.done && new Date(`${l.date}T${l.time || "00:00"}:00`).getTime() >= now);
    if (!upcoming.length) { toast("אין שיעורים עתידיים להוספה ליומן", "err"); return; }
    const content = createLessonsCalendar(upcoming, lessonIndex.studentsById, reminderLeadMinutes(settings.remindMinutes));
    const blob = new Blob([content], { type: "text/calendar;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `שיעורים-${todayStr()}.ics`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast("קובץ היומן מוכן — פותחים אותו ומאשרים את ההוספה", "ok");
  }

  // ========== התקנה (PWA) — כפתור בהגדרות, ללא באנר צף ==========
  let deferredPrompt = null;
  const isStandalone = () =>
    window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;

  function initInstall() {
    window.addEventListener("beforeinstallprompt", e => {
      e.preventDefault();
      deferredPrompt = e;
      // מציגים את כפתור ההתקנה במסך ההגדרות אם הוא פתוח
      if (document.getElementById("view-settings").classList.contains("active")) renderSettings();
    });
    window.addEventListener("appinstalled", () => {
      deferredPrompt = null;
      toast("האפליקציה הותקנה", "ok");
      renderSettings();
    });
  }
  function canInstall() { return !!deferredPrompt && !isStandalone(); }
  async function promptInstall() {
    if (!deferredPrompt) { toast("להתקנה: תפריט הדפדפן ← \"הוספה למסך הבית\"", "info"); return; }
    deferredPrompt.prompt();
    await deferredPrompt.userChoice;
    deferredPrompt = null;
    renderSettings();
  }

  // ========== רנדור כללי ==========
  function activeViewName() {
    const active = document.querySelector(".view.active");
    return active ? active.id.replace("view-", "") : "home";
  }
  function render(view = activeViewName()) {
    if (view === "home") renderHome();
    else if (view === "students") renderStudents();
    else if (view === "money") renderMoney();
    else if (view === "settings") renderSettings();
  }

  // ----- אתחול -----
  function handleLaunchParams() {
    const p = new URLSearchParams(location.search);
    // קישור "?demo" (למשל בהזמנה למורים) — נכנסים ישר לנתוני הדוגמה, רק במכשיר ריק
    if (p.has("demo") && !students.length && !lessons.length) startDemo();
    if (HOME_MODES.some(([m]) => m === p.get("cal"))) setHomeCalMode(p.get("cal")); // למשל ?cal=week
    const hub = p.get("hub");
    const pay = p.get("pay");
    if (p.get("view")) go(p.get("view"), (hub || pay) ? () => highlightHub(pay) : undefined);
    if (p.get("action") === "new-lesson") openLessonForm();
    // הגעה מהתראת שיעור — פתיחת אותו שיעור (אם עדיין קיים)
    const lessonId = p.get("lesson");
    if (lessonId && lessons.some(l => l.id === lessonId)) openLessonForm(lessonId);
    if (p.get("meet")) openMeetSend(p.get("meet"));
  }

  // הגעה מ-push של בוקר/תשלום: פותחים את מרכז התזכורות ומדגישים לרגע את הקבוצה או את כרטיס
  // התשלום של התלמיד. ה-<details> החי הוא מקור האמת למצב הפתיחה (ראו renderReminderHub), לכן
  // פותחים אותו ישירות; אירוע toggle ישמור את זה דרך App.setHubOpen — וזה הרצוי, אחרי הגעה
  // מהתראה משאירים את המרכז פתוח.
  // push התשלום מגיע בדרך כלל לפני שהשיעור אושר, ושיעור לא מאושר עדיין לא חלק מהחוב — שליחה
  // מכרטיס התשלום הייתה משמיטה את שיעור היום. לכן כשיש לתלמיד שיעור לאישור מדגישים קודם את
  // "שיעורים שהסתיימו": מאשרים, ואז שולחים.
  function highlightHub(studentId) {
    const box = document.querySelector("#reminderHub .hub-box");
    if (box) box.open = true;
    const groupOf = id => document.getElementById(id)?.closest(".hub-group");
    const needsConfirm = studentId && pendingConfirmations().some(l => l.studentId === studentId);
    const target = (needsConfirm && groupOf("hubConfirmTitle"))
      || (studentId && document.getElementById(`hub-payment-student-${studentId}`)?.closest(".payment-account"))
      || groupOf(studentId ? "hubMoneyTitle" : "hubLessonsTitle");
    if (!target) return;
    target.classList.add("is-highlight");
    target.scrollIntoView({ block: "center" });
    setTimeout(() => target.classList.remove("is-highlight"), 2000);
  }

  function init() {
    // קודם מחברים בקרות קריטיות שלא תלויות ברינדור — כך שגיאת רינדור לא תשבית אותן
    try { migrate(); } catch (e) { console.error(e); }
    try { maintainSeries(); } catch (e) { console.error(e); }
    initModalControls();
    initInstall();
    applyTheme();
    // מעבר בין טלפון למסך רחב משנה את גובה השעה ברשת; מציירים מחדש כדי שהשיעורים יישבו נכון
    matchMedia(WIDE).addEventListener("change", () => { if (activeViewName() === "home") renderHome(); });
    try { render(); } catch (e) { console.error(e); }
    if (startupDataError) {
      toast("הנתונים המקומיים לא היו תקינים. האפליקציה נפתחה במצב בטוח — אפשר לשחזר מגיבוי.", "err");
      startupDataError = null;
    }
    initReminders();
    // מה שכבר במכשיר עולה לענן מיד בפתיחה, ושוב כשחוזר החיבור אחרי כישלון
    scheduleCloudBackup(1500);
    addEventListener("online", () => scheduleCloudBackup(0));
    initAccount();
    // מה הקיצור שלח — בפתיחה ובכל חזרה לאפליקציה (למשל אחרי "שליחה לכולם")
    void loadWaStatus();
    document.addEventListener("visibilitychange", () => { if (!document.hidden) void loadWaStatus(); });
    initCalendarSwipe();
    initLessonDrag();
    handleLaunchParams();
  }

  // גרירה חיה של היומן — אצבע או עכבר: התוכן נתפס וזז ממש עם התנועה,
  // והשבוע/חודש השכן נראה נכנס מהצד תוך כדי (כמו יומן גוגל).
  // הלוח LTR: גרירה שמאלה = קדימה, ימינה = אחורה.
  function initCalendarSwipe() {
    attachLiveSwipe(document.getElementById("homeCalendar"),
      () => [document.getElementById("homeCalSlide")].filter(Boolean),
      homeNeighborHtml);
  }

  // התוכן של התקופה השכנה (dir = 1 קדימה / -1 אחורה) — מוצג בזמן הגרירה
  function homeNeighborHtml(dir) {
    const day = selectedDay || todayStr();
    if (homeCalMode === "month") {
      const keep = calMonth;
      calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() + dir, 1);
      const html = monthGridHtml();
      calMonth = keep;
      return html;
    }
    const d = new Date(day + "T00:00");
    d.setDate(d.getDate() + dir * (homeCalMode === "3d" ? 3 : 7));
    const ds = ymd(d);
    return homeCalMode === "week" ? renderWeekGrid(ds)
      : homeCalMode === "3d" ? renderWeekGrid(ds, 3)
        : renderWeekStrip(ds) + renderDayAgenda(ds);
  }

  function attachLiveSwipe(container, slides, neighborHtml) {
    if (!container) return;
    let sx = 0, sy = 0, active = false, locked = false, pid = 0, neighbors = [];
    let trail = []; // דגימות אחרונות (t,x) — לזיהוי הטלה מהירה (flick)

    const parts = () => [...slides(), ...neighbors];
    const setX = (els, x, transition) => els.forEach(el => {
      el.style.transition = transition;
      el.style.transform = `translateX(${x}px)`;
    });

    // מהירות אופקית (px/ms) על בסיס ~100ms האחרונות — הטלה קצרה ומהירה נספרת כהחלפת שבוע
    function velocity() {
      const now = performance.now();
      const recent = trail.filter(p => now - p.t <= 100);
      const a = recent[0], b = recent[recent.length - 1];
      if (!a || !b || b.t - a.t < 15) return 0;
      return (b.x - a.x) / (b.t - a.t);
    }

    // פנלים שכנים משני הצדדים — רואים לאן גוררים עוד לפני השחרור
    function spawnNeighbors() {
      if (!neighborHtml) return;
      const el = slides()[0];
      if (!el) return;
      const w = el.offsetWidth;
      neighbors = [1, -1].map(dir => {
        const p = document.createElement("div");
        p.className = "cal-slide cal-neighbor";
        p.style.cssText = `position:absolute;top:${el.offsetTop}px;left:${el.offsetLeft + dir * w}px;width:${w}px;margin:0;`;
        p.innerHTML = neighborHtml(dir);
        container.appendChild(p);
        const rail = p.querySelector(".week-grid, .day-agenda");
        if (rail) rail.scrollTop = calScroll ?? smartCalTop(rail, rail.classList.contains("week-grid") ? wgHourPx() : 64);
        return p;
      });
    }
    function clearNeighbors() { neighbors.forEach(p => p.remove()); neighbors = []; }

    container.addEventListener("pointerdown", e => {
      if (e.button !== 0 || !e.isPrimary || lessonDragging) return;
      sx = e.clientX; sy = e.clientY;
      active = true; locked = false; pid = e.pointerId;
      trail = [{ t: performance.now(), x: e.clientX }];
    });

    container.addEventListener("pointermove", e => {
      if (!active || e.pointerId !== pid) return;
      if (lessonDragging) { // גרירת שיעור התחילה — משחררים את היומן
        if (locked) { setX(slides(), 0, ""); clearNeighbors(); }
        active = false; locked = false;
        container.classList.remove("cal-dragging");
        return;
      }
      const dx = e.clientX - sx, dy = e.clientY - sy;
      trail.push({ t: performance.now(), x: e.clientX });
      if (trail.length > 12) trail.shift();
      if (!locked) {
        // נעילה מוקדמת ורגישה — תופסים את המחווה לפני שהדפדפן לוקח אותה לגלילה
        if (Math.abs(dx) > 10 && Math.abs(dx) > 1.25 * Math.abs(dy)) {
          locked = true;
          sx = e.clientX; // איפוס נקודת הייחוס — הלוח לא קופץ בפתיחת הגרירה
          container.classList.add("cal-dragging");
          spawnNeighbors();
          try { container.setPointerCapture(pid); } catch { /* מצביע כבר לא פעיל */ }
        } else if (Math.abs(dy) > 12 && Math.abs(dy) > 1.3 * Math.abs(dx)) { active = false; return; }
      }
      if (locked) setX(parts(), e.clientX - sx, "none");
    });

    // סיום מחווה — משותף לשחרור אמיתי ול-cancel של הדפדפן, כדי שגרירה
    // שנקטעת באמצע (למשל כשהדפדפן חוטף את המצביע) עדיין תושלם ולא תיזרק.
    function finish(endX) {
      active = false;
      container.classList.remove("cal-dragging");
      if (!locked) return;
      locked = false;
      // בליעת הקליק שאחרי הגרירה — שלא ייבחר יום בטעות
      const swallow = ev => { ev.stopPropagation(); ev.preventDefault(); };
      container.addEventListener("click", swallow, true);
      setTimeout(() => container.removeEventListener("click", swallow, true), 350);
      const els = parts();
      if (!els.length) return;
      const dx = endX - sx;
      const width = container.offsetWidth || 320;
      const v = velocity();
      // החלפה: גרירה של 20% מהרוחב, או הטלה מהירה (flick) גם אם קצרה
      const flick = Math.abs(dx) > 20 && Math.abs(v) > 0.35 && Math.sign(v) === Math.sign(dx);
      if (Math.abs(dx) < Math.min(72, width * 0.2) && !flick) {
        setX(els, 0, "transform .2s ease-out"); // לא מספיק — קפיצה חזרה
        setTimeout(clearNeighbors, 220);
        return;
      }
      const dir = dx < 0 ? 1 : -1; // LTR: שמאלה = קדימה
      setX(els, -dir * width, "transform .18s ease-out");
      setTimeout(() => {
        calShift(dir); // מרנדר מחדש; בבית הפנל השכן כבר הראה את היעד — אין קפיצה
        clearNeighbors();
        if (!neighborHtml) { // בלי פנל שכן — התוכן החדש נכנס מהצד
          const next = slides();
          setX(next, dir * width, "none");
          requestAnimationFrame(() => setX(next, 0, "transform .22s ease-out"));
        }
      }, 180);
    }

    container.addEventListener("pointerup", e => {
      if (!active || e.pointerId !== pid) return;
      finish(e.clientX);
    });

    container.addEventListener("pointercancel", e => {
      if (!active || e.pointerId !== pid) return;
      // ב-cancel הקואורדינטות לא אמינות — מסיימים לפי הדגימה האחרונה שנרשמה
      finish(trail.length ? trail[trail.length - 1].x : sx);
    });
  }

  // ----- גרירת שיעור ביומן: לחיצה ארוכה על שיעור ואז גרירה ליום/שעה אחרים -----
  // בקצה רשת השבוע: השהייה קצרה מדפדפת לשבוע הבא/הקודם — אפשר להעביר שיעור בין שבועות.
  let lessonDragging = false;
  function initLessonDrag() {
    const HOLD_MS = 280, SNAP = 15;
    let drag = null, edgeTimer = 0, movePending = null, moveRaf = 0;

    const snapTime = min => {
      const m = Math.max(0, Math.min(23 * 60 + 45, Math.round(min / SNAP) * SNAP));
      return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
    };
    const stopScroll = e => e.preventDefault();

    document.addEventListener("pointerdown", e => {
      if (e.button !== 0 || !e.isPrimary || lessonDragging) return;
      const block = e.target.closest(".wg-block, .agenda-block, .lesson-row");
      if (!block || !block.dataset.id) return;
      const sx = e.clientX, sy = e.clientY;
      let holdTimer = 0;
      const cancel = () => {
        clearTimeout(holdTimer);
        document.removeEventListener("pointermove", watch);
        document.removeEventListener("pointerup", cancel);
        document.removeEventListener("pointercancel", cancel);
      };
      const watch = ev => { if (Math.hypot(ev.clientX - sx, ev.clientY - sy) > 8) cancel(); };
      document.addEventListener("pointermove", watch);
      document.addEventListener("pointerup", cancel);
      document.addEventListener("pointercancel", cancel);
      holdTimer = setTimeout(() => { cancel(); startDrag(block, e); }, HOLD_MS);
    });

    function startDrag(block, e0) {
      const l = lessons.find(x => x.id === block.dataset.id);
      if (!l) return;
      lessonDragging = true;
      if (navigator.vibrate) navigator.vibrate(20);
      const r = block.getBoundingClientRect();
      const ghost = block.cloneNode(true);
      ghost.classList.add("drag-ghost");
      Object.assign(ghost.style, {
        left: `${r.left}px`, top: `${r.top}px`, right: "auto",
        width: `${r.width}px`, height: `${r.height}px`, willChange: "transform"
      });
      document.body.appendChild(ghost);
      block.classList.add("drag-src");
      drag = { l, ghost, ox: e0.clientX - r.left, oy: e0.clientY - r.top, baseLeft: r.left, baseTop: r.top, from: { date: l.date, time: l.time }, target: null, x: e0.clientX };
      movePending = null; moveRaf = 0;
      document.addEventListener("pointermove", onMove);
      document.addEventListener("pointerup", onUp);
      document.addEventListener("pointercancel", onCancel);
      document.addEventListener("touchmove", stopScroll, { passive: false });
    }

    // היעד: עמודת יום ברשת השבוע / ציר השעות של היום (שעה לפי החלק העליון של הבלוק),
    // או יום בלוח החודשי / רצועת השבוע (היום משתנה, השעה נשמרת)
    function targetAt(fx, fy, topY) {
      const el = document.elementFromPoint(fx, fy);
      if (!el) return null;
      const col = el.closest(".wg-col");
      if (col) {
        const startH = Number(col.closest(".week-grid")?.dataset.start || 8);
        return { date: col.dataset.day, time: snapTime(startH * 60 + (topY - col.getBoundingClientRect().top) / wgHourPx() * 60) };
      }
      const agenda = el.closest(".day-agenda");
      if (agenda) {
        const startH = Number(agenda.dataset.start || 8);
        return { date: agenda.dataset.day, time: snapTime(startH * 60 + (topY - agenda.getBoundingClientRect().top) / 64 * 60) };
      }
      const dayCell = el.closest(".cal-cell[data-day], .week-day[data-day]");
      if (dayCell) return { date: dayCell.dataset.day, time: drag.l.time };
      return null;
    }

    // הלוח LTR כמו יומן גוגל — קצה ימני = קדימה, שמאלי = אחורה.
    // ברשת שבוע ורצועת יום מדפדף שבוע; בלוח חודשי מדפדף חודש (calShift מודע-מצב).
    function edgeCheck(x) {
      drag.x = x;
      const surface = document.querySelector(".week-grid, .cal-grid, .week-strip");
      const r = surface && surface.getBoundingClientRect();
      const dir = !r ? 0 : x > r.right - 34 ? 1 : x < r.left + 34 ? -1 : 0;
      if (!dir) { clearTimeout(edgeTimer); edgeTimer = 0; return; }
      if (!edgeTimer) edgeTimer = setTimeout(() => { edgeTimer = 0; calShift(dir); if (drag) edgeCheck(drag.x); }, 450);
    }

    // pointermove יורה מהר מקצב הציור; מאגדים לפריים אחד עם requestAnimationFrame ומזיזים
    // את הרפאי ב-transform (שכבת קומפוזיציה, בלי layout בכל פריים) במקום left/top — גרירה חלקה בנייד.
    function onMove(ev) {
      movePending = ev;
      if (moveRaf) return;
      moveRaf = requestAnimationFrame(() => {
        moveRaf = 0;
        if (drag && movePending) applyMove(movePending);
      });
    }
    function applyMove(ev) {
      const topY = ev.clientY - drag.oy;
      drag.ghost.style.transform = `translate3d(${ev.clientX - drag.ox - drag.baseLeft}px, ${topY - drag.baseTop}px, 0)`;
      // גרירה לקצה העליון/תחתון של ציר השעות — גוללת אותו כדי להגיע לכל שעה
      const rail = document.querySelector(".week-grid, .day-agenda");
      if (rail) {
        const rr = rail.getBoundingClientRect();
        if (ev.clientY < rr.top + 44) rail.scrollTop -= 14;
        else if (ev.clientY > rr.bottom - 44) rail.scrollTop += 14;
      }
      drag.target = targetAt(ev.clientX, ev.clientY, topY);
      const label = drag.ghost.querySelector(".agenda-time, .time-chip, b");
      if (label && drag.target) label.textContent = drag.target.time;
      edgeCheck(ev.clientX);
    }

    const onUp = () => endDrag(true);
    const onCancel = () => endDrag(false);

    function endDrag(commit) {
      clearTimeout(edgeTimer); edgeTimer = 0;
      if (moveRaf) { cancelAnimationFrame(moveRaf); moveRaf = 0; }
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onUp);
      document.removeEventListener("pointercancel", onCancel);
      document.removeEventListener("touchmove", stopScroll);
      // בליעת הקליק שמגיע אחרי השחרור — שלא ייפתח טופס עריכה
      const swallow = e => { e.stopPropagation(); e.preventDefault(); };
      document.addEventListener("click", swallow, true);
      setTimeout(() => document.removeEventListener("click", swallow, true), 350);
      drag.ghost.remove();
      lessonDragging = false;
      const { l, from, target } = drag;
      drag = null;
      if (commit && target && (target.date !== l.date || target.time !== l.time)) {
        l.date = target.date; l.time = target.time;
        if (!save()) { l.date = from.date; l.time = from.time; render(); return; }
        refreshCalendarSurface();
        toast(`השיעור הועבר — ${dayLabelPlain(l.date)} בשעה ${fmtTime(l.time)}`, "ok", {
          label: "ביטול",
          run: () => { l.date = from.date; l.time = from.time; save(); render(); }
        });
      } else {
        refreshCalendarSurface();
      }
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();

  // ----- חשיפת פונקציות לממשק -----
  return {
    go, setHubOpen, fabAction, closeModal, renderStudents,
    openStudentForm, openStudentProfile, saveStudentNotes, saveStudent, deleteStudent, noteMeetLink, setMeetAuto, sendMeetLink,
    openLessonForm, saveLesson, deleteLesson, deleteSeriesFuture, deleteStudentFuture, toggleDone,
    confirmLesson, confirmAndRemind, confirmAndRepeat, skipLesson,
    setLessonDate, togglePast, renderStudentPicker, pickStudent, quickAddStudent, toggleAdvanced,
    toggleRepeat, setRecurMode, setRecurInterval, toggleSlotEditor, pickSlotDay, updateStudentSaveLabel, requestCloseModal, renderFreeSlots, pickFreeSlot, scheduleForStudent, togglePaid,
    calShift, selectCalDay, calToday, setHomeCalMode, quickAddLesson, showMoreLessons, miniShift, openHub,
    setMoneyTab, togglePaymentBox, sendWhatsApp, openWhatsAppChat, sendReceipt, sendLessonReminder, sendAllViaShortcut, setWaAuto, copyWaAutoUrl, installAutoShortcut, testAutoShortcut, repeatLastLesson, markAllPaid, postponeLesson,
    exportData, importData, exportCalendar,
    shareCloudCode, openCloudRestore, restoreFromCloud, undoCloudRestore,
    authGoogle, authFacebook, authEmail, authReset, authSkip, authSignOut, authDelete, openAuth: showAuthScreen,
    startDemo, endDemo,
    changeMonth,
    updateSetting, setTheme, clearAll,
    enableNotifications, testNotification, testClosedPush,
    promptInstall
  };
})();

window.App = App;
