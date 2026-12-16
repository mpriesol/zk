import { addDays, todayInZone } from "../lib/dates.ts";
import type { AppState } from "../lib/types.ts";

export interface SquirrelEvent {
  ids: string[];
  text: string;
  view?: string;
  author?: string;
}

function lastEntry(state: AppState) {
  const joined = todayInZone(
    state.course.timezone,
    new Date(state.me.joinedAt),
  );
  let last = joined > state.course.startDate ? joined : state.course.startDate;
  for (const records of [state.activities, state.cold?.entries ?? []]) {
    for (const a of records) {
      if (a.memberId === state.me.id && a.date > last) last = a.date;
    }
  }
  return last;
}

export function chooseSquirrelEvent(
  state: AppState,
  seen: string[],
  count: number,
  {
    blocked = false,
    reduced = false,
    celebrating,
  }: { blocked?: boolean; reduced?: boolean; celebrating?: string[] } = {},
): SquirrelEvent | null {
  if (
    blocked ||
    reduced ||
    !state.me.animations ||
    count >= state.course.squirrelLimit
  )
    return null;

  // Join the existing celebration once per fresh batch. Never replay
  // historical awards as separate pop-ups when the app opens.
  if (celebrating) {
    const ids = celebrating.filter(
      (id) =>
        (id.startsWith("rule:rhythm:") || id.startsWith("challenge:")) &&
        !seen.includes(id),
    );
    return ids.length ? { ids, text: "" } : null;
  }
  const messages = state.messages.filter(
    (m) =>
      m.status === "sent" &&
      m.important &&
      !m.readAt &&
      !m.archivedAt &&
      !seen.includes(`m-${m.id}`),
  );
  if (messages.length)
    return {
      ids: messages.map((m) => `m-${m.id}`),
      text: "Máš dôležitú správu od organizátorov.",
      view: "messages",
    };
  const challenges = state.challenges.filter(
    (c) =>
      c.status === "published" &&
      !c.hidden &&
      !c.completed &&
      c.publishedAt &&
      !seen.includes(`c-${c.id}`),
  );
  if (challenges.length)
    return {
      ids: challenges.map((c) => `c-${c.id}`),
      text: "Organizátori sprístupnili novú výzvu.",
      view: "challenges",
    };

  // Only one quiet greeting in a session, at least three days apart.
  const { today, course, squirrelMotto } = state;
  if (count || today < course.startDate || today > course.endDate) return null;
  const quiet = `quiet:${today}`;
  const since = `quiet:${addDays(today, -2)}`;
  if (seen.some((id) => id.startsWith("quiet:") && id >= since)) return null;
  if (!seen.includes("welcome"))
    return {
      ids: ["welcome", quiet],
      text: "Vitaj na našej zimnej ceste. Každý svojím tempom.",
    };

  const last = lastEntry(state);
  const reminder = `after:${last}`;
  if (last <= addDays(today, -4) && !seen.includes(reminder))
    return {
      ids: [reminder, quiet],
      text: "Čo tak krátka prechádzka? Aj pár krokov sa ráta.",
    };
  if (!squirrelMotto || seen.includes(`motto:${squirrelMotto.id}`)) return null;
  return {
    ids: [`motto:${squirrelMotto.id}`, quiet],
    text: `„${squirrelMotto.text}“`,
    author: squirrelMotto.author,
  };
}
