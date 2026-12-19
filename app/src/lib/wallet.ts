/**
 * Connecting a wallet.
 *
 * This used to talk to three wallets directly, through their own packages,
 * with a picker drawn in this repo. It was small, and it was wrong: somebody
 * whose wallet was not one of those three was told, in effect, that they had
 * no wallet. Stellar has fifteen or so that matter, Freighter has become
 * Varial, and keeping up with that is somebody's full-time job.
 *
 * It is the Stellar Wallets Kit's full-time job. The kit is the ecosystem's
 * standard connector, so this file is now a thin wrapper around it, and the
 * modal people see is the kit's, themed from this page's own colours.
 *
 * The kit is heavy, because it carries every wallet's SDK. So it is imported
 * inside the functions below rather than at the top: none of it is fetched
 * until somebody clicks Connect, which keeps the first load small on a page
 * whose whole point is that the recipient needs no wallet at all.
 *
 * None of this code ever sees a secret key. It hands an unsigned transaction
 * to a wallet and gets a signed one back; the signing happens inside the
 * wallet, behind its own confirmation screen.
 */

export type Connected = { id: string; address: string; name: string };

export class WalletError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WalletError";
  }
}

/** A Stellar public key, the only thing accepted here as an address. */
const ADDRESS = /^G[A-Z2-7]{55}$/;

/** Where the kit keeps the connected account. Read, never written. */
const KIT_ADDRESS = "@StellarWalletsKit/activeAddress";

/* ── the kit, loaded once ─────────────────────────────────────────────── */

type Kit = typeof import("@creit.tech/stellar-wallets-kit").StellarWalletsKit;

let loading: Promise<Kit> | null = null;

/**
 * Load and initialise the kit, once per page.
 *
 * `defaultModules()` is every wallet that needs no configuration of its own:
 * Varial (which is what Freighter is called now), xBull, Lobstr, Rabet,
 * Albedo, Hana, Klever, OneKey, Bitget, Cactus Link, D'CENT, Scopuly,
 * MetaMask, Fordefi and Ghostsig. Deliberately absent: WalletConnect, which
 * needs a project id registered with somebody else, and Ledger and Trezor,
 * which ask a person to plug in a USB device to move a few XLM.
 */
async function kit(): Promise<Kit> {
  if (loading) return loading;
  loading = (async () => {
    const [{ StellarWalletsKit }, { defaultModules }] = await Promise.all([
      import("@creit.tech/stellar-wallets-kit"),
      import("@creit.tech/stellar-wallets-kit/modules/utils"),
    ]);
    StellarWalletsKit.init({
      modules: defaultModules(),
      network: networkOf(passphrase),
      theme: theme(),
      authModal: { showInstallLabel: true },
    });
    return StellarWalletsKit;
  })();
  return loading;
}

/* ── which network ────────────────────────────────────────────────────── */

const PUBLIC = "Public Global Stellar Network ; September 2015";
const TESTNET = "Test SDF Network ; September 2015";

let passphrase = PUBLIC;

/**
 * Tell the wallet layer which network the server is on.
 *
 * The server states the passphrase on every prepared transaction, and this
 * passes it through, so a wallet set to the other network can say so itself
 * instead of handing back a signature the ledger will throw away.
 */
export function setWalletNetwork(networkPassphrase: string): void {
  if (networkPassphrase) passphrase = networkPassphrase;
  if (loading) void loading.then((k) => k.setNetwork(networkOf(passphrase)));
}

function networkOf(p: string) {
  // The kit's Networks enum is the passphrases themselves, so this is a cast
  // rather than a lookup — but a cast with a check in front of it.
  const value = p === TESTNET ? TESTNET : PUBLIC;
  return value as Parameters<Kit["setNetwork"]>[0];
}

/* ── theme ────────────────────────────────────────────────────────────── */

/**
 * The kit's modal takes a flat set of colours. Read them off the page's own
 * custom properties, so the modal follows the light/dark switch in the footer
 * rather than holding a second opinion about it.
 */
function theme() {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string, fallback: string) =>
    css.getPropertyValue(name).trim() || fallback;

  return {
    background: v("--card", "#141414"),
    "background-secondary": v("--paper", "#0a0a0a"),
    "foreground-strong": v("--ink", "#f4f4f5"),
    foreground: v("--ink", "#f4f4f5"),
    "foreground-secondary": v("--muted", "#a1a1aa"),
    primary: v("--stamp", "#f4f4f5"),
    "primary-foreground": v("--ink-on-accent", "#0a0a0a"),
    transparent: "transparent",
    lighter: v("--field", v("--card", "#141414")),
    light: v("--line", "#262626"),
    "light-gray": v("--muted", "#a1a1aa"),
    gray: v("--muted", "#a1a1aa"),
    danger: v("--late", "#a3281e"),
    border: v("--line", "#262626"),
    shadow: v("--shadow-lift", "0 28px 56px -24px rgba(0, 0, 0, 0.6)"),
    "border-radius": v("--r-lg", "6px"),
    "font-family": v("--font-sans", "inherit"),
  };
}

