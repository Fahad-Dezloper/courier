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
}: Props) {
  const [done, setDone] = useState(false);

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
        <button
          className="btn btn-quiet btn-sm"
          style={{ marginLeft: "auto" }}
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
        <span className={variant === "link" ? "copyrow-value" : "copyrow-pass"}>
          {display ?? value}
        </span>
      </div>
    </div>
  );
}
