const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MINUTE = 60_000;
const DAY = 86_400_000;
/** February 29 comes at least once in 8 years. A date that does not come in that time never does. */
const SEARCH_DAYS = 8 * 366;
const MAX_CRON_CHARACTERS = 256;

type Field = ReadonlySet<number>;

/** When a schedule is due: a cron expression with minute, hour, day, month and weekday. */
export type Cron = Readonly<{ minutes: readonly number[]; hours: readonly number[]; date: Field; month: Field; weekday: Field; either: boolean }>;

function field(text: string, first: number, last: number, names: readonly string[] = []): Field | undefined {
  const values = new Set<number>();
  const numberOf = (word: string): number => {
    const named = names.indexOf(word.toLowerCase());
    const value = named >= 0 ? named + first : /^\d{1,4}$/.test(word) ? Number(word) : NaN;
    return value >= first && value <= last ? value : NaN;
  };
  for (const part of text.split(",")) {
    const [, range, step = "1"] = /^([^/]+)(?:\/(\d{1,4}))?$/.exec(part) ?? [];
    if (range === undefined || Number(step) === 0) return undefined;
    const ends = range === "*" ? [first, last] : range.split("-").map(numberOf);
    // `5/10` means from 5 on. For weekdays that ends with Saturday, as 7 is only another name of Sunday.
    if (ends.length === 1 && part.includes("/")) ends.push(names === DAYS ? 6 : last);
    if (ends.length > 2 || ends.some(Number.isNaN) || ends[0] >= ends[1]) return undefined;
    if (ends.length === 1) ends.push(ends[0]);
    for (let value = ends[0]; value <= ends[1]; value += Number(step)) values.add(value);
  }
  return values;
}

/**
 * Reads the five fields that cron has everywhere: `*`, numbers, names, lists, ranges and steps. Undefined for
 * anything else, also for what core's parser adds or reads in a way of its own, such as `L`, `5#2`, `22-4` or `59/5`.
 */
export function readCron(text: string): Cron | undefined {
  const fields = text.trim().split(/\s+/);
  if (text.length > MAX_CRON_CHARACTERS || fields.length !== 5) return undefined;
  const minutes = field(fields[0], 0, 59);
  const hours = field(fields[1], 0, 23);
  const date = field(fields[2], 1, 31);
  const month = field(fields[3], 1, 12, MONTHS);
  // 7 is Sunday too.
  const weekday = field(fields[4], 0, 7, DAYS);
  if (!minutes || !hours || !date || !month || !weekday) return undefined;
  const ascending = (values: Field) => [...values].sort((left, right) => left - right);
  // With a day and a weekday, one of them is enough.
  return { minutes: ascending(minutes), hours: ascending(hours), date, month, weekday: new Set([...weekday].map((day) => day % 7)), either: fields[2] !== "*" && fields[4] !== "*" };
}

/** What a clock in the zone shows at an instant, as if that were UTC. Throws a `RangeError` for an unknown zone. */
export function zoneClock(zone: string): (instant: number) => number {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone: zone, hourCycle: "h23", era: "short", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
  });
  return (instant) => {
    const { year, month, day, hour, minute, second } = Object.fromEntries(format.formatToParts(instant).map(({ type, value }) => [type, Number(value)]));
    return Date.UTC(year, month - 1, day, hour, minute, second);
  };
}

/** The instants at which the clock shows `wall`: two if it is put back over it. If it is put forward over it, none or the instant of that. */
function instants(clock: (instant: number) => number, wall: number, makeUp: boolean): number[] {
  const early = wall - DAY;
  const late = wall + DAY;
  const offsets = new Set([clock(early) - early, clock(late) - late]);
  const found = [...offsets].map((offset) => wall - offset).filter((instant) => clock(instant) === wall);
  if (found.length > 0 || !makeUp) return found;
  let [before, after] = [early, late];
  while (after - before > 1000) {
    const middle = Math.floor((before + after) / 2000) * 1000;
    if (clock(middle) < wall) before = middle;
    else after = middle;
  }
  return [after];
}

/**
 * The first time after `after` at which the schedule is due, in milliseconds. Undefined if there is none. A time
 * that the clock skips is made up at once, unless the schedule names every hour. As in core.
 */
export function nextTime(cron: Cron, after: number, clock: (instant: number) => number): number | undefined {
  // An hour that is repeated at midnight can still belong to the day before.
  const start = Math.floor(clock(Math.floor(after / 1000) * 1000) / DAY) - 1;
  for (let day = start; day <= start + SEARCH_DAYS; day++) {
    const midnight = day * DAY;
    const date = new Date(midnight);
    const [dated, named] = [cron.date.has(date.getUTCDate()), cron.weekday.has(date.getUTCDay())];
    if (!cron.month.has(date.getUTCMonth() + 1) || !(cron.either ? dated || named : dated && named)) continue;
    const [early, late] = [midnight - DAY, midnight + 2 * DAY];
    const offset = clock(early) - early;
    const steady = clock(late) - late === offset;
    let first = Infinity;
    for (const hour of cron.hours) {
      for (const minute of cron.minutes) {
        const wall = midnight + (hour * 60 + minute) * MINUTE;
        for (const instant of steady ? [wall - offset] : instants(clock, wall, cron.hours.length < 24)) if (instant > after && instant < first) first = instant;
        if (steady && first < Infinity) return first;
      }
    }
    if (first < Infinity) return first;
  }
  return undefined;
}
