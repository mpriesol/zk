"use client";
import { useEffect, useState } from "react";
import { appPath } from "../lib/paths";
import { isIos, isStandalone } from "./install";
import { Modal } from "./ui";
import { watchNotificationPermission } from "./notification-permission";

type API = (action: string, data?: Record<string, unknown>) => Promise<unknown>;
async function request(action: string, data: Record<string, unknown> = {}) {
  const response = await fetch(appPath("/api/action"), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action, ...data }),
    cache: "no-store",
  });
  const result = (await response.json()) as {
    error?: string;
    subscribed?: boolean;
    [key: string]: unknown;
  };
  if (!response.ok)
    throw new Error(result.error || "Nastavenie sa nepodarilo uložiť.");
  return result;
}
function applicationKey(value: string): Uint8Array<ArrayBuffer> {
  const raw = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
  const output = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) output[i] = raw.charCodeAt(i);
  return output;
}
/** Call before sign-out; no subscription identifiers are retained in browser storage. */
export async function disconnectPush(api: API = request) {
  if (!("serviceWorker" in navigator)) return;
  const registration = await navigator.serviceWorker.getRegistration(
    appPath("/"),
  );
  const subscription = await registration?.pushManager?.getSubscription();
  if (subscription) {
    // Stop the device first even when a network failure prevents server cleanup.
    await subscription.unsubscribe();
    await api("pushUnsubscribe", { endpoint: subscription.endpoint });
  }
  const notifications = await registration?.getNotifications();
  notifications?.forEach((item) => item.close());
  registration?.active?.postMessage({ type: "clear-notifications" });
}

