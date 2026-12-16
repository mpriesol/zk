import { useMemo } from "react";
import type { Award } from "../lib/types";
import { Gem } from "./ui";

/** Count the server's earned base awards across the whole preparation. */
export function useDiamondCounts(awards: Award[]) {
  return useMemo(() => {
    const counts = new Map<string, number>();
    for (const award of awards)
      counts.set(award.memberId, (counts.get(award.memberId) || 0) + 1);
    return counts;
  }, [awards]);
}

export default function DiamondCount({ count }: { count: number }) {
  const label = `Získané diamanty za celú prípravu: ${count}`;
  return (
    <span
      className={`cz-diamond-count${count === 0 ? " is-empty" : ""}`}
      role="img"
      aria-label={label}
      title={label}
    >
      <Gem earned={count > 0} />
      <span aria-hidden="true">{count}</span>
    </span>
  );
}
