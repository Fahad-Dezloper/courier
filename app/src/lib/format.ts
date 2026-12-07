/**
 * Amounts are XLM, not dollars.
 *
 * The mock that these screens were built against formatted everything as USD,
 * which was fine while nothing moved. The engine behind them now settles in
 * native XLM on Stellar testnet, and a screen that says "$25" while the ledger
 * records 25 XLM is a lie in the one place this product cannot afford one.
 *
 * Stellar amounts carry up to 7 decimal places. Trailing zeros are dropped, so
 * a round amount reads "25 XLM" rather than "25.0000000 XLM".
 */
export function money(amount: number): string {
  return `${amount.toLocaleString("en-US", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 7,
  })} XLM`;
}

/** Same thing. Kept as a separate name because headlines used to want a
 *  shorter form, and the call sites still ask for it. */
export function moneyShort(amount: number): string {
  return money(amount);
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
 * Explorer link.
 *
 * Testnet, because that is the network this deployment's relayer and float
 * live on (`STELLAR_HORIZON_URL` in .env.example). Pointing it at the public
 * explorer while the hashes are testnet hashes produced a "transaction not
 * found" page, which is worse than no link.
 *
 * TODO: when there is a mainnet deployment, this has to follow the server's
 * network rather than a constant — the network is server configuration, so it
 * would arrive with the claim rather than from a NEXT_PUBLIC_ variable.
 */
export function explorerTx(hash: string): string {
  return `https://stellar.expert/explorer/testnet/tx/${hash}`;
}

/** The account the money landed in, on the same explorer. */
export function explorerAccount(publicKey: string): string {
  return `https://stellar.expert/explorer/testnet/account/${publicKey}`;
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
