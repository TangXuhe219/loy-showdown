// smoke_vision_name_gate.ts
import * as assert from "node:assert";

// src/lib/visionNameGate.ts
var INVISIBLE_RE = /[\u200b-\u200d\ufeff ]/g;
var keyOf = (raw) => (raw ?? "").replace(INVISIBLE_RE, "").trim();
function normKey(raw) {
  return keyOf((raw ?? "").replace(INVISIBLE_RE, "").trim()).replace(/\s+/g, "");
}
function registerVisionNameKey(fn) {
  keyOf = fn;
}
var poolNames = [];
var poolKeys = /* @__PURE__ */ new Set();
function registerVisionNamePool(names) {
  for (const raw of names) {
    const name = (raw ?? "").trim();
    if (!name) continue;
    const key = normKey(name);
    if (!key || poolKeys.has(key)) continue;
    poolKeys.add(key);
    poolNames.push(name);
  }
}
function resetVisionNamePool() {
  poolNames = [];
  poolKeys.clear();
}
function hasVisionNamePool() {
  return poolNames.length > 0;
}
function visionNamePool() {
  return poolNames;
}
function resolveVisionName(raw, candidates) {
  const clean2 = (raw ?? "").replace(INVISIBLE_RE, "").trim();
  if (!clean2) return null;
  const key = normKey(clean2);
  if (!key) return null;
  const seenKeys = /* @__PURE__ */ new Set();
  const pool = candidates.map((n) => (n ?? "").trim()).filter((n) => {
    if (!n) return false;
    const k = normKey(n);
    if (!k || seenKeys.has(k)) return false;
    seenKeys.add(k);
    return true;
  });
  const exact = pool.find((n) => normKey(n) === key);
  if (exact) return { name: exact, corrected: exact !== raw };
  if (key.length < 3) return null;
  const near = pool.filter((n) => {
    const nk = normKey(n);
    if (nk.length !== key.length) return false;
    let diff = 0;
    for (let i = 0; i < nk.length; i += 1) {
      if (nk[i] !== key[i]) diff += 1;
      if (diff > 1) return false;
    }
    return diff === 1;
  });
  if (near.length === 1) return { name: near[0], corrected: true };
  return null;
}
function isKnownVisionName(raw) {
  const key = normKey(raw);
  return key.length > 0 && poolKeys.has(key);
}
function mentionsKnownPetName(raw) {
  const key = normKey(raw);
  if (!key) return false;
  for (const k of poolKeys) {
    if (k.length >= 2 && key.includes(k)) return true;
  }
  return false;
}
function looksLikePetNameText(text) {
  const compact = (text ?? "").replace(/\s+/g, "");
  if (compact.length < 2) return false;
  return !/[0-9A-Za-z]/.test(compact);
}
function isBattlePetNameSignal(names) {
  if (names.length === 0) return false;
  if (hasVisionNamePool()) return names.some((n) => mentionsKnownPetName(n));
  return names.every((n) => looksLikePetNameText(n));
}

// smoke_field_rules_stubs/deps.mjs
function normalizeTradToSimp(s) {
  return s;
}
function visionChainTruthTrace() {
  return null;
}

// src/lib/battleFieldRecognition.ts
registerVisionNameKey((raw) => normalizeTradToSimp(raw ?? "").trim());
function displayPetName(raw, rosterNames) {
  const text = (raw ?? "").trim();
  if (!text) return null;
  const candidates = [
    ...rosterNames.filter((n) => typeof n === "string" && n.trim().length > 0),
    ...visionNamePool()
  ];
  return resolveVisionName(text, candidates)?.name ?? null;
}
function fieldToBattleStateJson(result, myRosterNames, turn, enemyRosterNames) {
  const myName = (result.myActiveIdx != null ? myRosterNames?.[result.myActiveIdx] : void 0) ?? displayPetName(result.myPetName, myRosterNames ?? []) ?? void 0;
  const enemyName = displayPetName(result.enemyPetName, enemyRosterNames ?? []);
  return JSON.stringify({
    phase: "battle",
    source: "field_recognition",
    ...typeof turn === "number" ? { turn } : {},
    ...myName ? { my_name: myName } : {},
    ...result.myHp != null ? { my_hp: result.myHp } : {},
    ...result.myEnergy != null ? { my_energy: result.myEnergy } : {},
    ...enemyName ? { enemy_name: enemyName } : {},
    ...result.enemyHpPercent != null ? { enemy_hp_percent: result.enemyHpPercent } : {},
    ...result.enemyEnergy != null ? { enemy_energy: result.enemyEnergy } : {},
    ...visionChainTruthTrace()
  });
}

