// מיזוג בין מכשירים של אותו חשבון — שלושה כיוונים, לכל תלמיד/שיעור לפי id:
//   base   = מה שהיה בסנכרון האחרון (משותף לשני הצדדים)
//   local  = מה שיש עכשיו במכשיר
//   remote = מה שיש עכשיו בחשבון (מכשיר אחר שמר בינתיים)
// נוספה בצד אחד → נכנסת. נמחקה בצד אחד → נמחקת (לא "חוזרת לחיים" מהמכשיר השני).
// קיימת בשניהם → מהצד ששינה: תלמיד והגדרות לפי שדה, ושיעור שלם, כי התאריך והשעה שלו הולכים יחד.
// ponytail: אותו דבר שונה בשני המכשירים — המכשיר שמסנכרן אחרון גובר.
import { DEFAULT_SETTINGS } from "./data.js";

const canon = v => (v && typeof v === "object" ? JSON.stringify(v, Object.keys(v).sort()) : JSON.stringify(v));
const same = (a, b) => canon(a) === canon(b);

const whole = (base, local, remote) => (same(local, base) ? remote : local);
function byField(base = {}, local, remote) {
  const out = {};
  for (const k of new Set([...Object.keys(local), ...Object.keys(remote)])) out[k] = whole(base[k], local[k], remote[k]);
  return out;
}

function mergeList(base, local, remote, merge) {
  const B = new Map(base.map(r => [r.id, r]));
  const R = new Map(remote.map(r => [r.id, r]));
  const out = [];
  const seen = new Set();
  for (const l of local) {
    seen.add(l.id);
    const b = B.get(l.id), r = R.get(l.id);
    if (r) out.push(merge(b, l, r));           // קיימת בשניהם
    else if (!b) out.push(l);                  // חדשה במכשיר
    // b && !r: נמחקה בחשבון
  }
  for (const r of remote) {
    if (seen.has(r.id)) continue;
    if (!B.has(r.id)) out.push(r);             // חדשה בחשבון
    // B.has && !local: נמחקה במכשיר
  }
  return out;
}

export function mergeSnapshots(base, local, remote) {
  const b = base || { students: [], lessons: [] };
  return {
    students: mergeList(b.students, local.students, remote.students, byField),
    lessons: mergeList(b.lessons, local.lessons, remote.lessons, whole),
    // סנכרון ראשון במכשיר: הגדרה שלא נגעו בה כאן (עדיין ברירת המחדל) נלקחת מהחשבון ולא דורסת אותו
    settings: byField(b.settings || DEFAULT_SETTINGS, local.settings || {}, remote.settings || {})
  };
}

export const sameSnapshot = (a, b) =>
  same(a.settings, b.settings) &&
  ["students", "lessons"].every(k => a[k].length === b[k].length && a[k].every((r, i) => same(r, b[k][i])));
