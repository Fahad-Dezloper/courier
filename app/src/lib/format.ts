/**
 * Amounts are XLM, not dollars.
 *
 * The mock that these screens were built against formatted everything as USD,
 * which was fine while nothing moved. The engine behind them now settles in
 * native XLM on Stellar, and a screen that says "$25" while the ledger records
 * 25 XLM is a lie in the one place this product cannot afford one.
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
 * Which network a claim lives on.
 *
 * Declared here rather than imported from `src/server/config.ts`, which is
 * where the server picks it: that module carries `import "server-only"`, so
 * pulling it into a browser module breaks the build. The two spellings are the
 * same two words Stellar itself uses, and the value reaches the browser inside
 * the claim-status response rather than through a NEXT_PUBLIC_ variable.
 */
export type Network = "public" | "testnet";

/**
 * The path segment stellar.expert uses for each network.
 *
 * `null` means nothing has told us yet — the server was never asked, or the
 * answer did not arrive. Falling back to testnet there is the same choice the
 * old hardcoded links made, and it is confined to this one line so there is
 * one place to look. Note which way the two failures cut: a testnet link on
 * mainnet is a "transaction not found" page, while a public link for a testnet
 * hash is the same. Neither tells the reader their money is a toy, which is
 * the failure the copy has to avoid; see the wording on the claim screen.
 */
function explorerNetwork(network: Network | null): string {
  return network === "public" ? "public" : "testnet";
}

/**
 * Explorer link.
 *
 * Pointing this at the public explorer while the hashes are testnet hashes
 * produced a "transaction not found" page, which is worse than no link, so the
 * network is an argument rather than a constant: it is server configuration
 * and it arrives with the claim.
 */
export function explorerTx(hash: string, network: Network | null): string {
  return `https://stellar.expert/explorer/${explorerNetwork(network)}/tx/${hash}`;
}

/** The account the money landed in, on the same explorer. */
export function explorerAccount(
  publicKey: string,
  network: Network | null,
): string {
  return `https://stellar.expert/explorer/${explorerNetwork(network)}/account/${publicKey}`;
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
