# AGENTS.md — mise-en-place

Instructions for AI coding agents working in `/Users/ashrit/dev/mise-en-place` (published at `https://ashrit-k.github.io/mise-en-place/` from `https://github.com/Ashrit-K/mise-en-place`, backed by private data repo `https://github.com/Ashrit-K/mise-en-place-data`).

## Project Overview

`mise-en-place` is a zero-dependency, static, responsive (iPhone, iPad, desktop) kitchen pantry and prepped-meal tracker hosted on GitHub Pages. It tracks fridge/freezer prepped meals (portion steppers, freshness warnings, per-portion calories/macros/sodium, reusable `Past Preps` templates, and saved recipe instructions), pantry spices & staples (`In Stock` / `Low` / `Out` cycling, bulk add, search/category filters), and one-tap **Copy for AI** exports formatted for mobile Gemini/ChatGPT/Claude recipe prompts.

All user data lives in a separate **private** GitHub repository (`Ashrit-K/mise-en-place-data/pantry.json`). Each device stores only a PIN-encrypted GitHub fine-grained PAT in `localStorage` (`PBKDF2-SHA256` 600,000 iterations + `AES-256-GCM`) and prompts for the PIN on every visit.

## Architecture & File Map

| File | Role |
| --- | --- |
| `index.html` | Semantic app shell, PWA/iOS Home Screen meta tags, FOUC-free `<meta name="color-scheme">` bootstrap script, 8 native `<dialog>` modals, summary strip, and 2-tab layout (`Prepped Meals` \| `Pantry`) |
| `styles.css` | High-contrast dark/light design tokens (`color-scheme: light dark` with `:root:has(> head > meta[name="color-scheme"])` overrides), responsive 1-col iPhone / 2-col iPad / 3-col desktop grids, iOS zoom-safe inputs, and modal scroll containment |
| `core.js` | Zero-DOM UMD data, crypto, and sync-logic module (`window.MiseCore` / `module.exports`): schema normalization, UTF-8 Base64/Base64URL helpers, Web Crypto `encryptVault`/`decryptVault`, compact binary `#pair=` packer, macro & freshness math, `Past Preps` archiving/restocking, pantry cycling/bulk-add, `formatForAI`, and 409 conflict `mergeData` |
| `qr.js` | Zero-dependency UMD ISO/IEC 18004 QR Code encoder (`window.MiseQR` / `module.exports`), Byte mode Versions 1–20, ECC Levels L & M, returning both raw module matrix (`encodeMatrix`) and single-path crisp SVG (`toSvg`) |
| `app.js` | Browser controller: PIN-every-visit & `#pair=` unlock flows, GitHub Contents API client with 900ms debounced single-flight save queue & 409 auto-merge, Meals/Pantry/Recipe/Link-Device UI, Copy for AI, toast + Undo, theme toggle, and Safari `<dialog>` fallbacks |
| `icon.svg`, `manifest.webmanifest` | Minimalist SVG app icon and iOS/PWA manifest (`Mise en Place`) |
| `tests/core.test.mjs` | `node --test` unit test suite covering Web Crypto vault, UTF-8 Base64, macros, freshness, archiving/restocking, pantry ops, `formatForAI`, 409 conflict merging, and QR generation |
| `README.md` | User-facing overview, 3-step GitHub fine-grained PAT setup, QR device pairing, and annual PAT rotation instructions |
| `Ashrit-K/mise-en-place-data` (`pantry.json`) | External **private** GitHub repository holding live kitchen data (`version: 1`, `categories`, `meals`, `pastMeals`, `pantry`, `deletedIds`). Never clone or store it inside this public repo. |

## Data, Sync & Security Rules (Non-Negotiable)

- **Public repo hygiene:** This repository is **public**. **Never** commit `pantry.json`, personal kitchen data, or GitHub PATs (neither plaintext nor encrypted). Never clone `mise-en-place-data` inside `/Users/ashrit/dev/mise-en-place`. Always stage files explicitly by path (`git add <file>`) — never `git add .` or `git add -A`.
- **PIN-every-visit rule:** Never save the user's PIN to `localStorage` or `sessionStorage`. Persist **only** the Web Crypto encrypted envelope (`{ v: 1, kdf: "PBKDF2-SHA256", iter: 600000, salt, iv, ct }`) under `mise-vault-v1`. Keep decrypted credentials (`{ t, o, r, b, p }`) in JS closure memory only so refreshing, closing the tab, or clicking **Lock** forces PIN re-entry.
- **Pairing URL & QR code discipline:**
  - On boot, immediately strip `#pair=...` from `window.location.hash` via `history.replaceState` before prompting for the PIN.
  - Only write an incoming pairing envelope to `localStorage` **after** `MiseCore.decryptVault(pendingEnv, pin)` succeeds and validates `{ t, o, r }`.
  - Keep the compact binary pairing serializer `[version(1B=1) | salt(16B) | iv(12B) | ct(N B)]` in Base64URL (`packPairingEnvelope` / `unpackPairingEnvelope`) so full pairing URLs stay ~310–340 chars (QR Version 11–12) for instant iPhone/iPad camera scanning.
