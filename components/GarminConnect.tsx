"use client";
import { useState, useEffect } from "react";
import type { AppState, GarminDraft } from "../lib/types";
import { appPath } from "../lib/paths";
import { fmt } from "./ui";
import { formatMinutes } from "./Feed";
import "./garmin.css";

const messages: Record<string, string> = {
  connected:
    "Garmin je pripojený. Po synchronizácii hodiniek tu nájdeš nové aktivity.",
  expired: "Platnosť prepojenia vypršala. Prihlás sa a začni znova.",
  cancelled: "Prepojenie bolo zrušené.",
  permission:
    "Garmin nepotvrdil zdieľanie aktivít. Pri ďalšom prepojení skontroluj, či máš zapnuté Aktivity.",
  permission_empty:
    "Garmin zatiaľ nevrátil žiadne povolenia. Počkaj chvíľu a skús prepojenie znova.",
  permission_format:
    "Nepodarilo sa rozpoznať odpoveď Garminu o povoleniach. Oznám to organizátorovi.",
  conflict: "Prepojenie už nie je dostupné alebo je priradené k inému členu.",
  failed: "Garmin sa nepodarilo pripojiť. Skús to znova neskôr.",
};
export default function GarminConnect({
  state,
  onImport,
  onRefresh,
}: {
  state: AppState;
  onImport: (draft: GarminDraft) => void;
  onRefresh: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [consent, setConsent] = useState(false);
  const [message, setMessage] = useState("");
  const [opened, setOpened] = useState(false);
  const [confirm, setConfirm] = useState("");
  useEffect(() => {
    const url = new URL(window.location.href);
    const outcome = url.searchParams.get("garmin");
    if (outcome) {
      setOpened(true);
      setMessage(
        outcome === "connected" && !state.garmin?.connected
          ? "Prepojenie už nie je aktívne. Skús ho vytvoriť znova."
          : Object.hasOwn(messages, outcome)
            ? messages[outcome]
            : messages.failed,
      );
      url.searchParams.delete("garmin");
      history.replaceState(null, "", url);
    }
  }, []);
  if (!state.garmin) return null;
  const { drafts, connected } = state.garmin;
  async function submit(
    action: "connect" | "disconnect" | "dismiss",
    id?: string,
  ) {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      const res = await fetch(appPath("/api/garmin/" + action), {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ consent, id }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Nepodarilo sa uložiť zmenu.");
      if (action === "connect") {
        window.location.assign(data.url);
        return;
      }
      setConfirm("");
      setConsent(false);
      await onRefresh();
      setMessage(
        data.warning || (action === "disconnect" ? "Garmin je odpojený." : ""),
      );
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Skontroluj pripojenie.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <details
      className="cz-block cz-details cz-garmin"
      open={opened}
      onToggle={(e) => setOpened(e.currentTarget.open)}
    >
      <summary>
        Garmin Connect{" "}
        <span>
          {connected
            ? drafts.length
              ? "Na kontrolu · " + drafts.length
              : "Pripojené"
            : "Prepojiť"}
        </span>
      </summary>
      <div>
        {message && <p role="status">{message}</p>}
        {!connected ? (
          <>
            <p>
              Po synchronizácii hodiniek sa sem automaticky načítajú nové
              aktivity z obdobia prípravy. Staršie tréningy sa nenačítajú.
            </p>
            <p>
              Skupina uvidí zápis až po tvojom potvrdení. Priemerný tep vidíš
              iba ty. Trasu neukladáme.
            </p>
            <label>
              <input
                type="checkbox"
                checked={consent}
                disabled={busy}
                onChange={(e) => setConsent(e.target.checked)}
              />{" "}
              Súhlasím s načítaním športu, dátumu, času, vzdialenosti, stúpania
              a priemerného tepu. Pri zverejnení sa ukáže aj model zariadenia
              Garmin. Prepojenie môžem kedykoľvek zrušiť.
            </label>
            <button
              type="button"
              className="button primary"
              disabled={busy || !consent}
              onClick={() => void submit("connect")}
            >
              Prepojiť s Garminom
            </button>
          </>
        ) : (
          <>
            <p>
              {drafts.length
                ? "Tieto návrhy vidíš iba ty. Pred zverejnením môžeš údaje upraviť."
                : "Nové aktivity sa tu objavia po synchronizácii s Garmin Connect."}
            </p>
            {drafts.map((d) => {
              const type = state.types.find(
                (t) =>
                  t.id === d.typeId &&
                  t.active &&
                  !t.hidden &&
                  t.group !== "task",
              );
              const duplicate =
                type &&
                state.activities.some(
                  (a) =>
                    a.memberId === state.me.id &&
                    a.typeId === type.id &&
                    a.date === d.date &&
                    ((a.minutes != null &&
                      d.minutes != null &&
                      Math.abs(a.minutes - d.minutes) < 1) ||
                      (a.distance != null &&
                        d.distance != null &&
                        d.distance > 0 &&
                        Math.abs(a.distance - d.distance) < 0.05)),
                );
              return (
                <div className="garmin-draft" key={d.garminDraftId}>
                  <strong>
                    {type?.name ?? "Vyber šport"} ·{" "}
                    {fmt(d.date, { day: "numeric", month: "numeric" })}
                  </strong>
                  <small>
                    {d.minutes != null && formatMinutes(d.minutes)}
                    {d.distance != null &&
                      " · " + d.distance.toLocaleString("sk-SK") + " km"}{" "}
                    · {d.garminSource ?? "Garmin"}
                  </small>
                  {duplicate && (
                    <strong>Podobný zápis už v denníku máš.</strong>
                  )}
                  <div>
                    {confirm === d.garminDraftId ? (
                      <>
                        <button
                          className="button"
                          disabled={busy}
                          onClick={() =>
                            void submit("dismiss", d.garminDraftId)
                          }
                        >
                          Vynechať tento návrh
                        </button>
                        <button disabled={busy} onClick={() => setConfirm("")}>
                          Späť
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          className="button"
                          disabled={busy}
                          onClick={() => onImport({ ...d, typeId: type?.id })}
                        >
                          Skontrolovať
                        </button>
                        <button
                          disabled={busy}
                          onClick={() => setConfirm(d.garminDraftId)}
                        >
                          Vynechať
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
            {confirm === "disconnect" ? (
              <>
                <p>
                  Odpojením sa vymažú všetky nepotvrdené návrhy. Uložené zápisy
                  zostanú v denníku.
                </p>
                <button
                  className="button"
                  disabled={busy}
                  onClick={() => void submit("disconnect")}
                >
                  Odpojiť Garmin
                </button>
                <button disabled={busy} onClick={() => setConfirm("")}>
                  Späť
                </button>
              </>
            ) : (
              <button disabled={busy} onClick={() => setConfirm("disconnect")}>
                Odpojiť Garmin
              </button>
            )}
          </>
        )}
      </div>
    </details>
  );
}
