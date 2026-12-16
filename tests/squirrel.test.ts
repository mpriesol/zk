import test from "node:test";
import assert from "node:assert/strict";
import { migrateApp, SQLiteDatabase } from "../server/sqlite.ts";
import { mottosForDay } from "../lib/community.ts";
import { chooseSquirrelEvent } from "../components/squirrel-events.ts";
import type {
  Activity,
  AppState,
  Award,
  Challenge,
  ColdState,
  Message,
} from "../lib/types.ts";
function state(): AppState {
  return {
    me: { id: "me", animations: true, joinedAt: "2026-12-13T12:00:00Z" },
    course: {
      id: "course",
      squirrelLimit: 2,
      timezone: "Europe/Bratislava",
      startDate: "2026-12-13",
      endDate: "2027-02-02",
    },
    today: "2026-12-13",
    activities: [],
    messages: [],
    awards: [],
    challenges: [],
  } as unknown as AppState;
}
test("squirrel: welcome shown only once; reopening does not replay seen event", () => {
  const s = state();
  assert.deepEqual(chooseSquirrelEvent(s, [], 0)?.ids, [
    "welcome",
    "quiet:2026-12-13",
  ]);
  assert.equal(chooseSquirrelEvent(s, ["welcome"], 0), null);
});
test("squirrel: past rewards are not replayed", () => {
  const s = state();
  s.awards = [
    { id: "one", memberId: "me" },
    { id: "two", memberId: "me" },
  ] as Award[];
  assert.equal(chooseSquirrelEvent(s, ["welcome"], 0), null);
});
test("squirrel: strict session cap, forms and reduced-motion suppress events", () => {
  const s = state();
  assert.equal(chooseSquirrelEvent(s, [], 2), null);
  assert.equal(chooseSquirrelEvent(s, [], 0, { blocked: true }), null);
  assert.equal(chooseSquirrelEvent(s, [], 0, { reduced: true }), null);
  s.me.animations = false;
  assert.equal(chooseSquirrelEvent(s, [], 0), null);
  s.me.animations = true;
  s.course.squirrelLimit = 0;
  assert.equal(chooseSquirrelEvent(s, [], 0), null);
});
test("squirrel: hidden/draft tasks never become events or counts", () => {
  const s = state();
  s.challenges = [
    { id: "secret", hidden: true, status: "published", publishedAt: "now" },
    { id: "draft", hidden: false, status: "draft", publishedAt: "now" },
  ] as Challenge[];
  assert.equal(chooseSquirrelEvent(s, ["welcome"], 0), null);
  s.challenges.push({
    id: "visible",
    hidden: false,
    status: "published",
    publishedAt: "now",
  } as Challenge);
  assert.deepEqual(chooseSquirrelEvent(s, ["welcome"], 0)?.ids, ["c-visible"]);
});
test("squirrel: important unread message takes priority and ordinary/read messages ignored", () => {
  const s = state();
  s.messages = [
    { id: "read", status: "sent", important: true, readAt: "now" },
    { id: "normal", status: "sent", important: false, readAt: null },
    { id: "urgent", status: "sent", important: true, readAt: null },
  ] as Message[];
  assert.deepEqual(chooseSquirrelEvent(s, [], 0)?.ids, ["m-urgent"]);
  assert.equal(chooseSquirrelEvent(s, ["welcome", "m-urgent"], 1), null);
});

test("squirrel: joins a fresh rhythm or challenge celebration once, including mixed batches", () => {
  const s = state();
  const first = "rule:rhythm:2026-12-14";
  const other = "rule:support:2026-12-14";
  const challenge = "challenge:overnight";
  const celebrating = [first, other, challenge];
  const one = chooseSquirrelEvent(s, [], 1, { celebrating });
  assert.deepEqual(one?.ids, [first, challenge]);
  assert.equal(chooseSquirrelEvent(s, one!.ids, 0, { celebrating }), null);
  assert.equal(chooseSquirrelEvent(s, [], 0, { celebrating: [other] }), null);
  assert.equal(chooseSquirrelEvent(s, [], 2, { celebrating }), null);
  assert.deepEqual(
    chooseSquirrelEvent(s, [first], 0, { celebrating: [challenge] })?.ids,
    [challenge],
  );
  s.me.animations = false;
  assert.equal(chooseSquirrelEvent(s, [], 0, { celebrating }), null);
});

