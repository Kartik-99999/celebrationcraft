# Contributing

- Branch from `main`: `eng/<short-topic>`. Conventional commits
  (`feat:`, `fix:`, `test:`, `docs:`). Push + open a PR; CI must be green.
- `npm test` before every push. New endpoints need handler tests with
  stubbed `fetch` (see `tests/database.test.js`); new `{{TOKENS}}` need
  engine keys + template tests.
- Server code stays zero-dep (only `razorpay` SDK). No secrets in code —
  `.env.example` documents placeholders only.
- Never show success without server confirmation; never mix demo data into
  production views without a label.
- Templates: add file + `registry.json` entry + seed row; keep placeholders
  within the engine's 29-key schema (v2).
