// smoke_field_rules.ts
import * as assert from "node:assert";

// smoke_field_rules_stubs/deps.mjs
function parseBannerText() {
  return null;
}
function isBannerText() {
  return false;
}
function normalizeTradToSimp(s) {
  return s;
}
function getBannerSkillCandidates() {
  return [];
}

// src/lib/visionNameGate.ts
var INVISIBLE_RE = /[\u200b-\u200d\ufeff ]/g;
var keyOf = (raw) => (raw ?? "").replace(INVISIBLE_RE, "").trim();
function registerVisionNameKey(fn) {
  keyOf = fn;
}

// src/lib/battleFieldRecognition.ts
registerVisionNameKey((raw) => normalizeTradToSimp(raw ?? "").trim());
function parseFirstInt(text) {
  if (!text) return null;
  const m = text.match(/\d+/);
  if (!m) return null;
  const v = Number.parseInt(m[0], 10);
  return Number.isFinite(v) ? v : null;
}
function parseCurrentOfPair(raw, maxAbs = 9999) {
  if (!raw) return null;
  const m = raw.match(/(\d{1,4})\s*[/／|lI:：]\s*\d{0,4}/);
  if (m) {
    const v2 = Number.parseInt(m[1], 10);
    return Number.isFinite(v2) && v2 <= maxAbs ? v2 : null;
  }
  const d = raw.match(/\d+/);
  if (!d) return null;
  if (d[0].length > 4) return null;
  const v = Number.parseInt(d[0], 10);
  return Number.isFinite(v) && v <= maxAbs ? v : null;
}
function parsePercent(text) {
  const v = parseFirstInt(text);
  return v == null ? null : Math.min(100, Math.max(0, v));
}
function parseHpPairFromDigits(raw) {
  if (!raw) return null;
  const d = raw.match(/\d+/);
  if (!d) return null;
  const s = d[0];
  if (s.length > 4 && s.length <= 8 && s.length % 2 === 0) {
    const v = Number.parseInt(s.slice(0, s.length / 2), 10);
    return Number.isFinite(v) && v <= 9999 ? v : null;
  }
  return parseCurrentOfPair(s);
}
function parseHpPairMaxFromDigits(raw) {
  if (!raw) return null;
  const d = raw.match(/\d+/);
  if (!d) return null;
  const s = d[0];
  if (s.length > 4 && s.length <= 8 && s.length % 2 === 0) {
    const v = Number.parseInt(s.slice(s.length / 2), 10);
    return Number.isFinite(v) && v <= 9999 ? v : null;
  }
  return null;
}
function parseMaxOfPair(raw, maxAbs = 9999) {
  if (!raw) return null;
  const m = raw.match(/(\d{1,4})\s*[/／|lI:：]\s*(\d{1,4})/);
  if (!m) return null;
  const v = Number.parseInt(m[2], 10);
  return Number.isFinite(v) && v <= maxAbs ? v : null;
}
function parseEnergyFromDigits(raw) {
  if (!raw) return null;
  const d = raw.match(/\d+/);
  if (!d) return null;
  const v = Number.parseInt(d[0], 10);
  return Number.isFinite(v) && v >= 0 && v <= 10 ? v : null;
}
function parseEnergyFromText(text) {
  if (!text) return null;
  const d = text.match(/\d+/);
  if (!d) return null;
  const v = Number.parseInt(d[0], 10);
  return Number.isFinite(v) && v >= 0 && v <= 99 ? v : null;
}
function nameKey(name) {
  return normalizeTradToSimp(name).trim();
}
var petNameAliasProvider = null;
function matchPetIndex(name, rosterNames) {
  if (!name) return null;
  const raw = petNameAliasProvider?.normalizeForMatch?.(name) ?? name;
  const trimmed = nameKey(raw);
  if (!trimmed) return null;
  const keys = rosterNames.map((n) => n ? nameKey(n) : "");
  const exact = keys.findIndex((n) => n !== "" && n === trimmed);
  if (exact >= 0) return exact;
  const contain = keys.findIndex((n) => n !== "" && (n.includes(trimmed) || trimmed.includes(n)));
  return contain >= 0 ? contain : null;
}
function prefixOf(scene) {
  return scene === "battle_7skills" ? { ally: "battle7_ally_", enemy: "battle7_enemy_", skill: "battle7_skill_" } : { ally: "ally_", enemy: "enemy_", skill: "skill_" };
}
function rosterToPetRefs(rosterNames) {
  return rosterNames.filter((n) => typeof n === "string" && n.trim().length > 0).map((n) => {
    const bare = n.replace(/（[^）]*）/g, "").trim();
    const aliasNames = petNameAliasProvider?.candidatesFor?.(n) ?? [];
    const cands = /* @__PURE__ */ new Set([n, ...bare && bare !== n ? [bare] : [], ...aliasNames]);
    return { name: n, candidateNames: [...cands] };
  });
}
function parseDigitPercent(raw) {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, "");
  if (!digits) return null;
  const v = Number.parseInt(digits, 10);
  if (!Number.isFinite(v) || v < 0 || v > 100) return null;
  return v;
}
function parseBannerEventsFromResults(results, scene, myRosterNames, enemyRosterNames) {
  const byRegion = new Map(results.map((r) => [r.regionId, r.recognizedText ?? ""]));
  const p = prefixOf(scene);
  const myPets = rosterToPetRefs(myRosterNames);
  const enemyPets = rosterToPetRefs(enemyRosterNames);
  const skillCandidates = getBannerSkillCandidates();
  const events = [];
  const push = (side, raw) => {
    if (!raw || !raw.trim() || !isBannerText(raw)) return;
    events.push(
      parseBannerText(
        side,
        raw,
        sidePetsOf(side, myPets, enemyPets),
        otherPetsOf(side, myPets, enemyPets),
        skillCandidates
      )
    );
  };
  push("my", byRegion.get(`${p.ally}skill_banner`));
  push("enemy", byRegion.get(`${p.enemy}skill_banner`));
  return events;
}
function detectBattleBannerFrame(results, scene) {
  const byRegion = new Map(results.map((r) => [r.regionId, r.recognizedText ?? ""]));
  const p = prefixOf(scene);
  const banner = (raw) => isBannerText(normalizeTradToSimp(raw ?? ""));
  return banner(byRegion.get(`${p.ally}skill_banner`)) || banner(byRegion.get(`${p.enemy}skill_banner`));
}
function sidePetsOf(side, myPets, enemyPets) {
  return side === "my" ? myPets : enemyPets;
}
function otherPetsOf(side, myPets, enemyPets) {
  return side === "my" ? enemyPets : myPets;
}
function parseFieldFromResults(results, opts) {
  const byRegion = new Map(results.map((r) => [r.regionId, r]));
  const p = prefixOf(opts.scene);
  const digits = opts.digitValues ?? {};
  const myName = byRegion.get(`${p.ally}pet_name`)?.matchedName ?? byRegion.get(`${p.ally}pet_name`)?.recognizedText ?? null;
  const enemyName = byRegion.get(`${p.enemy}pet_name`)?.matchedName ?? byRegion.get(`${p.enemy}pet_name`)?.recognizedText ?? null;
  const myHp = parseHpPairFromDigits(digits[`${p.ally}hp_percent`]) ?? parseCurrentOfPair(byRegion.get(`${p.ally}hp_percent`)?.recognizedText) ?? null;
  const myHpMax = parseHpPairMaxFromDigits(digits[`${p.ally}hp_percent`]) ?? parseMaxOfPair(byRegion.get(`${p.ally}hp_percent`)?.recognizedText) ?? null;
  const enemyHp = parseDigitPercent(digits[`${p.enemy}hp_percent`]) ?? parsePercent(byRegion.get(`${p.enemy}hp_percent`)?.recognizedText);
  const myEnergy = parseEnergyFromDigits(digits[`${p.ally}pet_energy`]) ?? parseEnergyFromText(byRegion.get(`${p.ally}pet_energy`)?.recognizedText) ?? null;
  const enemyEnergy = parseEnergyFromDigits(digits[`${p.enemy}pet_energy`]) ?? parseEnergyFromText(byRegion.get(`${p.enemy}pet_energy`)?.recognizedText) ?? null;
  const skillNames = [];
  const skillDamages = {};
  const maxSlot = opts.scene === "battle_7skills" ? 7 : 4;
  for (let slot = 1; slot <= maxSlot; slot++) {
    const name = byRegion.get(`${p.skill}${slot}_name`)?.recognizedText?.trim();
    if (!name) continue;
    skillNames.push(name);
    const nccDigits = digits[`${p.skill}${slot}_damage`];
    const digitDamage = nccDigits ? parseFirstInt(nccDigits) : null;
    const ocrDamage = parseFirstInt(byRegion.get(`${p.skill}${slot}_damage`)?.recognizedText);
    const damage = digitDamage ?? ocrDamage;
    if (damage != null && damage > 0) {
      skillDamages[name] = damage;
    }
  }
  return {
    myActiveIdx: matchPetIndex(myName, opts.myRosterNames ?? []),
    enemyActiveIdx: matchPetIndex(enemyName, opts.enemyRosterNames ?? []),
    myPetName: myName?.trim() || null,
    enemyPetName: enemyName?.trim() || null,
    myHp,
    myHpMax,
    enemyHpPercent: enemyHp,
    myEnergy,
    enemyEnergy,
    mySkillNames: skillNames,
    mySkillDamages: skillDamages,
    bannerEvents: parseBannerEventsFromResults(
      results,
      opts.scene,
      opts.myRosterNames ?? [],
      opts.enemyRosterNames ?? []
    ),
    isBannerFrame: detectBattleBannerFrame(results, opts.scene),
    digitValues: digits,
    sourceHash: opts.sourceHash ?? null,
    scene: opts.scene
  };
}

