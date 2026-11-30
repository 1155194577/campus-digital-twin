import test from "node:test";
import assert from "node:assert/strict";
import {
  buildIcs,
  buildRequestSummary,
  demoUid,
  icsEscape,
  hongKongDate,
  isUpcomingSlot,
  meetingLengthMinutes,
  timeSlots,
} from "../lib/demo-booking.ts";

const request = {
  name: "Tai Man Wong",
  email: "tai.man@example.com",
  organization: "Acme Ltd",
  topic: "Geospatial systems / digital twins",
  date: "2025-03-01",
  time: "10:15",
  notes: "Interested in CUHK campus twin, lifts and tactile maps",
};

test("time slots cover HKT office hours in 30 minute steps", () => {
  assert.equal(timeSlots.length, 18);
  assert.equal(timeSlots[0], "09:00");
  assert.equal(timeSlots.at(-1), "17:30");
  assert.deepEqual(timeSlots[3], "10:30");
});

test("slot validation uses the Hong Kong date and rejects past or invalid slots", () => {
  const now = new Date("2025-02-28T16:30:00Z");
  assert.equal(hongKongDate(now), "2025-03-01");
  assert.equal(isUpcomingSlot("2025-02-28", "17:30", now), false);
  assert.equal(isUpcomingSlot("2025-03-01", "09:00", now), true);
  assert.equal(isUpcomingSlot("2025-03-01", "09:00", new Date("2025-03-01T01:00:00Z")), false);
  assert.equal(isUpcomingSlot("2025-03-01", "10:15", now), false);
  assert.equal(isUpcomingSlot("2025-02-31", "09:00", now), false);
  assert.equal(isUpcomingSlot("2025-13-01", "09:00", now), false);
});

test("buildIcs produces a valid VCALENDAR with 45 minute duration", () => {
  const ics = buildIcs(request, new Date("2025-02-20T04:00:00Z"));
  const lines = ics.split("\r\n");
  assert.equal(lines[0], "BEGIN:VCALENDAR");
  assert.ok(lines.includes("VERSION:2.0"));
  assert.ok(lines.includes("PRODID:-//meshPotato//Demo booking//EN"));
  assert.ok(lines.includes("DTSTART:20250301T021500Z"));
  assert.ok(lines.includes(`DTEND:20250301T030000Z`));
  assert.equal(meetingLengthMinutes, 45);
  assert.ok(lines.some(line => line.startsWith("DTSTAMP:20250220T040000Z")));
  assert.ok(lines.some(line => line.startsWith("UID:") && line.endsWith("@meshpotato")));
  assert.ok(lines.includes("SUMMARY:meshPotato demo: Geospatial systems / digital twins"));
  assert.ok(lines.includes("STATUS:TENTATIVE"));
  assert.equal(lines.at(-2), "END:VCALENDAR");
  assert.ok(ics.endsWith("\r\n"));
});

test("buildIcs rolls the end time over midnight and escapes text fields", () => {
  const late = buildIcs({ ...request, date: "2025-03-01", time: "23:30", notes: "ties; commas, and\nline breaks" });
  assert.ok(late.includes("DTSTART:20250301T153000Z"));
  assert.ok(late.includes("DTEND:20250301T161500Z"));
  assert.ok(late.replaceAll("\r\n ", "").includes("DESCRIPTION:Demo request for 2025-03-01 at 23:30 (Hong Kong time).\\nTopic: Geospatial systems / digital twins\\nName: Tai Man Wong\\nOrganisation: Acme Ltd\\nEmail: tai.man@example.com\\nNotes: ties\\; commas\\, and\\nline breaks"));
});

test("buildIcs handles UTC date boundaries and folds UTF-8 lines at 75 octets", () => {
  const notes = "香港🏫".repeat(30);
  const ics = buildIcs({ ...request, date: "2025-03-01", time: "07:30", notes });
  const lines = ics.split("\r\n");
  assert.ok(lines.includes("DTSTART:20250228T233000Z"));
  assert.ok(lines.includes("DTEND:20250301T001500Z"));
  assert.ok(lines.every(line => Buffer.byteLength(line) <= 75));
  assert.ok(lines.some(line => line.startsWith(" ")));
  assert.ok(ics.replaceAll("\r\n ", "").includes(`Notes: ${notes}`));
});

test("buildRequestSummary omits empty optional fields", () => {
  const summary = buildRequestSummary({ ...request, organization: "", notes: "" });
  assert.ok(summary.includes("Demo request for 2025-03-01 at 10:15 (Hong Kong time)."));
  assert.ok(summary.includes("Email: tai.man@example.com"));
  assert.ok(!summary.includes("Organisation"));
  assert.ok(!summary.includes("Notes"));
});

test("Traditional Chinese calendar files localize the title and details without moving the time slot", () => {
  const localizedRequest = { ...request, topic: "Campus Atlas 導覽" };
  const ics = buildIcs(localizedRequest, new Date("2025-02-20T04:00:00Z"), "zh").replaceAll("\r\n ", "");
  assert.ok(ics.includes("DTSTART:20250301T021500Z"));
  assert.ok(ics.includes("SUMMARY:meshPotato 示範：Campus Atlas 導覽"));
  assert.ok(ics.includes("DESCRIPTION:示範預約申請：2025-03-01 10:15（香港時間）。\\n主題：Campus Atlas 導覽\\n姓名：Tai Man Wong\\n機構：Acme Ltd\\n電郵：tai.man@example.com\\n備註："));
});

test("icsEscape escapes backslashes, separators and newlines", () => {
  assert.equal(icsEscape("a\\b;c,d\ne"), "a\\\\b\\;c\\,d\\ne");
  assert.equal(icsEscape("a\rb\r\nc"), "a\\nb\\nc");
});

test("demoUid is unique and namespaced", () => {
  const first = demoUid();
  const second = demoUid();
  assert.notEqual(first, second);
  assert.ok(first.endsWith("@meshpotato") && second.endsWith("@meshpotato"));
});
