export function money(amount: number): string {
  return amount.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

/** "$25" when round, "$12.50" when not. Used in headlines. */
export function moneyShort(amount: number): string {
  const round = Number.isInteger(amount);
  return amount.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: round ? 0 : 2,
    maximumFractionDigits: 2,
  });
}

/** "in 2 days", "in 4 hours", "23 minutes ago". */
export function relative(iso: string): string {
  const diff = Date.parse(iso) - Date.now();
  if (Number.isNaN(diff)) return "";
  const abs = Math.abs(diff);
  const mins = Math.round(abs / 60_000);
  const hrs = Math.round(abs / 3_600_000);
  const days = Math.round(abs / 86_400_000);

  let value: string;
  if (mins < 1) value = "less than a minute";
  else if (mins < 60) value = `${mins} minute${mins === 1 ? "" : "s"}`;
  else if (hrs < 36) value = `${hrs} hour${hrs === 1 ? "" : "s"}`;
  else value = `${days} day${days === 1 ? "" : "s"}`;

  return diff >= 0 ? `in ${value}` : `${value} ago`;
}

export function shortId(id: string, head = 6, tail = 4): string {
  if (id.length <= head + tail + 1) return id;
  return `${id.slice(0, head)}…${id.slice(-tail)}`;
}

/**
 * Explorer link. Public network by default; the engine owner can point
 * this at whichever network the deployment actually uses.
 */
export function explorerTx(hash: string): string {
  return `https://stellar.expert/explorer/public/tx/${hash}`;
}

export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to the legacy path */
  }
  try {
    const el = document.createElement("textarea");
    el.value = text;
    el.setAttribute("readonly", "");
    el.style.position = "fixed";
    el.style.opacity = "0";
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}
