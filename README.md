# Mise en Place

Private, zero-dependency kitchen pantry and prepped-meal tracker designed for iPhone, iPad, and desktop.

- **Live App:** https://ashrit-k.github.io/mise-en-place/
- **Private Data Store:** `Ashrit-K/mise-en-place-data` (`pantry.json`)

This public repository contains only the static UI — **no pantry data and no tokens are ever committed here.**

---

## Features

- **Prepped Meals (`Fridge` | `Freezer` | `Past Preps`):**
  - Thumb-friendly `−` / `+` portion steppers and automatic freshness indicators (`4+` days amber / `6+` days red in fridge; `60+` / `90+` days in freezer).
  - Compact per-portion macro strip (`kcal · P · C · F · mg Na`) with a **Whole batch vs. Per portion** entry helper and optional `4P + 4C + 9F` calorie estimator.
  - Optional **saved recipe instructions** per dish, viewable in a kitchen-friendly reader and preserved automatically in **Past Preps** when portions reach `0` for 1-tap restocking.
- **Pantry Inventory:**
  - Single-tap status cycling (`In Stock` → `Low` → `Out`), category filters (`Spices`, `Oils & Sauces`, `Grains & Dry Goods`, `Fridge Staples`, `Frozen Basics`, `Other`), live search, `Low / Out` restock filter, and **Bulk Add** (paste comma- or newline-separated lists).
- **Copy for AI:**
  - One tap copies a compact, token-efficient summary of in-stock ingredients, low items, and fridge/freezer meals (flagging older fridge meals first) formatted for pasting into Gemini, ChatGPT, or Claude on your phone or iPad.
- **Private PIN-Every-Visit Auth & QR Device Pairing:**
  - Your single-repo fine-grained GitHub token is encrypted locally on each device using Web Crypto (`PBKDF2-SHA256`, 600,000 iterations + `AES-256-GCM`).
  - The PIN is **never saved** to browser storage — every visit prompts for the PIN.
  - Pair your iPad or partner's phone in seconds by scanning the on-screen QR code in **Link Device** (the QR code carries only the PIN-encrypted blob).

---

## First-Time Setup (2 Minutes)

1. **Create a single-repo fine-grained GitHub token:**
   - Open [github.com/settings/personal-access-tokens/new](https://github.com/settings/personal-access-tokens/new)
   - Name it `Mise en Place`, pick an expiration (up to 1 year)
   - Under **Repository access**, select **Only select repositories** → `Ashrit-K/mise-en-place-data`
   - Under **Repository permissions**, set **Contents** to **Read and write**
   - Generate and copy the token
2. **Unlock on your first device:**
   - Open [https://ashrit-k.github.io/mise-en-place/](https://ashrit-k.github.io/mise-en-place/)
   - Paste the token, confirm `Ashrit-K/mise-en-place-data`, and choose your shared PIN
3. **Pair your iPad or partner's phone:**
   - Tap **Link Device** in the top bar
   - Point the other device's camera at the QR code, open the link, and enter the shared PIN
   - *(Tip: on iPhone/iPad, if you use **Add to Home Screen**, open the Home Screen icon or scan the QR link directly into it once, since iOS keeps Home Screen web app storage separate from Safari.)*

### Annual Token Rotation / Changing PIN
Tap **Link Device** → **Update Token / Change PIN** to replace the GitHub token or rotate your shared PIN, then re-scan the updated QR code on your other devices.

---

## Local Development & Tests

```bash
node --check core.js qr.js app.js
node --test tests/core.test.mjs
python3 -m http.server 8000
```
