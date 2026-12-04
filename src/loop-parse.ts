const UNIT_TO_CRON: Record<string, number> = {
  s: 1,
  m: 60,
  h: 3600,
  d: 86400,
};

const MAX_CRON_SEARCH_MINUTES = 366 * 24 * 60;

const COMMON_INTERVALS: Record<number, string> = {
  60: "*/1 * * * *",
  120: "*/2 * * * *",
  300: "*/5 * * * *",
  600: "*/10 * * * *",
  900: "*/15 * * * *",
  1800: "*/30 * * * *",
  3600: "0 * * * *",
  7200: "0 */2 * * *",
  10800: "0 */3 * * *",
  14400: "0 */4 * * *",
  21600: "0 */6 * * *",
  28800: "0 */8 * * *",
  43200: "0 */12 * * *",
  86400: "0 0 * * *",
};

function roundToNearestCommon(seconds: number): { cron: string; description: string } {
  // COMMON_INTERVALS is a non-empty const table, so keys[0] and
  // COMMON_INTERVALS[best] below are true invariants, not runtime fallbacks.
  const keys = Object.keys(COMMON_INTERVALS).map(Number).sort((a, b) => a - b);
  let best = keys[0] as number;
  for (const k of keys) {
    if (Math.abs(k - seconds) < Math.abs(best - seconds)) best = k;
  }

  const mins = best / 60;
  let description: string;
  if (mins < 60) {
    description = `${mins} minute${mins !== 1 ? "s" : ""}`;
  } else {
    const hrs = mins / 60;
    if (hrs % 24 === 0) {
      const days = hrs / 24;
      description = `${days} day${days !== 1 ? "s" : ""}`;
    } else {
      description = `${hrs} hour${hrs !== 1 ? "s" : ""}`;
    }
  }

  return { cron: COMMON_INTERVALS[best] as string, description };
}

function isFullCron(expr: string): boolean {
  const parts = expr.trim().split(/\s+/);
  return parts.length === 5;
}

function parseCronNumber(input: string, min: number, max: number): number | undefined {
  if (!/^\d+$/.test(input)) return undefined;
  const value = Number.parseInt(input, 10);
  return value >= min && value <= max ? value : undefined;
}

const CRON_FIELD_RANGES = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 6],
] as const;

interface ParsedCron {
  minutes: Uint8Array;
  hours: Uint8Array;
  days: Uint8Array;
  months: Uint8Array;
  dows: Uint8Array;
  nextMinute: Int8Array;
}

const MAX_PARSED_CRON_CACHE = 256;
const parsedCronCache = new Map<string, ParsedCron>();

function parseCronFieldTable(field: string, min: number, max: number): Uint8Array | undefined {
  const table = new Uint8Array(max + 1);
  const parts = field.split(",");
  for (const part of parts) {
    const [base, stepStr, extra] = part.split("/");
    if (extra !== undefined || base === undefined) return undefined;
    let step: number | undefined;
    if (stepStr !== undefined) {
      step = parseCronNumber(stepStr, 1, max - min + 1);
      if (step === undefined) return undefined;
    }

    if (base === "*") {
      const stride = step ?? 1;
      for (let v = min; v <= max; v += stride) table[v] = 1;
      continue;
    }

    const range = base.split("-");
    if (range.length === 1) {
      if (step !== undefined) return undefined;
      const single = parseCronNumber(base, min, max);
      if (single === undefined) return undefined;
      table[single] = 1;
      continue;
    }
    if (range.length !== 2) return undefined;

    const start = parseCronNumber(range[0] ?? "", min, max);
    const end = parseCronNumber(range[1] ?? "", min, max);
    if (start === undefined || end === undefined || start > end) return undefined;
    const stride = step ?? 1;
    for (let v = start; v <= end; v += stride) table[v] = 1;
  }
  return table;
}

function parseCronExpression(expr: string): ParsedCron | undefined {
  const cached = parsedCronCache.get(expr);
  if (cached) return cached;

  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) return undefined;

  const tables: Uint8Array[] = [];
  for (let i = 0; i < 5; i++) {
    const field = fields[i];
    const range = CRON_FIELD_RANGES[i];
    if (field === undefined || range === undefined) return undefined;
    const table = parseCronFieldTable(field, range[0], range[1]);
    if (!table) return undefined;
    tables.push(table);
  }

  const minutes = tables[0]!;
  const nextMinute = new Int8Array(60);
  let next = -1;
  for (let m = 59; m >= 0; m--) {
    if (minutes[m]) next = m;
    nextMinute[m] = next;
  }

  const parsed: ParsedCron = {
    minutes,
    hours: tables[1]!,
    days: tables[2]!,
    months: tables[3]!,
    dows: tables[4]!,
    nextMinute,
  };
  if (parsedCronCache.size >= MAX_PARSED_CRON_CACHE) {
    const oldest = parsedCronCache.keys().next().value;
    if (oldest !== undefined) parsedCronCache.delete(oldest);
  }
  parsedCronCache.set(expr, parsed);
  return parsed;
}

