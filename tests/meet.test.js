import assert from "node:assert/strict";
import test from "node:test";

import { cleanMeetLink, israelEpoch, meetLines, meetText, meetings, onlineLessons, planChange } from "../src/meet.js";

const link = "https://meet.google.com/abc-defg-hij", at = Date.parse;
const dana = { id: "s1", name: "דנה כהן", parentName: "רונית לוי", phone: "0501111111", studentPhone: "0521111111", price: 120, notes: "", meetLink: link };
const lesson = (id, time, over = {}) => ({ id, studentId: "s1", date: "2026-12-21", time, topic: "", duration: 60, paid: false, done: false, ...over });
const data = (students, lessons) => ({ students, lessons, settings: { meetAuto: true } });
const day = [at("2026-12-21T00:00:00Z"), at("2026-12-22T00:00:00Z")];

test("only a Meet room is accepted, and it is stored in one form", () => {
  for (const raw of [link, ` ${link} `, "meet.google.com/abc-defg-hij", `${link}?authuser=0`, `${link}/`, "HTTPS://Meet.Google.com/ABC-defg-hij"]) assert.equal(cleanMeetLink(raw), link);
  for (const raw of ["", "  ", undefined]) assert.equal(cleanMeetLink(raw), "");
  for (const raw of ["https://meet.google.com/", "https://meet.google.com.evil.com/abc-defg-hij", "https://zoom.us/j/1", "javascript:alert(1)//meet.google.com/abc-defg-hij", "https://meet.google.com/lookup/abc", `${link}x`]) assert.equal(cleanMeetLink(raw), null);
});

test("lesson times are Israel time, across both clock changes", () => {
  for (const [date, utc] of [["2026-12-21", "14"], ["2027-03-26", "13"], ["2027-07-01", "13"], ["2027-10-31", "14"]]) {
    assert.equal(israelEpoch(date, "16:00"), at(`${date}T${utc}:00:00Z`));
  }
  assert.equal(israelEpoch("2027-03-26", "01:30"), at("2027-03-25T23:30:00Z"), "the night the clock moves");
});

test("text for a student, a parent, a template, and a template without the link", () => {
  const l = lesson("a", "16:00");
  assert.equal(meetText(l, dana), `היי דנה, אפשר להיכנס לשיעור: ${link}`);
  assert.equal(meetText(l, { ...dana, studentPhone: "" }), `היי רונית, הקישור לשיעור של דנה: ${link}`);
  assert.equal(meetText(l, { ...dana, studentPhone: "", parentName: "" }), `היי, הקישור לשיעור של דנה: ${link}`);
  assert.equal(meetText(l, dana, "שלום {שם}, {יום} ב-{שעה}"), `שלום דנה כהן, היום ב-16:00\n${link}`);
  assert.equal(meetText(l, dana, "{קישור} מחכה"), `${link} מחכה`);
});

test("the card says whether the PC is there, and what became of the last link", () => {
  const now = new Date(2026, 11, 21, 16, 10).getTime(), ago = minutes => now - minutes * 60e3;
  const lines = over => meetLines({ seen: ago(1), last: null, failed: null, ...over }, now), last = { name: "דנה", at: ago(10) };
  assert.deepEqual(lines({ seen: null }), [["err", "המחשב עוד לא התחבר, ולכן קישורים לא יישלחו."]]);
  assert.deepEqual(lines({ last }), [["ok", "✓ המחשב מחובר"], ["ok", "✓ הקישור האחרון נשלח לדנה ב-16:00"]]);
  assert.deepEqual(lines({ seen: ago(50) }), [["warn", "המחשב התחבר לאחרונה ב-15:20. לפני שיעור הוא צריך להיות דולק או במצב שינה."]]);
  assert.match(lines({ seen: ago(24 * 60) })[0][1], /^המחשב התחבר לאחרונה ב-20\.12 ב-16:10\. /);
  assert.deepEqual(lines({ last, failed: { name: "נועה", code: "no_whatsapp", at: ago(8) } })[1], ["err", "הקישור לא נשלח לנועה ב-16:02. המספר לא נמצא בוואטסאפ."]);
  assert.deepEqual(lines({ failed: { name: "נועה", code: "unclear", at: ago(8) } })[1], ["err", "לא בטוח שהקישור נשלח לנועה ב-16:02. כדאי להסתכל בצ'אט."]);
});

