import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto";
import { z } from "zod";
import { one, run } from "../lib/database.ts";
import { databaseOperation } from "./database-queue.ts";
import type { SQLiteDatabase } from "./sqlite.ts";
import type { AuthSettings } from "./auth.ts";
import {
  digest,
  garminPermissions,
  privateHeaders,
  reply,
} from "./garmin-data.ts";

export interface GarminOptions {
  clientId: string;
  clientSecret: string;
  pushSecret: string;
  request?: typeof fetch;
}
export function garminSettings(
  env: NodeJS.ProcessEnv = process.env,
): GarminOptions | undefined {
  const clientId = env.GARMIN_CLIENT_ID?.trim(),
    clientSecret = env.GARMIN_CLIENT_SECRET?.trim(),
    pushSecret = env.GARMIN_PUSH_SECRET?.trim();
  if (!clientId && !clientSecret && !pushSecret) return;
  if (
    !clientId ||
    !clientSecret ||
    !pushSecret ||
    !/^[a-zA-Z0-9_-]{43,128}$/.test(pushSecret)
  )
    throw new Error(
      "Skontroluj nastavenia Garmin a samostatné náhodné tajomstvo pre Push.",
    );
  return { clientId, clientSecret, pushSecret };
}
const authorise = "https://connect.garmin.com/oauth2Confirm";
const tokenUrl = "https://diauth.garmin.com/di-oauth2-service/oauth/token";
const api = "https://apis.garmin.com/wellness-api/rest/user/";
const tokenSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().optional(),
  expires_in: z.number().positive(),
});
async function exchange(cfg: GarminOptions, fields: Record<string, string>) {
  const res = await (cfg.request ?? fetch)(tokenUrl, {
    method: "POST",
    signal: AbortSignal.timeout(10000),
    redirect: "error",
    body: new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      ...fields,
    }),
  });
  if (!res.ok) throw new Error("Garmin odmietol autorizáciu.");
  return tokenSchema.parse(await res.json());
}
async function userRequest(
  cfg: GarminOptions,
  token: string,
  path: "id" | "permissions" | "registration",
) {
  const res = await (cfg.request ?? fetch)(api + path, {
    method: path === "registration" ? "DELETE" : "GET",
    headers: { Authorization: "Bearer " + token },
    signal: AbortSignal.timeout(10000),
    redirect: "error",
  });
  if (!res.ok && !(path === "registration" && res.status === 404))
    throw new Error("Garmin Connect je nedostupný.");
  return path === "registration" ? undefined : res.json();
}
const random = () => randomBytes(32).toString("base64url");
type Deferred = () => Promise<Response>;

