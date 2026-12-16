export type DurationUnit = "min" | "hour";
export function parseDuration(text: string, unit: DurationUnit): number | null {
  const value = text.trim().replace(",", ".");
  if (!value) return null;
  if (value.includes(":")) {
    const fields = /^(?:(\d{1,2}):)?(\d{1,4}):([0-5]\d)$/.exec(value);
    if (
      !fields ||
      (fields[1] !== undefined &&
        (fields[2].length !== 2 || Number(fields[2]) >= 60))
    )
      throw new Error("Čas zapíš ako min:sek alebo hod:min:sek.");
    const seconds =
      Number(fields[1] ?? 0) * 3600 +
      Number(fields[2]) * 60 +
      Number(fields[3]);
    if (seconds < 1 || seconds > 86400)
      throw new Error("Trvanie musí byť väčšie ako nula a najviac 24 hodín.");
    return seconds / 60;
  }
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value))
    throw new Error("Zadaj napríklad 45 min, 1,5 hod alebo 1:30:00.");
  const minutes = Number(value) * (unit === "hour" ? 60 : 1);
  if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 1440)
    throw new Error("Trvanie musí byť väčšie ako nula a najviac 24 hodín.");
  return minutes;
}
/** A unit switch only changes the display. The form retains canonical minutes;
 * repeating decimal hours (e.g. one minute) must not change a stored duration. */
export function displayDuration(
  minutes: number | null,
  unit: DurationUnit,
): string {
  return minutes === null
    ? ""
    : Number((minutes / (unit === "hour" ? 60 : 1)).toPrecision(12))
        .toString()
        .replace(".", ",");
}
