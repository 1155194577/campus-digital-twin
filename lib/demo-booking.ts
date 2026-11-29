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
    .replace(/\r?\n/g, "\\n");
}

export function icsLocalStamp(date: string, time: string): string {
  const [year, month, day] = date.split("-").map(Number);
  const [hours, minutes] = time.split(":").map(Number);
  return `${year}${pad(month)}${pad(day)}T${pad(hours)}${pad(minutes)}00`;
}

function addMinutes(stamp: string, minutes: number): string {
  const year = Number(stamp.slice(0, 4));
  const month = Number(stamp.slice(4, 6));
  const day = Number(stamp.slice(6, 8));
  const hours = Number(stamp.slice(9, 11));
  const mins = Number(stamp.slice(11, 13));
  const shifted = hours * 60 + mins + minutes;
  const total = shifted % 1440;
  const date = new Date(Date.UTC(year, month - 1, day + Math.floor(shifted / 1440)));
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}T${pad(Math.floor(total / 60))}${pad(total % 60)}00`;
}

export function icsUtcNow(now = new Date()): string {
  return `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}T${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}Z`;
}

export function demoUid(now = new Date()): string {
  return `${now.getTime()}-${Math.random().toString(36).slice(2, 10)}@meshpotato`;
}

export function buildRequestSummary(request: DemoRequest): string {
  return [
    `Demo request for ${request.date} at ${request.time} (Hong Kong time).`,
    `Topic: ${request.topic}`,
    `Name: ${request.name}`,
    request.organization ? `Organisation: ${request.organization}` : "",
    `Email: ${request.email}`,
    request.notes ? `Notes: ${request.notes}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

export function buildIcs(request: DemoRequest, now = new Date()): string {
  const start = icsLocalStamp(request.date, request.time);
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//meshPotato//Demo booking//EN",
    "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT",
    `UID:${demoUid(now)}`,
    `DTSTAMP:${icsUtcNow(now)}`,
    `DTSTART:${start}`,
    `DTEND:${addMinutes(start, meetingLengthMinutes)}`,
    `SUMMARY:${icsEscape(`meshPotato demo: ${request.topic}`)}`,
    `DESCRIPTION:${icsEscape(buildRequestSummary(request))}`,
    "STATUS:TENTATIVE",
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return `${lines.join("\r\n")}\r\n`;
}
