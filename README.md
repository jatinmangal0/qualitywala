# Quality Wala website — qualitywala.co.in

**Day to day you only edit the Google Sheet.** Nothing else.

- The shop app (home page) reads the sheet live, as before.
- Every morning at 6:00 IST, GitHub rebuilds the Google-facing pages from the sheet:
  - `/p/<product>/` — one page per product (photo, sizes, prices, Add to cart, WhatsApp)
  - `/c/<aisle>/` — one page per aisle, e.g. `/c/dairy/`
  - `/b/<brand>/` — one page per brand, e.g. `/b/amul/`
  - `/products/` — every product, linked
  - `/merchant-feed.xml` — product feed for Google Merchant Center
  - `/sitemap.xml`, `/robots.txt`
- Need it updated right now (e.g. after a big price change)? GitHub → this repo → **Actions** → *Build and publish site* → **Run workflow**.

## Files
- `site/` — the shop app and icons. `site/index.html` is the app; keep the `<!--SEO-LINKS-->` line in its footer.
- `scripts/build.mjs` — makes all the pages. Shop details (address, phone, aisles) are at the top.
- `data/products.csv` — yesterday's copy of the sheet, used if Google Sheets is unreachable.
- Don't delete `site/google3777f66685259d19.html` — it keeps the site verified with Google.

## Sheet columns the build reads
Product Name · Category · Filters · Brands · Stock available (Yes/No) · Price · Offer price · Weight · Image link (columns are found by their heading, so order doesn't matter)

Products **with a price and an image** go into the Merchant Center feed. Products missing either still get a page.
