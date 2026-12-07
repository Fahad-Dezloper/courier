/**
 * npm run status -- <balanceId>
 */
import { getClaimStatus } from '../src/index.js';

const id = process.argv.slice(2).find((a) => !a.startsWith('-'));
if (!id) {
  console.error('usage: npm run status -- <balanceId>');
  process.exit(1);
}

getClaimStatus({ balanceId: id })
  .then((s) => console.log(JSON.stringify(s, null, 2)))
  .catch((e) => {
    console.error('status failed:', e.message);
    process.exit(1);
  });
