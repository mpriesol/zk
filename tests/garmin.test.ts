import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { SQLiteDatabase, migrateApp } from "../server/sqlite.ts";
import {
  createAuth,
  authSettingsFromEnv,
  migrateAuth,
} from "../server/auth.ts";
import { createInitialPasswordAdmin } from "../server/accounts.ts";
import { createApiHandler } from "../server/start.ts";
import { garminSettings, type GarminOptions } from "../server/garmin.ts";
import { digest, summarizeGarmin } from "../server/garmin-data.ts";
import type { Course } from "../lib/types.ts";

const appUrl = "https://priprava.zimnykurz.sk";
const courseId = "snow";
const userId = "synthetic-watch-user";
const when = new Date("2026-12-13T14:00:00Z");
const pushSecret = "f".repeat(64);
const activity = {
  userId,
  activityId: 8765432101,
  summaryId: "76653",
  startTimeInSeconds: Date.parse("2026-12-12T23:30:00Z") / 1000,
  activityType: "TRAIL_RUNNING",
  durationInSeconds: 2988,
  timerDurationInSeconds: 2640,
  distanceInMeters: 8000,
  totalElevationGainInMeters: 185,
  averageHeartRateInBeatsPerMinute: 148.25,
  startTimeOffsetInSeconds: -18000,
  startLatitude: 48.12,
  deviceName: "ignored",
};
const course = {
  id: courseId,
  startDate: "2026-12-13",
  endDate: "2027-02-02",
  timezone: "Europe/Bratislava",
} as Course;
test("Starter settings fail closed; local calendar and summary allowlist protect GPS, course dates and score boundaries", () => {
  assert.equal(garminSettings({}), undefined);
  assert.throws(() =>
    garminSettings({ GARMIN_CLIENT_ID: "id", GARMIN_PUSH_SECRET: "short" }),
  );
  assert.deepEqual(summarizeGarmin(activity, course, when)?.summary, {
    garminSource: "Garmin",
    date: "2026-12-13",
    typeId: "snow-run",
    minutes: 44,
    distance: 8,
    elevationGain: 185,
    averageHeartRate: 148,
  });
  for (const fields of [
    { userId: null },
    { activityId: undefined, summaryId: undefined },
    { durationInSeconds: -1 },
    { startTimeInSeconds: 0 },
    { startTimeInSeconds: when.getTime() / 1000 + 60 },
    { parentSummaryId: "parent" },
  ])
    assert.equal(
      summarizeGarmin({ ...activity, ...fields }, course, when),
      null,
    );
  for (const [type, suffix] of [
    ["CYCLING", "bike"],
    ["HIKING", "hike"],
    ["POOL_SWIMMING", "swim"],
    ["STRENGTH_TRAINING", "exercise"],
    ["WALKING", "walk"],
    ["YACHTING", ""],
  ]) {
    const a = summarizeGarmin(
      {
        ...activity,
        activityType: type,
        timerDurationInSeconds: 1799,
        distanceInMeters: null,
        averageHeartRateInBeatsPerMinute: 0,
      },
      course,
      when,
    )!.summary;
    assert.equal(a.typeId, suffix ? "snow-" + suffix : undefined);
    assert.equal(a.averageHeartRate, null);
    assert.equal(a.distance, null);
    assert.ok(a.minutes! < 30);
  }
});
async function fixture(t: test.TestContext, base = appUrl) {
  const db = new SQLiteDatabase();
  t.after(() => db.close());
  migrateApp(db);
  const settings = authSettingsFromEnv({
    AUTH_MODE: "password",
    COURSE_ID: courseId,
    APP_URL: base,
    NODE_ENV: "production",
    BETTER_AUTH_SECRET: randomUUID() + randomUUID(),
  });
  const auth = createAuth(db, settings, async () => {});
  await migrateAuth(auth);
  const credentials = {
    username: "snow_admin",
    password: "testing-zk-example-982111",
  };
  await createInitialPasswordAdmin(db, auth, settings, credentials);
  db.native
    .prepare(
      "UPDATE courses SET data=json_set(data,'$.startDate',?,'$.endDate',?) WHERE id=?",
    )
    .run(course.startDate, course.endDate, courseId);
  // Bootstrap uses the real clock. Keep award eligibility on the fixture calendar.
  db.native
    .prepare(
      "UPDATE rules SET effective_from=?,data=json_set(data,'$.effectiveFrom',?) WHERE course_id=?",
    )
    .run(course.startDate, course.startDate, courseId);
  let now = when,
    providerUserId = userId,
    permissions: unknown = ["ACTIVITY_EXPORT"],
    nextPermissions: unknown,
    permissionReads = 0,
    exchanged = 0,
    deleted = 0,
    refreshed = 0,
    challenge = "";
  const garmin: GarminOptions = {
    clientId: "zk-client",
    clientSecret: "test-only",
    pushSecret,
    request: async (input, options) => {
      const url = String(input);
      if (url === "https://diauth.garmin.com/di-oauth2-service/oauth/token") {
        const params = options?.body as URLSearchParams;
        if (params.get("grant_type") === "authorization_code") {
          exchanged++;
          assert.equal(params.get("code"), "valid");
          assert.equal(
            params.get("redirect_uri"),
            base + "/api/garmin/callback",
          );
          assert.equal(digest(params.get("code_verifier")!), challenge);
        } else {
          assert.equal(params.get("refresh_token"), "mock-refresh");
          refreshed++;
        }
        return Response.json({
          access_token: "mock-access",
          refresh_token: "mock-refresh",
          expires_in: 3600,
        });
      }
      assert.equal(
        new Headers(options?.headers).get("authorization"),
        "Bearer mock-access",
      );
      if (url.endsWith("/user/id"))
        return Response.json({ userId: providerUserId });
      if (url.endsWith("/user/permissions")) {
        permissionReads++;
        const result = permissions;
        if (nextPermissions !== undefined) {
          permissions = nextPermissions;
          nextPermissions = undefined;
        }
        return Response.json(result);
      }
      if (url.endsWith("/user/registration") && options?.method === "DELETE") {
        deleted++;
        return new Response(null, { status: 204 });
      }
      throw Error("Unexpected provider call");
    },
  };
  const api = createApiHandler(db, auth, {
    siteUrl: base,
    courseId,
    garmin,
    now: () => now,
  });
  let ip = 1;
  const call = (
    path: string,
    body?: unknown,
    cookie = "",
    origin = new URL(base).origin,
  ) =>
    api(
      new Request(base + "/api/" + path, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          cookie,
          origin,
          "content-type": "application/json",
          "x-real-ip": "192.0.2." + ip++,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
  const cookies = (r: Response) =>
    r.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
  const admin = cookies(await call("auth/sign-in/username", credentials));
  const invite = await (
    await call(
      "registration/admin",
      { action: "createInvite", maxUses: 1, expiresInDays: 1 },
      admin,
    )
  ).json();
  const athlete = cookies(
    await call("register", {
      username: "snow_guest",
      password: credentials.password,
      inviteToken: new URLSearchParams(new URL(invite.url).hash.slice(1)).get(
        "invite",
      ),
    }),
  );
  const state = async (cookie = athlete) =>
    (await call("state", undefined, cookie)).json();
  const begin = async (cookie = athlete, autoPublish?: boolean) => {
    const response = await call(
      "garmin/connect",
      { consent: true, autoPublish },
      cookie,
    );
    assert.equal(response.status, 200);
    assert.match(response.headers.get("cache-control")!, /no-store/);
    const url = new URL((await response.json()).url);
    assert.equal(url.origin, "https://connect.garmin.com");
    assert.equal(url.searchParams.get("code_challenge_method"), "S256");
    challenge = url.searchParams.get("code_challenge")!;
    return "garmin/callback?code=valid&state=" + url.searchParams.get("state");
  };
  const finish = async (path: string, cookie = athlete) => {
    const response = await call(path, undefined, cookie);
    assert.equal(response.status, 303);
    return new URL(response.headers.get("location")!).searchParams.get(
      "garmin",
    );
  };
  const push = async (body: unknown) => {
    const r = await call("garmin/push/" + pushSecret, body);
    assert.equal(r.status, 200);
  };
  const count = (table: string) =>
    db.native.prepare("SELECT COUNT(*) n FROM " + table).get()!.n;
  return {
    db,
    call,
    admin,
    athlete,
    state,
    begin,
    finish,
    push,
    count,
    setUserId: (id: string) => {
      providerUserId = id;
    },
    setPermissions: (current: unknown, next?: unknown) => {
      permissions = current;
      nextPermissions = next;
    },
    permissionReads: () => permissionReads,
    advance: () => (now = new Date(when.getTime() + 7200000)),
    stats: () => ({ exchanged, deleted, refreshed }),
  };
}
test("OAuth enforces approval, same origin, account binding, PKCE and one-use expiry, including /zk", async (t) => {
  const f = await fixture(t, "https://hub.biketrek.sk/zk");
  assert.equal((await f.call("garmin/connect", {})).status, 401);
  assert.equal((await f.call("garmin/connect", {}, f.athlete)).status, 400);
  for (const body of [
    { autoPublish: true },
    { consent: true, autoPublish: "yes" },
  ])
    assert.equal((await f.call("garmin/connect", body, f.athlete)).status, 400);
  assert.equal(
    (
      await f.call(
        "garmin/connect",
        { consent: true },
        f.athlete,
        "https://other.example",
      )
    ).status,
    403,
  );
  const path = await f.begin();
  assert.equal(await f.finish(path, f.admin), "expired");
  assert.equal(await f.finish(path + "bad"), "expired");
  assert.equal(await f.finish(path), "connected");
  assert.equal(await f.finish(path), "expired");
  assert.equal(f.stats().exchanged, 1);
  assert.equal(await f.finish(await f.begin(f.admin), f.admin), "conflict");
  assert.equal((await f.state(f.admin)).garmin.connected, false);
  const expired = await f.begin(f.admin);
  f.advance();
  assert.equal(await f.finish(expired, f.admin), "expired");
  f.setPermissions(["HEALTH_EXPORT"]);
  assert.equal(await f.finish(await f.begin(f.admin), f.admin), "permission");
});
test("Garmin consent accepts the permissions envelope and preserves drafts until an explicit revocation", async (t) => {
  const f = await fixture(t);
  f.setPermissions({ permissions: ["ACTIVITY_EXPORT"], extra: "ignored" });
  const path = await f.begin();
  assert.equal(await f.finish(path), "connected");
  assert.equal(await f.finish(path), "expired");
  assert.equal(f.permissionReads(), 1);
  await f.push({ activities: [activity] });
  const bad = await f.call("garmin/push/" + pushSecret, {
    userPermissionsChange: [{ userId }],
  });
  assert.equal(bad.status, 400);
  await f.push({
    userPermissionsChange: [{ userId, userPermissions: ["ACTIVITY_EXPORT"] }],
  });
  const state = await f.state();
  assert.equal(state.garmin.connected, true);
  assert.equal(state.garmin.autoPublish, false);
  assert.equal(state.garmin.drafts.length, 1);
  await f.push({
    userPermissionsChange: [{ userId, permissions: ["HEALTH_EXPORT"] }],
  });
  assert.equal((await f.state()).garmin.connected, false);
  assert.equal(f.count("garmin_drafts"), 0);
});
test("OAuth rejects unknown, ambiguous and malformed permissions without linking", async (t) => {
  const f = await fixture(t);
  for (const data of [
    { info: ["ACTIVITY_EXPORT"] },
    { permissions: "ACTIVITY_EXPORT" },
    { permissions: ["ACTIVITY_EXPORT"], userPermissions: [] },
    [false, "ACTIVITY_EXPORT"],
    null,
  ]) {
    f.setPermissions(data);
    assert.equal(await f.finish(await f.begin()), "permission_format");
  }
  f.setPermissions({
    permissions: ["NO_ACTIVITY_EXPORT", "ACTIVITY_EXPORT_DISABLED"],
  });
  assert.equal(await f.finish(await f.begin()), "permission");
  f.setPermissions({ permissions: [] });
  assert.equal(await f.finish(await f.begin()), "permission_empty");
  assert.equal(f.count("garmin_connections"), 0);
  f.setPermissions([["ACTIVITY_EXPORT"]]);
  assert.equal(await f.finish(await f.begin()), "connected");
});
test("an empty first permission list is checked once more without replaying the code", async (t) => {
  const f = await fixture(t);
  f.setPermissions([], { userPermissions: ["ACTIVITY_EXPORT"] });
  assert.equal(await f.finish(await f.begin()), "connected");
  assert.equal(f.permissionReads(), 2);
  assert.equal(f.stats().exchanged, 1);
});
test("verified push to private drafts, idempotent approval, owner-only HR, no GPS or credential disclosure", async (t) => {
  const f = await fixture(t);
  assert.equal(await f.finish(await f.begin()), "connected");
  const model = "Forerunner 965";
  const payload = {
    activities: [
      { ...activity, deviceName: model },
      { ...activity, userId: "unlinked" },
      { ...activity, activityId: 2, startTimeInSeconds: 100 },
      {},
    ],
  };
  assert.equal((await f.call("garmin/push/wrong", payload)).status, 404);
  assert.equal(f.count("garmin_drafts"), 0);
  await f.push(payload);
  await f.push(payload);
  assert.equal(f.count("garmin_drafts"), 1);
  assert.equal(f.count("activities"), 0);
  const state = await f.state(),
    draft = state.garmin.drafts[0];
  assert.equal(draft.date, "2026-12-13");
  assert.equal(draft.averageHeartRate, 148);
  assert.doesNotMatch(
    JSON.stringify(state),
    /mock-access|mock-refresh|Latitude|synthetic-watch|deviceName/,
  );
  assert.doesNotMatch(
    String(
      f.db.native.prepare("SELECT credentials FROM garmin_connections").get()!
        .credentials,
    ),
    /mock-access|mock-refresh/,
  );
  assert.deepEqual((await f.state(f.admin)).garmin, {
    connected: false,
    autoPublish: false,
    drafts: [],
  });
  const save = {
    ...draft,
    action: "saveActivity",
    idempotencyKey: randomUUID(),
    note: "",
    photoIds: [],
  };
  assert.equal((await f.call("action", save, f.admin)).status, 409);
  await f.call("garmin/dismiss", { id: draft.garminDraftId }, f.admin);
  assert.equal((await f.state()).garmin.drafts.length, 1);
  const r = await f.call("action", save, f.athlete);
  assert.equal(r.status, 200, await r.clone().text());
  const id = (await r.json()).id;
  assert.equal(
    (
      await (
        await f.call(
          "action",
          { ...save, idempotencyKey: randomUUID() },
          f.athlete,
        )
      ).json()
    ).id,
    id,
  );
  await f.push(payload);
  assert.equal(f.count("activities"), 1);
  assert.equal((await f.state()).garmin.drafts.length, 0);
  const mine = (await f.state()).activities[0],
    other = (await f.state(f.admin)).activities[0];
  assert.equal(mine.averageHeartRate, 148);
  assert.equal(mine.fromGarmin, true);
  assert.equal(other.fromGarmin, true);
  assert.equal(other.garminSource, "Garmin " + model);
  assert.match(
    await (await f.call("export.csv", undefined, f.admin)).text(),
    /Garmin Forerunner 965/,
  );
  assert.ok(!("averageHeartRate" in other));
  assert.equal(other.elevationGain, 185);
  const extra = { activities: [{ ...activity, activityId: 5 }] };
  await f.push(extra);
  await f.call(
    "garmin/dismiss",
    { id: (await f.state()).garmin.drafts[0].garminDraftId },
    f.athlete,
  );
  await f.push(extra);
  assert.equal((await f.state()).garmin.drafts.length, 0);
  f.advance();
  const res = await f.call("garmin/disconnect", {}, f.athlete);
  assert.deepEqual(await res.json(), { ok: true });
  assert.deepEqual(f.stats(), { exchanged: 1, deleted: 1, refreshed: 1 });
  assert.equal(f.count("garmin_connections"), 0);
  assert.equal(f.count("garmin_drafts"), 0);
  assert.equal(f.count("activities"), 1);
});
test("OAuth opt-in publishes recognized activities once, awards movement and keeps heart rate private", async (t) => {
  const f = await fixture(t);
  const callback = await f.begin(f.athlete, true);
  assert.equal((await f.state()).garmin.autoPublish, false);
  assert.equal(await f.finish(callback), "connected");
  const run = { ...activity, deviceName: "Forerunner 965" };
  const unknown = { ...activity, activityId: 2, activityType: "YACHTING" };
  await f.push({ activities: [run, run, unknown] });
  await f.push({ activities: [run, unknown] });
  const state = await f.state();
  assert.equal(state.garmin.autoPublish, true);
  assert.equal(state.garmin.drafts.length, 1);
  assert.equal(state.garmin.drafts[0].typeId, undefined);
  assert.equal(state.activities.length, 1);
  const mine = state.activities[0];
  assert.equal(mine.memberId, state.me.id);
  assert.equal(mine.typeId, "snow-run");
  assert.equal(mine.date, "2026-12-13");
  assert.equal(mine.minutes, 44);
  assert.equal(mine.distance, 8);
  assert.equal(mine.elevationGain, 185);
  assert.equal(mine.averageHeartRate, 148);
  assert.equal(mine.fromGarmin, true);
  assert.equal(mine.garminSource, "Garmin Forerunner 965");
  assert.doesNotMatch(
    JSON.stringify(state),
    /Latitude|synthetic-watch|mock-access/,
  );
  const other = await f.state(f.admin);
  assert.equal(other.activities[0].id, mine.id);
  assert.ok(!("averageHeartRate" in other.activities[0]));
  assert.equal(other.garmin.drafts.length, 0);
  assert.equal(f.count("awards"), 0);

  // A second watch activity can cover the same distance in the same time.
  const secondRun = {
    ...run,
    activityId: 3,
    startTimeInSeconds: activity.startTimeInSeconds + 7200,
  };
  await f.push({ activities: [secondRun, secondRun] });
  // Reading the owner's /state also recalculates awards. Check the push itself first.
  assert.equal(f.count("awards"), 1);
  assert.equal(f.count("activities"), 2);
  const award = (await f.state()).awards[0];
  assert.equal(award.ruleKey, "foot");
  assert.equal(award.memberId, state.me.id);
  await f.push({
    deregistrations: [{ userId }],
    activities: [{ ...run, activityId: 4 }],
  });
  assert.equal(f.count("activities"), 2);
  assert.equal((await f.state()).garmin.autoPublish, false);
});
test("auto-publishing leaves a possible duplicate of a manual entry for review", async (t) => {
  const f = await fixture(t);
  assert.equal(await f.finish(await f.begin(f.athlete, true)), "connected");
  const save = await f.call(
    "action",
    {
      action: "saveActivity",
      idempotencyKey: randomUUID(),
      typeId: "snow-run",
      date: "2026-12-13",
      minutes: 44,
      distance: 8,
      note: "Ručný zápis",
    },
    f.athlete,
  );
  assert.equal(save.status, 200, await save.clone().text());
  await f.push({ activities: [activity, activity] });
  const state = await f.state();
  assert.equal(state.garmin.autoPublish, true);
  assert.equal(state.activities.length, 1);
  assert.equal(state.activities[0].note, "Ručný zápis");
  assert.ok(!state.activities[0].fromGarmin);
  assert.equal(state.garmin.drafts.length, 1);
  assert.equal(state.garmin.drafts[0].typeId, "snow-run");
  assert.equal(state.awards.length, 0);
});
test("settings require a linked session and affect only that member's new deliveries", async (t) => {
  const f = await fixture(t);
  const path = "garmin/settings",
    enable = { autoPublish: true };
  assert.equal((await f.call(path, enable)).status, 401);
  assert.equal((await f.call(path, enable, f.athlete)).status, 409);
  assert.equal(await f.finish(await f.begin(f.athlete, false)), "connected");
  assert.equal(
    (await f.call(path, enable, f.athlete, "https://other.example")).status,
    403,
  );
  for (const invalid of [{}, { autoPublish: "true" }, { autoPublish: 1 }])
    assert.equal((await f.call(path, invalid, f.athlete)).status, 400);
  assert.equal((await f.state()).garmin.autoPublish, false);
  const discarded = {
    ...activity,
    activityId: 2,
    startTimeInSeconds: activity.startTimeInSeconds + 3600,
  };
  await f.push({ activities: [activity, discarded] });
  const [drop, pending] = (await f.state()).garmin.drafts;
  assert.ok(pending);
  assert.equal(
    (await f.call("garmin/dismiss", { id: drop.garminDraftId }, f.athlete))
      .status,
    200,
  );

  const adminWatch = "another-watch-user";
  f.setUserId(adminWatch);
  assert.equal(await f.finish(await f.begin(f.admin), f.admin), "connected");
  const saved = await f.call(path, enable, f.athlete);
  assert.equal(saved.status, 200);
  assert.match(saved.headers.get("cache-control")!, /no-store/);
  assert.equal((await f.state()).garmin.autoPublish, true);
  assert.equal((await f.state(f.admin)).garmin.autoPublish, false);
  const fresh = {
    ...activity,
    activityId: 3,
    startTimeInSeconds: activity.startTimeInSeconds + 7200,
  };
  await f.push({
    activities: [activity, discarded, fresh, { ...fresh, userId: adminWatch }],
  });
  const state = await f.state();
  assert.deepEqual(state.garmin.drafts, [pending]);
  assert.equal(state.activities.length, 1);
  assert.equal(state.activities[0].memberId, state.me.id);
  assert.equal((await f.state(f.admin)).garmin.drafts.length, 1);

  assert.equal(
    (await f.call(path, { autoPublish: false }, f.athlete)).status,
    200,
  );
  await f.push({ activities: [fresh, { ...fresh, activityId: 4 }] });
  const manual = await f.state();
  assert.equal(manual.garmin.autoPublish, false);
  assert.equal(manual.activities.length, 1);
  assert.equal(manual.garmin.drafts.length, 2);
});
test("Garmin revocation, lost membership and new season stop imports and clear private drafts and credentials", async (t) => {
  const f = await fixture(t);
  for (const why of ["scope", "deregister", "season", "disabled"]) {
    assert.equal(await f.finish(await f.begin()), "connected");
    await f.push({ activities: [activity] });
    assert.equal(f.count("garmin_drafts"), 1);
    if (why === "scope")
      await f.push({ userPermissionsChange: [{ userId, permissions: [] }] });
    if (why === "deregister") await f.push({ deregistrations: [{ userId }] });
    if (why === "season")
      f.db.native.exec(
        "UPDATE courses SET data=json_set(data,'$.preparationStartedAt','2026-12-13T00:00:00Z')",
      );
    if (why === "disabled")
      f.db.native.exec("UPDATE members SET active=0 WHERE role='participant'");
    await f.push({ activities: [activity] });
    assert.equal(f.count("garmin_connections"), 0);
    assert.equal(f.count("garmin_drafts"), 0);
  }
});
