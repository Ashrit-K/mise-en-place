import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const Core = require("../core.js");
const QR = require("../qr.js");

test("UTF-8 safe Base64 round-trip preserves Unicode and strips newlines", () => {
  const sample = "Crème brûlée · Jalapeño ½ tsp — 420 kcal\nLine 2";
  const b64 = Core.utf8ToBase64(sample);
  const chunked = b64.slice(0, 12) + "\n" + b64.slice(12) + "\r\n";
  assert.equal(Core.base64ToUtf8(chunked), sample);
});

test("Web Crypto vault encrypt/decrypt round-trip, wrong PIN rejection, and compact QR pairing pack", async () => {
  const config = {
    t: "github_pat_11AAAAAAA0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abc",
    o: "Ashrit-K",
    r: "mise-en-place-data",
    b: "main",
    p: "pantry.json",
  };

  const env = await Core.encryptVault(config, "4829");
  assert.equal(env.v, 1);
  assert.equal(env.iter, 600000);

  const decrypted = await Core.decryptVault(env, "4829");
  assert.deepEqual(decrypted, config);

  await assert.rejects(() => Core.decryptVault(env, "9999"));

  const packed = Core.packPairingEnvelope(env);
  const fullUrl = `https://ashrit-k.github.io/mise-en-place/#pair=${packed}`;
  assert.ok(fullUrl.length < 360, `Expected pairing URL < 360 chars, got ${fullUrl.length}`);

  const unpacked = Core.unpackPairingEnvelope(packed);
  const decrypted2 = await Core.decryptVault(unpacked, "4829");
  assert.deepEqual(decrypted2, config);
});

test("Macro math: batch division, kcal estimation, and macro bar formatting (0 vs null)", () => {
  assert.equal(Core.calcKcalFromMacros({ protein: 38, carbs: 32, fat: 14 }), 406);
  assert.equal(Core.calcKcalFromMacros({ protein: "", carbs: "", fat: "" }), null);

  const exact = Core.normalizeMacros({ kcal: 420.4, protein: 38.45, carbs: 32.12, fat: 13.8, sodium: 679.6 });
  assert.deepEqual(exact, { kcal: 420.4, protein: 38.45, carbs: 32.12, fat: 13.8, sodium: 679.6 });
  assert.equal(Core.formatMacroBar(exact), "420 kcal · 38P · 32C · 14F · 680mg Na");

  const perPortion = Core.divideBatchMacros(
    { kcal: 2100, protein: 192.5, carbs: 160, fat: 70, sodium: 3400 },
    5
  );
  assert.deepEqual(perPortion, {
    kcal: 420,
    protein: 38.5,
    carbs: 32,
    fat: 14,
    sodium: 680,
  });

  // Display rounds to nearest integer while stored perPortion keeps 38.5
  assert.equal(
    Core.formatMacroBar(perPortion),
    "420 kcal · 39P · 32C · 14F · 680mg Na"
  );

  // Explicit 0 preserved; null omitted
  assert.equal(
    Core.formatMacroBar({ kcal: 120, protein: 24, carbs: 0, fat: null, sodium: 0 }),
    "120 kcal · 24P · 0C · 0mg Na"
  );
});

