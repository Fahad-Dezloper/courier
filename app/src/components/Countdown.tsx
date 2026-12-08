"use client";

import { useEffect, useState } from "react";
import NumberFlow, { NumberFlowGroup } from "@number-flow/react";

/**
 * The time left before the sender can take the money back.
 *
 * Two deliberate choices here. The seconds always tick, even when there are
 * days left, because a number that moves is the only way a reader knows the
 * deadline is real rather than decorative. And the days are shown separately
 * rather than folded into the hours, because "167:59:58" is arithmetic and
 * "6d 23:59:58" is a deadline.
 *
 * It is also the one coloured thing in a monochrome product. That is the
 * point: colour is reserved for the single fact that changes while you look
 * at it, so it means something when it appears.
 */

type Props = {
  /** ISO 8601. When the money goes back. */
  to: string;
};

function remainingMs(to: string): number {
  return Math.max(0, new Date(to).getTime() - Date.now());
}

export default function Countdown({ to }: Props) {
  // Seeded from the same clock the interval uses, so the first paint is not a
  // zero that jumps.
  const [ms, setMs] = useState(() => remainingMs(to));

  useEffect(() => {
    setMs(remainingMs(to));
    const id = setInterval(() => setMs(remainingMs(to)), 1000);
    return () => clearInterval(id);
  }, [to]);

  const total = Math.floor(ms / 1000);
  const days = Math.floor(total / 86_400);
  const hours = Math.floor((total % 86_400) / 3_600);
  const minutes = Math.floor((total % 3_600) / 60);
  const seconds = total % 60;

  /* Thresholds in absolute time, not as a fraction of the window: a recipient
     cares that they have "under an hour", not that they are 96% through a
     deadline whose length they were never told. */
  const tone = total === 0 ? "late" : total < 3_600 ? "late" : total < 21_600 ? "warn" : "ok";

  if (total === 0) {
    return (
      <p className="countdown countdown-late" role="timer">
        <span className="countdown-label">Returned to the sender</span>
      </p>
    );
  }

  return (
    <p className={`countdown countdown-${tone}`} role="timer">
      <span className="countdown-label">Yours for</span>
      {/* trend={-1} tells NumberFlow every digit is counting down, so the
          roll goes the way the eye expects instead of being inferred per
          digit and disagreeing between the minutes and the seconds. */}
      <NumberFlowGroup>
        <span className="countdown-clock num">
          {days > 0 ? (
            <>
              <NumberFlow value={days} trend={-1} />
              <span className="countdown-unit">d</span>
            </>
          ) : null}
          <NumberFlow
            value={hours}
            trend={-1}
            format={{ minimumIntegerDigits: 2 }}
          />
          <span className="countdown-colon">:</span>
          <NumberFlow
            value={minutes}
            trend={-1}
            format={{ minimumIntegerDigits: 2 }}
          />
          <span className="countdown-colon">:</span>
          <NumberFlow
            value={seconds}
            trend={-1}
            format={{ minimumIntegerDigits: 2 }}
          />
        </span>
      </NumberFlowGroup>
    </p>
  );
}