export function isValidCronExpression(expr: string): boolean {
  return parseCronExpression(expr) !== undefined;
}

export function parseInterval(input: string): { cron: string; description: string } {
  const trimmed = input.trim();

  if (isFullCron(trimmed)) {
    if (!isValidCronExpression(trimmed)) {
      throw new Error(`Invalid cron expression: ${trimmed}`);
    }
    return { cron: trimmed, description: `cron: ${trimmed}` };
  }

  const match = trimmed.match(/^(\d+)\s*(s|m|h|d)$/i);
  if (match) {
    const value = parseInt(match[1] ?? "", 10);
    const unit = (match[2] ?? "").toLowerCase();
    const totalSec = value * (UNIT_TO_CRON[unit] ?? 60);

    if (totalSec < 60) {
      return { cron: `*/1 * * * *`, description: `${totalSec} seconds (rounded to 1 minute)` };
    }

    return roundToNearestCommon(totalSec);
  }

  throw new Error(
    `Cannot parse interval "${input}". Use formats like "5m", "2h", "1d", or a full cron expression.`
  );
}

function advanceToNextHour(now: Date): void {
  const before = now.getTime();
  now.setHours(now.getHours() + 1, 0, 0, 0);
  if (now.getTime() <= before) now.setTime(before + 60_000);
}

function advanceToNextDay(now: Date): void {
  const before = now.getTime();
  now.setDate(now.getDate() + 1);
  now.setHours(0, 0, 0, 0);
  if (now.getTime() <= before) now.setTime(before + 60_000);
}

function advanceToNextMonth(now: Date): void {
  const before = now.getTime();
  now.setMonth(now.getMonth() + 1, 1);
  now.setHours(0, 0, 0, 0);
  if (now.getTime() <= before) now.setTime(before + 60_000);
}

export function cronToNextFire(cronExpr: string, fromDate: Date = new Date()): Date {
  const parsed = parseCronExpression(cronExpr);
  if (!parsed) throw new Error(`Invalid cron expression: ${cronExpr}`);

  const now = new Date(fromDate);
  now.setSeconds(0, 0);
  const deadlineMs = now.getTime() + MAX_CRON_SEARCH_MINUTES * 60_000;
  // Advance via local calendar minutes (matching prior setMinutes semantics across DST fall-back).
  now.setMinutes(now.getMinutes() + 1);

  while (now.getTime() <= deadlineMs) {
    if (!parsed.months[now.getMonth() + 1]) {
      advanceToNextMonth(now);
      continue;
    }
    if (!parsed.days[now.getDate()] || !parsed.dows[now.getDay()]) {
      advanceToNextDay(now);
      continue;
    }
    if (!parsed.hours[now.getHours()]) {
      advanceToNextHour(now);
      continue;
    }

    const curMin = now.getMinutes();
    const nextMin = parsed.nextMinute[curMin]!;
    if (nextMin === curMin) return now;
    if (nextMin > curMin) {
      const before = now.getTime();
      now.setMinutes(nextMin);
      if (now.getTime() <= before) now.setTime(before + (nextMin - curMin) * 60_000);
      continue;
    }
    advanceToNextHour(now);
  }

  throw new Error(`No matching time found for cron expression: ${cronExpr}`);
}

export function computeJitter(taskId: string, recurring: boolean, scheduleMinutes: number): number {
  let hash = 0;
  for (let i = 0; i < taskId.length; i++) {
    hash = ((hash << 5) - hash) + taskId.charCodeAt(i);
    hash |= 0;
  }
  const normalized = Math.abs(hash % 10000) / 10000;

  if (recurring && scheduleMinutes <= 30) {
    return Math.floor(normalized * (scheduleMinutes / 2) * 60 * 1000);
  }
  if (recurring) {
    return Math.floor(normalized * 30 * 60 * 1000);
  }
  return Math.floor(normalized * 90 * 1000);
}
