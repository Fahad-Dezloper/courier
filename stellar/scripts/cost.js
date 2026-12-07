/**
 * npm run cost
 *
 * The real cost of onboarding a recipient is NOT the balance delta: sponsored
 * base reserves stay in the sponsor's `balance` but raise its minimum balance,
 * so they are locked, not spent. This prints both numbers from live Horizon
 * data plus the ledger's actual base_reserve.
 */
import { server, env, HORIZON_URL } from '../src/config.js';

const baseReserveXlm = async () => {
  const r = await fetch(`${HORIZON_URL().replace(/\/$/, '')}/ledgers?order=desc&limit=1`);
  const l = (await r.json())._embedded.records[0];
  return { reserve: Number(l.base_reserve_in_stroops) / 1e7, fee: Number(l.base_fee_in_stroops), seq: l.sequence };
};

async function main() {
  const srv = server();
  const { reserve, fee, seq } = await baseReserveXlm();
  const relayer = await srv.loadAccount(env('RELAYER_PUBLIC'));

  const nativeBalance = Number(
    relayer.balances.find((b) => b.asset_type === 'native').balance
  );
  const subentries = relayer.subentry_count;
  const sponsoring = Number(relayer.num_sponsoring ?? 0);
  const sponsored = Number(relayer.num_sponsored ?? 0);

  // Protocol minimum balance formula.
  const minBalance = (2 + subentries + sponsoring - sponsored) * reserve;

  console.log(`ledger ${seq}: base_reserve = ${reserve} XLM, base_fee = ${fee} stroops`);
  console.log('');
  console.log(`relayer ${relayer.id}`);
  console.log(`  native balance   : ${nativeBalance.toFixed(7)} XLM`);
  console.log(`  subentries       : ${subentries}`);
  console.log(`  num_sponsoring   : ${sponsoring}`);
  console.log(`  num_sponsored    : ${sponsored}`);
  console.log(`  minimum balance  : ${minBalance.toFixed(7)} XLM  (2 + sub + sponsoring - sponsored) * base_reserve`);
  console.log(`  spendable        : ${(nativeBalance - minBalance).toFixed(7)} XLM`);
  console.log('');
  // Measured on testnet, not guessed: sponsoring one new account raised
  // num_sponsoring by 2, and adding a sponsored trustline raised it by 1 more.
  const ACCOUNT_RESERVES = 2;
  const TRUSTLINE_RESERVES = 1;

  console.log('PER RECIPIENT (measured, base_reserve from the live ledger):');
  console.log(
    `  XLM claim   : 4 ops * ${fee} = ${4 * fee} stroops = ${((4 * fee) / 1e7).toFixed(7)} XLM SPENT (unrecoverable)`
  );
  console.log(
    `                + ${(ACCOUNT_RESERVES * reserve).toFixed(1)} XLM LOCKED  (num_sponsoring +${ACCOUNT_RESERVES}: the account entry)`
  );
  console.log(
    `  asset claim : 5 ops * ${fee} = ${5 * fee} stroops = ${((5 * fee) / 1e7).toFixed(7)} XLM SPENT (unrecoverable)`
  );
  console.log(
    `                + ${((ACCOUNT_RESERVES + TRUSTLINE_RESERVES) * reserve).toFixed(1)} XLM LOCKED  (num_sponsoring +${ACCOUNT_RESERVES + TRUSTLINE_RESERVES}: account + trustline)`
  );
  console.log('');
  console.log('SPENT is gone. LOCKED is working capital: it stays in the relayer');
  console.log('balance but raises its minimum balance, so it cannot be re-sent.');
  console.log('It is released when the sponsored entry goes away (recipient merges');
  console.log('the account, or removes the trustline), or when the sponsorship is');
  console.log('revoked. Treat LOCKED as float per live recipient, not as cost.');
  console.log('');
  console.log(
    `At the current base_reserve, ${Math.floor((nativeBalance - minBalance) / (ACCOUNT_RESERVES * reserve))} more XLM recipients fit in the relayer's spendable balance.`
  );
}

main().catch((e) => {
  console.error('cost failed:', e.message);
  process.exit(1);
});
