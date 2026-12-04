"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { blurCommits, idleCommits, TYPING_PAUSE_MS } from "@/lib/estimate-live-save/typed-field";

/**
 * A quantity / price box (#382). It commits on Enter and on leaving it, as before, and also on a pause in typing: a
 * value left in a focused box used to reach nothing, so the chip read "Saved ✓" and a reload or Back lost it.
 * Controlled, so a commit doesn't remount the box and typing can go on.
 */
export default function TypedField(p: {
  shown: string;
  onCommit: (value: string) => void;
  className?: string;
  inputMode?: "decimal" | "numeric";
  title?: string;
  "aria-label"?: string;
  style?: CSSProperties;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastCommitted = useRef<string | null>(null);
  const commitRef = useRef(p.onCommit);
  const shownRef = useRef(p.shown);
  useEffect(() => {
    commitRef.current = p.onCommit;
    shownRef.current = p.shown;
  });
  const clear = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => clear, []);
  return (
    <input
      type="text"
      inputMode={p.inputMode}
      className={p.className}
      title={p.title}
      aria-label={p["aria-label"]}
      style={p.style}
      value={draft ?? p.shown}
      onChange={(e) => {
        const v = e.target.value;
        setDraft(v);
        clear();
        timer.current = setTimeout(() => {
          timer.current = null;
          if (!idleCommits(v, shownRef.current)) return;
          lastCommitted.current = v;
          commitRef.current(v);
        }, TYPING_PAUSE_MS);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
      }}
      onBlur={() => {
        clear();
        const v = draft;
        const last = lastCommitted.current;
        setDraft(null);
        lastCommitted.current = null;
        if (v !== null && blurCommits(v, p.shown, last)) p.onCommit(v);
      }}
    />
  );
}
