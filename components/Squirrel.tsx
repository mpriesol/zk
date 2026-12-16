"use client";
import { appPath } from "../lib/paths";
import { useEffect, useState } from "react";
import type { AppState } from "../lib/types";
import { chooseSquirrelEvent, type SquirrelEvent } from "./squirrel-events";

const duration = 2800;
const cooldown = 60_000;

function interrupted(celebrating: boolean) {
  return (
    document.visibilityState !== "visible" ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
    !!document.querySelector("dialog[open]") ||
    (!celebrating && !!document.querySelector(".cz-celebration")) ||
    document.activeElement?.matches(
      "input, textarea, select, [contenteditable=true]",
    )
  );
}

export default function Squirrel({
  state,
  blocked,
  celebrating,
  onNavigate,
}: {
  state: AppState;
  blocked: boolean;
  celebrating?: string[];
  onNavigate?: (view: string) => void;
}) {
  const [peek, setPeek] = useState<SquirrelEvent | null>(null);
  const key = `cz-squirrel-${state.course.id}-${state.me.id}-${state.course.preparationStartedAt || state.course.startDate}`;
  const enabled =
    !blocked && state.me.animations && state.course.squirrelLimit > 0;
  useEffect(() => {
    if (!enabled || peek) return;
    const timer = setTimeout(
      () => {
        if (interrupted(!!celebrating)) return;
        try {
          const last = Number(localStorage.getItem(key + "-last"));
          if (!celebrating && Date.now() - last < cooldown) return;
          const seen: string[] = JSON.parse(localStorage.getItem(key) || "[]");
          const count = Number(sessionStorage.getItem(key + "-count"));
          setPeek(chooseSquirrelEvent(state, seen, count, { celebrating }));
        } catch {
          // If the browser blocks storage, skip the peek rather than replay it.
        }
      },
      celebrating ? 250 : 1800,
    );
    return () => clearTimeout(timer);
  }, [enabled, state, peek, key, celebrating]);

  useEffect(() => {
    if (!peek) return;
    const hide = () => setPeek(null);
    if (!enabled || interrupted(!!celebrating)) return hide();
    // Only consume an event after it was rendered in the foreground.
    try {
      const seen: string[] = JSON.parse(localStorage.getItem(key) || "[]");
      const count = Number(sessionStorage.getItem(key + "-count"));
      localStorage.setItem(
        key,
        JSON.stringify([...seen, ...peek.ids].slice(-400)),
      );
      sessionStorage.setItem(key + "-count", String(count + 1));
      localStorage.setItem(key + "-last", String(Date.now()));
    } catch {
      return hide();
    }
    const timeout = setTimeout(hide, duration);
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const stopIfInterrupted = () => {
      if (interrupted(!!celebrating)) hide();
    };
    document.addEventListener("visibilitychange", hide);
    document.addEventListener("focusin", stopIfInterrupted);
    motion.addEventListener("change", stopIfInterrupted);
    return () => {
      clearTimeout(timeout);
      document.removeEventListener("visibilitychange", hide);
      document.removeEventListener("focusin", stopIfInterrupted);
      motion.removeEventListener("change", stopIfInterrupted);
    };
  }, [peek, enabled, key, celebrating]);

  if (!enabled) return null;
  if (celebrating)
    return peek ? (
      <img
        src={appPath("/brand/original-frame-1.png")}
        width="48"
        height="68"
        alt=""
        className="cz-squirrel-cameo"
      />
    ) : null;
  return (
    <aside
      className={`squirrel ${peek ? "is-peeking" : ""}`}
      aria-label="Lesný sprievodca"
    >
      <img
        src={appPath(
          peek ? "/brand/original-frame-1.png" : "/brand/original-frame-0.png",
        )}
        width="166"
        height="235"
        alt=""
      />
      {peek?.view ? (
        <button
          className="squirrel-bubble"
          onClick={() => {
            if (peek.view) onNavigate?.(peek.view);
            setPeek(null);
          }}
        >
          {peek.text}
          <span>Pozrieť →</span>
        </button>
      ) : peek ? (
        <div className="squirrel-bubble" role="status">
          {peek.text}
          {peek.author && <span>{peek.author}</span>}
        </div>
      ) : null}
    </aside>
  );
}