test("Meal freshness computes best-before countdown for Fridge, Freezer, and custom bestBefore", () => {
  // Fridge default: 4 days from prepDate
  assert.deepEqual(
    Core.mealFreshness({ storage: "fridge", prepDate: "2026-12-13" }, "2026-12-13"),
    { days: 0, daysLeft: 4, bestBefore: "2026-12-17", label: "4d left", level: "fresh" }
  );
  assert.deepEqual(
    Core.mealFreshness({ storage: "fridge", prepDate: "2026-12-10" }, "2026-12-13"),
    { days: 3, daysLeft: 1, bestBefore: "2026-12-14", label: "1d left", level: "warn" }
  );
  assert.deepEqual(
    Core.mealFreshness({ storage: "fridge", prepDate: "2026-12-09" }, "2026-12-13"),
    { days: 4, daysLeft: 0, bestBefore: "2026-12-13", label: "Use today", level: "warn" }
  );
  assert.deepEqual(
    Core.mealFreshness({ storage: "fridge", prepDate: "2026-12-07" }, "2026-12-13"),
    { days: 6, daysLeft: -2, bestBefore: "2026-12-11", label: "Past by 2d", level: "stale" }
  );
  // Freezer default: 90 days from prepDate
  assert.deepEqual(
    Core.mealFreshness({ storage: "freezer", prepDate: "2026-12-01" }, "2026-12-13"),
    { days: 12, daysLeft: 78, bestBefore: "2027-03-01", label: "~11 wk left", level: "fresh" }
  );
  assert.deepEqual(
    Core.mealFreshness({ storage: "freezer", prepDate: "2026-10-04" }, "2026-12-13"),
    { days: 70, daysLeft: 20, bestBefore: "2027-01-02", label: "~3 wk left", level: "warn" }
  );
  assert.deepEqual(
    Core.mealFreshness({ storage: "freezer", prepDate: "2026-09-10" }, "2026-12-13"),
    { days: 94, daysLeft: -4, bestBefore: "2026-12-09", label: "Past by 4d", level: "stale" }
  );
  // Custom bestBefore override
  assert.deepEqual(
    Core.mealFreshness({ storage: "freezer", prepDate: "2026-12-01", bestBefore: "2026-12-20" }, "2026-12-13"),
    { days: 12, daysLeft: 7, bestBefore: "2026-12-20", label: "7d left", level: "warn" }
  );
});

test("Meal portion decrement archives to Past Preps preserving recipe and restocks cleanly", () => {
  let d = Core.createEmptyData("2026-12-13T08:00:00.000Z");
  const added = Core.upsertMeal(
    d,
    {
      name: "Lemon Herb Chicken",
      storage: "fridge",
      portionsLeft: 2,
      portionsTotal: 4,
      prepDate: "2026-12-12",
      macros: { kcal: 420, protein: 38, carbs: 32, fat: 14, sodium: 680 },
      notes: "Reheat 2.5 min",
      recipe: "1. Marinate chicken.\n2. Roast at 200C for 22 min.",
    },
    "2026-12-13T08:01:00.000Z"
  );
  d = added.data;
  const mealId = added.meal.id;

  // 2 -> 1
  const s1 = Core.stepMealPortions(d, mealId, -1, "2026-12-13T09:00:00.000Z");
  assert.equal(s1.archivedMeal, null);
  assert.equal(s1.data.meals[0].portionsLeft, 1);

  // 1 -> 0 archives to pastMeals with recipe intact
  const s2 = Core.stepMealPortions(s1.data, mealId, -1, "2026-12-13T12:00:00.000Z");
  assert.ok(s2.archivedMeal);
  assert.equal(s2.data.meals.length, 0);
  assert.equal(s2.data.pastMeals.length, 1);
  assert.equal(s2.data.pastMeals[0].recipe, "1. Marinate chicken.\n2. Roast at 200C for 22 min.");
  assert.equal(s2.data.pastMeals[0].defaultPortions, 4);

  // Restock from Past Preps
  const restocked = Core.restockFromPast(
    s2.data,
    s2.data.pastMeals[0].id,
    { storage: "freezer", portionsTotal: 6, prepDate: "2026-12-13" },
    "2026-12-13T18:00:00.000Z"
  );
  assert.equal(restocked.data.meals.length, 1);
  assert.equal(restocked.meal.storage, "freezer");
  assert.equal(restocked.meal.portionsLeft, 6);
  assert.equal(restocked.meal.macros.sodium, 680);
  assert.equal(restocked.meal.recipe, "1. Marinate chicken.\n2. Roast at 200C for 22 min.");
});

