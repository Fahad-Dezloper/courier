/**
 * npm run verify -- <accountId> [txHash ...]
 *
 * Independent check: reads Horizon's raw REST responses directly rather than
 * going through src/index.js, so it cannot inherit a bug from the engine.
 */
import { HORIZON_URL } from '../src/config.js';

const H = HORIZON_URL().replace(/\/$/, '');
const args = process.argv.slice(2).filter((a) => !a.startsWith('-'));

async function get(path) {
  const r = await fetch(`${H}${path}`);
  return { status: r.status, body: r.ok ? await r.json() : await r.text() };
}

for (const a of args) {
  if (a.startsWith('G') && a.length === 56) {
    const { status, body } = await get(`/accounts/${a}`);
    console.log(`\nACCOUNT ${a} -> HTTP ${status}`);
    if (status === 200) {
      console.log(`  sponsor        : ${body.sponsor ?? '(none)'}`);
      console.log(`  num_sponsored  : ${body.num_sponsored}`);
      console.log(`  subentry_count : ${body.subentry_count}`);
      // If this account is an ASSET ISSUER, these flags decide whether
      // Courier's atomic single-transaction claim works for its asset.
      console.log(
        `  flags          : auth_required=${body.flags?.auth_required} ` +
          `auth_revocable=${body.flags?.auth_revocable} ` +
          `auth_immutable=${body.flags?.auth_immutable} ` +
          `auth_clawback_enabled=${body.flags?.auth_clawback_enabled}`
      );
      if (body.flags?.auth_required) {
        console.log('  >> AUTH_REQUIRED: atomic claim will fail with op_not_authorized.');
        console.log('     Route this asset through authorize-then-claim. See README.');
      }
      for (const b of body.balances) {
        console.log(
          `  balance        : ${b.balance} ${b.asset_code ?? 'XLM'}` +
            (b.sponsor ? ` (trustline sponsor ${b.sponsor})` : '')
        );
      }
    } else {
      console.log(`  ${String(body).slice(0, 200)}`);
    }
  } else {
    const { status, body } = await get(`/transactions/${a}`);
    console.log(`\nTX ${a} -> HTTP ${status}`);
    if (status === 200) {
      console.log(`  successful   : ${body.successful}`);
      console.log(`  ledger       : ${body.ledger}`);
      console.log(`  source       : ${body.source_account}`);
      console.log(`  operations   : ${body.operation_count}`);
      console.log(`  fee_charged  : ${body.fee_charged} stroops`);
      console.log(`  signatures   : ${body.signatures.length}`);
      const ops = await get(`/transactions/${a}/operations`);
      if (ops.status === 200) {
        for (const o of ops.body._embedded.records) {
          console.log(`    - ${o.type}  src=${o.source_account}`);
        }
      }
    } else {
      console.log(`  ${String(body).slice(0, 200)}`);
    }
  }
}