function PermissionHelp({
  onCheck,
  compact,
}: {
  onCheck: (permission: NotificationPermission) => void;
  compact: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const host = window.location.hostname;
  const android = /Android/i.test(navigator.userAgent);
  const standalone = isStandalone();
  const firefox = /Firefox\//.test(navigator.userAgent);
  const safari = /Version\/.*Safari\//.test(navigator.userAgent);
  return (
    <>
      <button
        type="button"
        className={
          compact ? "button secondary cz-setup-button" : "button secondary"
        }
        aria-haspopup="dialog"
        onClick={() => {
          setBlocked(false);
          setOpen(true);
        }}
      >
        Ako povoliť
      </button>
      {open && (
        <Modal title="Ako povoliť upozornenia" onClose={() => setOpen(false)}>
          <ol className="cz-steps">
            {isIos() ? (
              <li>
                V nastaveniach otvor <strong>Hlásenia → Cestou Zimy</strong> a
                povoľ hlásenia.
              </li>
            ) : android ? (
              <>
                {standalone && (
                  <li>
                    Podrž ikonu appky. V časti{" "}
                    <strong>Informácie o aplikácii → Upozornenia</strong> ich
                    povoľ.
                  </li>
                )}
                <li>
                  {standalone && (
                    <>
                      Ak sú stále blokované, otvor <strong>{host}</strong> v
                      prehliadači.{" "}
                    </>
                  )}
                  Pri adrese otvor{" "}
                  <strong>Ovládacie prvky webu → Povolenia</strong> a povoľ
                  upozornenia.
                </li>
              </>
            ) : firefox ? (
              <li>
                Pri adrese klikni na ikonu povolení. Krížikom zruš blokovanie
                upozornení pre <strong>{host}</strong>.
              </li>
            ) : safari ? (
              <li>
                V Safari otvor{" "}
                <strong>Nastavenia → Webové stránky → Hlásenia</strong> a pre{" "}
                {host} vyber <strong>Povoliť</strong>.
              </li>
            ) : (
              <li>
                V prehliadači otvor <strong>{host}</strong> a pri adrese vyber{" "}
                <strong>Nastavenia webu → Upozornenia → Povoliť</strong>.
              </li>
            )}
            <li>
              Po návrate do appky klepni na <strong>Zapnúť</strong>, ak sa
              zobrazí.
            </li>
          </ol>
          {blocked && <p role="status">Upozornenia sú stále zablokované.</p>}
          <div className="form-actions">
            <button
              type="button"
              className="button secondary"
              onClick={() => {
                const current = Notification.permission;
                setBlocked(current === "denied");
                onCheck(current);
              }}
            >
              Overiť znova
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}

export default function PushSettings({
  publicKey,
  configured,
  api = request,
  compact = false,
}: {
  publicKey: string | null;
  configured: boolean;
  api?: API;
  /** One line with a single button, used in Ja → Appka na telefóne. */
  compact?: boolean;
}) {
  const [registration, setRegistration] =
    useState<ServiceWorkerRegistration | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [hasSubscription, setHasSubscription] = useState(false);
  const [permission, setPermission] =
    useState<NotificationPermission>("default");
  const [supported, setSupported] = useState(false);
  const [needsInstall, setNeedsInstall] = useState(false);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let disposed = false;
    setNeedsInstall(isIos() && !isStandalone());
    const canPush =
      window.isSecureContext &&
      "serviceWorker" in navigator &&
      "PushManager" in window &&
      "Notification" in window;
    setSupported(canPush);
    if (!canPush) {
      setChecking(false);
      return;
    }
    const stopWatching = watchNotificationPermission(setPermission);
    const changed = () => {
      setEnabled(false);
      setHasSubscription(false);
      setNotice("Odber zariadenia sa zmenil. Môžeš ho znova zapnúť.");
    };
    const onMessage = (event: MessageEvent) => {
      if (event.data?.type === "push-subscription-changed") changed();
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    (async () => {
      try {
        const reg = await navigator.serviceWorker.register(appPath("/sw.js"), {
          scope: appPath("/"),
          updateViaCache: "none",
        });
        await navigator.serviceWorker.ready;
        if (!disposed) setRegistration(reg);
      } catch (cause) {
        if (!disposed) {
          setError(
            cause instanceof Error
              ? cause.message
              : "Stav upozornení sa nepodarilo overiť.",
          );
          setChecking(false);
        }
      }
    })();
    return () => {
      disposed = true;
      stopWatching();
      navigator.serviceWorker.removeEventListener("message", onMessage);
    };
  }, []);

  // A permission alone does not confirm a subscription for the signed-in member.
  useEffect(() => {
    if (!registration || busy) return;
    if (permission !== "granted") {
      setNotice("");
      setChecking(false);
      setEnabled(false);
      setHasSubscription(false);
      return;
    }
    let disposed = false;
    setChecking(true);
    (async () => {
      try {
        const subscription = await registration.pushManager.getSubscription();
        if (disposed) return;
        setHasSubscription(!!subscription);
        const status = subscription
          ? await request("pushStatus", { endpoint: subscription.endpoint })
          : null;
        if (disposed) return;
        setEnabled(status?.subscribed === true);
        if (status?.reenrollRequired === true)
          setNotice(
            "Adresa aplikácie sa zmenila. Upozornenia na tomto zariadení treba znova zapnúť.",
          );
      } catch (cause) {
        if (!disposed) {
          setEnabled(false);
          setError(
            cause instanceof Error
              ? cause.message
              : "Stav upozornení sa nepodarilo overiť.",
          );
        }
      } finally {
        if (!disposed) setChecking(false);
      }
    })();
    return () => {
      disposed = true;
    };
  }, [registration, permission, busy]);

  async function subscribe() {
    setError("");
    setNotice("");
    if (
      !supported ||
      needsInstall ||
      !configured ||
      !publicKey ||
      !registration ||
      busy
    )
      return;
    if (Notification.permission === "denied") {
      setPermission("denied");
      return;
    }
    setBusy(true);
    let created: PushSubscription | null = null;
    try {
      // Called immediately from this deliberate click, before any network request.
      const granted =
        Notification.permission === "granted"
          ? "granted"
          : await Notification.requestPermission();
      setPermission(granted);
      if (granted !== "granted") return;
      let subscription = await registration.pushManager.getSubscription();
      if (!subscription) {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: applicationKey(publicKey),
        });
        created = subscription;
      }
      await api("pushSubscribe", { subscription: subscription.toJSON() });
      setHasSubscription(true);
      setEnabled(true);
      setNotice(
        "Hotovo. Na tomto zariadení ti prídu správy organizátorov, podpora a komentáre k tvojim aktivitám.",
      );
    } catch (cause) {
      if (created) await created.unsubscribe().catch(() => false);
      setEnabled(false);
      setError(
        cause instanceof Error
          ? cause.message
          : "Odber sa nepodarilo zapnúť. Skús to znova.",
      );
    } finally {
      setBusy(false);
    }
  }
  async function unsubscribe() {
    setError("");
    setNotice("");
    setBusy(true);
    try {
      await disconnectPush(api);
      setEnabled(false);
      setHasSubscription(false);
      setNotice(
        "Upozornenia na tomto zariadení sú vypnuté. Správy zostávajú v aplikácii.",
      );
    } catch (cause) {
      setEnabled(false);
      setHasSubscription(false);
      setError(
        `Zariadenie bolo odhlásené, ale zmenu na serveri sa nepodarilo potvrdiť. ${cause instanceof Error ? cause.message : ""}`,
      );
    } finally {
      setBusy(false);
    }
  }
  const blocked = supported && !needsInstall && permission === "denied";
  const active = permission === "granted" && enabled;
  const canEnable =
    supported && !needsInstall && configured && !!publicKey && !blocked;
  const help = blocked && (
    <PermissionHelp compact={compact} onCheck={setPermission} />
  );
  if (compact) {
    return (
      <div className="cz-setup-row">
        <span>
          <strong>Upozornenia</strong>
          <small>
            {checking
              ? "Overujem…"
              : active
                ? "Zapnuté na tomto zariadení"
                : needsInstall
                  ? "Na iPhone najprv pridaj appku na plochu"
                  : permission === "denied"
                    ? "Zablokované"
                    : !configured
                      ? "Organizátor ich ešte nezapol"
                      : !supported
                        ? "Tento prehliadač ich nepodporuje"
                        : "Správy, podpora a komentáre"}
          </small>
          {error && (
            <small role="alert" className="form-error">
              {error}
            </small>
          )}
        </span>
        {blocked ? (
          help
        ) : active ? (
          <span className="cz-setup-ok" aria-hidden="true">
            ✓
          </span>
        ) : (
          canEnable && (
            <button
              type="button"
              className="button primary cz-setup-button"
              onClick={subscribe}
              disabled={busy || !registration || checking}
            >
              {busy ? "Zapínam…" : "Zapnúť"}
            </button>
          )
        )}
      </div>
    );
  }
  return (
    <section className="push-settings" aria-labelledby="push-heading">
      <h3 id="push-heading">Upozornenia na tomto zariadení</h3>
      <p>
        Dobrovoľné upozornenia: správy organizátorov a podpora alebo komentár k
        tvojej aktivite. Žiadne pripomienky neaktivity. Všetko ostáva dostupné
        aj v aplikácii.
      </p>
      {checking ? (
        <p role="status">Overujem podporu zariadenia…</p>
      ) : (
        <>
          {needsInstall && (
            <p>
              Na iPhone alebo iPade pridaj aplikáciu na plochu: v menu zdieľania
              vyber <strong>Pridať na plochu</strong>. Potom ju otvor z novej
              ikony. Web push vyžaduje iOS/iPadOS 16.4 alebo novší.
            </p>
          )}
          {!supported && !needsInstall && (
            <p>
              Tento prehliadač nepodporuje webové upozornenia alebo stránka nie
              je otvorená cez zabezpečené HTTPS. Správy v aplikácii fungujú.
            </p>
          )}
          {!configured && (
            <p>
              Odosielanie upozornení ešte nie je nastavené. Organizátor musí
              najprv doplniť serverové kľúče.
            </p>
          )}
          {help}
          {active && (
            <p>
              <strong>Zapnuté pre toto zariadenie.</strong> Prijatie
              poskytovateľom neznamená garantované doručenie ani prečítanie.
            </p>
          )}
          {canEnable && !active && (
            <button
              type="button"
              onClick={subscribe}
              disabled={busy || !registration}
            >
              {busy ? "Zapínam…" : "Zapnúť upozornenia"}
            </button>
          )}
          {(active || (permission === "granted" && hasSubscription)) && (
            <button
              type="button"
              className="button-secondary"
              onClick={unsubscribe}
              disabled={busy}
            >
              {busy ? "Vypínam…" : "Vypnúť na tomto zariadení"}
            </button>
          )}
        </>
      )}
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
      {!blocked && notice && <p role="status">{notice}</p>}
      <details>
        <summary>Ako pridať aplikáciu na plochu</summary>
        <p>
          Android: v menu Chrome alebo Edge vyber Inštalovať aplikáciu alebo
          Pridať na plochu. iPhone/iPad: Zdieľať → Pridať na plochu. Inštalácia
          sama upozornenia nezapne. Zapisovanie vyžaduje internet; pri výpadku
          ostane rozpracovaný formulár otvorený.
        </p>
      </details>
    </section>
  );
}
