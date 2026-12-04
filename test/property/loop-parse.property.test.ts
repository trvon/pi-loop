import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { cronToNextFire, isValidCronExpression } from "../../src/loop-parse.js";
import { propertyOptions } from "./config.js";

describe("cron properties", () => {
  it("finds a later minute aligned with generated step schedules", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 59 }),
        fc.date({
          min: new Date(2025, 0, 1),
          max: new Date(2030, 0, 28, 23, 59, 59),
          noInvalidDate: true,
        }),
        (step, from) => {
          const originalTime = from.getTime();
          const next = cronToNextFire(`*/${step} * * * *`, from);

          expect(next).not.toBeNull();
          expect(from.getTime()).toBe(originalTime);
          expect(next?.getTime()).toBeGreaterThan(originalTime);
          expect(next?.getSeconds()).toBe(0);
          expect(next?.getMilliseconds()).toBe(0);
          expect((next?.getMinutes() ?? -1) % step).toBe(0);
          expect((next?.getTime() ?? 0) - originalTime).toBeLessThanOrEqual(step * 60_000);
        },
      ),
      propertyOptions(),
    );
  });

  it("matches generated exact calendar fields", () => {
    fc.assert(
      fc.property(
        fc.record({
          year: fc.integer({ min: 2025, max: 2030 }),
          day: fc.integer({ min: 1, max: 28 }),
          hour: fc.integer({ min: 0, max: 23 }),
          minute: fc.integer({ min: 1, max: 59 }),
        }),
        ({ year, day, hour, minute }) => {
          const from = new Date(year, 0, day, hour, minute - 1, 30, 0);
          const next = cronToNextFire(`${minute} ${hour} ${day} 1 *`, from);

          expect(next).toEqual(new Date(year, 0, day, hour, minute, 0, 0));
        },
      ),
      propertyOptions(),
    );
  });

  it("anchors generated day-of-month wildcard steps at day one", () => {
    fc.assert(
      fc.property(fc.integer({ min: 2, max: 27 }), (step) => {
        const year = 2026;
        const from = new Date(year, 0, 1, 0, 1, 0, 0);
        const next = cronToNextFire(`0 0 */${step} * *`, from);

        expect(next).toEqual(new Date(year, 0, step + 1, 0, 0, 0, 0));
      }),
      propertyOptions(20, 100),
    );
  });

  it("anchors generated month wildcard steps at January", () => {
    fc.assert(
      fc.property(fc.integer({ min: 2, max: 11 }), (step) => {
        const year = 2026;
        const from = new Date(year, 0, 1, 0, 1, 0, 0);
        const next = cronToNextFire(`0 0 1 */${step} *`, from);

        expect(next).toEqual(new Date(year, step, 1, 0, 0, 0, 0));
      }),
      propertyOptions(10, 50),
    );
  });

  it("rejects generated out-of-range fields", () => {
    const invalidField = fc.oneof(
      fc.integer({ min: -100, max: -1 }).map((value) => `${value} * * * *`),
      fc.integer({ min: 60, max: 200 }).map((value) => `${value} * * * *`),
      fc.integer({ min: 24, max: 200 }).map((value) => `0 ${value} * * *`),
      fc.integer({ min: 32, max: 200 }).map((value) => `0 0 ${value} * *`),
      fc.integer({ min: 13, max: 200 }).map((value) => `0 0 1 ${value} *`),
      fc.integer({ min: 7, max: 200 }).map((value) => `0 0 * * ${value}`),
    );

    fc.assert(
      fc.property(invalidField, (expression) => {
        expect(isValidCronExpression(expression)).toBe(false);
      }),
      propertyOptions(),
    );
  });

  it("matches a minute-by-minute reference oracle across lists, ranges, steps, and weekdays", () => {
    const fieldChoice = (min: number, max: number) =>
      fc.oneof(
        fc.constant("*"),
        fc.integer({ min, max }).map(String),
        fc.integer({ min: 2, max: Math.max(2, Math.min(12, max - min + 1)) }).map((step) => `*/${step}`),
        fc.tuple(fc.integer({ min, max }), fc.integer({ min, max })).map(([a, b]) => {
          const [lo, hi] = a <= b ? [a, b] : [b, a];
          return `${lo}-${hi}`;
        }),
        fc.uniqueArray(fc.integer({ min, max }), { minLength: 2, maxLength: 3 }).map((vals) => vals.join(",")),
      );
    const matchesField = (field: string, value: number, min: number, max: number): boolean => {
      for (const part of field.split(",")) {
        if (part === "*") return true;
        if (part.includes("/")) {
          const [range = "", stepStr = ""] = part.split("/");
          const step = Number.parseInt(stepStr, 10);
          const [lo, hi] = range === "*" ? [min, max] : range.split("-").map((s) => Number.parseInt(s, 10)) as [number, number];
          for (let v = lo; v <= hi; v += step) if (v === value) return true;
        } else if (part.includes("-")) {
          const [lo, hi] = part.split("-").map((s) => Number.parseInt(s, 10)) as [number, number];
          if (value >= lo && value <= hi) return true;
        } else if (Number.parseInt(part, 10) === value) {
          return true;
        }
      }
      return false;
    };

    fc.assert(
      fc.property(
        fieldChoice(0, 59),
        fieldChoice(0, 23),
        fc.constantFrom("*", "1", "15", "1-15", "*/5"),
        fc.constantFrom("*", "1", "2", "1-6", "*/3"),
        fieldChoice(0, 6),
        fc.date({ min: new Date(2026, 0, 1), max: new Date(2028, 11, 31), noInvalidDate: true }),
        (minF, hourF, dayF, monthF, dowF, from) => {
          const expr = `${minF} ${hourF} ${dayF} ${monthF} ${dowF}`;
          let actual: Date | undefined;
          try {
            actual = cronToNextFire(expr, from);
          } catch (error) {
            expect(error instanceof Error ? error.message : String(error)).toContain("No matching time found");
          }
          const probe = new Date(from);
          probe.setSeconds(0, 0);
          if (!actual) {
            // Confirm no minute in the full bounded 366-day horizon satisfies all 5 fields.
            const startMs = probe.getTime();
            const deadlineMs = startMs + 366 * 24 * 60 * 60_000;
            const dayCursor = new Date(startMs);
            dayCursor.setHours(0, 0, 0, 0);
            while (dayCursor.getTime() <= deadlineMs) {
              const dayMatches = matchesField(monthF, dayCursor.getMonth() + 1, 1, 12)
                && matchesField(dayF, dayCursor.getDate(), 1, 31)
                && matchesField(dowF, dayCursor.getDay(), 0, 6);
              if (dayMatches) {
                for (let hour = 0; hour < 24; hour++) {
                  if (!matchesField(hourF, hour, 0, 23)) continue;
                  for (let minute = 0; minute < 60; minute++) {
                    if (!matchesField(minF, minute, 0, 59)) continue;
                    const candidate = new Date(dayCursor.getFullYear(), dayCursor.getMonth(), dayCursor.getDate(), hour, minute, 0, 0);
                    const ts = candidate.getTime();
                    expect(ts <= startMs || ts > deadlineMs).toBe(true);
                  }
                }
              }
              dayCursor.setDate(dayCursor.getDate() + 1);
            }
            return;
          }
          let expected: Date | undefined;
          // Bound oracle to the actual delta so the property stays fast while proving
          // no earlier matching minute was skipped by the jump logic.
          const maxSteps = Math.round((actual.getTime() - probe.getTime()) / 60_000);
          for (let i = 1; i <= maxSteps; i++) {
            probe.setTime(probe.getTime() + 60_000);
            if (
              matchesField(minF, probe.getMinutes(), 0, 59)
              && matchesField(hourF, probe.getHours(), 0, 23)
              && matchesField(dayF, probe.getDate(), 1, 31)
              && matchesField(monthF, probe.getMonth() + 1, 1, 12)
              && matchesField(dowF, probe.getDay(), 0, 6)
            ) {
              expected = new Date(probe);
              break;
            }
          }
          expect(actual.getTime()).toBe(expected?.getTime());
        },
      ),
      propertyOptions(100),
    );
  });
});
