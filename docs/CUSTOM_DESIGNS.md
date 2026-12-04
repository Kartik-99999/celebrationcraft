# Custom designs (₹500) — manual fulfilment workflow

Custom-design orders are **hand-built by the team**, not self-published.
This is explicit in the product: `/api/publish-site` answers custom orders
with *"Custom designs are hand-built and delivered by our team"*.

## Flow

1. Customer pays ₹500 via the standard checkout (template `custom`,
   server-priced, same verification + idempotency as template orders).
2. The order appears in `/admin` (Live database) with template `custom`
   and the customer's WhatsApp number + brief.
3. The designer contacts the customer on WhatsApp within **12 hours** to
   confirm the brief (photos, names, dates, style references).
4. The site is hand-built and quality-checked within **48 hours** of brief
   confirmation.
5. Delivery: HTML file + photos over WhatsApp, plus an optional hosted link
   published by the team through the standard publish pipeline.
6. One free revision round within 7 days; extra revisions quoted separately.

## Why manual

Fully custom layouts cannot be generated from the 28-template engine without
risking broken output. Until an admin-side custom publisher exists, the team
fulfils these orders directly. Do not mark a custom order delivered until the
customer confirms receipt.
