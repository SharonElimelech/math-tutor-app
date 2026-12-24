import { reminderSignature } from "./reminders.js";
import { fillTemplate, normalizePhone } from "./whatsapp.js";

// שיעורי אונליין: כללים משותפים לאפליקציה ולשרת. תלמיד עם קישור Meet מקבל אותו בשעת השיעור,
// והמחשב פותח את הפגישה. השעות הן שעון ישראל גם בשרת, שרץ ב-UTC.
const MIN = 60e3, DAY = 24 * 60 * MIN;
const LEAD = 3 * MIN; // כמה לפני השיעור הפגישה נפתחת במחשב
const GAP = 10 * MIN; // עד 10 דקות בין שיעורים = אותו רצף: בלי הודעה שנייה ובלי פתיחה שנייה

// "" = אין קישור, null = זה לא חדר Meet
export function cleanMeetLink(raw) {
  const value = String(raw ?? "").trim();
  if (!value) return "";
  const room = value.match(/^(?:https?:\/\/)?meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})\/?(?:[?#]\S*)?$/i)?.[1];
  return room ? `https://meet.google.com/${room.toLowerCase()}` : null;
}

const clock = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Jerusalem", hourCycle: "h23",
  year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric"
});
const offset = ms => {
  const p = Object.fromEntries(clock.formatToParts(ms).map(x => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - ms;
};
export function israelEpoch(date, time) {
  const wall = Date.parse(`${date}T${time}:00Z`);
  return wall - offset(wall - offset(wall));
}

const first = name => name.trim().split(/\s+/)[0];
export function meetText(lesson, student, template = "") {
  const link = student.meetLink, toStudent = !!student.studentPhone;
  const name = toStudent ? student.name : student.parentName;
  if (template) {
    const text = fillTemplate(template, { שם: name, תלמיד: student.name, הורה: student.parentName, יום: "היום", שעה: lesson.time, נושא: lesson.topic, קישור: link });
    return text.includes(link) ? text : `${text}\n${link}`;
  }
  const hi = name ? `היי ${first(name)}` : "היי";
  return toStudent
    ? `${hi}, אפשר להיכנס לשיעור: ${link}`
    : `${hi}, הקישור לשיעור של ${first(student.name)}: ${link}`;
}

// למה קישור לא יצא: אותן מילים בהתראה לטלפון ובכרטיס שבהגדרות
export const MEET_PROBLEMS = {
  no_phone: "אין מספר טלפון בכרטיס התלמיד.",
  no_whatsapp: "המספר לא נמצא בוואטסאפ.",
  signed_out: "וואטסאפ ווב לא מחובר במחשב.",
  send_failed: "השליחה מהמחשב נכשלה.",
  daily_cap: "המחשב עצר אחרי 40 הודעות היום."
};

// השורות בכרטיס "שיעורי אונליין", [צבע, טקסט]: האם המחשב מחובר, ומה עלה בגורל הקישור האחרון
export function meetLines({ seen, last, failed }, now) {
  const when = ms => {
    const at = new Date(ms), time = `ב-${at.toTimeString().slice(0, 5)}`;
    return at.toDateString() === new Date(now).toDateString() ? time : `ב-${at.getDate()}.${at.getMonth() + 1} ${time}`;
  };
  const lines = [!seen ? ["err", "המחשב עוד לא התחבר, ולכן קישורים לא יישלחו."]
    : now - seen <= 5 * MIN ? ["ok", "✓ המחשב מחובר"]
    : ["warn", `המחשב התחבר לאחרונה ${when(seen)}. לפני שיעור הוא צריך להיות דולק או במצב שינה.`]];
  if (failed) lines.push(["err", MEET_PROBLEMS[failed.code]
    ? `הקישור לא נשלח ל${failed.name} ${when(failed.at)}. ${MEET_PROBLEMS[failed.code]}`
    : `לא בטוח שהקישור נשלח ל${failed.name} ${when(failed.at)}. כדאי להסתכל בצ'אט.`]);
  else if (last) lines.push(["ok", `✓ הקישור האחרון נשלח ל${last.name} ${when(last.at)}`]);
  return lines;
}

// השיעורים סביב הטווח לפי סדר. סינון לפי תאריך לפני חישוב השעות: ל-Worker חינמי יש 10ms לבקשה
function timeline(data, from, to) {
  const day = ms => new Date(ms).toISOString().slice(0, 10), low = day(from - DAY), high = day(to + DAY);
  const students = new Map(data.students.map(s => [s.id, s]));
  return data.lessons
    .filter(l => l.date >= low && l.date <= high && students.has(l.studentId))
    .map(lesson => {
      const start = israelEpoch(lesson.date, lesson.time);
      return { lesson, student: students.get(lesson.studentId), start, end: start + (Number(lesson.duration) || 60) * MIN };
    })
    .sort((a, b) => a.start - b.start || (a.lesson.id < b.lesson.id ? -1 : 1));
}

// ההודעות: אחת לכל שיעור אונליין שלא בוצע, ואחת בלבד לרצף שיעורים של אותו תלמיד
export function onlineLessons(data, from, to) {
  if (data.settings?.meetAuto !== true) return [];
  const until = new Map(), out = [];
  for (const { lesson, student, start, end } of timeline(data, from, to)) {
    const before = until.get(student.id) ?? -Infinity;
    until.set(student.id, Math.max(before, end));
    if (start <= before + GAP || lesson.done || !student.meetLink || start < from || start >= to) continue;
    out.push({
      key: reminderSignature(lesson), start, name: student.name,
      phone: normalizePhone(student.studentPhone || student.phone),
      text: meetText(lesson, student, data.settings.meetMessage)
    });
  }
  return out;
}

// שינוי במה שהמחשב כבר מחזיק ברשימה לשליחה, יומיים קדימה. null = מה שתוכנן לא השתנה, או שהמתג כובה (הוא מאשר בעצמו).
// cancelled = רק ירדו הודעות, ולא עברו לשעה או ליום אחר. start = השעה הראשונה שהשתנתה: אחריה כבר אי אפשר להבטיח שהקישור לא נשלח
export function planChange(before, after, now) {
  if (!before || after.settings?.meetAuto !== true) return null;
  const plan = (data, days = 2) => onlineLessons(data, now, now + days * DAY), text = x => JSON.stringify(x), id = x => x.key.slice(0, -17);
  const was = plan(before), is = plan(after), had = new Set(was.map(text)), kept = new Set(is.map(text));
  const gone = was.filter(x => !kept.has(text(x)));
  if (!gone.length) return null;
  const later = new Set(plan(after, 400).map(id));
  return { cancelled: is.every(x => had.has(text(x))) && !gone.some(x => later.has(id(x))), start: gone[0].start };
}

// הפגישות: אחת לכל רצף שיעורים באותו קישור. quiet = שיעור אחר עדיין מתקיים כשהיא נפתחת
export function meetings(data, from, to) {
  if (data.settings?.meetAuto !== true) return [];
  const all = timeline(data, from, to), rooms = [], latest = new Map();
  for (const x of all) {
    const link = x.student.meetLink;
    if (!link) continue;
    let room = latest.get(link);
    if (!room || x.start > room.until + GAP) {
      room = { link, lessons: [], until: x.end };
      latest.set(link, room);
      rooms.push(room);
    }
    room.lessons.push(x);
    room.until = Math.max(room.until, x.end);
  }
  return rooms.map(({ link, lessons }) => {
    const [{ lesson, start }] = lessons, left = lessons.filter(x => !x.lesson.done), opens = start - LEAD;
    return {
      key: reminderSignature(lesson), start, end: Math.max(...left.map(x => x.end)),
      name: [...new Set(left.map(x => x.student.name))].join(", "), link,
      quiet: all.some(x => !x.lesson.done && x.start <= opens && x.end > opens)
    };
  }).filter(m => m.end > from && m.start < to);
}
