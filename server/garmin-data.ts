import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import {
  one,
  rows,
  uid,
  type Database,
  type Statement,
} from "../lib/database.ts";
import { todayInZone } from "../lib/dates.ts";
import type { Course, GarminDraft, GarminStatus } from "../lib/types.ts";

export const digest = (value: string) =>
  createHash("sha256").update(value).digest("base64url");
const userId = z.string().trim().min(1).max(256);
const item = z.object({ userId });
const record = item.extend({
  activityId: z
    .union([z.string().min(1).max(160), z.number().int().safe().positive()])
    .nullish(),
  summaryId: z.string().min(1).max(160).optional(),
  deviceName: z.unknown().optional(),
  activityType: z.string().min(1).max(100),
  startTimeInSeconds: z.number().int().nonnegative().max(253402300799),
  durationInSeconds: z.number().nonnegative(),
  timerDurationInSeconds: z.number().nonnegative().nullish(),
  distanceInMeters: z.number().nullish(),
  totalElevationGainInMeters: z.number().nullish(),
  averageHeartRateInBeatsPerMinute: z.number().nullish(),
  isParent: z.boolean().optional(),
  parentSummaryId: z.string().nullish(),
});
// Only a known permission list can grant access or revoke an existing link.
// An absent field is different from an explicit empty list.
const permissionList = z.array(z.string().min(1));
const permissionFields = z.object({
  permissions: permissionList.optional(),
  userPermissions: permissionList.optional(),
});
function oneList(p: z.infer<typeof permissionFields>) {
  return (p.permissions !== undefined) !== (p.userPermissions !== undefined);
}
export const garminPermissions = z.union([
  permissionList,
  z.tuple([permissionList]).transform(([list]) => list),
  permissionFields
    .refine(oneList)
    .transform((p) => p.permissions ?? p.userPermissions!),
]);
const changes = item.merge(permissionFields).refine(oneList);
const batch = z
  .object({
    activities: z.array(z.unknown()).max(1000).optional(),
    deregistrations: z.array(item).max(1000).optional(),
    userPermissionsChange: z.array(changes).max(1000).optional(),
  })
  .refine(
    (b) => !!(b.activities || b.deregistrations || b.userPermissionsChange),
  );

// Only product models go into the public attribution. Ignore arbitrary
// nicknames and serial numbers. Garmin permits a generic label if unknown.
function deviceSource(name: unknown) {
  const model =
    typeof name === "string" ? name.trim().replace(/^Garmin\s+/i, "") : "";
  return /^(?:f[ēe]nix|Forerunner|Edge|epix|Enduro|Instinct|Venu|v[ií]voactive|v[ií]vosmart|v[ií]vomove|Lily|D2|MARQ|Descent|Approach|tactix|quatix|FR|HRM|V[íi]vofit|Swim|Tacx|GPSMAP|eTrex|Oregon|Montana|inReach|Varia|Rally|Vector|v[íi]vosport|V[íi]voki)[\p{L}\d ®™()+.-]{0,44}$/iu.test(
    model,
  ) && !/\d{6}/.test(model)
    ? "Garmin " + model
    : "Garmin";
}

function mapSport(name: string) {
  const sport = name.toUpperCase();
  if (/^(?:[A-Z_]+_)?RUNNING(?:_[A-Z_]+)?$/.test(sport)) return "run";
  if (/CYCLING|BIKING|^BIKE$/.test(sport)) return "bike";
  if (/HIKING|MOUNTAINEERING|SNOW_SHOE/.test(sport)) return "hike";
  if (/WALKING/.test(sport)) return "walk";
  if (/SWIMMING/.test(sport)) return "swim";
  if (
    /STRENGTH_TRAINING|CARDIO_TRAINING|YOGA|PILATES|FITNESS_EQUIPMENT|HIIT/.test(
      sport,
    )
  )
    return "exercise";
  return null; // Require the athlete to choose rather than award the wrong sport.
}
function bounded(value: number | null | undefined, max: number) {
  return value != null && value >= 0 && value <= max ? value : null;
}
export function summarizeGarmin(input: unknown, course: Course, now: Date) {
  // Zod strips unknown fields. Never keep the incoming payload, including GPS.
  const parsed = record.safeParse(input);
  if (!parsed.success) return null;
  const a = parsed.data,
    source = a.activityId ?? a.summaryId;
  if (
    !source ||
    a.parentSummaryId ||
    a.startTimeInSeconds * 1000 > now.getTime()
  )
    return null;
  const date = todayInZone(
    course.timezone,
    new Date(a.startTimeInSeconds * 1000),
  );
  if (date < course.startDate || date > course.endDate) return null;
  const seconds = a.timerDurationInSeconds || a.durationInSeconds;
  if (seconds < 1 || seconds > 86400) return null;
  const meters = bounded(a.distanceInMeters, 1000000);
  const bpm = bounded(a.averageHeartRateInBeatsPerMinute, 300);
  const type = mapSport(a.activityType);
  const summary: Omit<GarminDraft, "garminDraftId"> = {
    garminSource: deviceSource(a.deviceName),
    typeId: type ? course.id + "-" + type : undefined,
    date,
    minutes: Math.round(seconds) / 60,
    distance: meters === null ? null : Math.round(meters) / 1000,
    elevationGain: bounded(a.totalElevationGainInMeters, 100000),
    averageHeartRate: bpm && bpm >= 1 ? Math.round(bpm) : null,
  };
  return {
    userHash: digest(a.userId),
    sourceHash: digest(JSON.stringify([a.userId, String(source)])),
    started: a.startTimeInSeconds,
    summary,
  };
}

