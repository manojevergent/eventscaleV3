// Self-check for the hourly cost basis: exact month hours, never a flat 730.
// Run: node scripts/check-hourly-cost.mjs   (Node >= 22.6 strips the TS types)
import assert from "node:assert/strict";
import { hoursInMonth, hourlyRateFor, monthlyCostToWindow } from "../src/lib/instance-catalog.ts";

// 1. Exact hours per month, not 730.
assert.equal(hoursInMonth("2026-01-15T00:00:00Z"), 744, "Jan = 31d = 744h");
assert.equal(hoursInMonth("2026-02-15T00:00:00Z"), 672, "Feb 2026 = 28d = 672h");
assert.equal(hoursInMonth("2024-02-15T00:00:00Z"), 696, "Feb 2024 leap = 29d = 696h");
assert.equal(hoursInMonth("2026-04-15T00:00:00Z"), 720, "Apr = 30d = 720h");
assert.equal(hoursInMonth("2026-09-20T00:00:00Z"), 720, "Sep = 30d = 720h");

// 2. Real per-type rates, not a flat 0.05/hr for every instance.
assert.equal(hourlyRateFor("m5.4xlarge"), 0.768);
assert.equal(hourlyRateFor("r5.xlarge"), 0.252);
assert.equal(hourlyRateFor("t3.medium"), 0.0416);
assert.equal(hourlyRateFor("r7g.2xlarge"), 0.4824);
assert.equal(hourlyRateFor("db.r6i.4xlarge"), 1.376);
assert.equal(hourlyRateFor("db.t3.medium"), 0.068);
assert.equal(hourlyRateFor("db.serverless"), null, "unsized types return null, caller falls back");
assert.notEqual(hourlyRateFor("m5.4xlarge"), hourlyRateFor("t3.micro"), "rates must differ by type");

// 3. Window proration uses the window's own month hours.
const feb = monthlyCostToWindow(6720, Date.UTC(2026, 1, 10), Date.UTC(2026, 1, 10, 6));
assert.equal(Math.round(feb * 100) / 100, 60, "6720/672h * 6h = $60 (Feb)");
const jan = monthlyCostToWindow(7440, Date.UTC(2026, 0, 10), Date.UTC(2026, 0, 10, 6));
assert.equal(Math.round(jan * 100) / 100, 60, "7440/744h * 6h = $60 (Jan)");

// 4. A window straddling a month boundary bills each month at its own rate.
const straddle = monthlyCostToWindow(7440, Date.UTC(2026, 0, 31, 21), Date.UTC(2026, 1, 1, 3));
const expected = (7440 / 744) * 3 + (7440 / 672) * 3;
assert.ok(Math.abs(straddle - expected) < 1e-9, "boundary split uses per-month hours");
assert.ok(straddle > (7440 / 730) * 6, "and differs from the old flat-730 answer");

console.log("hourly cost basis OK - month hours 672/696/720/744, per-type rates, boundary-aware proration");