test("squirrel: a reminder after four local days without my entry, once per gap", () => {
  const s = state();
  s.activities = [
    { date: "2026-12-19", memberId: "someone else" },
    { date: "2026-12-16", memberId: "me" },
    { date: "2026-12-14", memberId: "me" },
  ] as Activity[];
  s.today = "2026-12-19";
  assert.equal(chooseSquirrelEvent(s, ["welcome"], 0), null);
  s.today = "2026-12-20";
  const reminder = chooseSquirrelEvent(s, ["welcome"], 0)!;
  assert.ok(reminder.ids.includes("after:2026-12-16"));
  s.today = "2026-12-28";
  const seen = ["welcome", ...reminder.ids];
  assert.equal(chooseSquirrelEvent(s, seen, 0), null);
  s.cold = { entries: [{ memberId: "me", date: "2026-12-27" }] } as ColdState;
  assert.equal(chooseSquirrelEvent(s, seen, 0), null);
  s.today = "2026-12-31";
  assert.ok(chooseSquirrelEvent(s, seen, 0)!.ids.includes("after:2026-12-27"));
});

test("squirrel: a new member gets four days from joining in course timezone", () => {
  const s = state();
  s.today = "2026-12-22";
  s.me.joinedAt = "2026-12-18T23:55:00Z";
  assert.equal(chooseSquirrelEvent(s, ["welcome"], 0), null);
  s.today = "2026-12-23";
  assert.ok(
    chooseSquirrelEvent(s, ["welcome"], 0)!.ids.includes("after:2026-12-19"),
  );
  s.today = "2027-02-03";
  assert.equal(chooseSquirrelEvent(s, ["welcome"], 0), null);
});

test("squirrel: brief quotes respect quiet days, session and duplicate suppression", () => {
  const s = state();
  s.squirrelMotto = { id: "one", text: "Ticho sneží.", author: "Organizátori" };
  const first = chooseSquirrelEvent(s, [], 0)!;
  s.today = "2026-12-15";
  assert.equal(chooseSquirrelEvent(s, first.ids, 0), null);
  s.today = "2026-12-16";
  assert.equal(chooseSquirrelEvent(s, first.ids, 1), null);
  const quote = chooseSquirrelEvent(s, first.ids, 0)!;
  assert.equal(quote.author, "Organizátori");
  assert.equal(quote.text, "„Ticho sneží.“");
  assert.equal(chooseSquirrelEvent(s, ["welcome", "motto:one"], 0), null);
  s.today = "2026-12-17";
  assert.ok(
    chooseSquirrelEvent(s, first.ids, 0)!.ids.includes("after:2026-12-13"),
  );
});

test("squirrel: only one eligible active short quote, separate from the stable daily snapshot", async (t) => {
  const s = state();
  const db = new SQLiteDatabase();
  t.after(() => db.close());
  migrateApp(db);
  const add = db.native.prepare(
    "INSERT INTO mottos(id,course_id,position,data,active) VALUES(?,?,?,?,?)",
  );
  const examples = [
    { id: "daily" },
    { id: "short", dateFrom: s.today, dateTo: s.today },
    { id: "expired", dateTo: "2026-12-12" },
    { id: "future", dateFrom: "2026-12-14" },
    { id: "long", text: "abc".repeat(50) },
    { id: "disabled", active: false },
    { id: "duplicate", text: "daily" },
  ];
  examples.forEach((item, i) => {
    const motto = {
      text: item.id,
      active: true,
      author: "Autor",
      originalText: "private",
      ...item,
    };
    add.run(
      item.id,
      s.course.id,
      i,
      JSON.stringify(motto),
      Number(motto.active),
    );
  });
  const { motto, squirrelMotto } = await mottosForDay(db, s.course, s.today);
  assert.equal(motto?.id, "daily");
  assert.deepEqual(squirrelMotto, {
    id: "short",
    text: "short",
    author: "Autor",
  });
  db.native.prepare("DELETE FROM mottos WHERE id='short'").run();
  assert.deepEqual(await mottosForDay(db, s.course, s.today), {
    motto,
    squirrelMotto: null,
  });
  s.course.mottoStartDate = "2026-12-20";
  assert.deepEqual(await mottosForDay(db, s.course, s.today), {
    motto: null,
    squirrelMotto: null,
  });
});
