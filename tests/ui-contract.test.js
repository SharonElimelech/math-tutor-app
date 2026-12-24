import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = file => readFileSync(join(root, file), "utf8");

test("viewport and live regions preserve accessible interaction", () => {
  const html = read("index.html");
  assert.doesNotMatch(html, /user-scalable\s*=\s*no|maximum-scale/i);
  assert.match(html, /id="toastWrap"[^>]+aria-live="polite"/);
  assert.match(html, /id="modal"[^>]+aria-labelledby="modalTitle"/);
  assert.match(html, /id="confirmDialog"[^>]+aria-describedby="confirmMessage"/);
});

test("generated interactive surfaces use native controls", () => {
  const source = read("app.js");
  assert.doesNotMatch(source, /<div[^>]+onclick=/i);
  assert.doesNotMatch(source, /\bconfirm\s*\(/);
  assert.match(source, /<button type="button" class="picker-row/);
  assert.match(source, /<button type="button" class="lesson-open/);
  assert.match(source, /<button type="button" class="\$\{cls\}"[^>]* aria-label=/);
});

test("reminder rows are a labelled list with reachable touch targets", () => {
  const source = read("app.js");
  const styles = read("styles.css");
  assert.match(source, /<section class="reminder-hub" aria-labelledby="hubTitle">/);
  assert.match(source, /<ul class="remind-list">/);
  assert.match(source, /<li class="remind-row">/);
  assert.doesNotMatch(source, /<article class="remind-row">/);
  assert.match(styles, /\.remind-btn\s*\{[^}]*min-height:\s*44px/s);
});

test("lesson and payment reminders live in one hub, sent one at a time", () => {
  const html = read("index.html");
  const source = read("app.js");
  // מקום אחד: אין עוד רשימת תזכורות נפרדת ו-aside גבייה נפרד
  assert.match(html, /id="reminderHub"/);
  assert.doesNotMatch(html, /id="reminderList"|id="paymentAlerts"|home-secondary/);
  // שתי הקבוצות גלויות יחד, כל אחת עם כותרת משלה
  assert.match(source, /id: "hubLessonsTitle"/);
  assert.match(source, /id: "hubMoneyTitle"/);
  // אין "שליחה לכולם": וואטסאפ פותח צ'אט אחד בכל פעם
  assert.doesNotMatch(source, /startLessonReminders|startDebtReminders|startQueue|reminderQueue|reminders-bulk/);
});

test("the reminder hub opens the calendar screen and collapses natively", () => {
  const html = read("index.html");
  const source = read("app.js");
  // ראש דף היומן — התזכורות לפני הלוח, לא אחריו ולא במסך אחר
  const hub = html.indexOf('id="reminderHub"');
  const calendar = html.indexOf('id="homeCalendar"');
  assert.ok(hub > -1 && calendar > -1 && hub < calendar);
  assert.equal(html.match(/id="reminderHub"/g).length, 1);
  // קיפול דרך details/summary — בלי מצב פתיחה שצריך לתחזק ביד
  assert.match(source, /<details class="hub-box"/);
  assert.match(source, /<summary class="hub-summary">/);
  // הבאדג' בכותרת הוסר — אריחי המונים של ה-hub מציגים את אותו מידע בלי חיתוך
  assert.doesNotMatch(html, /id="reminderBadge"/);
  assert.doesNotMatch(source, /goReminders|renderHeader/);
});

test("service worker scopes document fallback to navigation", () => {
  const worker = read("service-worker.js");
  assert.match(worker, /e\.request\.mode === "navigate"/);
  assert.match(worker, /url\.origin === self\.location\.origin/);
  assert.doesNotMatch(worker, /r \|\| caches\.match\("index\.html"\)/);
});

test("lesson reminders use supported service-worker notifications", () => {
  const source = read("app.js");
  assert.match(source, /reg\.showNotification/);
  assert.doesNotMatch(source, /TimestampTrigger|showTrigger/);
  assert.match(source, /visibilitychange/);
  assert.match(source, /exportCalendar/);
});

test("payment queue is semantic, touch friendly, and responsive", () => {
  const source = read("app.js");
  const styles = read("styles.css");
  assert.match(source, /<article class="payment-account" aria-labelledby=/);
  assert.match(source, /<ul class="payment-lessons" aria-label=/);
  assert.match(source, /class="payment-mark"[^>]+aria-label=/);
  assert.doesNotMatch(source, /class="finance-overview"|class="paid-list"/);
  assert.match(styles, /\.payment-mark\s*\{[^}]*min-height:\s*44px/s);
  assert.match(styles, /@media \(max-width: 520px\)[\s\S]*\.payment-actions\s*\{[^}]*flex-direction:\s*column/);
});

test("high-end redesign keeps every product surface structured", () => {
  const html = read("index.html");
  const source = read("app.js");
  const styles = read("styles.css");

  assert.match(html, /class="app-brand"/);
  assert.doesNotMatch(html, /class="eyebrow"/);
  // Home embeds the calendar (week strip + day agenda), like Google Calendar.
  assert.match(html, /id="homeCalendar"/);
  assert.match(source, /class="week-strip"/);
  // הוספת תלמיד זמינה ישירות מהיומן, לא רק ממסך התלמידים
  assert.match(source, /class="btn btn-light cal-add-student"[^>]+App\.openStudentForm\(\)/);
  assert.match(source, /class="agenda-block /);
  assert.match(source, /class="student-card"/);
  assert.match(source, /class="income-overview"/);
  assert.match(source, /class="settings-group-head"/);
  assert.match(source, /<section class="day-group" aria-labelledby=/);
  assert.doesNotMatch(styles, /transition:\s*all|ease-in-out/);
  assert.match(styles, /body\s*\{[^}]*overflow-x:\s*hidden/s);
  assert.match(styles, /@media \(max-width: 520px\)[\s\S]*\.income-overview\s*\{[^}]*grid-template-columns:\s*1fr/);
});

test("v4 shell: one home screen, four tabs, a contextual FAB and top bar", () => {
  const html = read("index.html");
  const source = read("app.js");
  const styles = read("styles.css");
  // מסך "סיכום" מוזג לתוך "היום" — אין יותר שני מסכי בית
  assert.doesNotMatch(html, /id="view-overview"|data-view="overview"/);
  assert.equal(html.match(/class="nav-btn/g).length, 4);
  // רצועת היום לפני מרכז התזכורות, ושניהם לפני היומן
  const strip = html.indexOf('id="todayStrip"'), hub = html.indexOf('id="reminderHub"'), cal = html.indexOf('id="homeCalendar"');
  assert.ok(strip > -1 && strip < hub && hub < cal);
  // FAB: כפתור אמיתי שממופה לפעולה של המסך הפעיל, ונעלם כשמודאל פתוח
  assert.match(html, /<button id="fab" class="fab" type="button"[^>]+onclick="App\.fabAction\(\)"/);
  assert.match(source, /const FAB_BY_VIEW = \{/);
  assert.match(styles, /body\.modal-open \.fab \{ display: none; \}/);
  // כותרת הקשרית במקום כרטיס מותג
  assert.match(html, /id="topbarContext"/);
  assert.match(source, /function updateChrome\(/);
});

test("v4 calendar: three-day grid, smart scroll, payment state on blocks", () => {
  const source = read("app.js");
  const styles = read("styles.css");
  assert.match(source, /function renderWeekGrid\(day, span = 7\)/);
  assert.match(source, /seg\("3d", "3 ימים"\)/);
  assert.match(source, /function smartCalTop\(/);
  assert.match(source, /const lessonStateClass = /);
  assert.match(styles, /\.wg-block\.is-done\.is-unpaid/);
  assert.match(styles, /grid-template-columns: repeat\(var\(--wg-cols, 7\), minmax\(0, 1fr\)\)/);
});

test("v4 income chart is SVG driven by design tokens, with hover and keyboard access", () => {
  const html = read("index.html");
  const source = read("app.js");
  assert.doesNotMatch(html, /<canvas id="incomeChart"/);
  assert.match(html, /<div id="incomeChart" class="income-chart" role="img"/);
  assert.match(source, /<svg viewBox="0 0 \$\{W\} \$\{H\}" class="chart-svg" role="list"/);
  assert.match(source, /class="chart-bar [^>]*tabindex="0" role="listitem"/);
  assert.doesNotMatch(source, /getContext\("2d"\)/);
});

test("lesson reminders are shown once across the page and the service worker", () => {
  const worker = read("service-worker.js");
  const source = read("app.js");
  const push = read("src/push.js");
  // כל פריט push נושא חתימה — מפתח הדדופ המשותף
  assert.match(push, /sig:/);
  // SW: מפתח מטמון לכל חתימה (בלי read-modify-write), ומטמון ה-push שורד עדכון גרסה
  assert.match(worker, /shown\//);
  assert.match(worker, /k !== CACHE && k !== PUSH_DATA/);
  // SW: כשהכל כבר הוצג — הצגה חוזרת שקטה, לא fallback גנרי
  assert.match(worker, /silent: true/);
  // אפליקציה: כשה-push בריא השרת הוא הבעלים של כל התזכורות והדף ממלא רק את הפער שהסנכרון האחרון השאיר; מה שה-SW הציג נכנס ל-notified
  assert.match(source, /await shownSigs\(\)/);
  assert.match(source, /const pushHealthy = sync\?\.state === "ok" && await pushSubscribed\(\)/);
  assert.match(source, /pageDueItems\(/);
});

test("service worker registration lives outside the app module", () => {
  const html = read("index.html");
  const source = read("app.js");
  // SW ישן מגיש src/* מהמטמון; אם app.js החדש נכשל בטעינה, ה-reload ב-controllerchange עדיין חייב לרוץ
  assert.match(html, /navigator\.serviceWorker\.register\("service-worker\.js"\)/);
  assert.match(html, /controllerchange/);
  assert.doesNotMatch(source, /serviceWorker\.register\(/);
});

test("index.html and the service worker precache the same app.js version and the WhatsApp module", () => {
  const html = read("index.html");
  const worker = read("service-worker.js");
  const v = parseInt(html.split("app.js?v=")[1], 10);
  assert.ok(worker.includes(`"app.js?v=${v}"`), `service worker must precache app.js?v=${v}`);
  assert.ok(worker.includes("\"src/whatsapp.js\""), "service worker must precache src/whatsapp.js");
});

test("a change is uploaded when the app is left, and a change made during a sync is not dropped", () => {
  const source = read("app.js");
  assert.match(source, /if \(document\.hidden\) \{ flushAccountSync\(\); return; \}/);
  // מי שקורא באמצע סנכרון מחכה גם לסיבוב הנוסף: ההתנתקות מוחקת את המכשיר רק אחרי שהשינוי האחרון עלה
  assert.match(source, /if \(syncRun\) \{ syncAgain = true; return syncRun; \}/);
  assert.match(source, /syncState\?\.ok !== false && Date\.now\(\) - lastPull < 15e3/);
});

test("a cancelled lesson reaches the account at once, and a lost connection is tried again and told", () => {
  const source = read("app.js");
  assert.match(source, /delay \?\? \(unsavedPlan\(\) \? 0 : lastSync \+ 2000 - Date\.now\(\)\)/);
  assert.match(source, /syncState = \{ ok: false, at: Date\.now\(\) \};\s+warnUnsaved\(\);[\s\S]{0,80}scheduleAccountSync\(retryIn\)/);
  assert.match(source, /addEventListener\("online", \(\) => \{ if \(syncState\?\.ok === false\) void syncAccount\(\); \}\)/);
  // אחרי שלוש התנגשויות השינוי לא בחשבון, ואסור לאשר אותו
  assert.match(source, /if \(put\.status !== 409 \|\| round === 2\) throw/);
  assert.match(read("src/account.js"), /signal: AbortSignal\.timeout/);
});

test("a device that was just updated takes from the account what its old version did not know, and does not erase it", () => {
  assert.match(read("app.js"), /if \(data\) \{\s+const merged = mergeSnapshots\(meta\.base, snap\(\), data\)/);
  assert.match(read("src/account.js"), /"\/me\/data", \{ data, baseVersion, meet: true \}/);
});

test("the Meet field and card exist only for the owner, and signing out forgets that", () => {
  const source = read("app.js");
  assert.match(source, /\$\{isMeetOwner\(\) \? meetFieldHtml\(s\) : ""\}/);
  assert.match(source, /\$\{isMeetOwner\(\) \? meetSettingsHtml\(\) : ""\}/);
  assert.match(source, /for \(const k of \[SYNC_KEY, [^\]]*MEET_OWNER_KEY[^\]]*\]\)/);
  assert.match(source, /p\.get\("meet"\)/);
  assert.match(source, /\["f-meet", "err-meet", /);
  // כרטיס שהיה פתוח כשהקישור הגיע מהשרת לא מוחק אותו בשמירה, ומכשיר שלא שמע מי בעל החשבון שואל שוב
  assert.match(source, /meetField\.value !== meetField\.defaultValue && \{ meetLink \}/);
  assert.match(source, /refreshMeetStatus = \(\) => \{ if \(lsGet\(MEET_OWNER_KEY\) !== ""\)/);
  // טלפון שהתנתק לא ממשיך לקבל התראות עם שמות של תלמידים
  assert.match(source, /sub: null \}\)[\s\S]{0,80}await signOutUser\(\)/);
  assert.match(read("service-worker.js"), /"src\/meet\.js"/);
});

test("WhatsApp opens in the same browsing context on phones", () => {
  const source = read("app.js");
  // window.open(wa.me) פתח חלון דפדפן מעל האפליקציה המותקנת שנשאר לבן אחרי החזרה — במובייל מנווטים באותו הקשר
  assert.doesNotMatch(source, /window\.open\(`https:\/\/wa\.me/);
  assert.match(source, /whatsappLinks\(/);
});

test("reminder settings expose morning time and payment mode", () => {
  const source = read("app.js");
  assert.match(source, /App\.updateSetting\('morningReminderTime', this\.value\)/);
  assert.match(source, /App\.updateSetting\('payReminderMode', this\.value\)/);
  assert.match(source, /<option value="nextMorning"/);
  assert.match(source, /\["remindMinutes", "morningReminderTime", "payReminderMode", [^\]]*\]\.includes\(key\)\) reschedule\(\)/);
});

test("push deep links open the reminder hub and highlight the target", () => {
  const source = read("app.js");
  const styles = read("styles.css");
  assert.match(source, /p\.get\("hub"\)/);
  assert.match(source, /p\.get\("pay"\)/);
  assert.match(source, /function highlightHub\(/);
  assert.match(source, /hub-payment-student-\$\{/);
  // שיעור שלא אושר עדיין לא חלק מהחוב — קודם מדגישים את האישור, ואז את כרטיס התשלום
  assert.match(source, /pendingConfirmations\(\)\.some\(/);
  // פתיחת ה-hub ישירות על ה-<details> החי (ה-toggle שומר את זה)
  assert.match(source, /box\.open = true/);
  assert.match(styles, /\.is-highlight\s*\{/);
  assert.match(styles, /prefers-reduced-motion: reduce\)[^}]*\.hub-group, \.payment-account/s);
});