test("Pantry 3-state cycling, bulk add deduping/restocking, and filtering", () => {
  assert.equal(Core.cyclePantryStatus("in_stock"), "low");
  assert.equal(Core.cyclePantryStatus("low"), "out");
  assert.equal(Core.cyclePantryStatus("out"), "in_stock");

  let d = Core.createEmptyData("2026-12-13T08:00:00.000Z");
  const b1 = Core.bulkAddPantryItems(d, "Smoked Paprika, Cumin\nBlack Pepper\n- cumin", "Spices", "2026-12-13T08:01:00.000Z");
  assert.equal(b1.addedCount, 3);
  assert.equal(b1.skippedCount, 1);
  d = b1.data;

  // Mark Cumin low -> out
  const cumin = d.pantry.find((p) => p.name === "Cumin");
  d = Core.togglePantryItemStatus(d, cumin.id).data;
  assert.equal(d.pantry.find((p) => p.id === cumin.id).status, "low");
  d = Core.togglePantryItemStatus(d, cumin.id).data;
  assert.equal(d.pantry.find((p) => p.id === cumin.id).status, "out");

  // Bulk adding Cumin again restocks it from out -> in_stock
  const b2 = Core.bulkAddPantryItems(d, "Cumin, Thyme", "Spices", "2026-12-13T08:05:00.000Z");
  assert.equal(b2.addedCount, 1);
  assert.equal(b2.restockedCount, 1);
  assert.equal(b2.data.pantry.find((p) => p.id === cumin.id).status, "in_stock");

  // Filter checks
  d = Core.upsertPantryItem(b2.data, { name: "Olive Oil", category: "Oils & Sauces", status: "low" }).data;
  assert.equal(Core.filterPantry(d.pantry, { lowOnly: true }).length, 1);
  assert.equal(Core.filterPantry(d.pantry, { category: "Spices" }).length, 4);
  assert.equal(Core.filterPantry(d.pantry, { query: "paprika" }).length, 1);
});

