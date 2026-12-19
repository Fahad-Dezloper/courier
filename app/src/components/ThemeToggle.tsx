"use client";

import { useEffect, useState, type ReactNode } from "react";

import { retheme } from "@/lib/wallet";
import { Display, Moon, Sun } from "./icons";

export const THEME_KEY = "courier.theme.v1";

export type Theme = "light" | "dark" | "system";

/**
 * Runs before the first paint, inlined at the top of <body>, so a visitor who
 * chose a theme never sees the other one flash past. Kept as a string because
 * it has to be in the HTML document itself, not in a bundle that arrives after
 * the first paint. Mirrors read() below; keep the two in step.
 */
export const THEME_BOOT_SCRIPT = `(function(){try{var t=localStorage.getItem(${JSON.stringify(
  THEME_KEY,
)});if(t==="light"||t==="dark"){document.documentElement.setAttribute("data-theme",t)}}catch(e){}})()`;

function read(): Theme {
  try {
    const t = window.localStorage.getItem(THEME_KEY);
    if (t === "light" || t === "dark") return t;
  } catch {
    /* private window or blocked site data: fall through to the system */
  }
  return "system";
}

function write(theme: Theme): void {
  try {
    if (theme === "system") window.localStorage.removeItem(THEME_KEY);
    else window.localStorage.setItem(THEME_KEY, theme);
  } catch {
    /* the choice still applies to this page, it just will not be remembered */
  }
}

/** The CSS keys off data-theme; absent means "follow prefers-color-scheme". */
function apply(theme: Theme): void {
  const el = document.documentElement;
  if (theme === "system") el.removeAttribute("data-theme");
  else el.setAttribute("data-theme", theme);
  // The wallet modal is not ours to re-render: it reads these colours once,
  // when it loads. If it is already loaded, hand it the new ones.
  void retheme();
}

const OPTIONS: { id: Theme; label: string; icon: ReactNode }[] = [
  { id: "light", label: "Light", icon: <Sun /> },
  { id: "system", label: "System", icon: <Display /> },
  { id: "dark", label: "Dark", icon: <Moon /> },
];

/**
 * Light / system / dark, as a three-way segmented control.
 *
 * Renders "system" on the server and on the first client paint so the markup
 * agrees; the stored choice is read in an effect. The *colours* are already
 * correct by then, because THEME_BOOT_SCRIPT set the attribute before paint —
 * only which segment looks pressed settles a moment later.
 */
export default function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>("system");

  useEffect(() => {
    const stored = read();
    setTheme(stored);
    apply(stored);
  }, []);

  function choose(next: Theme) {
    setTheme(next);
    write(next);
    apply(next);
  }

  return (
    <div className="themepick" role="group" aria-label="Colour theme">
      {OPTIONS.map((o) => (
        <button
          key={o.id}
          type="button"
          className="themepick-b"
          aria-pressed={theme === o.id}
          title={o.label}
          onClick={() => choose(o.id)}
        >
          {o.icon}
          <span className="sr-only">{o.label}</span>
        </button>
      ))}
    </div>
  );
}
