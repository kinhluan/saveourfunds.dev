# saveourfunds.dev

Landing page for the **Source of Funds** team at MoMo — and its second reading, **Save Our Funds**.

A single static page. No build step, no dependencies.

## Run it locally

```bash
python3 -m http.server 4173
# open http://127.0.0.1:4173
```

## Files

| Path | Purpose |
|------|---------|
| `index.html` | The whole page — markup, styles, and the SOF flip script, inline. |
| `noel.html` | Christmas Secret Santa: Google sign-in, registration with a wishlist, then a wheel that reveals who you buy for. |
| `apps-script/Noel.gs` | Noel backend, its own Apps Script bound to its own Google Sheet: verifies Google sign-in, writes the `Noel` tab, locks and pairs from the sheet's 🎄 Noel menu. Its /exec URL goes in `ENDPOINT` in `noel.html`. |
| `CNAME` | Custom domain for GitHub Pages. Deleting it drops the domain. |
| `.nojekyll` | Tells Pages to serve the files as-is instead of running Jekyll. |

## Editing the page

- **Tagline and copy** — plain text in `index.html`, inside `.tagline` and the `.sources` list.
- **Colors** — the `:root` block at the top: `--lime` and `--momo` are the two accents, `--void` the background.
- **The flip** — the `READINGS` array in the script at the bottom holds the two readings. Each entry lists the tails that hang off `S` and `O`; `FUNDS` never changes, so it is hardcoded.

## Deployment

Pushing to `main` publishes the site. GitHub Pages serves the repository root.

## Noel backend (Apps Script)

`apps-script/Noel.gs` runs as its own Apps Script, bound to the "SOF Noel 2026" Google Sheet
(script ID `1L5uVNPmE-XrMRtnDiQVI0iNaGE5k1M-ELrICV5Iu2ThjD5lthe2S3q__`). To ship a change without
changing the `/exec` URL in `noel.html`, push and redeploy the same deployment with [clasp](https://github.com/google/clasp):

```bash
mkdir -p /tmp/noel && cd /tmp/noel
npx @google/clasp clone 1L5uVNPmE-XrMRtnDiQVI0iNaGE5k1M-ELrICV5Iu2ThjD5lthe2S3q__
cp <repo>/apps-script/Noel.gs Code.js
npx @google/clasp push -f
npx @google/clasp create-deployment -i AKfycbwOfsK_zk5iT7PcHBdWBqq5UDrU1CjuMMr8tv4hBZ949ER5TNxp6hJmanIYirw30lM
```

In the sheet, the 🎄 Noel menu locks registration and pairs everyone (Chốt sổ & ghép cặp), or reopens it.
