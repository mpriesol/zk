import {
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { members } from "./schema.ts";
export const garminOauth = sqliteTable("garmin_oauth", {
  memberId: text("member_id")
    .primaryKey()
    .references(() => members.id, { onDelete: "cascade" }),
  stateHash: text("state_hash").notNull().unique(),
  verifier: text("verifier").notNull(),
  expires: integer("expires").notNull(),
  autoPublish: integer("auto_publish").notNull().default(0),
});
export const garminConnections = sqliteTable("garmin_connections", {
  memberId: text("member_id")
    .primaryKey()
    .references(() => members.id, { onDelete: "cascade" }),
  courseId: text("course_id").notNull(),
  userHash: text("user_hash").notNull().unique(),
  credentials: text("credentials").notNull(),
  linkedAt: integer("linked_at").notNull(),
  autoPublish: integer("auto_publish").notNull().default(0),
});
export const garminDrafts = sqliteTable(
  "garmin_drafts",
  {
    id: text("id").primaryKey(),
    memberId: text("member_id")
      .notNull()
      .references(() => garminConnections.memberId, { onDelete: "cascade" }),
    sourceHash: text("source_hash").notNull(),
    started: integer("started").notNull(),
    summary: text("summary"),
  },
  (t) => [uniqueIndex("garmin_delivery").on(t.memberId, t.sourceHash)],
);
