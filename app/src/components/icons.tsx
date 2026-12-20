type P = { size?: number; strokeWidth?: number };

const base = (size: number) => ({
  width: size,
  height: size,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
});

export function Envelope({ size = 22, strokeWidth = 1.7 }: P) {
  return (
    <svg {...base(size)} strokeWidth={strokeWidth}>
      <rect x="2.5" y="5" width="19" height="14" rx="2.5" />
      <path d="M3 7l8.1 5.6a1.6 1.6 0 0 0 1.8 0L21 7" />
    </svg>
  );
}

export function Check({ size = 28, strokeWidth = 2.1 }: P) {
  return (
    <svg {...base(size)} strokeWidth={strokeWidth}>
      <path d="M4.5 12.8l4.6 4.6L19.5 7" />
    </svg>
  );
}

export function Copy({ size = 16, strokeWidth = 1.8 }: P) {
  return (
    <svg {...base(size)} strokeWidth={strokeWidth}>
      <rect x="9" y="9" width="11.5" height="11.5" rx="2.2" />
      <path d="M15.2 5.6A2.2 2.2 0 0 0 13 3.5H5.7A2.2 2.2 0 0 0 3.5 5.7V13a2.2 2.2 0 0 0 2.1 2.2" />
    </svg>
  );
}

export function Clock({ size = 16, strokeWidth = 1.8 }: P) {
  return (
    <svg {...base(size)} strokeWidth={strokeWidth}>
      <circle cx="12" cy="12" r="8.6" />
      <path d="M12 7.4V12l3.2 2" />
    </svg>
  );
}

export function Undo({ size = 16, strokeWidth = 1.8 }: P) {
  return (
    <svg {...base(size)} strokeWidth={strokeWidth}>
      <path d="M4 9h10.2a5.3 5.3 0 1 1 0 10.6H8" />
      <path d="M7.4 5.2 3.6 9l3.8 3.8" />
    </svg>
  );
}

export function Lock({ size = 16, strokeWidth = 1.8 }: P) {
  return (
    <svg {...base(size)} strokeWidth={strokeWidth}>
      <rect x="4.6" y="10.4" width="14.8" height="9.6" rx="2.4" />
      <path d="M8.2 10.4V7.8a3.8 3.8 0 0 1 7.6 0v2.6" />
    </svg>
  );
}

export function Alert({ size = 26, strokeWidth = 1.8 }: P) {
  return (
    <svg {...base(size)} strokeWidth={strokeWidth}>
      <circle cx="12" cy="12" r="8.6" />
      <path d="M12 7.8v5.1" />
      <path d="M12 16.4h.01" />
    </svg>
  );
}

export function Arrow({ size = 16, strokeWidth = 1.9 }: P) {
  return (
    <svg {...base(size)} strokeWidth={strokeWidth}>
      <path d="M5 12h13.5" />
      <path d="M13.6 6.8 19 12l-5.4 5.2" />
    </svg>
  );
}

/** A bare chevron, for stepping through things. */
export function Chevron({
  size = 16,
  strokeWidth = 2,
  dir = "right",
}: P & { dir?: "left" | "right" }) {
  return (
    <svg
      {...base(size)}
      strokeWidth={strokeWidth}
      style={dir === "left" ? { transform: "scaleX(-1)" } : undefined}
    >
      <path d="M9.5 5.5 16 12l-6.5 6.5" />
    </svg>
  );
}

export function Close({ size = 18, strokeWidth = 1.9 }: P) {
  return (
    <svg {...base(size)} strokeWidth={strokeWidth}>
      <path d="M6 6l12 12M18 6 6 18" />
    </svg>
  );
}

export function Backspace({ size = 20, strokeWidth = 1.7 }: P) {
  return (
    <svg {...base(size)} strokeWidth={strokeWidth}>
      <path d="M8.4 5.5h10.1a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H8.4L2.8 12z" />
      <path d="M11.6 9.6 16.4 14.4M16.4 9.6 11.6 14.4" />
    </svg>
  );
}

export function Sun({ size = 15, strokeWidth = 1.7 }: P) {
  return (
    <svg {...base(size)} strokeWidth={strokeWidth}>
      <circle cx="12" cy="12" r="4.1" />
      <path d="M12 2.6v2.3M12 19.1v2.3M2.6 12h2.3M19.1 12h2.3M5.4 5.4l1.6 1.6M17 17l1.6 1.6M18.6 5.4 17 7M7 17l-1.6 1.6" />
    </svg>
  );
}

export function Moon({ size = 15, strokeWidth = 1.7 }: P) {
  return (
    <svg {...base(size)} strokeWidth={strokeWidth}>
      <path d="M20 14.4A8.5 8.5 0 0 1 9.6 4a8.6 8.6 0 1 0 10.4 10.4z" />
    </svg>
  );
}

/** "Follow the system" — a small display. */
export function Display({ size = 15, strokeWidth = 1.7 }: P) {
  return (
    <svg {...base(size)} strokeWidth={strokeWidth}>
      <rect x="2.8" y="4.2" width="18.4" height="12.4" rx="2" />
      <path d="M9 20h6M12 16.6V20" />
    </svg>
  );
}

/**
 * Logout — Hugeicons `Logout03Icon`, stroke-rounded, path data copied verbatim
 * from @hugeicons/core-free-icons. Drawn here rather than pulled in as a
 * package because it is the one glyph of theirs this product uses, and the
 * package is four thousand icons. Same 24 box, same 1.5 stroke, same round
 * caps as everything else in this file, so it sits in the family unaltered.
 */
export function Logout({ size = 16, strokeWidth = 1.5 }: P) {
  return (
    <svg {...base(size)} strokeWidth={strokeWidth}>
      <path d="M18 18C18 18.4644 18 18.6965 17.978 18.8918C17.7952 20.5145 16.5145 21.7952 14.8919 21.978C14.6965 22 14.4644 22 14 22H11C7.70017 22 6.05025 22 5.02513 20.9749C4 19.9498 4 18.2998 4 15L4.00001 8.99998C4.00001 5.70016 4.00003 4.05024 5.02514 3.02512C6.05027 2 7.70018 2 11 2H14C14.4644 2 14.6965 2 14.8919 2.02201C16.5145 2.20483 17.7952 3.48547 17.978 5.10816C18 5.30347 18 5.53565 18 6" />
      <path d="M8.07612 11.1183C8 11.3021 8 11.535 8 12.001C8 12.4669 8 12.6999 8.07612 12.8837C8.17761 13.1287 8.37229 13.3234 8.61732 13.4249C8.80109 13.501 9.03406 13.501 9.5 13.501H14.5C14.5002 15.2503 14.511 16.1299 15.0623 16.3858C15.0829 16.3954 15.1037 16.4042 15.1249 16.4124C15.7045 16.6353 16.3999 16.0139 17.7907 14.7711C19.2576 13.4602 19.9912 12.7851 20 11.957C19.9912 11.1289 19.2576 10.4538 17.7907 9.14301C16.3999 7.90018 15.7045 7.27876 15.1249 7.50171C15.1037 7.50985 15.0829 7.51869 15.0623 7.52822C14.5018 7.78844 14.5 8.69318 14.5 10.501H9.5C9.03406 10.501 8.80109 10.501 8.61732 10.5771C8.37229 10.6786 8.17761 10.8733 8.07612 11.1183Z" />
    </svg>
  );
}