test("messages: online lessons that are not done, and nothing when switched off", () => {
  const d = data([dana, { ...dana, id: "s2", meetLink: undefined }], [lesson("a", "16:00"), lesson("b", "18:00", { done: true }), lesson("c", "19:00", { studentId: "s2" })]);
  assert.deepEqual(onlineLessons(d, ...day), [{ key: "a:2026-12-21:16:00", start: at("2026-12-21T14:00:00Z"), name: "דנה כהן", phone: "972521111111", text: `היי דנה, אפשר להיכנס לשיעור: ${link}` }]);
  assert.equal(onlineLessons({ ...d, settings: { meetAuto: true, meetMessage: "{קישור} מחכה" } }, ...day)[0].text, `${link} מחכה`);
  assert.deepEqual([onlineLessons({ ...d, settings: {} }, ...day), meetings({ ...d, settings: {} }, ...day)], [[], []]);
});

test("back-to-back lessons: one message and one meeting, also after the first is marked done", () => {
  for (const done of [false, true]) {
    const d = data([dana], [lesson("a", "16:00", { done }), lesson("b", "17:00")]);
    assert.deepEqual(onlineLessons(d, ...day).map(l => l.key), done ? [] : ["a:2026-12-21:16:00"]);
    assert.deepEqual(meetings(d, ...day).map(m => [m.key, m.end, m.name]), [["a:2026-12-21:16:00", at("2026-12-21T16:00:00Z"), "דנה כהן"]]);
  }
  const early = data([dana], [lesson("a", "16:00"), lesson("b", "17:00", { done: true })]);
  assert.deepEqual(meetings(early, ...day).map(m => m.end), [at("2026-12-21T15:00:00Z")], "the second one will not take place");
  const after = time => { const d = data([dana], [lesson("a", "16:00"), lesson("b", time)]); return [onlineLessons(d, ...day).length, meetings(d, ...day).length]; };
  assert.deepEqual([after("17:10"), after("17:11")], [[1, 1], [2, 2]], "a break of up to ten minutes");
  assert.equal(onlineLessons(data([dana], [lesson("a", "16:00"), lesson("b", "16:00")]), ...day).length, 1, "written down twice");
  const inside = data([dana], [lesson("a", "16:00", { duration: 120 }), lesson("b", "16:30", { duration: 30 }), lesson("c", "17:55")]);
  assert.deepEqual([onlineLessons(inside, ...day).length, meetings(inside, ...day).length], [1, 1], "a short one inside a long one");
  assert.equal(onlineLessons(data([dana], [lesson("a", "16:00", { duration: 0 }), lesson("b", "17:00")]), ...day).length, 1, "no duration counts as an hour");
});

test("a shared lesson: two messages and one meeting", () => {
  const d = data([dana, { ...dana, id: "s2", name: "דן" }], [lesson("a", "16:00"), lesson("b", "16:00", { studentId: "s2" })]);
  assert.equal(onlineLessons(d, ...day).length, 2);
  assert.deepEqual(meetings(d, ...day), [{ key: "a:2026-12-21:16:00", start: at("2026-12-21T14:00:00Z"), end: at("2026-12-21T15:00:00Z"), name: "דנה כהן, דן", link, quiet: false }]);
});