/** Re-theme an already-loaded kit after the page's colour scheme changes. */
export function retheme(): void {
  if (loading) void loading.then((k) => k.setTheme(theme()));
}

/* ── connecting ───────────────────────────────────────────────────────── */

/**
 * Open the kit's modal and wait for a wallet.
 *
 * `null` means the person closed the modal without picking one. That is not a
 * failure and must not leave an error on the page behind it.
 */
export async function connectWallet(): Promise<Connected | null> {
  const k = await kit();
  const { KitEventType } = await import("@creit.tech/stellar-wallets-kit");

  // Which wallet was chosen arrives as an event; authModal itself resolves
  // with the address alone.
  let picked: { id: string; name: string } | null = null;
  const off = k.on(KitEventType.WALLET_SELECTED, (e) => {
    const w = e as unknown as { wallet?: { id?: string; name?: string } };
    picked = { id: w.wallet?.id ?? "", name: w.wallet?.name ?? "Wallet" };
  });

  try {
    const { address } = await k.authModal();
    if (!ADDRESS.test(address)) {
      throw new WalletError("That wallet did not return a Stellar address.");
    }
    return { address, ...named(picked, k) };
  } catch (error) {
    if (error instanceof WalletError) throw error;
    if (closed(error)) return null;
    throw new WalletError(readable(error, named(picked, k).name));
  } finally {
    off();
  }
}

function named(picked: { id: string; name: string } | null, k: Kit) {
  if (picked?.name) return picked;
  const m = k.selectedModule;
  return { id: m?.productId ?? "", name: m?.productName ?? "Your wallet" };
}

/** The account the kit already holds, if this browser connected one before. */
export async function rememberedWallet(): Promise<Connected | null> {
  if (typeof window === "undefined") return null;
  try {
    if (!window.localStorage.getItem(KIT_ADDRESS)) return null;
  } catch {
    return null; // a browser with storage switched off just asks again
  }
  try {
    const k = await kit();
    const { address } = await k.getAddress();
    if (!ADDRESS.test(address)) return null;
    return { address, ...named(null, k) };
  } catch {
    // Uninstalled, locked, or pointed at another network. None of those is an
    // error to report on load; they all mean nobody is connected yet.
    return null;
  }
}

export async function forgetWallet(): Promise<void> {
  try {
    const k = await kit();
    await k.disconnect();
  } catch {
    // Disconnecting is a wish, not a request that can fail.
  }
}

/* ── signing ──────────────────────────────────────────────────────────── */

/**
 * Hand the wallet an unsigned transaction and get the signed envelope back.
 *
 * The passphrase travels with it because a wallet pointed at the wrong network
 * is the most common way a signature comes back useless, and saying which
 * network this is lets the wallet refuse instead of signing it anyway.
 */
export async function signWithWallet(args: {
  xdr: string;
  networkPassphrase: string;
  address: string;
}): Promise<string> {
  setWalletNetwork(args.networkPassphrase);
  const k = await kit();
  let signed: string;
  try {
    const res = await k.signTransaction(args.xdr, {
      address: args.address,
      networkPassphrase: args.networkPassphrase,
    });
    signed = res.signedTxXdr;
  } catch (error) {
    throw new WalletError(readable(error, named(null, k).name));
  }
  if (!signed) {
    throw new WalletError(`${named(null, k).name} returned nothing to send.`);
  }
  return signed;
}

/* ── what went wrong, in one sentence ─────────────────────────────────── */

/** True when the modal was shut rather than answered. */
function closed(error: unknown): boolean {
  const t = text(error).toLowerCase();
  if (t === "") return true;
  return (
    t.includes("modal closed") ||
    t.includes("closed the modal") ||
    t.includes("user closed") ||
    t.includes("no wallet selected")
  );
}

function text(error: unknown): string {
  if (!error) return "";
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  const o = error as { message?: unknown; error?: unknown };
  if (typeof o.message === "string") return o.message;
  if (typeof o.error === "string") return o.error;
  return "";
}

/**
 * Wallets refuse in their own words, and most of those words are written for
 * developers. Each has its own vocabulary for the same few situations, so this
 * says which one happened, in a sentence somebody can act on.
 */
export function readable(error: unknown, wallet = "Your wallet"): string {
  const raw = text(error);
  const t = raw.toLowerCase();

  if (/declin|reject|denied|cancel|refus/.test(t)) {
    return `${wallet} says you declined it. Nothing was sent.`;
  }
  if (t.includes("lock")) {
    return `${wallet} is locked. Unlock it and try again.`;
  }
  if (/not allow|unauthoriz|permission/.test(t)) {
    return `${wallet} has not allowed this site yet. Open it, allow this site, then try again.`;
  }
  if (t.includes("network")) {
    return `${wallet} is set to a different network than this site.`;
  }
  if (/not connect|not available|not installed|no provider/.test(t)) {
    return `${wallet} is not available in this browser.`;
  }
  return raw ? `${wallet}: ${raw}` : `${wallet} did not answer.`;
}
