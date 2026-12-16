import assert from "node:assert/strict";
import test from "node:test";
import { watchNotificationPermission } from "../components/notification-permission.ts";

function fixture(query: () => Promise<EventTarget>) {
  const document = Object.assign(new EventTarget(), {
    visibilityState: "visible",
  });
  const notification = { permission: "denied" as NotificationPermission };
  const browser = Object.assign(new EventTarget(), {
    document,
    Notification: notification,
    navigator: { permissions: { query } },
  });
  const seen: string[] = [];
  const stop = watchNotificationPermission(
    (value) => seen.push(value),
    browser as unknown as Window & typeof globalThis,
  );
  return { document, browser, notification, seen, stop };
}

test("blocked notifications re-check without a prompt on return even without the Permissions API", async () => {
  const f = fixture(async () => {
    throw new TypeError("Unsupported");
  });
  await Promise.resolve();
  f.document.visibilityState = "hidden";
  f.notification.permission = "default";
  f.document.dispatchEvent(new Event("visibilitychange"));
  assert.deepEqual(f.seen, ["denied"]);
  f.document.visibilityState = "visible";
  f.document.dispatchEvent(new Event("visibilitychange"));
  f.notification.permission = "granted";
  f.browser.dispatchEvent(new Event("focus"));
  f.notification.permission = "denied";
  f.browser.dispatchEvent(new Event("pageshow"));
  f.stop();
  f.browser.dispatchEvent(new Event("focus"));
  f.document.dispatchEvent(new Event("visibilitychange"));
  assert.deepEqual(f.seen, ["denied", "default", "granted", "denied"]);
});

test("live notification settings are observed only while the view is mounted", async () => {
  const status = new EventTarget();
  const f = fixture(async () => status);
  await Promise.resolve();
  f.notification.permission = "granted";
  status.dispatchEvent(new Event("change"));
  assert.equal(f.seen.at(-1), "granted");
  f.stop();
  f.notification.permission = "denied";
  status.dispatchEvent(new Event("change"));
  assert.equal(f.seen.at(-1), "granted");
  const late = fixture(async () => status);
  late.stop();
  await Promise.resolve();
  status.dispatchEvent(new Event("change"));
  assert.deepEqual(late.seen, ["denied"]);
});