// smoke_field_rules.ts
assert.strictEqual(parseHpPairFromDigits("447447"), 447, "\u7B49\u4F4D\u6570\u62FC\u63A5 447447 \u2192 447/447 \u2192 \u5F53\u524D\u503C 447");
assert.strictEqual(parseHpPairFromDigits("34245"), null, "\u5947\u6570\u4F4D\uFF0834/245 \u8DE8\u6570\u91CF\u7EA7\uFF09\u62C6\u5206\u70B9\u4E0D\u660E \u2192 \u62D2\u7EDD\u56DE\u843D OCR");
assert.strictEqual(parseHpPairFromDigits("447"), 447, "\u22644 \u4F4D\u5355\u4FA7\u8BFB\u6570\uFF08\u5206\u5B50\u6982\u7387\u9AD8\uFF09\u2192 \u6CBF\u7528\u65E7\u53E3\u5F84\u63A5\u53D7");
assert.strictEqual(parseHpPairFromDigits("12345678"), 1234, "8 \u4F4D\u7B49\u5206 1234/5678 \u2192 1234");
assert.strictEqual(parseHpPairFromDigits("123456789"), null, "9 \u4F4D\u4EE5\u4E0A\u6C61\u67D3\u8FDE\u4E32 \u2192 \u62D2\u7EDD");
assert.strictEqual(parseHpPairFromDigits(void 0), null, "NCC \u7F3A\u5E2D \u2192 null\uFF08OCR \u515C\u5E95\uFF09");
assert.strictEqual(parseHpPairFromDigits("7416"), 7416, "4 \u4F4D\u8FB9\u754C\uFF08\u5355\u4FA7\u5B8C\u6574\u8BFB\u6570\uFF09\u2192 \u63A5\u53D7");
assert.strictEqual(parseEnergyFromDigits("10"), 10, "NCC \u6B63\u5E38 10");
assert.strictEqual(parseEnergyFromDigits("7"), 7, "NCC \u6B63\u5E38 7");
assert.strictEqual(parseEnergyFromDigits("0"), 0, "NCC \u6B63\u5E38 0");
assert.strictEqual(parseEnergyFromDigits("13"), null, "NCC 13\uFF08\u2605\u21921 \u524D\u7F00\u6C61\u67D3\u5BB6\u65CF\uFF09\u2192 \u62D2\u7EDD");
assert.strictEqual(parseEnergyFromDigits("44"), null, "NCC 44\uFF08\u2605/\u661F\u69FD\u6C61\u67D3\u5BB6\u65CF\uFF09\u2192 \u62D2\u7EDD");
assert.strictEqual(parseEnergyFromDigits(void 0), null, "NCC \u7F3A\u5E2D \u2192 null");
assert.strictEqual(parseEnergyFromText("\u98DF10"), 10, "OCR \u2605\u2192\u98DF \u4E0D\u6C61\u67D3\u6570\u5B57\u4E32 \u2192 10");
assert.strictEqual(parseEnergyFromText("\u4F1A10"), 10, "OCR \u2605\u2192\u4F1A \u2192 10");
assert.strictEqual(parseEnergyFromText("\u26067"), 7, "OCR \u26067 \u2192 7");
assert.strictEqual(parseEnergyFromText("11"), 11, "OCR 11\uFF08\u7528\u6237\u53E3\u5F84\uFF1A\u6781\u5C11\u6570 >10 \u771F\u5B9E\u5C40\uFF09\u2192 \u5BB9\u5FCD");
assert.strictEqual(parseEnergyFromText(""), null, "OCR \u7A7A \u2192 null");
function row(regionId, recognizedText) {
  return {
    regionId,
    regionName: regionId,
    type: "text",
    recognizedText,
    confidence: 1,
    success: true
  };
}
var r1 = parseFieldFromResults(
  [
    row("ally_hp_percent", "447/447"),
    row("ally_pet_energy", "\u98DF10"),
    row("enemy_hp_percent", "55%"),
    row("enemy_pet_energy", ""),
    row("skill_1_name", "\u6495\u54AC"),
    row("skill_1_damage", "- -"),
    row("skill_2_name", "\u706B\u82B1"),
    row("skill_2_damage", "120")
  ],
  { scene: "battle", digitValues: { ally_hp_percent: "447447", ally_pet_energy: "44", enemy_hp_percent: "55" } }
);
assert.strictEqual(r1.myHp, 447, "\u7AEF\u5230\u7AEF\uFF1ANCC \u5BF9\u534A\u62C6\u4F18\u5148\uFF0COCR \u515C\u5E95\u4E0D\u89E6\u53D1");
assert.strictEqual(r1.myEnergy, 10, "\u7AEF\u5230\u7AEF\uFF1ANCC 44 \u88AB\u62D2 \u2192 OCR\u300C\u98DF10\u300D\u515C\u5E95 \u2192 10");
assert.strictEqual(r1.enemyHpPercent, 55, "\u7AEF\u5230\u7AEF\uFF1A\u654C\u65B9 NCC 55 \u2192 55");
assert.strictEqual(r1.enemyEnergy, null, "\u7AEF\u5230\u7AEF\uFF1A\u53CC\u8DEF\u5168\u7F3A \u2192 null");
var r2 = parseFieldFromResults(
  [row("ally_hp_percent", "52/514"), row("enemy_hp_percent", "100%")],
  { scene: "battle" }
);
assert.strictEqual(r2.myHp, 52, "\u7AEF\u5230\u7AEF\uFF1A\u7EAF OCR \u8DEF\u5F84\u300C52/514\u300D\u2192 \u5F53\u524D\u503C 52");
assert.strictEqual(r2.enemyHpPercent, 100, "\u7AEF\u5230\u7AEF\uFF1A\u7EAF OCR \u8DEF\u5F84\u300C100%\u300D\u2192 100");
console.log("smoke_field_rules: 18 \u65AD\u8A00\u5168\u8FC7 \u2713");
