import type { LandingLanguage } from "./landing-language";

export type DemoRequest = {
  name: string;
  email: string;
  organization: string;
  topic: string;
  date: string;
  time: string;
  notes: string;
};

export const meetingLengthMinutes = 45;
const hongKongOffsetMs = 8 * 60 * 60_000;

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

export const timeSlots = Array.from({ length: 18 }, (_, index) => {
  const total = 540 + index * 30;
  return `${pad(Math.floor(total / 60))}:${pad(total % 60)}`;
});

export function icsEscape(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n?|\n/g, "\\n");
}

export function hongKongDate(now = new Date()): string {
  return new Date(now.getTime() + hongKongOffsetMs).toISOString().slice(0, 10);
}

function hongKongSlot(date: string, time: string): Date {
  return new Date(Date.parse(`${date}T${time}:00Z`) - hongKongOffsetMs);
}

export function isUpcomingSlot(date: string, time: string, now = new Date()): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !timeSlots.includes(time)) return false;
  const start = hongKongSlot(date, time);
  return start > now && hongKongDate(start) === date;
}

export function icsUtcNow(now = new Date()): string {
  return `${now.toISOString().slice(0, 19).replace(/[-:]/g, "")}Z`;
}

export function demoUid(now = new Date()): string {
  return `${now.getTime()}-${Math.random().toString(36).slice(2, 10)}@meshpotato`;
}

const calendarCopy = {
  en: {
    title: "meshPotato demo: ",
    slot: (date: string, time: string) => `Demo request for ${date} at ${time} (Hong Kong time).`,
    fields: { topic: "Topic: ", name: "Name: ", organization: "Organisation: ", email: "Email: ", notes: "Notes: " },
  },
  zh: {
    title: "meshPotato 示範：",
    slot: (date: string, time: string) => `示範預約申請：${date} ${time}（香港時間）。`,
    fields: { topic: "主題：", name: "姓名：", organization: "機構：", email: "電郵：", notes: "備註：" },
  },
};

export function buildRequestSummary(request: DemoRequest, language: LandingLanguage = "en"): string {
  const { slot, fields } = calendarCopy[language];
  return [
    slot(request.date, request.time),
    fields.topic + request.topic,
    fields.name + request.name,
    request.organization ? fields.organization + request.organization : "",
    fields.email + request.email,
    request.notes ? fields.notes + request.notes : "",
  ]
    .filter(Boolean)
    .join("\n");
}

export function buildIcs(request: DemoRequest, now = new Date(), language: LandingLanguage = "en"): string {
  const start = hongKongSlot(request.date, request.time);
  const end = new Date(start.getTime() + meetingLengthMinutes * 60_000);
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//meshPotato//Demo booking//EN",
    "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT",
    `UID:${demoUid(now)}`,
    `DTSTAMP:${icsUtcNow(now)}`,
    `DTSTART:${icsUtcNow(start)}`,
    `DTEND:${icsUtcNow(end)}`,
    `SUMMARY:${icsEscape(calendarCopy[language].title + request.topic)}`,
    `DESCRIPTION:${icsEscape(buildRequestSummary(request, language))}`,
    "STATUS:TENTATIVE",
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return `${lines.map(foldIcsLine).join("\r\n")}\r\n`;
}

function foldIcsLine(line: string): string {
  const encoder = new TextEncoder();
  let folded = "";
  let bytes = 0;
  for (const character of line) {
    const size = encoder.encode(character).length;
    if (bytes + size > 75) {
      folded += "\r\n ";
      bytes = 1;
    }
    folded += character;
    bytes += size;
  }
  return folded;
}