test("a meeting that opens during another lesson is quiet, also when that lesson is in person", () => {
  const d = data([dana, { ...dana, id: "s2", meetLink: undefined }], [lesson("x", "15:00", { studentId: "s2" }), lesson("a", "16:00"), lesson("b", "20:00")]);
  assert.deepEqual(meetings(d, ...day).map(m => m.quiet), [true, false]);
  d.lessons[0] = lesson("x", "15:00", { studentId: "s2", done: true });
  assert.equal(meetings(d, ...day)[0].quiet, false, "that lesson is over");
  d.lessons[0] = lesson("x", "17:00", { studentId: "s2" });
  assert.equal(meetings(d, ...day)[0].quiet, false, "that lesson comes later");
});

test("a change in what the PC is about to send: cancelled, or different", () => {
  const now = at("2026-12-21T08:00:00Z"), start = at("2026-12-21T14:00:00Z"), before = data([dana], [lesson("a", "16:00"), lesson("b", "19:00")]);
  const after = (lessons, student = dana, settings = {}) => planChange(before, { ...data([student], lessons), settings: { meetAuto: true, ...settings } }, now);
  const [a, b] = before.lessons;
  assert.equal(after([a, b]), null, "nothing changed");
  assert.equal(after([{ ...a, paid: true, topic: "שברים" }, b, lesson("c", "21:00")]), null, "payment, a topic and a new lesson leave what was planned as it was");
  assert.deepEqual(after([b]), { cancelled: true, start }, "deleted");
  assert.deepEqual(after([{ ...a, done: true }, b]), { cancelled: true, start }, "marked as done");
  assert.deepEqual(after([a, b], { ...dana, meetLink: "" }), { cancelled: true, start }, "the link was deleted in the card");
  assert.deepEqual(after([{ ...a, time: "17:00" }, b]), { cancelled: false, start }, "moved: the old time counts");
  assert.deepEqual(after([{ ...a, date: "2026-12-28" }, b]), { cancelled: false, start }, "moved to next week");
  assert.deepEqual(after([{ ...a, date: "2026-12-14" }, b]), { cancelled: true, start }, "moved to the past, where nothing is sent");
  const pair = data([dana], [a, lesson("c", "17:00"), b]);
  assert.deepEqual(planChange(pair, data([dana], pair.lessons.slice(1)), now), { cancelled: false, start }, "the next lesson right after it now gets the link");
  assert.deepEqual(after([a, b], { ...dana, studentPhone: "0529999999" }), { cancelled: false, start }, "another phone");
  assert.equal(after([a, b], dana, { meetAuto: false }), null, "the switch says it by itself");
  assert.equal(planChange(before, data([dana], [b]), start + 1), null, "after its time nobody can promise anything");
  assert.equal(planChange(before, data([dana], [a, b]), now - 3 * 864e5), null);
  assert.equal(planChange(before, data([dana], []), now - 3 * 864e5), null, "the PC does not have lessons that are more than two days ahead");
  assert.equal(planChange(null, before, now), null, "a device that was never synced");
});

test("the lists cover exactly the asked time, also around midnight in Israel", () => {
  const d = data([dana], [lesson("late", "23:30", { date: "2026-12-20", duration: 240 }), lesson("a", "16:00"), lesson("next", "00:30", { date: "2026-12-22" })]);
  const starts = (list, from, to) => list(d, at(from), at(to)).map(x => x.key.split(":")[0]);
  assert.deepEqual(starts(onlineLessons, "2026-12-21T14:00:00Z", "2026-12-21T22:30:00Z"), ["a"], "from is inside, to is outside");
  assert.deepEqual(starts(onlineLessons, "2026-12-21T14:00:01Z", "2026-12-21T22:30:01Z"), ["next"]);
  assert.deepEqual(starts(meetings, "2026-12-21T00:00:00Z", "2026-12-21T23:00:00Z"), ["late", "a", "next"], "a running lesson is still listed");
  assert.deepEqual(starts(meetings, "2026-12-21T01:30:00Z", "2026-12-21T14:00:00Z"), []);
});
