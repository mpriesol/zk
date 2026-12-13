import test from "node:test";
import assert from "node:assert/strict";
import {
  activityMetrics,
  calculateRate,
  formatMinutes,
  formatRate,
  metricSport,
  minutesFromRate,
  parseRate,
} from "../lib/activity-metrics.ts";
import { parseDuration } from "../lib/duration.ts";
import type { Activity } from "../lib/types.ts";

test("pace and cycling speed are calculated in both directions and never use decimal minutes as seconds", () => {
  assert.equal(calculateRate("pace", 44, 8), 330);
  assert.equal(formatRate("pace", 330), "5:30");
  assert.equal(minutesFromRate("pace", parseRate("pace", "5:30")!, 8), 44);
  assert.equal(calculateRate("speed", 75, 25), 20);
  assert.equal(minutesFromRate("speed", parseRate("speed", "20,5")!, 20.5), 60);
  assert.equal(calculateRate("swimPace", 20, 1), 120);
  assert.equal(minutesFromRate("swimPace", 120, 1), 20);
  assert.equal(calculateRate("pace", 29.99, 5), 360);
  assert.equal(calculateRate("speed", null, 5), null);
  assert.equal(calculateRate("speed", 10, 0), null);
  assert.equal(calculateRate("pace", 10, null), null);
  assert.equal(parseRate("pace", ""), null);
  for (const value of ["5.30", "5:70", "0:00", "-1:00", "1:0", "5,30"])
    assert.throws(() => parseRate("pace", value));
  for (const value of ["0", "-12", "1001", "20km/h"])
    assert.throws(() => parseRate("speed", value));
  assert.throws(() => minutesFromRate("pace", 999, 500));
});

test("second-accurate durations preserve award thresholds and enforce the 24 hour limit", () => {
  assert.equal(parseDuration("29:59", "min"), 1799 / 60);
  assert.equal(parseDuration("0:30:00", "hour"), 30);
  assert.equal(parseDuration("24:00:00", "hour"), 1440);
  assert.equal(formatMinutes(1799 / 60), "00:29:59");
  assert.equal(formatMinutes(75), "1 h 15 min");
  for (const value of [
    "-1:01",
    "30:60",
    "1:60:00",
    "00:00",
    "24:00:01",
    "00:15:76",
  ])
    assert.throws(() => parseDuration(value, "min"));
});

const run: Activity = {
  id: "1",
  courseId: "c",
  memberId: "m",
  typeId: "c-run",
  date: "2026-12-13",
  minutes: 44,
  distance: 8,
  elevationGain: 184,
  averageHeartRate: 154,
  note: "",
  createdAt: "",
  updatedAt: "",
  group: "foot",
  typeName: "Beh",
};
test("cards show at most three sport-specific values, other metrics are opt-in details", () => {
  const own = activityMetrics(run, true);
  assert.deepEqual(
    own.summary.map((m) => m.value),
    ["44 min", "8 km", "5:30 min/km"],
  );
  assert.deepEqual(
    own.details.map((m) => m.value),
    ["184 m", "154 bpm"],
  );
  assert.deepEqual(
    activityMetrics(run, false).details.map((m) => m.value),
    ["184 m"],
  );
  const hike = activityMetrics(
    { ...run, typeId: "c-hike", typeName: "Turistika", elevationGain: 0 },
    false,
  );
  assert.deepEqual(
    hike.summary.map((m) => m.value),
    ["44 min", "8 km", "0 m"],
  );
  assert.deepEqual(
    hike.details.map((m) => m.value),
    ["5:30 min/km"],
  );
  const bike = activityMetrics(
    { ...run, typeId: "c-bike", minutes: 75, distance: 25 },
    true,
  );
  assert.deepEqual(
    bike.summary.map((m) => m.value),
    ["1 h 15 min", "25 km", "20 km/h"],
  );
  assert.equal(
    activityMetrics(
      { ...run, minutes: null, distance: null, paceSeconds: 330 },
      false,
    ).summary[1].value,
    "5:30 min/km",
  );
  assert.deepEqual(activityMetrics({ ...run, group: "task" }, true), {
    summary: [],
    details: [],
  });
  assert.equal(metricSport("custom", "Trailový beh"), "run");
  assert.equal(metricSport("custom", "Skialp"), "hike");
  assert.equal(metricSport("custom", "Cyklistika"), "bike");
});
