import test from "node:test";
import assert from "node:assert/strict";
import {
  buildIcs,
  buildRequestSummary,
  demoUid,
  icsEscape,
  icsLocalStamp,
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

test("icsLocalStamp renders a basic floating local timestamp", () => {
  assert.equal(icsLocalStamp("2025-03-01", "10:15"), "20250301T101500");
});

test("buildIcs produces a valid VCALENDAR with 45 minute duration", () => {
  const ics = buildIcs(request, new Date("2025-02-20T04:00:00Z"));
  const lines = ics.split("\r\n");
  assert.equal(lines[0], "BEGIN:VCALENDAR");
  assert.ok(lines.includes("VERSION:2.0"));
  assert.ok(lines.includes("PRODID:-//meshPotato//Demo booking//EN"));
  assert.ok(lines.includes("DTSTART:20250301T101500"));
  assert.ok(lines.includes(`DTEND:20250301T110000`));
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
  assert.ok(late.includes("DTSTART:20250301T233000"));
  assert.ok(late.includes("DTEND:20250302T001500"));
  assert.ok(late.includes("DESCRIPTION:Demo request for 2025-03-01 at 23:30 (Hong Kong time).\\nTopic: Geospatial systems / digital twins\\nName: Tai Man Wong\\nOrganisation: Acme Ltd\\nEmail: tai.man@example.com\\nNotes: ties\\; commas\\, and\\nline breaks"));
});

test("buildRequestSummary omits empty optional fields", () => {
  const summary = buildRequestSummary({ ...request, organization: "", notes: "" });
  assert.ok(summary.includes("Demo request for 2025-03-01 at 10:15 (Hong Kong time)."));
  assert.ok(summary.includes("Email: tai.man@example.com"));
  assert.ok(!summary.includes("Organisation"));
  assert.ok(!summary.includes("Notes"));
});

test("icsEscape escapes backslashes, separators and newlines", () => {
  assert.equal(icsEscape("a\\b;c,d\ne"), "a\\\\b\\;c\\,d\\ne");
});

test("demoUid is unique and namespaced", () => {
  const first = demoUid();
  const second = demoUid();
  assert.notEqual(first, second);
  assert.ok(first.endsWith("@meshpotato") && second.endsWith("@meshpotato"));
});