// smoke_vision_name_gate.ts
registerVisionNamePool(["\u9668\u661F\u866B", "\u51E1\u9E70", "\u5723\u7FBD\u7FFC\u738B"]);
assert.deepStrictEqual(
  resolveVisionName("\u9668\u661F\u866B", ["\u9668\u661F\u866B", "\u51E1\u9E70"]),
  { name: "\u9668\u661F\u866B", corrected: false },
  "\u5B8C\u5168\u4E00\u81F4 \u2192 \u91C7\u4FE1"
);
assert.deepStrictEqual(
  resolveVisionName("\u51E1\u9E70", ["\u51E1\u9E70"]),
  { name: "\u51E1\u9E70", corrected: false },
  "\u77ED\u540D\u5B8C\u5168\u4E00\u81F4\u4E5F\u91C7\u4FE1\uFF08\u53EA\u6709\u7EA0\u9519\u53D7\u957F\u5EA6\u9650\u5236\uFF09"
);
assert.strictEqual(resolveVisionName("\u51E1\u97F3", ["\u51E1\u9E70"]), null, "2 \u5B57\u540D\u4E0D\u505A\u7F16\u8F91\u8DDD\u79BB\u7EA0\u9519\uFF08\u77ED\u540D\u4E0D\u7EA0\uFF09");
assert.deepStrictEqual(
  resolveVisionName("\u9668\u661F\u534A", ["\u9668\u661F\u866B"]),
  { name: "\u9668\u661F\u866B", corrected: true },
  "3 \u5B57\u540C\u957F\u7F16\u8F91\u8DDD\u79BB 1 \u2192 \u7EA0\u9519\u91C7\u4FE1"
);
assert.deepStrictEqual(
  resolveVisionName("\u5723\u7FBD\u7FFC\u738B", ["\u5723\u7FBD\u7FFC\u4E3B"]),
  { name: "\u5723\u7FBD\u7FFC\u4E3B", corrected: true },
  "\u540C\u957F\u7F16\u8F91\u8DDD\u79BB 1\u3001\u957F\u5EA6 \u22653 \u2192 \u7EA0\u9519\u91C7\u4FE1"
);
assert.strictEqual(resolveVisionName("\u5723\u7FBD\u5E7B\u738B", ["\u5723\u7FBD\u7FFC\u4E3B"]), null, "\u7F16\u8F91\u8DDD\u79BB 2 \u2192 \u62D2\u6536");
assert.strictEqual(resolveVisionName("\u753B\u9762", ["\u9668\u661F\u866B", "\u51E1\u9E70"]), null, "\u95ED\u96C6\u5916\u7684 UI \u6587\u672C\u300C\u753B\u9762\u300D\u2192 \u62D2\u6536");
assert.strictEqual(resolveVisionName("\u4E09", ["\u9668\u661F\u866B", "\u51E1\u9E70"]), null, "\u5355\u5B57\u6B8B\u7247\u300C\u4E09\u300D\u2192 \u62D2\u6536\uFF08\u957F\u5EA6 1\uFF09");
assert.strictEqual(resolveVisionName("\u9668\u661F\u866B", []), null, "\u5019\u9009\u4E3A\u7A7A \u2192 \u62D2\u6536\uFF08\u4E0D\u731C\uFF0CL1-019\uFF09");
assert.strictEqual(resolveVisionName("   ", ["\u9668\u661F\u866B"]), null, "\u7A7A\u767D \u2192 \u62D2\u6536");
assert.strictEqual(isKnownVisionName("\u51E1\u9E70"), true, "\u6C60\u5185\u540D\u5B57 \u2192 known");
assert.strictEqual(isKnownVisionName("\u753B\u9762"), false, "\u6C60\u5916\u6587\u672C \u2192 \u975E known");
function field(over = {}) {
  return {
    myActiveIdx: null,
    enemyActiveIdx: null,
    myPetName: "\u753B\u9762",
    enemyPetName: "\u4E09",
    myHp: 0,
    myHpMax: 0,
    enemyHpPercent: 0,
    myEnergy: null,
    enemyEnergy: null,
    mySkillNames: [],
    mySkillDamages: {},
    bannerEvents: [],
    isBannerFrame: false,
    digitValues: {},
    sourceHash: null,
    scene: "battle",
    ...over
  };
}
var dirty = JSON.parse(fieldToBattleStateJson(field()));
assert.strictEqual("my_name" in dirty, false, "\u95ED\u96C6\u5916 OCR\u300C\u753B\u9762\u300D\u4E0D\u5F97\u4F5C\u4E3A my_name \u4E0A\u5361");
assert.strictEqual("enemy_name" in dirty, false, "\u95ED\u96C6\u5916 OCR\u300C\u4E09\u300D\u4E0D\u5F97\u4F5C\u4E3A enemy_name \u4E0A\u5361");
var clean = JSON.parse(
  fieldToBattleStateJson(field({ myPetName: "\u9668\u661F\u866B", enemyPetName: "\u51E1\u9E70" }))
);
assert.strictEqual(clean.my_name, "\u9668\u661F\u866B", "\u95ED\u96C6\u5185\u6211\u65B9\u540D\u6B63\u5E38\u4E0A\u5361");
assert.strictEqual(clean.enemy_name, "\u51E1\u9E70", "\u95ED\u96C6\u5185\u654C\u65B9\u540D\u6B63\u5E38\u4E0A\u5361");
var fromRoster = JSON.parse(
  fieldToBattleStateJson(field({ myActiveIdx: 1, myPetName: "\u753B\u9762" }), ["\u9668\u661F\u866B", "\u5723\u7FBD\u7FFC\u738B"])
);
assert.strictEqual(fromRoster.my_name, "\u5723\u7FBD\u7FFC\u738B", "myActiveIdx \u547D\u4E2D\u540D\u5355 \u2192 \u7528\u540D\u5355\u540D\uFF08\u8986\u76D6\u810F OCR\uFF09");
var enemyRoster = JSON.parse(
  fieldToBattleStateJson(field({ enemyPetName: "\u9668\u661F\u534A" }), void 0, void 0, [null, "\u9668\u661F\u866B"])
);
assert.strictEqual(enemyRoster.enemy_name, "\u9668\u661F\u866B", "\u654C\u65B9 OCR \u6B8B\u4E32\u7ECF\u540D\u5355\u95ED\u96C6\u7EA0\u6B63\u540E\u4E0A\u5361");
assert.strictEqual(isBattlePetNameSignal(["\u753B\u9762", "\u4E09"]), false, "\u300C\u753B\u9762 + \u4E09\u300D\u4E0D\u518D\u662F combat \u540D\u5B57\u4FE1\u53F7");
assert.strictEqual(isBattlePetNameSignal(["\u9668\u661F\u866B", "\u4E09"]), true, "\u5355\u4FA7\u771F\u540D\u8DB3\u591F\uFF08\u53E6\u4E00\u4FA7\u8BEF\u8BFB\u4E0D\u5426\u51B3\u6574\u5E27\uFF09");
assert.strictEqual(isBattlePetNameSignal(["\u9668\u661F\u866B", "\u51E1\u9E70"]), true, "\u771F\u540D\u5BF9\u653E\u884C");
assert.strictEqual(isBattlePetNameSignal(["\u9668\u661F\u866B", "\u67D0\u65B0\u7CBE\u7075"]), true, "\u81F3\u5C11\u4E00\u4FA7\u95ED\u96C6\u547D\u4E2D\u5373\u653E\u884C\uFF08\u53CC\u8BEF\u8BFB\u4EA4\u7ED9\u6280\u80FD\u680F\u5224\u636E\uFF09");
assert.strictEqual(isBattlePetNameSignal(["\u753B\u9762", "\u754C\u9762"]), false, "\u4E24\u4FA7\u90FD\u95ED\u96C6\u5916 \u2192 \u5426\u51B3");
assert.strictEqual(
  isBattlePetNameSignal(["60\u7EA7 \u9668\u661F\u866B", "\u51E1\u9E70"]),
  true,
  "\u540D\u5B57\u6846\u6DF7\u8BFB\u7B49\u7EA7\u6570\u5B57\u4E0D\u5F71\u54CD\u5224\u5B9A\uFF08\u5305\u542B\u53E3\u5F84\uFF09"
);
resetVisionNamePool();
assert.strictEqual(isBattlePetNameSignal(["\u9668\u661F\u866B", "\u51E1\u9E70"]), true, "\u6C60\u7A7A\u65F6\u7ED3\u6784\u5224\u636E\u653E\u884C\u771F\u540D\u5B57");
assert.strictEqual(isBattlePetNameSignal(["\u753B\u9762", "\u4E09"]), false, "\u6C60\u7A7A\u65F6\u5355\u5B57\u4ECD\u88AB\u7ED3\u6784\u5224\u636E\u6321\u6389");
var noPool = JSON.parse(fieldToBattleStateJson(field({ myPetName: "\u9668\u661F\u866B", enemyPetName: "\u51E1\u9E70" })));
assert.strictEqual("my_name" in noPool, false, "\u6C60\u7A7A + \u65E0\u540D\u5355 \u21D2 \u663E\u793A\u540D\u4E0D\u4E0A\u5361\uFF08\u4E0D\u731C\uFF09");
console.log("smoke_vision_name_gate: all assertions passed");
