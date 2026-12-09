# Wizard integration verification

Base: user-provided `telegram-bot-main.zip`, commit 249860c3cc7147e75c3765b6bfef41524b7524f9. Contract: user-provided Wizard wholesale REST API v1 HTML documentation. Custom version 3.6.1. No live provider requests, Telegram payments, or Cloudflare deployment were made.

## Executed

- `node --test tests/wizard-api.test.mjs`: **7/7 passed**, with HTTP fixtures and failures; covers authentication and method paths/payloads, price floor inputs, conditional unlimited, renewal arithmetic, network uncertainty, known errors, malformed replies and account pinning.
- `node --import /tmp/wizard-curve-test-loader.mjs --test tests/wizard-engine.test.mjs`: **4/4 passed** using real service-engine, storage helpers, provider connector, wallet, and in-memory KV, mocked HTTP. A temporary import hook substitutes only the unavailable unrelated `@noble/curves/ed25519.js` dependency with a throwing stub; Wizard never enters that code. The stub is **not included in the release**. After dependencies are installed run `node --test tests/wizard-engine.test.mjs` normally. Tests cover order/settlement, duplicate confirmation, generated identity, renewal and add-ons, disabling/re-enabling, link rotation, lost response/manual reconciliation, known rejection, increased supplier price, discount and account mismatch.
- All first-party `.js` and `.mjs` files checked with `node --check` (vendor minified assets excluded).

## Blocked / not performed

- `npm ci --offline --ignore-scripts` failed: missing cached packages (ENOTCACHED); online retry failed with npm error `Exit handler never called!`; the available Node 22.16.0 is also below some locked development dependency requirements (jsdom/undici). Original `npm test` attempt failed during dependency/module loading; this is not a successful regression test. Full Worker build, browser UI, live provider, Cloudflare and real payments were not verified. Node 24 with registry access is recommended for the full installation.
- No claim of zero bugs. The new API has no documented idempotency identifier for paid creation, so a lost response needs explicit upstream reconciliation rather than automatic retry. External tariff changes between quote and provider mutation cannot be made atomic by the local Worker. Refunds are still admin-reviewed and provider-side cancellation/deletion behavior should be tested before public sales.

## Deployment checks

Run `npm ci`, `npm test`, `npm run build` and (where supported) `npm run test:workerd-services`, `npm run test:services-ui` before production. Test a small live purchase and renewal with a fresh private API key; verify supplier and customer wallet balances and delivery. Keep existing VAULT_KEY and Durable Object/KV bindings unchanged. No real credential is present in the modified files.