- **Pure, testable `core.js` and `qr.js`:** Keep both modules free of DOM globals so `node --test` tests them directly in Node using `globalThis.crypto.subtle`.
- **GitHub Contents API & conflict safety:**
  - Always encode/decode file contents with `MiseCore.utf8ToBase64` / `MiseCore.base64ToUtf8` (never bare `btoa`/`atob` on Unicode text) and strip `\r`/`\n` from GitHub's Base64 response.
  - Send `{ cache: "no-store" }` and a `?t=<timestamp>` cache-buster on `GET` requests.
  - Debounce rapid taps into a single-flight `PUT` queue (900ms) so consecutive `-1` or status clicks do not collide. On `409 Conflict`, re-fetch remote, run `MiseCore.mergeData(baseData, state.data, remoteData)` honoring `deletedIds` tombstones (pruned after 30 days), and retry `PUT` once.
- **Domain conventions:**
  - Default pantry categories must remain universal and non-Indian: `Spices`, `Oils & Sauces`, `Grains & Dry Goods`, `Fridge Staples`, `Frozen Basics`, `Other`.
  - Preserve explicit `0` macro/sodium values as `0`; omit `null`/blank fields in `formatMacroBar` and never coerce blanks into `0`.
  - Preserve saved `recipe` instructions and macros whenever an active meal reaches `0` portions (or is finished) and moves into `pastMeals`, and when restocking from `pastMeals`.

## Visual & UI Guidelines (iPhone, iPad, Desktop)

- **Zero external runtime dependencies:** Vanilla HTML, CSS, and JS only — no frameworks, bundlers, or external CDN scripts.
- **XSS-safe DOM construction:** Build dynamic UI strictly via `document.createElement` + `textContent` (`el()`). Never interpolate user-entered strings into `innerHTML`. Parse locally generated QR SVG strings via `DOMParser` + `document.importNode`.
- **Native `<dialog>` modals (Modern Web Guidance):**
  - Open all modals via `showModal()`. Never add `role="dialog"`, `aria-modal`, manual focus traps, or `overflow: hidden` / `position: fixed` on `html`/`body`.
  - Keep both mandatory scroll-containment rules (`dialog:modal { overscroll-behavior: contain; }` and `dialog::backdrop { overflow: hidden; overscroll-behavior: contain; }`) and scope flex/block layout strictly under `dialog.modal[open]`.
  - Keep `closedby="none"` + `cancel` `preventDefault()` guard on `#pin-dialog` and `#setup-dialog` (Safari fallback), `closedby="any"` + pointer-outside fallback on `#recipe-dialog` and `#pair-dialog`, and reset `dialog.returnValue = ""` on `#confirm-dialog` close.
- **Touch & iPad ergonomics:**
  - Keep `font-size: max(1rem, 1em)` on all inputs/selects/textareas to prevent iOS Safari auto-zoom, and `>= 48px` (`52px` under `@media (pointer: coarse)`) tap targets.
  - Maintain the responsive breakpoints: 1-col meals & pantry on iPhone, 2-col meals (`>= 640px`) and 2-col pantry (`>= 680px`) on iPad, 3-col meals (`>= 1120px`) on desktop.
  - Keep the 2-state `<meta name="color-scheme" content="light dark">` toggle (`mise-color-scheme`), removing the stored override when toggling back to match the OS preference.

## Local Dev & Verification

Before committing any change, run:

```bash
# 1. JS syntax check
node --check core.js qr.js app.js

# 2. Full unit test suite
node --test tests/core.test.mjs
```

- Whenever modifying `qr.js` or `packPairingEnvelope` / `unpackPairingEnvelope`, also render a real encrypted pairing URL (~330 chars, Version 11–12) to a temporary PNG in `/tmp` and verify byte-for-byte decoding using macOS CoreImage `CIDetector(ofType: CIDetectorTypeQRCode)` (same engine as iPhone/iPad Camera), then delete `/tmp` scratch files.
- Local preview: `python3 -m http.server 8000` and open `http://localhost:8000`.
