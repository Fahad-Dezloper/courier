"use client";

import { useState } from "react";
import { Copy } from "./icons";
import { copyText } from "@/lib/format";

type Props = {
  value: string;
  display?: string;
  variant?: "link" | "passphrase";
  label: string;
  onCopied?: (label: string) => void;
  /**
   * Keep the value off the screen until it is asked for. Copy still works
   * while it is hidden, which is the case worth optimising: pasting a secret
   * key straight into a wallet never needs it rendered at all, and a key that
   * was never drawn cannot be read over a shoulder or caught by a screenshot.
   */
  secret?: boolean;
};

/**
 * Label and copy button sit on one line, the value gets the full width
 * underneath. A passphrase that reads "copper-satche…" is a broken product,
 * so the value is never squeezed by the button.
 */
export default function CopyRow({
  value,
  display,
  variant = "link",
  label,
  onCopied,
  secret = false,
}: Props) {
  const [done, setDone] = useState(false);
  const [shown, setShown] = useState(false);
  const hidden = secret && !shown;

  async function handle() {
    const ok = await copyText(value);
    if (ok) {
      setDone(true);
      onCopied?.(label);
      setTimeout(() => setDone(false), 1600);
    }
  }

  return (
    <div>
      <div className="row" style={{ marginBottom: 7 }}>
        <span className="label" style={{ margin: 0 }}>
          {label}
        </span>
        {secret ? (
          <button
            className="btn btn-quiet btn-sm"
            style={{ marginLeft: "auto" }}
            onClick={() => setShown((s) => !s)}
            aria-pressed={shown}
          >
            {shown ? "Hide" : "Show"}
          </button>
        ) : null}
        <button
          className="btn btn-quiet btn-sm"
          style={{ marginLeft: secret ? undefined : "auto" }}
          onClick={handle}
          aria-label={`Copy ${label.toLowerCase()}`}
        >
          {done ? (
            "Copied"
          ) : (
            <>
              <Copy size={14} />
              Copy
            </>
          )}
        </button>
      </div>
      <div className="copyrow">
        <span
          className={variant === "link" ? "copyrow-value" : "copyrow-pass"}
          aria-label={hidden ? `${label}, hidden` : undefined}
        >
          {hidden ? "•".repeat(24) : (display ?? value)}
        </span>
      </div>
    </div>
  );
}
