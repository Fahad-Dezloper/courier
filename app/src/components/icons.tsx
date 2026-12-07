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
