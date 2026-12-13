"use client";
import { useEffect, useRef, useState } from "react";
import { newRequestId } from "./request-id";
import type { Activity, ActivityPrefill, AppState } from "../lib/types";
import { Modal, SportIcon, add, type Action } from "./ui";
import ColdPanel from "./ColdPanel";
import MediaPicker, {
  existingMediaSelection,
  type MediaSelection,
} from "./MediaPicker";
import { deleteMedia, uploadMedia } from "./media-api";
import {
  displayDuration,
  parseDuration,
  type DurationUnit,
} from "../lib/duration";
import {
  calculateRate,
  durationClock,
  formatRate,
  metricSport,
  minutesFromRate,
  parseRate,
  rateFor,
  rateUnit,
} from "../lib/activity-metrics";
import "./activity-metrics.css";

function timeInput(minutes: number | null) {
  return minutes !== null && !Number.isInteger(minutes)
    ? durationClock(minutes)
    : displayDuration(minutes, "min");
}

export default function ActivityForm({
  state,
  activity,
  prefill,
  onAction,
  onClose,
}: {
  state: AppState;
  activity?: Activity;
  prefill?: ActivityPrefill;
  onAction: Action;
  onClose: () => void;
}) {
  const [key] = useState(() => newRequestId());
  const initial = activity ?? prefill;
  const fromGarmin = !!(activity?.fromGarmin || prefill?.garminDraftId);
  const [typeId, setTypeId] = useState(
    initial
      ? (initial.typeId ?? "")
      : (state.types.find((t) => t.active && !t.hidden && t.group !== "task")
          ?.id ?? ""),
  );
  const [date, setDate] = useState(
    initial?.date ??
      (state.today < state.course.endDate ? state.today : state.course.endDate),
  );
  // Imported and edited entries never inherit the manual 30-minute suggestion.
  const initialMinutes = initial ? (initial.minutes ?? null) : 30;
  const [duration, setDuration] = useState(() => timeInput(initialMinutes));
  const [unit, setUnit] = useState<DurationUnit>("min");
  const [canonicalMinutes, setCanonicalMinutes] = useState(initialMinutes);
  const [durationError, setDurationError] = useState("");
  const [elevation, setElevation] = useState(
    initial?.elevationGain?.toString() ?? "",
  );
  const [heart, setHeart] = useState(
    initial?.averageHeartRate == null
      ? ""
      : String(Math.round(initial.averageHeartRate)),
  );
  const [manualRate, setManualRate] = useState<string | null>(() =>
    activity?.paceSeconds
      ? formatRate("pace", activity.paceSeconds)
      : activity?.speedKmh
        ? String(activity.speedKmh).replace(".", ",")
        : null,
  );
  const [rateError, setRateError] = useState("");
  const [photos, setPhotos] = useState<MediaSelection[]>(() =>
    (activity?.photos || []).map(existingMediaSelection),
  );
  const currentPhotos = useRef(photos);
  currentPhotos.current = photos;
  useEffect(
    () => () => {
      for (const photo of currentPhotos.current)
        if (photo.file) URL.revokeObjectURL(photo.previewUrl);
    },
    [],
  );
  const [distance, setDistance] = useState(initial?.distance?.toString() ?? "");
  const [note, setNote] = useState(activity?.note || "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  function close() {
    if (busy) return;
    for (const photo of photos)
      if (photo.media && !photo.existing)
        void deleteMedia(photo.media.id, true).catch(() => {});
    onClose();
  }
  async function save(e?: React.FormEvent, omitFailed = false) {
    e?.preventDefault();
    if (busy) return;
    if (!selectedType) {
      setError("Vyber druh aktivity.");
      return;
    }
    if (durationError || rateError) {
      setError(durationError || rateError);
      return;
    }
    setBusy(true);
    setError("");
    try {
      let uploaded = omitFailed
        ? photos.filter((photo) => photo.status !== "error")
        : [...photos];
      for (let index = 0; index < uploaded.length; index++) {
        const photo = uploaded[index];
        if (photo.media || !photo.file) continue;
        uploaded[index] = { ...photo, status: "uploading", error: undefined };
        setPhotos([...uploaded]);
        try {
          const media = await uploadMedia(photo.file, "activity");
          uploaded[index] = {
            ...photo,
            media,
            status: "ready",
            error: undefined,
          };
        } catch (error) {
          uploaded[index] = {
            ...photo,
            status: "error",
            error:
              error instanceof Error
                ? error.message
                : "Nahratie sa nepodarilo.",
          };
        }
        setPhotos([...uploaded]);
      }
      if (uploaded.some((photo) => photo.status === "error")) {
        setError(
          "Niektoré fotografie sa nepodarilo nahrať. Skús uložiť znova alebo ich odober. Zápis zatiaľ nebol odoslaný.",
        );
        return;
      }
      await onAction("saveActivity", {
        id: activity?.id,
        idempotencyKey: key,
        garminDraftId: prefill?.garminDraftId,
        typeId,
        date,
        minutes: canonicalMinutes,
        distance: km,
        elevationGain: elevation === "" ? null : Number(elevation),
        averageHeartRate: heart === "" ? null : Number(heart),
        paceSeconds:
          rate && rate !== "speed" && !calculatedRate && manualRate
            ? parseRate(rate, manualRate)
            : null,
        speedKmh:
          rate === "speed" && !calculatedRate && manualRate
            ? parseRate(rate, manualRate)
            : null,
        note,
        photoIds: uploaded.map((photo) => photo.media!.id),
      });
      onClose();
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Zápis sa nepodarilo uložiť. Tvoje údaje ostali vo formulári.",
      );
    } finally {
      setBusy(false);
    }
  }
  const types = state.types.filter(
    (t) =>
      !t.hidden &&
      (t.active || t.id === activity?.typeId) &&
      t.group !== "task",
  );
  const selectedType = types.find((t) => t.id === typeId);
  const maxDate =
    state.today < state.course.endDate ? state.today : state.course.endDate;
  const yesterday = add(state.today, -1);
  const chips = [
    { date: state.today, label: "Dnes" },
    { date: yesterday, label: "Včera" },
  ].filter((c) => c.date >= state.course.startDate && c.date <= maxDate);
  const [otherDay, setOtherDay] = useState(
    () => !chips.some((c) => c.date === date),
  );
  const showDistance = selectedType?.group !== "exercise" || distance !== "";
  const km = distance === "" ? null : Number(distance.replace(",", "."));
  const rate = selectedType
    ? rateFor(metricSport(typeId, selectedType.name))
    : null;
  const calculatedRate =
    rate && !durationError ? calculateRate(rate, canonicalMinutes, km) : null;
  const rateText =
    manualRate ??
    (rate && calculatedRate ? formatRate(rate, calculatedRate) : "");
  function clearRate() {
    setManualRate(null);
    setRateError("");
  }
  /** Changing time selects automatic pace. Changing pace selects automatic time. */
  function changeDuration(value: string, next: DurationUnit) {
    setDuration(value);
    setUnit(next);
    if (km) clearRate();
    try {
      setCanonicalMinutes(parseDuration(value, next));
      setDurationError("");
    } catch (error) {
      setDurationError(
        error instanceof Error ? error.message : "Skontroluj trvanie.",
      );
    }
  }
  function changeRate(value: string, distanceKm: number | null) {
    if (!rate) return;
    setManualRate(value);
    try {
      const parsed = parseRate(rate, value);
      if (parsed && distanceKm && distanceKm > 0) {
        const minutes = minutesFromRate(rate, parsed, distanceKm);
        setUnit("min");
        setDuration(timeInput(minutes));
        setCanonicalMinutes(minutes);
        setDurationError("");
      }
      setRateError("");
    } catch (error) {
      setRateError(
        error instanceof Error ? error.message : "Skontroluj údaje.",
      );
    }
  }
  return (
    <Modal
      title={activity ? "Upraviť zápis" : "Nový zápis"}
      onClose={close}
      sheet
    >
      <form onSubmit={save} className="cz-entry">
        {fromGarmin && (
          <small className="cz-hint">
            Zdroj údajov · {initial?.garminSource ?? "Garmin"}
            {!selectedType && ". Vyber druh aktivity."}
          </small>
        )}
        <fieldset className="cz-entry-block" disabled={busy}>
          <legend>Čo</legend>
          <div className="cz-type-grid">
            {types.map((t) => (
              <button
                type="button"
                key={t.id}
                aria-pressed={t.id === typeId}
                onClick={() => {
                  if (t.id !== typeId) clearRate();
                  setTypeId(t.id);
                }}
              >
                <span className={`cz-type g-${t.group}`} aria-hidden="true">
                  <SportIcon group={t.group} typeName={t.name} size={22} />
                </span>
                <span>{t.name}</span>
              </button>
            ))}
          </div>
        </fieldset>
        <fieldset className="cz-entry-block" disabled={busy}>
          <legend>Kedy</legend>
          <div className="cz-chip-row">
            {chips.map((c) => (
              <button
                type="button"
                key={c.date}
                aria-pressed={!otherDay && date === c.date}
                onClick={() => {
                  setOtherDay(false);
                  setDate(c.date);
                }}
              >
                {c.label}
              </button>
            ))}
            <button
              type="button"
              aria-pressed={otherDay}
              onClick={() => setOtherDay(true)}
            >
              Iný deň…
            </button>
          </div>
          {otherDay && (
            <label className="field cz-date">
              <span className="sr-only">Deň aktivity</span>
              <input
                type="date"
                value={date}
                min={state.course.startDate}
                max={maxDate}
                onChange={(e) => setDate(e.target.value)}
                required
              />
            </label>
          )}
        </fieldset>
        <div className={`cz-entry-numbers ${showDistance ? "" : "single"}`}>
          <div className="field">
            <label htmlFor="activity-duration">Trvanie</label>
            <div
              className={
                duration.includes(":") ? "cz-duration clock" : "cz-duration"
              }
            >
              <input
                id="activity-duration"
                type="text"
                placeholder={unit === "min" ? "45" : "1,5"}
                value={duration}
                disabled={busy}
                aria-invalid={!!durationError}
                aria-describedby="duration-hint"
                onChange={(e) => changeDuration(e.target.value, unit)}
              />
              <div
                className="cz-segmented"
                hidden={duration.includes(":")}
                role="group"
                aria-label="Jednotka trvania"
              >
                <button
                  type="button"
                  aria-pressed={unit === "min"}
                  disabled={busy}
                  onClick={() => changeDuration(duration, "min")}
                >
                  min
                </button>
                <button
                  type="button"
                  aria-pressed={unit === "hour"}
                  disabled={busy}
                  onClick={() => changeDuration(duration, "hour")}
                >
                  hod
                </button>
              </div>
            </div>
            <small id="duration-hint" className="cz-hint">
              {durationError
                ? durationError
                : duration.includes(":")
                  ? "min:sek alebo hod:min:sek"
                  : canonicalMinutes !== null && unit === "hour"
                    ? `= ${canonicalMinutes.toLocaleString("sk-SK")} minút`
                    : !initial &&
                        canonicalMinutes === 30 &&
                        !(manualRate && km) &&
                        unit === "min"
                      ? "Predvolených 30 minút uprav podľa aktivity."
                      : "alebo čas ako 1:15:30"}
            </small>
          </div>
          {showDistance && (
            <label className="field">
              Vzdialenosť
              <span className="cz-unit-input">
                <input
                  type="number"
                  disabled={busy}
                  min="0"
                  max="1000"
                  step="any"
                  inputMode="decimal"
                  placeholder="nepovinné"
                  value={distance}
                  onChange={(e) => {
                    const value = e.target.value;
                    setDistance(value);
                    if (manualRate != null)
                      changeRate(manualRate, Number(value));
                  }}
                />
                <span aria-hidden="true">km</span>
              </span>
            </label>
          )}
        </div>
        {canonicalMinutes === null && !durationError && duration === "" && (
          <p className="cz-hint">
            Bez trvania sa zápis počíta ako pohybový deň, ale nesplní časové
            podmienky odmien.
          </p>
        )}
        <details className="cz-measurements" open={prefill ? true : undefined}>
          <summary>
            Ďalšie údaje
            {rate && calculatedRate && !rateError && (
              <strong>
                {formatRate(rate, calculatedRate)} {rateUnit(rate)}
              </strong>
            )}
          </summary>
          <div className="cz-entry-numbers">
            {rate && (
              <label className="field">
                {rate === "speed" ? "Priemerná rýchlosť" : "Tempo"}
                <span className="cz-unit-input rate">
                  <input
                    type="text"
                    inputMode={rate === "speed" ? "decimal" : "text"}
                    disabled={busy}
                    value={rateText}
                    aria-label={
                      rate === "speed"
                        ? "Priemerná rýchlosť v km/h"
                        : "Tempo v " + rateUnit(rate)
                    }
                    aria-invalid={!!rateError}
                    placeholder={rate === "speed" ? "20,5" : "5:30"}
                    onChange={(e) => changeRate(e.target.value, km)}
                    onBlur={() => {
                      if (!manualRate?.trim()) clearRate();
                    }}
                  />
                  <span aria-hidden="true">{rateUnit(rate)}</span>
                </span>
                <small className="cz-hint">
                  {rateError || "Ak zadáš aj kilometre, čas sa dopočíta."}
                </small>
              </label>
            )}
            {((showDistance && rate !== "swimPace") || elevation !== "") && (
              <label className="field">
                Nastúpané metre
                <span className="cz-unit-input">
                  <input
                    type="number"
                    min="0"
                    max="100000"
                    step="any"
                    inputMode="decimal"
                    value={elevation}
                    disabled={busy}
                    placeholder="nepovinné"
                    onChange={(e) => setElevation(e.target.value)}
                  />
                  <span aria-hidden="true">m</span>
                </span>
              </label>
            )}
            <label className="field">
              Priemerný tep
              <span className="cz-unit-input">
                <input
                  type="number"
                  min="1"
                  max="300"
                  step="1"
                  inputMode="numeric"
                  value={heart}
                  disabled={busy}
                  placeholder="nepovinné"
                  onChange={(e) => setHeart(e.target.value)}
                />
                <span aria-hidden="true">bpm</span>
              </span>
              <small className="cz-hint">Tep vidíš iba ty.</small>
            </label>
          </div>
        </details>
        <label className="field">
          Poznámka{" "}
          <span className="field-hint">nepovinné · uvidí ju skupina</span>
          <textarea
            disabled={busy}
            value={note}
            maxLength={2000}
            rows={3}
            placeholder="Kam viedla cesta, ako to išlo…"
            onChange={(e) => setNote(e.target.value)}
          />
        </label>
        <MediaPicker items={photos} onChange={setPhotos} disabled={busy} />
        {!initial && state.cold && (
          <ColdPanel state={state} onAction={onAction} variant="row" />
        )}
        <div className="cz-entry-footer">
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          {photos.some((photo) => photo.status === "error") && (
            <button
              type="button"
              className="text-button"
              disabled={busy}
              onClick={() => void save(undefined, true)}
            >
              Uložiť bez neúspešných fotografií
            </button>
          )}
          <button className="button primary cz-save" disabled={busy}>
            {busy ? "Ukladám…" : activity ? "Uložiť zmeny" : "Uložiť"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
