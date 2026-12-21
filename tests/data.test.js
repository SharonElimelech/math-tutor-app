import assert from "node:assert/strict";
import test from "node:test";

import {
  APP_VERSION,
  DEFAULT_SETTINGS,
  createSnapshot,
  normalizeSettings,
  parseBackup,
  reminderLeadMinutes
} from "../src/data.js";

const student = { id: "student_1", name: "דנה", parentName: "רונית", phone: "0501234567", studentPhone: "0521234567", price: 120, notes: "" };
const lesson = {
  id: "lesson_1",
  studentId: student.id,
  date: "2026-06-20",
  time: "16:00",
  topic: "אלגברה",
  duration: 60,
  done: false,
  paid: false
};

test("release exposes the expected app version", () => {
  assert.equal(APP_VERSION, "4.1.0");
});

test("settings keep payment info within bounds", () => {
  assert.equal(normalizeSettings({ payInfo: "  bit.ly/pay  " }).payInfo, "bit.ly/pay");
  assert.equal(normalizeSettings({}).payInfo, "");
  assert.throws(() => normalizeSettings({ payInfo: "x".repeat(301) }), /payInfo is too long/);
});

test("lesson keeps biweekly interval and payment date only when valid", () => {
  const [weekly] = parseBackup({ students: [student], lessons: [{ ...lesson, intervalDays: 7 }], settings: {} }).lessons;
  assert.equal(weekly.intervalDays, undefined); // 7 הוא ברירת מחדל — לא נשמר
  const [biweekly] = parseBackup({ students: [student], lessons: [{ ...lesson, intervalDays: 14 }], settings: {} }).lessons;
  assert.equal(biweekly.intervalDays, 14);
  const [paid] = parseBackup({ students: [student], lessons: [{ ...lesson, paid: true, paidAt: "2026-06-25" }], settings: {} }).lessons;
  assert.equal(paid.paidAt, "2026-06-25");
  const [unpaid] = parseBackup({ students: [student], lessons: [{ ...lesson, paid: false, paidAt: "2026-06-25" }], settings: {} }).lessons;
  assert.equal(unpaid.paidAt, undefined); // paidAt חסר משמעות בלי paid
});

test("backup parser normalizes a valid snapshot", () => {
  const result = parseBackup({ students: [student], lessons: [lesson], settings: {} });
  assert.deepEqual(result.students, [student]);
  assert.equal(result.lessons[0].topic, "אלגברה");
  assert.equal(result.settings.currency, DEFAULT_SETTINGS.currency);
});

test("backup parser rejects unsafe identifiers and settings", () => {
  assert.throws(
    () => parseBackup({ students: [{ ...student, id: "x');alert(1)//" }], lessons: [], settings: {} }),
    /id is invalid/
  );
  assert.throws(
    () => normalizeSettings({ currency: "<b>" }),
    /currency is invalid/
  );
});

test("backup parser rejects broken relationships and duplicate IDs", () => {
  assert.throws(
    () => parseBackup({ students: [student], lessons: [{ ...lesson, studentId: "missing" }], settings: {} }),
    /missing student/
  );
  assert.throws(
    () => parseBackup({ students: [student, student], lessons: [], settings: {} }),
    /duplicate student IDs/
  );
});

test("snapshot creation rejects malformed in-memory data", () => {
  assert.throws(() => createSnapshot([student], [{ ...lesson, date: "tomorrow" }], {}), /date is invalid/);
});

test("Meet fields are kept when valid and do not touch other tutors' data", () => {
  const parse = (over, settings = {}) => parseBackup({ students: [{ ...student, ...over }], lessons: [], settings });
  assert.equal(parse({ meetLink: "meet.google.com/abc-defg-hij" }).students[0].meetLink, "https://meet.google.com/abc-defg-hij");
  assert.deepEqual(parse({ meetLink: "https://evil.example" }).students, [student]);
  const off = parse({}, { meetAuto: "yes", meetMessage: " " }).settings;
  assert.deepEqual(["meetAuto" in off, "meetMessage" in off], [false, false]);
  const on = parse({}, { meetAuto: true, meetMessage: "היי {שם}" }).settings;
  assert.deepEqual([on.meetAuto, on.meetMessage], [true, "היי {שם}"]);
});

test("zero-minute reminders remain zero", () => {
  assert.equal(reminderLeadMinutes(0), 0);
  assert.equal(reminderLeadMinutes("15"), 15);
  assert.equal(reminderLeadMinutes(undefined), 30);
});

test("reminder settings: morning time and payment mode normalize with defaults", () => {
  const s = normalizeSettings({});
  assert.equal(s.morningReminderTime, "08:00");
  assert.equal(s.payReminderMode, "afterLesson");
  assert.equal(normalizeSettings({ morningReminderTime: "" }).morningReminderTime, ""); // כבוי
  assert.equal(normalizeSettings({ morningReminderTime: null }).morningReminderTime, "08:00"); // null = כמו חסר
  assert.equal(normalizeSettings({ morningReminderTime: "07:15" }).morningReminderTime, "07:15");
  assert.throws(() => normalizeSettings({ morningReminderTime: "25:99" }), /morningReminderTime is invalid/);
  assert.equal(normalizeSettings({ payReminderMode: "nextMorning" }).payReminderMode, "nextMorning");
  assert.equal(normalizeSettings({ payReminderMode: "off" }).payReminderMode, "off");
  assert.equal(normalizeSettings({ payReminderMode: "whenever" }).payReminderMode, "afterLesson"); // ערך זר → ברירת מחדל
});