export async function readGarminStatus(
  db: Database,
  cid: string,
  mid: string,
): Promise<GarminStatus> {
  const connection = await one(
    db,
    "SELECT 1 FROM garmin_connections WHERE course_id=? AND member_id=?",
    cid,
    mid,
  );
  if (!connection) return { connected: false, drafts: [] };
  const drafts = await rows(
    db,
    "SELECT id, summary FROM garmin_drafts WHERE member_id=? AND summary IS NOT NULL ORDER BY started DESC LIMIT 50",
    mid,
  );
  return {
    connected: true,
    drafts: drafts.map((d) => ({
      ...JSON.parse(d.summary),
      garminDraftId: d.id,
    })),
  };
}

export const privateHeaders = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
};
export function reply(data: object, status = 200) {
  return Response.json(data, { status, headers: privateHeaders });
}
export async function receiveGarmin(
  request: Request,
  path: string,
  db: Database,
  cid: string,
  settings: { pushSecret: string; clientId: string },
  now: Date,
) {
  const expected = Buffer.from("/api/garmin/push/" + settings.pushSecret);
  const actual = Buffer.from(path);
  const clientId = request.headers.get("garmin-client-id");
  if (
    request.method !== "POST" ||
    expected.length !== actual.length ||
    !timingSafeEqual(expected, actual) ||
    (clientId !== null && clientId !== settings.clientId)
  )
    return reply({}, 404);
  const payload = batch.safeParse(await request.json().catch(() => null));
  if (!payload.success) return reply({}, 400);
  const row = await one(db, "SELECT data FROM courses WHERE id=?", cid);
  if (!row) return reply({});
  const course: Course = JSON.parse(row.data);
  const writes: Statement[] = [];
  const removed = [
    ...(payload.data.deregistrations ?? []),
    ...(payload.data.userPermissionsChange ?? []).filter(
      (c) => !(c.permissions ?? c.userPermissions!).includes("ACTIVITY_EXPORT"),
    ),
  ];
  for (const u of removed)
    writes.push(
      db
        .prepare(
          "DELETE FROM garmin_connections WHERE course_id=? AND user_hash=?",
        )
        .bind(cid, digest(u.userId)),
    );
  for (const input of payload.data.activities ?? []) {
    const a = summarizeGarmin(input, course, now);
    if (!a) continue;
    writes.push(
      db
        .prepare(
          `INSERT INTO garmin_drafts(id,member_id,source_hash,started,summary)
      SELECT ?,c.member_id,?,?,? FROM garmin_connections c JOIN members m ON c.member_id=m.id AND c.course_id=m.course_id
      WHERE m.active=1 AND c.course_id=? AND c.user_hash=?
      AND NOT EXISTS (SELECT 1 FROM activities a WHERE a.member_id=m.id AND a.garmin_hash=?)
      ON CONFLICT(member_id,source_hash) DO UPDATE SET summary=excluded.summary,started=excluded.started
      WHERE garmin_drafts.summary IS NOT NULL`,
        )
        .bind(
          uid(),
          a.sourceHash,
          a.started,
          JSON.stringify(a.summary),
          cid,
          a.userHash,
          a.sourceHash,
        ),
    );
  }
  if (writes.length) await db.batch(writes);
  return reply({});
}
