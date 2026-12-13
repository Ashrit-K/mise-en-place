(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.MiseCore = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const DEFAULT_CATEGORIES = [
    "Spices",
    "Oils & Sauces",
    "Grains & Dry Goods",
    "Fridge Staples",
    "Frozen Basics",
    "Other",
  ];

  const STORAGE_TYPES = ["fridge", "freezer"];
  const STOCK_STATES = ["in_stock", "low", "out"];
  const VAULT_ITERATIONS = 600000;
  const VAULT_VERSION = 1;
  const TOMBSTONE_TTL_DAYS = 30;

  function makeId(prefix) {
    const rand = Math.random().toString(36).slice(2, 8);
    return `${prefix}_${Date.now().toString(36)}_${rand}`;
  }

  function todayIsoDate(date) {
    const d = date instanceof Date ? date : new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function parseNullableNumber(val) {
    if (val === null || val === undefined || val === "") return null;
    const n = Number(val);
    return Number.isFinite(n) && n >= 0 ? n : null;
  }

  function round1(n) {
    return Math.round(n * 10) / 10;
  }

  function formatMacroNum(n) {
    const r = round1(n);
    return Number.isInteger(r) ? String(r) : r.toFixed(1);
  }

  function normalizeMacros(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    const kcal = parseNullableNumber(src.kcal);
    const protein = parseNullableNumber(src.protein);
    const carbs = parseNullableNumber(src.carbs);
    const fat = parseNullableNumber(src.fat);
    const sodium = parseNullableNumber(src.sodium);
    return {
      kcal: kcal === null ? null : Math.round(kcal),
      protein: protein === null ? null : round1(protein),
      carbs: carbs === null ? null : round1(carbs),
      fat: fat === null ? null : round1(fat),
      sodium: sodium === null ? null : Math.round(sodium),
    };
  }

  function calcKcalFromMacros(macros) {
    if (!macros || typeof macros !== "object") return null;
    const p = parseNullableNumber(macros.protein);
    const c = parseNullableNumber(macros.carbs);
    const f = parseNullableNumber(macros.fat);
    if (p === null && c === null && f === null) return null;
    return Math.round((p || 0) * 4 + (c || 0) * 4 + (f || 0) * 9);
  }

  function divideBatchMacros(totals, portions) {
    const count = Number(portions);
    if (!Number.isFinite(count) || count <= 0) {
      return normalizeMacros(totals);
    }
    const src = totals && typeof totals === "object" ? totals : {};
    const divInt = (v) => {
      const n = parseNullableNumber(v);
      return n === null ? null : Math.round(n / count);
    };
    const divDec = (v) => {
      const n = parseNullableNumber(v);
      return n === null ? null : round1(n / count);
    };
    return {
      kcal: divInt(src.kcal),
      protein: divDec(src.protein),
      carbs: divDec(src.carbs),
      fat: divDec(src.fat),
      sodium: divInt(src.sodium),
    };
  }

  function formatMacroBar(macros) {
    const m = normalizeMacros(macros);
    const parts = [];
    if (m.kcal !== null) parts.push(`${m.kcal} kcal`);
    if (m.protein !== null) parts.push(`${formatMacroNum(m.protein)}P`);
    if (m.carbs !== null) parts.push(`${formatMacroNum(m.carbs)}C`);
    if (m.fat !== null) parts.push(`${formatMacroNum(m.fat)}F`);
    if (m.sodium !== null) parts.push(`${m.sodium}mg Na`);
    return parts.join(" · ");
  }

  function parseIsoDayUtcMs(isoDay) {
    if (typeof isoDay !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(isoDay)) return null;
    const [y, m, d] = isoDay.split("-").map(Number);
    return Date.UTC(y, m - 1, d);
  }

  const DEFAULT_SHELF_LIFE_DAYS = { fridge: 4, freezer: 90 };

  function utcMsToIsoDay(ms) {
    const d = new Date(ms);
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, "0");
    const day = String(d.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function mealFreshness(meal, todayIso) {
    const today = todayIso || todayIsoDate();
    const storage = meal && meal.storage === "freezer" ? "freezer" : "fridge";
    const prepMs = parseIsoDayUtcMs(meal && meal.prepDate);
    const todayMs = parseIsoDayUtcMs(today);
    const customBestMs = parseIsoDayUtcMs(meal && meal.bestBefore);

    if ((prepMs === null && customBestMs === null) || todayMs === null) {
      return { days: 0, daysLeft: 0, bestBefore: null, label: "Unknown", level: "fresh" };
    }

    const days = prepMs !== null ? Math.max(0, Math.round((todayMs - prepMs) / 86400000)) : 0;
    const defaultDays = DEFAULT_SHELF_LIFE_DAYS[storage];
    const bestBeforeMs = customBestMs !== null ? customBestMs : prepMs + defaultDays * 86400000;
    const bestBefore = utcMsToIsoDay(bestBeforeMs);
    const daysLeft = Math.round((bestBeforeMs - todayMs) / 86400000);

    let label;
    let level = "fresh";
    if (daysLeft < 0) {
      label = `Past by ${Math.abs(daysLeft)}d`;
      level = "stale";
    } else if (daysLeft === 0) {
      label = "Use today";
      level = "warn";
    } else if (daysLeft < 14) {
      label = `${daysLeft}d left`;
      if ((storage === "fridge" && daysLeft <= 1) || (storage === "freezer" && daysLeft <= 21)) {
        level = "warn";
      }
    } else {
      label = `~${Math.round(daysLeft / 7)} wk left`;
      if (storage === "freezer" && daysLeft <= 21) {
        level = "warn";
      }
    }

    return { days, daysLeft, bestBefore, label, level };
  }

  function createEmptyData(nowIso) {
    return {
      version: 1,
      updatedAt: nowIso || new Date().toISOString(),
      categories: DEFAULT_CATEGORIES.slice(),
      meals: [],
      pastMeals: [],
      pantry: [],
      deletedIds: {},
    };
  }

  function normalizeMeal(raw, fallbackIso) {
    const storage = raw && raw.storage === "freezer" ? "freezer" : "fridge";
    const portionsLeft = Math.max(0, Math.round(Number(raw && raw.portionsLeft) || 0));
    const portionsTotal = Math.max(portionsLeft, Math.round(Number(raw && raw.portionsTotal) || portionsLeft || 1));
    return {
      id: (raw && typeof raw.id === "string" && raw.id) || makeId("m"),
      name: String((raw && raw.name) || "").trim(),
      storage,
      portionsLeft,
      portionsTotal,
      prepDate: (raw && typeof raw.prepDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.prepDate))
        ? raw.prepDate
        : todayIsoDate(),
      bestBefore: (raw && typeof raw.bestBefore === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.bestBefore))
        ? raw.bestBefore
        : null,
      macros: normalizeMacros(raw && raw.macros),
      notes: String((raw && raw.notes) || "").trim(),
      recipe: String((raw && raw.recipe) || "").trim(),
      templateId: raw && typeof raw.templateId === "string" && raw.templateId ? raw.templateId : null,
      updatedAt: (raw && typeof raw.updatedAt === "string" && raw.updatedAt) || fallbackIso,
    };
  }

  function normalizePastMeal(raw, fallbackIso) {
    const defaultStorage = raw && raw.defaultStorage === "freezer" ? "freezer" : "fridge";
    const defaultPortions = Math.max(1, Math.round(Number(raw && raw.defaultPortions) || 4));
    return {
      id: (raw && typeof raw.id === "string" && raw.id) || makeId("pm"),
      name: String((raw && raw.name) || "").trim(),
      defaultStorage,
      defaultPortions,
      lastPrepped: (raw && typeof raw.lastPrepped === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.lastPrepped))
        ? raw.lastPrepped
        : todayIsoDate(),
      macros: normalizeMacros(raw && raw.macros),
      notes: String((raw && raw.notes) || "").trim(),
      recipe: String((raw && raw.recipe) || "").trim(),
      updatedAt: (raw && typeof raw.updatedAt === "string" && raw.updatedAt) || fallbackIso,
    };
  }

  const DEFAULT_PRODUCE_SHELF_LIFE_DAYS = 7;

  // Ordered specific-first so e.g. "spring onion" matches 7d before "onion" (30d).
  const PRODUCE_SHELF_LIFE_RULES = [
    { days: 3, keys: ["strawberr", "raspberr", "blackberr", "sprout"] },
    { days: 4, keys: ["spinach", "lettuce", "arugula", "salad", "cilantro", "parsley", "basil", "mint", "dill", "herb", "mushroom", "avocado"] },
    { days: 5, keys: ["banana", "pineapple", "sapote", "mango", "papaya", "peach", "plum", "pear", "nectarine", "fig", "longan", "lychee", "grape", "tomato", "cucumber", "broccoli", "cauliflower", "zucchini", "eggplant", "okra", "asparagus", "green bean"] },
    { days: 7, keys: ["blueberr", "spring onion", "scallion", "green chili", "chili", "bell pepper", "pepper", "capsicum", "celery", "radish", "leek", "lime"] },
    { days: 14, keys: ["cabbage", "lemon", "orange", "mandarin", "kinnow", "tangerine", "clementine", "grapefruit", "apple", "carrot", "beet", "ginger"] },
    { days: 21, keys: ["sweet potato", "potato", "yam", "squash", "pumpkin"] },
    { days: 30, keys: ["onion", "shallot", "garlic"] },
  ];

  function produceShelfLifeDays(name) {
    const lower = String(name || "").trim().toLowerCase();
    for (const rule of PRODUCE_SHELF_LIFE_RULES) {
      for (const key of rule.keys) {
        if (lower.includes(key)) return rule.days;
      }
    }
    return DEFAULT_PRODUCE_SHELF_LIFE_DAYS;
  }

  function produceFreshness(item, todayIso) {
    if (!item || item.category !== "Fresh Produce" || item.status === "out") return null;
    const today = todayIso || todayIsoDate();
    const todayMs = parseIsoDayUtcMs(today);
    if (todayMs === null) return null;

    const fallbackAdded =
      typeof item.updatedAt === "string" && /^\d{4}-\d{2}-\d{2}/.test(item.updatedAt)
        ? item.updatedAt.slice(0, 10)
        : today;
    const addedDate =
      typeof item.addedDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(item.addedDate)
        ? item.addedDate
        : fallbackAdded;
    const addedMs = parseIsoDayUtcMs(addedDate) ?? todayMs;
    const shelfLifeDays = produceShelfLifeDays(item.name);
    const customBestMs = parseIsoDayUtcMs(item.bestBefore);
    const bestBeforeMs = customBestMs !== null ? customBestMs : addedMs + shelfLifeDays * 86400000;
    const bestBefore = utcMsToIsoDay(bestBeforeMs);
    const daysLeft = Math.round((bestBeforeMs - todayMs) / 86400000);

    let label;
    let level = "fresh";
    if (daysLeft < 0) {
      label = `Past by ${Math.abs(daysLeft)}d`;
      level = "stale";
    } else if (daysLeft === 0) {
      label = "Use today";
      level = "warn";
    } else if (daysLeft <= 2) {
      label = `${daysLeft}d left`;
      level = "warn";
    } else if (daysLeft < 14) {
      label = `${daysLeft}d left`;
    } else {
      label = `~${Math.round(daysLeft / 7)} wk left`;
    }

    return {
      daysLeft,
      bestBefore,
      addedDate,
      shelfLifeDays,
      isEstimated: customBestMs === null,
      label,
      level,
    };
  }

  function normalizePantryItem(raw, categories, fallbackIso) {
    const status = STOCK_STATES.includes(raw && raw.status) ? raw.status : "in_stock";
    const cat = String((raw && raw.category) || "").trim();
    const category = cat && categories.includes(cat) ? cat : (cat || "Other");
    const addedDate =
      raw && typeof raw.addedDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.addedDate)
        ? raw.addedDate
        : null;
    const bestBefore =
      raw && typeof raw.bestBefore === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.bestBefore)
        ? raw.bestBefore
        : null;
    return {
      id: (raw && typeof raw.id === "string" && raw.id) || makeId("p"),
      name: String((raw && raw.name) || "").trim(),
      category,
      status,
      notes: String((raw && raw.notes) || "").trim(),
      addedDate,
      bestBefore,
      updatedAt: (raw && typeof raw.updatedAt === "string" && raw.updatedAt) || fallbackIso,
    };
  }

  function normalizeCategories(rawCats) {
    const list = Array.isArray(rawCats) && rawCats.length ? rawCats : DEFAULT_CATEGORIES;
    const seen = new Set();
    const out = [];
    for (const c of list) {
      const clean = String(c || "").trim();
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        out.push(clean);
      }
    }
    if (!seen.has("Other")) out.push("Other");
    return out;
  }

  function normalizeData(raw) {
    const nowIso = new Date().toISOString();
    if (!raw || typeof raw !== "object") return createEmptyData(nowIso);
    const updatedAt = typeof raw.updatedAt === "string" && raw.updatedAt ? raw.updatedAt : nowIso;
    const categories = normalizeCategories(raw.categories);
    const meals = Array.isArray(raw.meals)
      ? raw.meals.map((m) => normalizeMeal(m, updatedAt)).filter((m) => m.name)
      : [];
    const pastMeals = Array.isArray(raw.pastMeals)
      ? raw.pastMeals.map((m) => normalizePastMeal(m, updatedAt)).filter((m) => m.name)
      : [];
    const pantry = Array.isArray(raw.pantry)
      ? raw.pantry.map((p) => normalizePantryItem(p, categories, updatedAt)).filter((p) => p.name)
      : [];
    const deletedIds = {};
    if (raw.deletedIds && typeof raw.deletedIds === "object") {
      for (const [k, v] of Object.entries(raw.deletedIds)) {
        if (typeof k === "string" && typeof v === "string") deletedIds[k] = v;
      }
    }
    return {
      version: 1,
      updatedAt,
      categories,
      meals,
      pastMeals,
      pantry,
      deletedIds,
    };
  }

  function cloneData(data) {
    return JSON.parse(JSON.stringify(data));
  }

  function findPastMealMatch(pastMeals, meal) {
    if (meal.templateId) {
      const byId = pastMeals.findIndex((p) => p.id === meal.templateId);
      if (byId !== -1) return byId;
    }
    const lower = meal.name.trim().toLowerCase();
    return pastMeals.findIndex((p) => p.name.trim().toLowerCase() === lower);
  }

  function upsertPastTemplateFromMeal(pastMeals, meal, nowIso) {
    const idx = findPastMealMatch(pastMeals, meal);
    const entry = {
      id: idx !== -1 ? pastMeals[idx].id : (meal.templateId || makeId("pm")),
      name: meal.name,
      defaultStorage: meal.storage,
      defaultPortions: Math.max(1, meal.portionsTotal || meal.portionsLeft || 4),
      lastPrepped: meal.prepDate,
      macros: normalizeMacros(meal.macros),
      notes: meal.notes || "",
      recipe: meal.recipe || "",
      updatedAt: nowIso,
    };
    if (idx !== -1) {
      pastMeals[idx] = entry;
    } else {
      pastMeals.unshift(entry);
    }
    return entry;
  }

  function upsertMeal(data, mealInput, nowIso) {
    const ts = nowIso || new Date().toISOString();
    const next = cloneData(data);
    const name = String(mealInput.name || "").trim();
    if (!name) throw new Error("Meal name is required.");

    const existingIdx = mealInput.id ? next.meals.findIndex((m) => m.id === mealInput.id) : -1;
    const prev = existingIdx !== -1 ? next.meals[existingIdx] : null;
    const portionsLeft = Math.max(1, Math.round(Number(mealInput.portionsLeft) || 1));
    const portionsTotal = Math.max(
      portionsLeft,
      Math.round(Number(mealInput.portionsTotal) || (prev ? prev.portionsTotal : portionsLeft))
    );
    const meal = normalizeMeal(
      {
        id: prev ? prev.id : makeId("m"),
        name,
        storage: mealInput.storage === "freezer" ? "freezer" : "fridge",
        portionsLeft,
        portionsTotal,
        prepDate: mealInput.prepDate || (prev ? prev.prepDate : todayIsoDate()),
        bestBefore: mealInput.bestBefore !== undefined ? mealInput.bestBefore : (prev ? prev.bestBefore : null),
        macros: mealInput.macros,
        notes: mealInput.notes,
        recipe: mealInput.recipe,
        templateId: mealInput.templateId || (prev ? prev.templateId : null),
        updatedAt: ts,
      },
      ts
    );

    if (existingIdx !== -1) {
      next.meals[existingIdx] = meal;
    } else {
      next.meals.unshift(meal);
    }

    // Keep matching Past Preps template synced if one already exists
    const pastIdx = findPastMealMatch(next.pastMeals, meal);
    if (pastIdx !== -1) {
      const updatedTemplate = upsertPastTemplateFromMeal(next.pastMeals, meal, ts);
      meal.templateId = updatedTemplate.id;
    }

    delete next.deletedIds[meal.id];
    next.updatedAt = ts;
    return { data: next, meal };
  }

  function stepMealPortions(data, mealId, delta, nowIso) {
    const ts = nowIso || new Date().toISOString();
    const next = cloneData(data);
    const idx = next.meals.findIndex((m) => m.id === mealId);
    if (idx === -1) return { data: next, archivedMeal: null };

    const meal = next.meals[idx];
    const nextLeft = Math.max(0, meal.portionsLeft + delta);

    if (nextLeft === 0) {
      const archivedMeal = cloneData(meal);
      const template = upsertPastTemplateFromMeal(next.pastMeals, meal, ts);
      next.meals.splice(idx, 1);
      next.deletedIds[meal.id] = ts;
      delete next.deletedIds[template.id];
      next.updatedAt = ts;
      return { data: next, archivedMeal, template };
    }

    meal.portionsLeft = nextLeft;
    if (nextLeft > meal.portionsTotal) meal.portionsTotal = nextLeft;
    meal.updatedAt = ts;
    next.updatedAt = ts;
    return { data: next, archivedMeal: null };
  }

  function finishMeal(data, mealId, nowIso) {
    const ts = nowIso || new Date().toISOString();
    const next = cloneData(data);
    const idx = next.meals.findIndex((m) => m.id === mealId);
    if (idx === -1) return { data: next, archivedMeal: null };

    const meal = next.meals[idx];
    const archivedMeal = cloneData(meal);
    const template = upsertPastTemplateFromMeal(next.pastMeals, meal, ts);
    next.meals.splice(idx, 1);
    next.deletedIds[meal.id] = ts;
    delete next.deletedIds[template.id];
    next.updatedAt = ts;
    return { data: next, archivedMeal, template };
  }

  function upsertPastMeal(data, input, nowIso) {
    const ts = nowIso || new Date().toISOString();
    const next = cloneData(data);
    const name = String(input.name || "").trim();
    if (!name) throw new Error("Meal name is required.");

    const idx = input.id ? next.pastMeals.findIndex((p) => p.id === input.id) : -1;
    const prev = idx !== -1 ? next.pastMeals[idx] : null;
    const item = normalizePastMeal(
      {
        id: prev ? prev.id : makeId("pm"),
        name,
        defaultStorage: input.defaultStorage || input.storage || (prev && prev.defaultStorage) || "fridge",
        defaultPortions: input.defaultPortions || input.portionsTotal || (prev && prev.defaultPortions) || 4,
        lastPrepped: input.lastPrepped || input.prepDate || (prev && prev.lastPrepped) || todayIsoDate(),
        macros: input.macros,
        notes: input.notes,
        recipe: input.recipe,
        updatedAt: ts,
      },
      ts
    );

    if (idx !== -1) next.pastMeals[idx] = item;
    else next.pastMeals.unshift(item);

    delete next.deletedIds[item.id];
    next.updatedAt = ts;
    return { data: next, pastMeal: item };
  }

  function restockFromPast(data, pastId, overrides, nowIso) {
    const ts = nowIso || new Date().toISOString();
    const past = data.pastMeals.find((p) => p.id === pastId);
    if (!past) throw new Error("Past meal template not found.");

    const ov = overrides || {};
    const portions = Math.max(1, Math.round(Number(ov.portionsTotal || ov.portionsLeft || past.defaultPortions) || 4));
    const prepDate = ov.prepDate || todayIsoDate();
    const storage = ov.storage === "freezer" ? "freezer" : (ov.storage === "fridge" ? "fridge" : past.defaultStorage);

    const res = upsertMeal(
      data,
      {
        name: ov.name !== undefined ? ov.name : past.name,
        storage,
        portionsLeft: ov.portionsLeft !== undefined ? ov.portionsLeft : portions,
        portionsTotal: portions,
        prepDate,
        bestBefore: ov.bestBefore || null,
        macros: ov.macros !== undefined ? ov.macros : past.macros,
        notes: ov.notes !== undefined ? ov.notes : past.notes,
        recipe: ov.recipe !== undefined ? ov.recipe : past.recipe,
        templateId: past.id,
      },
      ts
    );
    return res;
  }

  function deleteMeal(data, mealId, nowIso) {
    const ts = nowIso || new Date().toISOString();
    const next = cloneData(data);
    const before = next.meals.length;
    next.meals = next.meals.filter((m) => m.id !== mealId);
    if (next.meals.length !== before) {
      next.deletedIds[mealId] = ts;
      next.updatedAt = ts;
    }
    return next;
  }

  function deletePastMeal(data, pastId, nowIso) {
    const ts = nowIso || new Date().toISOString();
    const next = cloneData(data);
    const before = next.pastMeals.length;
    next.pastMeals = next.pastMeals.filter((p) => p.id !== pastId);
    if (next.pastMeals.length !== before) {
      next.deletedIds[pastId] = ts;
      next.updatedAt = ts;
    }
    return next;
  }

  function cyclePantryStatus(status) {
    const idx = STOCK_STATES.indexOf(status);
    return STOCK_STATES[(idx + 1) % STOCK_STATES.length];
  }

  function upsertPantryItem(data, itemInput, nowIso) {
    const ts = nowIso || new Date().toISOString();
    const next = cloneData(data);
    const name = String(itemInput.name || "").trim();
    if (!name) throw new Error("Ingredient name is required.");

    const category = String(itemInput.category || "Spices").trim() || "Other";
    if (!next.categories.includes(category)) {
      const otherIdx = next.categories.indexOf("Other");
      if (otherIdx !== -1) next.categories.splice(otherIdx, 0, category);
      else next.categories.push(category);
    }

    const idx = itemInput.id ? next.pantry.findIndex((p) => p.id === itemInput.id) : -1;
    const prev = idx !== -1 ? next.pantry[idx] : null;
    const isProduce = category === "Fresh Produce";
    const todayDay = ts.slice(0, 10);
    const addedDate =
      itemInput.addedDate !== undefined
        ? itemInput.addedDate
        : isProduce
        ? (prev && prev.addedDate) || todayDay
        : prev
        ? prev.addedDate
        : null;
    const bestBefore =
      itemInput.bestBefore !== undefined
        ? itemInput.bestBefore
        : isProduce && prev
        ? prev.bestBefore
        : null;

    const item = normalizePantryItem(
      {
        id: prev ? prev.id : makeId("p"),
        name,
        category,
        status: itemInput.status || (prev ? prev.status : "in_stock"),
        notes: itemInput.notes !== undefined ? itemInput.notes : (prev ? prev.notes : ""),
        addedDate: isProduce ? addedDate : null,
        bestBefore: isProduce ? bestBefore : null,
        updatedAt: ts,
      },
      next.categories,
      ts
    );

    if (idx !== -1) next.pantry[idx] = item;
    else next.pantry.push(item);

    delete next.deletedIds[item.id];
    next.updatedAt = ts;
    return { data: next, item };
  }

  function togglePantryItemStatus(data, id, nowIso) {
    const ts = nowIso || new Date().toISOString();
    const next = cloneData(data);
    const item = next.pantry.find((p) => p.id === id);
    if (!item) return { data: next, item: null };
    const prevStatus = item.status;
    item.status = cyclePantryStatus(item.status);
    if (item.category === "Fresh Produce" && prevStatus === "out" && item.status === "in_stock") {
      item.addedDate = ts.slice(0, 10);
      item.bestBefore = null;
    }
    item.updatedAt = ts;
    next.updatedAt = ts;
    return { data: next, item };
  }

  function deletePantryItem(data, id, nowIso) {
    const ts = nowIso || new Date().toISOString();
    const next = cloneData(data);
    const before = next.pantry.length;
    next.pantry = next.pantry.filter((p) => p.id !== id);
    if (next.pantry.length !== before) {
      next.deletedIds[id] = ts;
      next.updatedAt = ts;
    }
    return next;
  }

  function parseBulkNames(rawText) {
    return String(rawText || "")
      .split(/[\n,]+/)
      .map((s) => s.replace(/^[-*•\d.)\s]+/, "").trim())
      .filter(Boolean);
  }

  function bulkAddPantryItems(data, rawText, category, nowIso) {
    const ts = nowIso || new Date().toISOString();
    const next = cloneData(data);
    const cat = String(category || "Spices").trim() || "Other";
    if (!next.categories.includes(cat)) {
      const otherIdx = next.categories.indexOf("Other");
      if (otherIdx !== -1) next.categories.splice(otherIdx, 0, cat);
      else next.categories.push(cat);
    }

    const names = parseBulkNames(rawText);
    const seenInput = new Set();
    let addedCount = 0;
    let restockedCount = 0;
    let skippedCount = 0;

    for (const rawName of names) {
      const key = rawName.toLowerCase();
      if (seenInput.has(key)) {
        skippedCount++;
        continue;
      }
      seenInput.add(key);

      const existing = next.pantry.find((p) => p.name.trim().toLowerCase() === key);
      if (existing) {
        if (existing.status === "out") {
          existing.status = "in_stock";
          if (existing.category === "Fresh Produce") {
            existing.addedDate = ts.slice(0, 10);
            existing.bestBefore = null;
          }
          existing.updatedAt = ts;
          restockedCount++;
        } else {
          skippedCount++;
        }
      } else {
        next.pantry.push({
          id: makeId("p"),
          name: rawName,
          category: cat,
          status: "in_stock",
          notes: "",
          addedDate: cat === "Fresh Produce" ? ts.slice(0, 10) : null,
          bestBefore: null,
          updatedAt: ts,
        });
        addedCount++;
      }
    }

    if (addedCount > 0 || restockedCount > 0) next.updatedAt = ts;
    return { data: next, addedCount, restockedCount, skippedCount };
  }

  function filterPantry(items, opts, categoriesOrder, todayIso) {
    const o = opts || {};
    const q = String(o.query || "").trim().toLowerCase();
    const category = o.category || "all";
    const lowOnly = Boolean(o.lowOnly);
    const order = Array.isArray(categoriesOrder) ? categoriesOrder : DEFAULT_CATEGORIES;
    const today = todayIso || todayIsoDate();

    const filtered = (items || []).filter((item) => {
      if (category !== "all" && item.category !== category) return false;
      if (lowOnly && item.status !== "low" && item.status !== "out") return false;
      if (q) {
        const hay = `${item.name} ${item.category} ${item.notes || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const catIndex = (c) => {
      const i = order.indexOf(c);
      return i === -1 ? 999 : i;
    };

    return filtered.sort((a, b) => {
      const ci = catIndex(a.category) - catIndex(b.category);
      if (ci !== 0) return ci;
      if (a.category === "Fresh Produce") {
        const aOut = a.status === "out" ? 1 : 0;
        const bOut = b.status === "out" ? 1 : 0;
        if (aOut !== bOut) return aOut - bOut;
        if (!aOut && !bOut) {
          const fa = produceFreshness(a, today);
          const fb = produceFreshness(b, today);
          if (fa && fb && fa.daysLeft !== fb.daysLeft) return fa.daysLeft - fb.daysLeft;
        }
      }
      return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
    });
  }

  function formatForAI(data, todayIso) {
    const today = todayIso || todayIsoDate();
    const lines = [`Kitchen Inventory (as of ${today})`, ""];

    const sortByBestBefore = (a, b) => mealFreshness(a, today).daysLeft - mealFreshness(b, today).daysLeft;
    const fridgeMeals = (data.meals || [])
      .filter((m) => m.storage === "fridge" && m.portionsLeft > 0)
      .sort(sortByBestBefore);
    const freezerMeals = (data.meals || [])
      .filter((m) => m.storage === "freezer" && m.portionsLeft > 0)
      .sort(sortByBestBefore);

    if (fridgeMeals.length) {
      lines.push("Prepped Meals — Fridge:");
      for (const m of fridgeMeals) {
        const fresh = mealFreshness(m, today);
        const ageText =
          fresh.level === "stale"
            ? `${fresh.label} — check freshness`
            : fresh.level === "warn"
            ? `${fresh.label} — use soon`
            : fresh.label;
        const macroStr = formatMacroBar(m.macros);
        const bits = [`${m.portionsLeft} left`, ageText];
        if (macroStr) bits.push(macroStr);
        if (m.notes) bits.push(m.notes);
        lines.push(`- ${m.name} (${bits.join(" | ")})`);
      }
      lines.push("");
    }

    if (freezerMeals.length) {
      lines.push("Prepped Meals — Freezer:");
      for (const m of freezerMeals) {
        const fresh = mealFreshness(m, today);
        const ageText =
          fresh.level === "stale"
            ? `${fresh.label} — check quality`
            : fresh.level === "warn"
            ? `${fresh.label} — use soon`
            : fresh.label;
        const macroStr = formatMacroBar(m.macros);
        const bits = [`${m.portionsLeft} left`, ageText];
        if (macroStr) bits.push(macroStr);
        if (m.notes) bits.push(m.notes);
        lines.push(`- ${m.name} (${bits.join(" | ")})`);
      }
      lines.push("");
    }

    const cats = normalizeCategories(data.categories);
    const inStockByCat = new Map();
    const lowItems = [];
    const formatPantryLabel = (item) => {
      if (item.category === "Fresh Produce") {
        const pf = produceFreshness(item, today);
        if (pf && (pf.daysLeft <= 7 || pf.level !== "fresh")) {
          return `${item.name} (${pf.label})`;
        }
      }
      return item.name;
    };

    for (const item of data.pantry || []) {
      if (item.status === "in_stock") {
        if (!inStockByCat.has(item.category)) inStockByCat.set(item.category, []);
        inStockByCat.get(item.category).push(item);
      } else if (item.status === "low") {
        lowItems.push(formatPantryLabel(item));
      }
    }

    const orderedCats = [...cats, ...[...inStockByCat.keys()].filter((c) => !cats.includes(c))];
    const stockLines = [];
    for (const c of orderedCats) {
      const catItems = inStockByCat.get(c);
      if (catItems && catItems.length) {
        if (c === "Fresh Produce") {
          catItems.sort((a, b) => {
            const fa = produceFreshness(a, today);
            const fb = produceFreshness(b, today);
            const d = (fa ? fa.daysLeft : 999) - (fb ? fb.daysLeft : 999);
            return d !== 0 ? d : a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
          });
        } else {
          catItems.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
        }
        stockLines.push(`- ${c}: ${catItems.map(formatPantryLabel).join(", ")}`);
      }
    }

    if (stockLines.length) {
      lines.push("Pantry — In Stock:");
      lines.push(...stockLines);
      lines.push("");
    }

    if (lowItems.length) {
      lowItems.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
      lines.push(`Running Low: ${lowItems.join(", ")}`);
      lines.push("");
    }

    if (!fridgeMeals.length && !freezerMeals.length && !stockLines.length && !lowItems.length) {
      lines.push("(Inventory is currently empty.)");
      lines.push("");
    }

    lines.push("Use this inventory for recipe ideas, prioritizing older fridge items first.");
    return lines.join("\n");
  }

  function mergeCollection(baseArr, localArr, remoteArr, mergedDeleted) {
    const toMap = (arr) => {
      const m = new Map();
      for (const item of arr || []) m.set(item.id, item);
      return m;
    };
    const baseMap = toMap(baseArr);
    const localMap = toMap(localArr);
    const remoteMap = toMap(remoteArr);
    const ids = new Set([...localMap.keys(), ...remoteMap.keys()]);
    const result = [];

    for (const id of ids) {
      const delTs = mergedDeleted[id];
      const loc = localMap.get(id);
      const rem = remoteMap.get(id);
      const base = baseMap.get(id);

      let chosen = null;
      if (loc && rem) {
        const locTs = loc.updatedAt || "";
        const remTs = rem.updatedAt || "";
        if (locTs > remTs) chosen = loc;
        else if (remTs > locTs) chosen = rem;
        else {
          const localChanged = JSON.stringify(loc) !== JSON.stringify(base);
          chosen = localChanged ? loc : rem;
        }
      } else {
        chosen = loc || rem;
      }

      if (chosen && delTs && delTs >= (chosen.updatedAt || "")) {
        continue;
      }
      if (chosen) result.push(cloneData(chosen));
    }
    return result;
  }

  function pruneTombstones(deletedIds, nowIso) {
    const nowMs = Date.parse(nowIso) || Date.now();
    const cutoff = nowMs - TOMBSTONE_TTL_DAYS * 86400000;
    const out = {};
    for (const [id, ts] of Object.entries(deletedIds || {})) {
      const ms = Date.parse(ts);
      if (!Number.isFinite(ms) || ms >= cutoff) {
        out[id] = ts;
      }
    }
    return out;
  }

  function mergeData(base, local, remote, nowIso) {
    const ts = nowIso || new Date().toISOString();
    const b = normalizeData(base);
    const l = normalizeData(local);
    const r = normalizeData(remote);

    const mergedDeleted = {};
    for (const src of [b.deletedIds, r.deletedIds, l.deletedIds]) {
      for (const [id, dts] of Object.entries(src || {})) {
        if (!mergedDeleted[id] || dts > mergedDeleted[id]) {
          mergedDeleted[id] = dts;
        }
      }
    }

    const categories = normalizeCategories([...DEFAULT_CATEGORIES, ...r.categories, ...l.categories]);
    const meals = mergeCollection(b.meals, l.meals, r.meals, mergedDeleted);
    const pastMeals = mergeCollection(b.pastMeals, l.pastMeals, r.pastMeals, mergedDeleted);
    const pantry = mergeCollection(b.pantry, l.pantry, r.pantry, mergedDeleted);

    return {
      version: 1,
      updatedAt: ts,
      categories,
      meals,
      pastMeals,
      pantry,
      deletedIds: pruneTombstones(mergedDeleted, ts),
    };
  }

  // ---------- UTF-8 Safe Base64 / Base64URL ----------

  function bytesToBase64(bytes) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let bin = "";
    const chunk = 0x8000;
    for (let i = 0; i < u8.length; i += chunk) {
      bin += String.fromCharCode.apply(null, u8.subarray(i, i + chunk));
    }
    return btoa(bin);
  }

  function base64ToBytes(b64) {
    const clean = String(b64 || "").replace(/[\r\n\s]+/g, "");
    const bin = atob(clean);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function utf8ToBase64(str) {
    return bytesToBase64(new TextEncoder().encode(String(str)));
  }

  function base64ToUtf8(b64) {
    return new TextDecoder().decode(base64ToBytes(b64));
  }

  function bytesToBase64Url(bytes) {
    return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function base64UrlToBytes(str) {
    let s = String(str || "").replace(/-/g, "+").replace(/_/g, "/");
    while (s.length % 4 !== 0) s += "=";
    return base64ToBytes(s);
  }

  // ---------- Web Crypto Vault (PBKDF2-SHA256 600k + AES-256-GCM) ----------

  function getSubtle() {
    const c = typeof globalThis !== "undefined" ? globalThis.crypto : null;
    if (!c || !c.subtle) throw new Error("Web Crypto unavailable in this browser.");
    return c;
  }

  async function deriveAesKey(pin, salt, iterations, usages) {
    const c = getSubtle();
    const rawKey = await c.subtle.importKey(
      "raw",
      new TextEncoder().encode(String(pin)),
      "PBKDF2",
      false,
      ["deriveKey"]
    );
    return c.subtle.deriveKey(
      { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
      rawKey,
      { name: "AES-GCM", length: 256 },
      false,
      usages
    );
  }

  async function encryptVault(configObj, pin) {
    if (!pin || String(pin).length < 4) {
      throw new Error("PIN must be at least 4 characters.");
    }
    const c = getSubtle();
    const salt = new Uint8Array(16);
    const iv = new Uint8Array(12);
    c.getRandomValues(salt);
    c.getRandomValues(iv);
    const key = await deriveAesKey(pin, salt, VAULT_ITERATIONS, ["encrypt"]);
    const plaintext = new TextEncoder().encode(JSON.stringify(configObj));
    const ctBuf = await c.subtle.encrypt({ name: "AES-GCM", iv }, key, plaintext);
    return {
      v: VAULT_VERSION,
      kdf: "PBKDF2-SHA256",
      iter: VAULT_ITERATIONS,
      salt: bytesToBase64(salt),
      iv: bytesToBase64(iv),
      ct: bytesToBase64(new Uint8Array(ctBuf)),
    };
  }

  async function decryptVault(env, pin) {
    if (!env || env.v !== VAULT_VERSION || !env.salt || !env.iv || !env.ct) {
      throw new Error("Invalid vault envelope.");
    }
    const c = getSubtle();
    const salt = base64ToBytes(env.salt);
    const iv = base64ToBytes(env.iv);
    const ct = base64ToBytes(env.ct);
    const iter = Number(env.iter) || VAULT_ITERATIONS;
    const key = await deriveAesKey(pin, salt, iter, ["decrypt"]);
    const ptBuf = await c.subtle.decrypt({ name: "AES-GCM", iv }, key, ct);
    return JSON.parse(new TextDecoder().decode(ptBuf));
  }

  function packPairingEnvelope(env) {
    if (!env || env.v !== VAULT_VERSION) throw new Error("Unsupported vault version.");
    const salt = base64ToBytes(env.salt);
    const iv = base64ToBytes(env.iv);
    const ct = base64ToBytes(env.ct);
    if (salt.length !== 16 || iv.length !== 12 || ct.length < 16) {
      throw new Error("Malformed vault envelope.");
    }
    const packed = new Uint8Array(1 + 16 + 12 + ct.length);
    packed[0] = VAULT_VERSION;
    packed.set(salt, 1);
    packed.set(iv, 17);
    packed.set(ct, 29);
    return bytesToBase64Url(packed);
  }

  function unpackPairingEnvelope(b64url) {
    const bytes = base64UrlToBytes(b64url);
    if (bytes.length < 45) throw new Error("Pairing payload is too short.");
    if (bytes[0] !== VAULT_VERSION) throw new Error("Unsupported pairing version.");
    const salt = bytes.subarray(1, 17);
    const iv = bytes.subarray(17, 29);
    const ct = bytes.subarray(29);
    return {
      v: VAULT_VERSION,
      kdf: "PBKDF2-SHA256",
      iter: VAULT_ITERATIONS,
      salt: bytesToBase64(salt),
      iv: bytesToBase64(iv),
      ct: bytesToBase64(ct),
    };
  }

  return {
    DEFAULT_CATEGORIES,
    STORAGE_TYPES,
    STOCK_STATES,
    VAULT_ITERATIONS,
    VAULT_VERSION,
    todayIsoDate,
    normalizeMacros,
    calcKcalFromMacros,
    divideBatchMacros,
    formatMacroBar,
    mealFreshness,
    produceShelfLifeDays,
    produceFreshness,
    createEmptyData,
    normalizeData,
    upsertMeal,
    stepMealPortions,
    finishMeal,
    upsertPastMeal,
    restockFromPast,
    deleteMeal,
    deletePastMeal,
    cyclePantryStatus,
    upsertPantryItem,
    togglePantryItemStatus,
    deletePantryItem,
    parseBulkNames,
    bulkAddPantryItems,
    filterPantry,
    formatForAI,
    mergeData,
    bytesToBase64,
    base64ToBytes,
    utf8ToBase64,
    base64ToUtf8,
    bytesToBase64Url,
    base64UrlToBytes,
    encryptVault,
    decryptVault,
    packPairingEnvelope,
    unpackPairingEnvelope,
  };
});
