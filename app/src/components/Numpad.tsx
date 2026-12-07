"use client";

import { Backspace } from "./icons";

/** Digits before the decimal point. $9,999,999 is more than enough. */
const MAX_INT_DIGITS = 7;

export type PadKey =
  | "0"
  | "1"
  | "2"
  | "3"
  | "4"
  | "5"
  | "6"
  | "7"
  | "8"
  | "9"
  | "."
  | "back";

/**
 * The whole amount grammar, in one pure function.
 *
 * It is the single place that decides what a keypress does to the amount, so
 * the on-screen pad and the hardware keyboard cannot drift apart. Rules: one
 * decimal point, at most two decimals, no leading-zero runs ("05"), and a
 * bare "." becomes "0.".
 */
export function applyKey(current: string, key: PadKey): string {
  if (key === "back") return current.slice(0, -1);

  if (key === ".") {
    if (current.includes(".")) return current;
    return current === "" ? "0." : `${current}.`;
  }

  const dot = current.indexOf(".");

  if (dot >= 0) {
    // past the point: two decimals, then the field is full
    if (current.length - dot - 1 >= 2) return current;
    return current + key;
  }

  // a lone 0 is a placeholder, not a digit you build on
  if (current === "0") return key === "0" ? "0" : key;
  if (current.length >= MAX_INT_DIGITS) return current;
  return current + key;
}

/** Normalise anything typed or pasted into the amount field. */
export function clean(raw: string): string {
  const only = raw
    .replace(/[^\d.]/g, "")
    .replace(/(\..*)\./g, "$1") // keep the first point only
    .replace(/^(\d*\.\d{2}).+$/, "$1"); // two decimals, no more

  const dot = only.indexOf(".");
  const int = dot >= 0 ? only.slice(0, dot) : only;
  const rest = dot >= 0 ? only.slice(dot) : "";

  // "007" → "7", "" → "", "0" → "0", "0.5" → "0.5"
  const trimmed = int.replace(/^0+(?=\d)/, "");
  return trimmed.slice(0, MAX_INT_DIGITS) + rest;
}

const ROWS: PadKey[][] = [
  ["1", "2", "3"],
  ["4", "5", "6"],
  ["7", "8", "9"],
  [".", "0", "back"],
];

type Props = {
  onKey: (key: PadKey) => void;
  /** Disables backspace when there is nothing to delete. */
  empty: boolean;
};

/**
 * The amount keypad. Deliberately the largest control on the screen: entering
 * an amount is the one thing this page is for.
 */
export default function Numpad({ onKey, empty }: Props) {
  return (
    <div className="pad" role="group" aria-label="Amount keypad">
      {ROWS.flat().map((k) => (
        <button
          key={k}
          type="button"
          className={`padkey${k === "back" ? " padkey-back" : ""}`}
          aria-label={k === "back" ? "Delete last digit" : k === "." ? "Decimal point" : k}
          disabled={k === "back" && empty}
          /* onPointerDown would fire before focus moves, which steals the
             press from assistive tech; a plain click is correct here. */
          onClick={() => onKey(k)}
        >
          {/* sized to sit level with the 25–27px digits beside it */}
          {k === "back" ? <Backspace size={23} /> : k}
        </button>
      ))}
    </div>
  );
}
