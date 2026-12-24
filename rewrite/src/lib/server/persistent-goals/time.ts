import { Temporal } from "@js-temporal/polyfill";

export const minute = 60_000;
export const hour = 60 * minute;

function field(source: string, lo: number, hi: number) {
  const values = new Set<number>();
  for (const piece of source.split(",")) {
    const match = /^(\*|\d+)(?:-(\d+))?(?:\/(\d+))?$/.exec(piece);
    if (!match) throw Error("Invalid cron field");
    const [, start, end, stride] = match;
    const a = start === "*" ? lo : Number(start);
    const b = end ? Number(end) : start === "*" || stride ? hi : a;
    const step = Number(stride ?? 1);
    if (a < lo || b > hi || a > b || step < 1 || (start === "*" && end)) throw Error("Invalid cron range");
    for (let i = a; i <= b; i += step) values.add(i);
  }
  return [...values].sort((a, b) => a - b);
}

export function nextCronFire(cron: string, zone: string, after: number) {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5 || !/^\d+$/.test(parts[0])) throw Error("Use five cron fields with a single minute");
  const [m, h, d, mo, w] = parts;
  const [minute] = field(m, 0, 59),
    hours = field(h, 0, 23),
    days = field(d, 1, 31),
    months = field(mo, 1, 12),
    weekdays = field(w, 0, 7).map((n) => n % 7);
  let date = Temporal.Instant.fromEpochMilliseconds(after).toZonedDateTimeISO(zone).toPlainDate();
  // Walk civil dates, choosing the first occurrence of a repeated local time.
  for (let i = 0; i < 366 * 9; i++, date = date.add({ days: 1 })) {
    if (!months.includes(date.month)) continue;
    const dom = days.includes(date.day),
      dow = weekdays.includes(date.dayOfWeek % 7);
    if (!(d.startsWith("*") || w.startsWith("*") ? dom && dow : dom || dow)) continue;
    const instants = hours.map(
      (hour) =>
        date.toPlainDateTime({ hour, minute }).toZonedDateTime(zone, { disambiguation: "compatible" })
          .epochMilliseconds,
    );
    const next = Math.min(...instants.filter((t) => t > after));
    if (Number.isFinite(next)) return next;
  }
  throw Error("Cron expression has no possible date");
}

export function budgetDay(now: number, zone: string) {
  const date = Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(zone).toPlainDate();
  return {
    day: date.toString(),
    midnight: date.add({ days: 1 }).toZonedDateTime(zone).epochMilliseconds,
  };
}