test("formatForAI outputs concise inventory prioritizing older fridge items", () => {
  let d = Core.createEmptyData("2026-12-13T08:00:00.000Z");
  d = Core.upsertMeal(d, {
    name: "Turkey Chili",
    storage: "fridge",
    portionsLeft: 2,
    portionsTotal: 4,
    prepDate: "2026-12-08",
    macros: { kcal: 390, protein: 36, carbs: 30, fat: 12, sodium: 610 },
    notes: "Spicy",
  }).data;
  d = Core.upsertMeal(d, {
    name: "Garlic Salmon Bowls",
    storage: "freezer",
    portionsLeft: 3,
    portionsTotal: 3,
    prepDate: "2026-12-01",
    macros: { kcal: 510, protein: 40, carbs: 42, fat: 18, sodium: 540 },
  }).data;
  d = Core.bulkAddPantryItems(d, "Cumin, Smoked Paprika, Oregano", "Spices").data;
  d = Core.upsertPantryItem(d, { name: "Soy Sauce", category: "Oils & Sauces", status: "low" }).data;

  const text = Core.formatForAI(d, "2026-12-13");
  assert.match(text, /Kitchen Inventory \(as of 2026-12-13\)/);
  assert.match(text, /Turkey Chili \(2 left \| Past by 1d — check freshness \| 390 kcal · 36P · 30C · 12F · 610mg Na \| Spicy\)/);
  assert.match(text, /Garlic Salmon Bowls \(3 left \| ~11 wk left/);
  assert.match(text, /- Spices: Cumin, Oregano, Smoked Paprika/);
  assert.match(text, /Running Low: Soy Sauce/);
  assert.doesNotMatch(text, /Masalas/i);
});

test("mergeData cleanly merges non-overlapping 409 edits and respects deletions", () => {
  let base = Core.createEmptyData("2026-12-13T08:00:00.000Z");
  const m1 = Core.upsertMeal(base, { name: "Dish A", storage: "fridge", portionsLeft: 4, portionsTotal: 4 }, "2026-12-13T08:00:00.000Z");
  const m2 = Core.upsertMeal(m1.data, { name: "Dish B", storage: "freezer", portionsLeft: 3, portionsTotal: 3 }, "2026-12-13T08:00:00.000Z");
  base = m2.data;

  // Local edits Dish A and adds Spice X
  let local = Core.stepMealPortions(base, m1.meal.id, -1, "2026-12-13T08:10:00.000Z").data;
  local = Core.upsertPantryItem(local, { name: "Thyme", category: "Spices" }, "2026-12-13T08:11:00.000Z").data;

  // Remote deletes Dish B and adds Spice Y
  let remote = Core.deleteMeal(base, m2.meal.id, "2026-12-13T08:09:00.000Z");
  remote = Core.upsertPantryItem(remote, { name: "Olive Oil", category: "Oils & Sauces" }, "2026-12-13T08:12:00.000Z").data;

  const merged = Core.mergeData(base, local, remote, "2026-12-13T08:15:00.000Z");
  assert.equal(merged.meals.length, 1);
  assert.equal(merged.meals[0].name, "Dish A");
  assert.equal(merged.meals[0].portionsLeft, 3);
  assert.equal(merged.pantry.length, 2);
  assert.deepEqual(
    merged.pantry.map((p) => p.name).sort(),
    ["Olive Oil", "Thyme"]
  );
});

test("QR encoder generates valid matrices & SVG across V2, V7, and real ~320-char pairing URL", async () => {
  const shortQr = QR.encodeMatrix("https://ashrit-k.github.io/", "L");
  assert.equal(shortQr.version, 2);
  assert.equal(shortQr.size, 25);

  const medQr = QR.encodeMatrix("https://ashrit-k.github.io/mise-en-place/#" + "a".repeat(108), "L");
  assert.equal(medQr.version, 7);
  assert.equal(medQr.size, 45);

  const env = await Core.encryptVault(
    {
      t: "github_pat_11AAAAAAA0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abc",
      o: "Ashrit-K",
      r: "mise-en-place-data",
      b: "main",
      p: "pantry.json",
    },
    "4829"
  );
  const pairingUrl = `https://ashrit-k.github.io/mise-en-place/#pair=${Core.packPairingEnvelope(env)}`;
  const pairQr = QR.toSvg(pairingUrl, { ecc: "L", quiet: 4 });
  assert.ok(pairQr.version >= 11 && pairQr.version <= 13, `Expected V11-13, got V${pairQr.version}`);
  assert.ok(pairQr.svg.startsWith("<svg "));
  assert.ok(pairQr.svg.includes("<path d="));
});

test("Fresh Produce shelf-life guidelines, restock reset, sorting, and AI export", () => {
  assert.equal(Core.produceShelfLifeDays("Robusta Bananas"), 5);
  assert.equal(Core.produceShelfLifeDays("Spring Onions"), 7);
  assert.equal(Core.produceShelfLifeDays("Onions"), 30);
  assert.equal(Core.produceShelfLifeDays("White Potatoes"), 21);
  assert.equal(Core.produceShelfLifeDays("Mystery Exotic Fruit"), 7);

  let d = Core.createEmptyData("2026-12-13T08:00:00.000Z");
  d = Core.upsertPantryItem(d, { name: "Onions", category: "Fresh Produce", addedDate: "2026-12-13" }, "2026-12-13T08:00:00.000Z").data;
  d = Core.upsertPantryItem(d, { name: "Robusta Bananas", category: "Fresh Produce", addedDate: "2026-12-10" }, "2026-12-13T08:00:00.000Z").data;
  d = Core.upsertPantryItem(d, { name: "Spinach", category: "Fresh Produce", addedDate: "2026-12-08" }, "2026-12-13T08:00:00.000Z").data;

  // Sorting inside Fresh Produce puts soonest-expiring first (Spinach past 1d -> Bananas 2d left -> Onions ~4 wk left)
  const sorted = Core.filterPantry(d.pantry, { category: "Fresh Produce" }, d.categories, "2026-12-13");
  assert.deepEqual(sorted.map((x) => x.name), ["Spinach", "Robusta Bananas", "Onions"]);

  const fSpinach = Core.produceFreshness(sorted[0], "2026-12-13");
  assert.equal(fSpinach.label, "Past by 1d");
  assert.equal(fSpinach.level, "stale");

  const fBananas = Core.produceFreshness(sorted[1], "2026-12-13");
  assert.equal(fBananas.label, "2d left");
  assert.equal(fBananas.level, "warn");

  // Marking out hides freshness; cycling back to in_stock resets addedDate to today
  const bananaId = sorted[1].id;
  d = Core.togglePantryItemStatus(d, bananaId, "2026-12-13T09:00:00.000Z").data; // low
  d = Core.togglePantryItemStatus(d, bananaId, "2026-12-13T09:01:00.000Z").data; // out
  assert.equal(Core.produceFreshness(d.pantry.find((x) => x.id === bananaId), "2026-12-13"), null);
  d = Core.togglePantryItemStatus(d, bananaId, "2026-12-14T09:00:00.000Z").data; // in_stock -> reset addedDate
  const restockedBanana = d.pantry.find((x) => x.id === bananaId);
  assert.equal(restockedBanana.addedDate, "2026-12-14");
  assert.equal(Core.produceFreshness(restockedBanana, "2026-12-14").label, "5d left");

  // AI export annotates perishable produce (<= 7d left)
  const aiText = Core.formatForAI(d, "2026-12-14");
  assert.match(aiText, /Fresh Produce: Spinach \(Past by 2d\), Robusta Bananas \(5d left\), Onions/);
});
