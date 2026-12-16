import type { Activity } from "./types.ts";

type Sport = "run" | "bike" | "hike" | "walk" | "swim" | "other";
export function metricSport(id: string, name: string): Sport {
  // Seed IDs remain stable when an organizer renames an existing type.
  const seeded = id.match(/-(run|bike|hike|walk|swim)$/)?.[1];
  if (seeded) return seeded as Sport;
  const label = name.toLocaleLowerCase("sk");
  if (/bicy|cykl|bike|mtb/.test(label)) return "bike";
  if (/beh|bežk|running/.test(label)) return "run";
  if (/turist|túr|hiking|skialp/.test(label)) return "hike";
  if (/chôdz|prechádzk/.test(label)) return "walk";
  if (/pláv/.test(label)) return "swim";
  return "other";
}

export type Rate = "pace" | "speed" | "swimPace";
export function rateFor(sport: Sport): Rate | null {
  if (sport === "bike") return "speed";
  if (sport === "swim") return "swimPace";
  if (sport === "run" || sport === "walk" || sport === "hike") return "pace";
  return null;
}

export function rateUnit(rate: Rate) {
  return rate === "speed"
    ? "km/h"
    : rate === "swimPace"
      ? "min/100 m"
      : "min/km";
}

/** Pace is in seconds per kilometre (per 100 m for swimming), speed in km/h. */
export function calculateRate(
  rate: Rate,
  minutes: number | null,
  km: number | null,
) {
  if (!minutes || !km || minutes <= 0 || km <= 0) return null;
  const result =
    rate === "speed"
      ? (km * 60) / minutes
      : Math.round((minutes * (rate === "swimPace" ? 6 : 60)) / km);
  return Number.isFinite(result) && result > 0 ? result : null;
}

export function parseRate(rate: Rate, text: string) {
  const value = text.trim();
  if (!value) return null;
  if (rate === "speed") {
    const speed = Number(value.replace(",", "."));
    if (!/^\d+(?:[,.]\d+)?$/.test(value) || !(speed > 0 && speed <= 1000))
      throw new Error("Zadaj rýchlosť v km/h, napríklad 20,5.");
    return speed;
  }
  const fields = /^(\d{1,4}):([0-5]\d)$/.exec(value);
  const seconds = fields && Number(fields[1]) * 60 + Number(fields[2]);
  if (!seconds || seconds > 86400)
    throw new Error("Tempo zadaj v minútach a sekundách, napríklad 5:30.");
  return seconds;
}

export function minutesFromRate(rate: Rate, value: number, km: number) {
  const seconds = Math.round(
    rate === "speed"
      ? (km * 3600) / value
      : km * value * (rate === "swimPace" ? 10 : 1),
  );
  if (!(seconds > 0 && seconds <= 86400))
    throw new Error(
      "Skontroluj vzdialenosť a čas. Trvanie musí byť od sekundy do 24 hodín.",
    );
  return seconds / 60;
}

export function formatRate(rate: Rate, value: number) {
  return rate === "speed"
    ? value.toLocaleString("sk-SK", {
        maximumFractionDigits: 2,
        useGrouping: false,
      })
    : Math.floor(value / 60) + ":" + String(value % 60).padStart(2, "0");
}

export type Metric = { label: string; value: string; unknown?: boolean };
export function activityMetrics(a: Activity, own: boolean) {
  const sport = metricSport(a.typeId, a.typeName);
  const rate = rateFor(sport);
  const summary: Metric[] = [],
    details: Metric[] = [];
  if (a.group === "task") return { summary, details };
  summary.push({
    label: "Čas",
    value: a.minutes == null ? "neuvedený" : formatMinutes(a.minutes),
    unknown: a.minutes == null,
  });
  if (a.distance != null)
    summary.push({
      label: "Vzdialenosť",
      value: a.distance.toLocaleString("sk-SK") + " km",
    });
  if (rate) {
    const value =
      calculateRate(rate, a.minutes, a.distance) ??
      (rate === "speed" ? a.speedKmh : a.paceSeconds);
    if (value)
      (sport === "hike" ? details : summary).push({
        label: rate === "speed" ? "Rýchlosť" : "Tempo",
        value: formatRate(rate, value) + " " + rateUnit(rate),
      });
  }
  if (a.elevationGain != null)
    (summary.length < 3 && sport !== "swim" ? summary : details).push({
      label: "Nastúpané",
      value:
        a.elevationGain.toLocaleString("sk-SK", { maximumFractionDigits: 1 }) +
        " m",
    });
  if (own && a.averageHeartRate != null)
    details.push({
      label: "Priemerný tep · iba ty",
      value: a.averageHeartRate + " bpm",
    });
  return { summary, details };
}

export function formatMinutes(minutes: number) {
  const total = Math.round(minutes * 60);
  if (total % 60) return durationClock(minutes);
  const h = Math.floor(total / 3600),
    m = (total / 60) % 60;
  return h ? (m ? `${h} h ${m} min` : `${h} h`) : `${m} min`;
}

export function durationClock(minutes: number) {
  const sec = Math.round(minutes * 60);
  return [Math.floor(sec / 3600), Math.floor(sec / 60) % 60, sec % 60]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}
