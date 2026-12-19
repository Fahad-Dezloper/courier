/**
 * Connecting a wallet, in as little code as it takes.
 *
 * Courier sends from the sender's own account now, which means a wallet has to
 * sign. The usual way to do that on Stellar is a wallet kit that supports
 * everything; the one everybody uses drags in WalletConnect, Ledger, Trezor,
 * a preact UI and a Tailwind runtime — twenty dependencies and a modal that
 * looks nothing like this product.
 *
 * So this file talks to three wallets directly, through their own small
 * official packages, and each one is imported only when somebody picks it:
 *
 *   Freighter  the Stellar developer default, an extension
 *   Lobstr     the big consumer Stellar wallet, an extension
 *   Albedo     a web wallet, nothing to install, so there is always one here
 *              that works on a phone
 *
 * What the rest of the app sees is four functions and no wallet names, so a
 * fourth wallet is a case in a switch rather than a change anywhere else.
 *
 * None of this code ever sees a secret key. It hands an unsigned transaction
 * to a wallet and gets a signed one back; the signing happens inside the
 * wallet, behind its own confirmation screen.
 */

export type WalletId = "freighter" | "lobstr" | "albedo";

export type WalletChoice = {
  id: WalletId;
  name: string;
  /** What to say about it when nobody has one yet. */
  note: string;
  /** False when it is an extension and the extension is not installed. */
  installed: boolean | null;
  installUrl: string;
};

export class WalletError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WalletError";
  }
}

const STORE_KEY = "courier.wallet.v1";

/* ── which wallets are here ───────────────────────────────────────────── */

export const WALLETS: Omit<WalletChoice, "installed">[] = [
  {
    id: "freighter",
    name: "Freighter",
    note: "Browser extension, by the Stellar Development Foundation",
    installUrl: "https://www.freighter.app/",
  },
  {
    id: "lobstr",
    name: "Lobstr",
    note: "Browser extension, by Lobstr",
    installUrl: "https://lobstr.co/extension/",
  },
  {
    id: "albedo",
    name: "Albedo",
    note: "Opens in a window. Nothing to install",
    installUrl: "https://albedo.link/",
  },
];

/**
 * Which of them are actually here, asked in parallel.
 *
 * `installed: null` means "cannot tell, try it": Albedo is a web page rather
 * than an extension, so there is nothing to detect and nothing to install.
 */
export async function detectWallets(): Promise<WalletChoice[]> {
  const checks = await Promise.all(
    WALLETS.map(async (w) => {
      if (w.id === "albedo") return null;
      try {
        if (w.id === "freighter") {
          const { isConnected } = await import("@stellar/freighter-api");
          const res = await isConnected();
          return Boolean(res?.isConnected);
        }
        const { isConnected } = await import("@lobstrco/signer-extension-api");
        return Boolean(await isConnected());
      } catch {
        return false;
      }
    }),
  );

  return WALLETS.map((w, i) => ({ ...w, installed: checks[i] }));
}

/* ── connecting ───────────────────────────────────────────────────────── */

/**
 * Ask the wallet who it is. This is the call that raises the wallet's own
 * "allow this site" prompt, so it only ever runs from a click.
 */
export async function connectWallet(id: WalletId): Promise<string> {
  const address = await addressFrom(id);
  if (!/^G[A-Z2-7]{55}$/.test(address)) {
    throw new WalletError("That wallet did not return a Stellar address.");
  }
  remember({ id, address });
  return address;
}

async function addressFrom(id: WalletId): Promise<string> {
  switch (id) {
    case "freighter": {
      const { requestAccess } = await import("@stellar/freighter-api");
      const res = await requestAccess();
      if (res.error) throw new WalletError(readable(res.error, "Freighter"));
      return res.address;
    }
    case "lobstr": {
      const { getPublicKey } = await import("@lobstrco/signer-extension-api");
      try {
        return await getPublicKey();
      } catch (e) {
        throw new WalletError(readable(e, "Lobstr"));
      }
    }
    case "albedo": {
      const albedo = (await import("@albedo-link/intent")).default;
      try {
        const res = await albedo.publicKey({});
        return res.pubkey;
      } catch (e) {
        throw new WalletError(readable(e, "Albedo"));
      }
    }
  }
}

/* ── signing ──────────────────────────────────────────────────────────── */

/**
 * Hand the wallet an unsigned transaction and get the signed envelope back.
 *
 * The network passphrase travels with it because a wallet pointed at the wrong
 * network is the single most common way a signature comes back useless, and
 * saying which network this is lets the wallet refuse rather than sign
 * something the ledger will reject.
 */
export async function signWithWallet({
  id,
  xdr,
  networkPassphrase,
  address,
}: {
  id: WalletId;
  xdr: string;
  networkPassphrase: string;
  address: string;
}): Promise<string> {
  switch (id) {
    case "freighter": {
      const { signTransaction } = await import("@stellar/freighter-api");
      const res = await signTransaction(xdr, { networkPassphrase, address });
      if (res.error) throw new WalletError(readable(res.error, "Freighter"));
      return res.signedTxXdr;
    }
    case "lobstr": {
      const { signTransaction } = await import("@lobstrco/signer-extension-api");
      try {
        return await signTransaction(xdr);
      } catch (e) {
        throw new WalletError(readable(e, "Lobstr"));
      }
    }
    case "albedo": {
      const albedo = (await import("@albedo-link/intent")).default;
      try {
        const res = await albedo.tx({
          xdr,
          network: networkPassphrase.includes("Public") ? "public" : "testnet",
          submit: false,
          pubkey: address,
        });
        return res.signed_envelope_xdr;
      } catch (e) {
        throw new WalletError(readable(e, "Albedo"));
      }
    }
  }
}

/** Every wallet refuses in its own shape. This is the one sentence they all
 *  become, with "the user clicked cancel" kept distinct because it is not a
 *  failure and should not be shown as one. */
function readable(error: unknown, wallet: string): string {
  const raw =
    typeof error === "string"
      ? error
      : ((error as { message?: string })?.message ??
        (error as { error?: string })?.error ??
        "");

  const text = String(raw);
  if (/denied|rejected|declined|cancel/i.test(text)) {
    return "You cancelled that in your wallet. Nothing was sent.";
  }
  if (/not allowed|unauthorized/i.test(text)) {
    return `${wallet} has not allowed this site yet. Open it and allow courier.cash.`;
  }
  if (/lock/i.test(text)) return `${wallet} is locked. Unlock it and try again.`;
  return text ? `${wallet}: ${text}` : `${wallet} did not answer.`;
}

/* ── what this browser remembers ──────────────────────────────────────── */

export type Remembered = { id: WalletId; address: string };

function remember(value: Remembered): void {
  try {
    window.localStorage.setItem(STORE_KEY, JSON.stringify(value));
  } catch {
    /* a browser with no storage still works, it just asks again next time */
  }
}

/** The wallet this browser connected last, if any. Nothing is proved by this:
 *  it is a convenience, and every signature is still asked for at the wallet. */
export function rememberedWallet(): Remembered | null {
  try {
    const raw = window.localStorage.getItem(STORE_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as Remembered;
    if (!value?.address || !value?.id) return null;
    if (!WALLETS.some((w) => w.id === value.id)) return null;
    return value;
  } catch {
    return null;
  }
}

export function forgetWallet(): void {
  try {
    window.localStorage.removeItem(STORE_KEY);
  } catch {
    /* nothing to forget */
  }
}
