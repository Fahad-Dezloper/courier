# Courier docs

Mintlify sources. Five pages, and they are meant to stay five.

```bash
npm i -g mint   # once
cd docs
mint dev        # http://localhost:3000
```

`mint dev` renders this folder exactly as the hosted site does, including the components
(`<Card>`, `<Steps>`, `<ParamField>`, `<ResponseField>`) that GitHub shows as raw tags.

| File | Holds |
| --- | --- |
| `docs.json` | Navigation, theme, logo. Mintlify reads nothing else for structure. |
| `index.mdx` | What Courier is, and what it deliberately is not. |
| `quickstart.mdx` | Send one, claim one, run it locally. |
| `how-it-works.mdx` | The operations, the split key, the deadline, throughput, cost. |
| `self-host.mdx` | Every environment variable, the caps, the sweep, mainnet. |
| `api-reference.mdx` | The four endpoints and every error code. |

## Keeping it true

Each page states mechanics that live in code. When one of these changes, the page changes
in the same commit:

- `app/src/server/config.ts` — every variable and default in `self-host.mdx`.
- `app/src/server/derive.ts` — the derivation and the bit count in `how-it-works.mdx`.
- `app/src/app/api/**` — request and response shapes in `api-reference.mdx`.
- `app/vercel.json` — the sweep schedule.

## Publishing

The repository has to be connected once in the Mintlify dashboard, pointed at this folder;
after that every push to `main` redeploys. Until then these pages are read on GitHub, and
`app/src/lib/site.ts` has the one line that moves the product's Docs link to the hosted
host.