// Runs inside the existing SQLite queue. Return a continuation for outbound
// calls so a slow provider cannot stall logins, backups or activity writes.
export async function garminEndpoint(
  request: Request,
  path: string,
  uid: string | null,
  db: SQLiteDatabase,
  settings: AuthSettings,
  cfg: GarminOptions,
  now: Date,
): Promise<Response | Deferred> {
  const { courseId: cid, appUrl } = settings;
  const callback = appUrl + "/api/garmin/callback";
  const redirect = (status: string) =>
    new Response(null, {
      status: 303,
      headers: {
        ...privateHeaders,
        Location: appUrl + "/?view=ja&garmin=" + status,
      },
    });
  const isCallback =
    path === "/api/garmin/callback" && request.method === "GET";
  if (!uid)
    return isCallback
      ? redirect("expired")
      : reply({ error: "Prihlás sa znova." }, 401);
  const member = await one(
    db,
    "SELECT id FROM members WHERE course_id=? AND user_id=? AND active=1",
    cid,
    uid,
  );
  if (!member) return reply({ error: "Chýba aktívne členstvo." }, 403);
  const mid = member.id;
  if (isCallback) {
    const url = new URL(request.url);
    const stateHash = digest(url.searchParams.get("state") || "");
    // Claim once before crossing the network boundary. A cancellation, new
    // attempt, deactivation or season change invalidates the in-flight claim.
    const pending = await one(
      db,
      "SELECT verifier FROM garmin_oauth WHERE member_id=? AND state_hash=? AND expires>? AND verifier<>''",
      mid,
      stateHash,
      now.getTime(),
    );
    if (!pending) return redirect("expired");
    await run(db, "UPDATE garmin_oauth SET verifier='' WHERE member_id=?", mid);
    const code = url.searchParams.get("code");
    if (!code || code.length > 4096 || url.searchParams.has("error"))
      return redirect("cancelled");
    return async () => {
      try {
        const tokens = await exchange(cfg, {
          grant_type: "authorization_code",
          code,
          code_verifier: pending.verifier,
          redirect_uri: callback,
        });
        const [id, rawPermissions] = await Promise.all([
          userRequest(cfg, tokens.access_token, "id"),
          userRequest(cfg, tokens.access_token, "permissions"),
        ]);
        let result = garminPermissions.safeParse(rawPermissions);
        if (result.success && result.data.length === 0) {
          // Allow for a newly recorded grant. Retry only the read, outside
          // the SQLite queue, never the one-use authorization code.
          await delay(750);
          result = garminPermissions.safeParse(
            await userRequest(cfg, tokens.access_token, "permissions"),
          );
        }
        if (!result.success) return redirect("permission_format");
        if (result.data.length === 0) return redirect("permission_empty");
        if (!result.data.includes("ACTIVITY_EXPORT"))
          return redirect("permission");
        const userHash = digest(
          z.object({ userId: z.string().min(1).max(256) }).parse(id).userId,
        );
        const credentials = await symmetricEncrypt({
          key: settings.secret,
          data: JSON.stringify({
            ...tokens,
            expires: now.getTime() + tokens.expires_in * 1000,
          }),
        });
        return await databaseOperation(db, async () => {
          const linked = await one(
            db,
            `INSERT OR IGNORE INTO garmin_connections(member_id,course_id,user_hash,credentials,linked_at,auto_publish)
          SELECT m.id,m.course_id,?,?,?,p.auto_publish FROM members m JOIN garmin_oauth p ON m.id=p.member_id
          WHERE p.state_hash=? AND p.verifier='' AND m.id=? AND m.active=1 AND m.user_id=? AND m.course_id=? RETURNING member_id`,
            userHash,
            credentials,
            now.getTime(),
            stateHash,
            mid,
            uid,
            cid,
          );
          await run(
            db,
            "DELETE FROM garmin_oauth WHERE member_id=? AND state_hash=?",
            mid,
            stateHash,
          );
          return redirect(linked ? "connected" : "conflict");
        });
      } catch {
        return redirect("failed");
      }
    };
  }
  if (
    request.method !== "POST" ||
    request.headers.get("origin") !== new URL(appUrl).origin ||
    request.headers.get("content-type")?.split(";")[0] !== "application/json"
  )
    return reply({ error: "Neplatná požiadavka." }, 403);
  const body = await request.json().catch(() => null);
  if (path === "/api/garmin/settings") {
    if (typeof body?.autoPublish !== "boolean")
      return reply({ error: "Vyber spôsob zverejňovania aktivít." }, 400);
    const saved = await one(
      db,
      "UPDATE garmin_connections SET auto_publish=? WHERE member_id=? AND course_id=? RETURNING auto_publish",
      Number(body.autoPublish),
      mid,
      cid,
    );
    if (!saved) return reply({ error: "Garmin už nie je pripojený." }, 409);
    return reply({ ok: true, autoPublish: saved.auto_publish === 1 });
  }
  if (path === "/api/garmin/dismiss") {
    const id = z.string().uuid().safeParse(body?.id);
    if (!id.success) return reply({ error: "Neplatná aktivita." }, 400);
    await run(
      db,
      "UPDATE garmin_drafts SET summary=NULL WHERE id=? AND member_id=?",
      id.data,
      mid,
    );
    return reply({ ok: true });
  }
  const link = await one(
    db,
    "SELECT credentials FROM garmin_connections WHERE member_id=? AND course_id=?",
    mid,
    cid,
  );
  if (path === "/api/garmin/connect") {
    if (body?.consent !== true)
      return reply({ error: "Potvrď súhlas s načítaním aktivít." }, 400);
    if (body.autoPublish !== undefined && typeof body.autoPublish !== "boolean")
      return reply({ error: "Vyber spôsob zverejňovania aktivít." }, 400);
    if (link) return reply({ error: "Garmin je už pripojený." }, 409);
    const state = random(),
      verifier = random();
    await run(db, "DELETE FROM garmin_oauth WHERE expires<=?", now.getTime());
    await run(
      db,
      "INSERT OR REPLACE INTO garmin_oauth(member_id,state_hash,verifier,expires,auto_publish) VALUES(?,?,?,?,?)",
      mid,
      digest(state),
      verifier,
      now.getTime() + 600000,
      Number(body.autoPublish === true),
    );
    const url = new URL(authorise);
    url.search = new URLSearchParams({
      response_type: "code",
      client_id: cfg.clientId,
      code_challenge: digest(verifier),
      code_challenge_method: "S256",
      redirect_uri: callback,
      state,
    }).toString();
    return reply({ url: url.href });
  }
  if (path === "/api/garmin/disconnect") {
    await db.batch([
      db.prepare("DELETE FROM garmin_oauth WHERE member_id=?").bind(mid),
      db.prepare("DELETE FROM garmin_connections WHERE member_id=?").bind(mid),
    ]);
    if (!link) return reply({ ok: true });
    return async () => {
      try {
        const saved = JSON.parse(
          await symmetricDecrypt({
            key: settings.secret,
            data: link.credentials,
          }),
        );
        const tokens =
          saved.expires > now.getTime() + 60000
            ? tokenSchema.parse(saved)
            : await exchange(cfg, {
                grant_type: "refresh_token",
                refresh_token: z.string().min(1).parse(saved.refresh_token),
              });
        await userRequest(cfg, tokens.access_token, "registration");
        return reply({ ok: true });
      } catch {
        return reply({
          ok: true,
          warning:
            "ZK je odpojený. Zruš aj povolenie v Garmin Connect v časti Pripojené aplikácie.",
        });
      }
    };
  }
  return reply({}, 404);
}
