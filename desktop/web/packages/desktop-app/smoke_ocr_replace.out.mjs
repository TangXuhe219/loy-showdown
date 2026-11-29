// smoke_ocr_replace.ts
import * as assert from "node:assert";

// src/lib/bannerOcrReplace.ts
var BANNER_OCR_REPLACE = [
  // 召X了 → 召唤了（召晚了88/召映了65/召酸了24/召膜了18/召模了5/召換了5/召暖了3/…）。
  // 繁体「召喚了」同规则吸收（喚≠唤 → 中间字被 [^了] 吃掉后归一）。(?!唤) 防已正确文本自激。
  [/召(?!唤)[^了]了/g, "\u53EC\u5524\u4E86"],
  // 使使出了 → 使出了（叠字 5 例）。须在「便出了」规则前：防 使便出了 被中间态改写。
  [/使使出了/g, "\u4F7F\u51FA\u4E86"],
  // 使便出了 → 使出了（ADR-012 §3.2 既有规则并入本表）。
  [/使便出了/g, "\u4F7F\u51FA\u4E86"],
  // 便出了 → 使出了（同上）。
  [/便出了/g, "\u4F7F\u51FA\u4E86"],
  // (?<!使)出了(星级前缀紧随) → 使出了：「武者鸡出了食3回照」= 使字丢失且段内星级前缀
  // 紧随（食/會/★等，与 battleBannerParser.STAR_PREFIX 同字符类），确定是技能句位置。
  // 约束星级前缀才替换 = 不误伤正文里的普通「出了」；(?<!使) 防幂等自激。
  [/(?<!使)出了(?=\s*[★食☆*冷會ォ])/g, "\u4F7F\u51FA\u4E86"]
];
function applyBannerOcrReplace(text) {
  let out = text;
  for (const [re, to] of BANNER_OCR_REPLACE) {
    out = out.replace(re, to);
  }
  return out;
}

// src/lib/bannerFuzzyAlign.ts
var ALIGN_THRESHOLD = 0.55;
var RUNNER_UP_GAP = 0.15;
function levenshtein(a, b) {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
    prev = cur;
  }
  return prev[b.length];
}
function charCoverage(segment, candidate) {
  const cs = new Set(candidate);
  if (cs.size === 0) return 0;
  const ss = new Set(segment);
  let hit = 0;
  for (const ch of cs) if (ss.has(ch)) hit += 1;
  return hit / cs.size;
}
function score(segment, candidate) {
  const s = segment.trim();
  const c = candidate.trim();
  if (!s || !c) return 0;
  if (s.length < 2) return 0;
  if (s.includes(c)) return 1;
  if (c.includes(s) && s.length >= 3) return 1;
  const cov = charCoverage(s, c);
  const lev = 1 - levenshtein(s, c) / Math.max(s.length, c.length);
  return 0.6 * cov + 0.4 * lev;
}
function fuzzyMatchBest(segment, candidates) {
  const uniq = [...new Set(candidates.map((c) => c.trim()).filter(Boolean))];
  if (uniq.length === 0 || !segment.trim()) return null;
  let best = null;
  let runnerUp = 0;
  for (const c of uniq) {
    const s = score(segment, c);
    if (best == null || s > best.s) {
      if (best != null) runnerUp = best.s;
      best = { name: c, s };
    } else if (s > runnerUp) {
      runnerUp = s;
    }
  }
  if (!best || best.s < ALIGN_THRESHOLD) return null;
  if (uniq.length > 1 && best.s - runnerUp < RUNNER_UP_GAP) return null;
  return { name: best.name, confidence: Math.round(best.s * 100) / 100 };
}

// src/lib/battleBannerParser.ts
var SKILL_MARKER = "\u4F7F\u51FA\u4E86";
var SUMMON_MARKER = "\u53EC\u5524\u4E86";
var FAINT_MARKER = "\u529B\u7AED";
var COUNTER_MARKER = "\u5E94\u5BF9";
var BANNER_MARKERS = [SKILL_MARKER, SUMMON_MARKER, "\u7279\u6027", "\u529B\u7AED", "\u9003\u8DD1", "\u6295\u964D"];
var STAR_PREFIX = /^\s*[★食☆*冷會ォ]\s*(\d+)/;
function isBannerText(raw) {
  if (!raw) return false;
  const text = applyBannerOcrReplace(raw);
  return BANNER_MARKERS.some((m) => text.includes(m));
}
function parseBannerText(side, raw, sidePets, otherPets, skillCandidates = []) {
  for (const line of splitLines(raw)) {
    const event = parseBannerLine(side, line, sidePets, otherPets, skillCandidates);
    if (event.type !== "unknown" || !event.droppedAsNoise) return event;
  }
  return { type: "unknown", side, raw, droppedAsNoise: true };
}
function parseBannerLine(side, raw, sidePets, otherPets, skillCandidates) {
  const text = normalize(raw);
  if (!text) return { type: "unknown", side, raw, droppedAsNoise: true };
  if (!BANNER_MARKERS.some((m) => text.includes(m))) {
    return { type: "unknown", side, raw, droppedAsNoise: true };
  }
  if (text.includes("\u5BF9\u624B") && (text.includes("\u9003\u8DD1") || text.includes("\u6295\u964D"))) {
    return { type: "surrender", side, raw };
  }
  const traitMatch = text.match(/^特性[:：]\s*(.+)$/);
  if (traitMatch) {
    const traitName = traitMatch[1].trim();
    return { type: "trait", side, raw, traitName: traitName || null };
  }
  const skillIdx = text.indexOf(SKILL_MARKER);
  if (skillIdx >= 0) {
    const before = text.slice(0, skillIdx).trim();
    const [star, rest] = stripStarPrefix(text.slice(skillIdx + SKILL_MARKER.length));
    const segs = rest.split("!").map((s) => s.trim().replace(/[。.]$/g, "")).filter((s) => s.length > 0);
    const isCounter = segs[0] === COUNTER_MARKER;
    const skillNameRaw = [...segs].reverse().find((s) => s !== COUNTER_MARKER) || null;
    const skillName = alignSkillName(skillNameRaw, skillCandidates);
    return {
      type: "use_skill",
      side,
      raw,
      pet: resolvePet(before, sidePets, otherPets),
      star,
      skillName,
      isCounter
    };
  }
  const summonIdx = text.indexOf(SUMMON_MARKER);
  if (summonIdx >= 0) {
    const player = text.slice(0, summonIdx).trim();
    const petText = text.slice(summonIdx + SUMMON_MARKER.length).replace(/[!！。.]+$/g, "");
    return {
      type: "switch",
      side,
      raw,
      player: player || null,
      pet: resolvePet(petText, sidePets, otherPets)
    };
  }
  const faintIdx = text.indexOf(FAINT_MARKER);
  if (faintIdx > 0) {
    const subject = text.slice(0, faintIdx).replace(/[，,、\s]+$/g, "").trim();
    const pet = resolveAmong(subject, sidePets) ?? resolveAmong(subject, otherPets);
    return {
      type: "faint",
      side: resolveAmong(subject, sidePets) ? side : resolveAmong(subject, otherPets) ? otherSideOf(side) : side,
      raw,
      pet
    };
  }
  return { type: "unknown", side, raw, droppedAsNoise: false };
}
function otherSideOf(side) {
  return side === "my" ? "enemy" : "my";
}
function resolvePet(nameText, sidePets, otherPets) {
  if (!nameText) return null;
  return resolveAmong(nameText, sidePets) ?? resolveAmong(nameText, otherPets);
}
function resolveAmong(nameText, pets2) {
  let best = null;
  for (const pet of pets2) {
    for (const name of pet.candidateNames) {
      const kind = matchScore(nameText, name);
      if (kind == null) continue;
      if (!best || kind > best.kind || kind === best.kind && name.length > best.nameLen) {
        best = { kind, nameLen: name.length, pet };
      }
    }
  }
  if (best) return best.pet;
  const candidates = pets2.flatMap((p) => p.candidateNames);
  const hit = fuzzyMatchBest(nameText, candidates);
  if (!hit) return null;
  return pets2.find((p) => p.candidateNames.includes(hit.name)) ?? null;
}
function alignSkillName(raw, candidates) {
  if (!raw) return null;
  if (candidates.length === 0 || candidates.includes(raw)) return raw;
  return fuzzyMatchBest(raw, candidates)?.name ?? raw;
}
function matchScore(nameText, candidate) {
  if (!candidate.trim() || nameText.length < candidate.length) return null;
  if (nameText.endsWith(candidate)) return 2;
  if (candidate.length < 2) return null;
  return levenshteinAtMost1(nameText.slice(-candidate.length), candidate) ? 1 : null;
}
function levenshteinAtMost1(a, b) {
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (long.length - short.length > 1) return false;
  if (long.length === short.length) {
    let diff = 0;
    for (let i2 = 0; i2 < short.length; i2++) {
      if (short[i2] !== long[i2] && ++diff > 1) return false;
    }
    return true;
  }
  let i = 0;
  let j = 0;
  let skip = 0;
  while (i < short.length && j < long.length) {
    if (short[i] === long[j]) {
      i++;
      j++;
    } else {
      skip++;
      j++;
      if (skip > 1) return false;
    }
  }
  return true;
}
function stripStarPrefix(text) {
  const m = text.match(STAR_PREFIX);
  if (!m) return [null, text];
  const star = Number.parseInt(m[1], 10);
  return [Number.isFinite(star) ? star : null, text.slice(m[0].length)];
}
function splitLines(raw) {
  return raw.split(/\n|\r/).map((s) => s.trim()).filter((s) => s.length > 0);
}
function normalize(text) {
  return applyBannerOcrReplace(text.replace(/[\s ]+/g, " ").trim().replace(/！/g, "!"));
}

// smoke_ocr_replace.ts
assert.equal(applyBannerOcrReplace("\u68D2\u68D2\u7CD6\u5473\u732B\u8C93\u53EC\u665A\u4E86\u5B8C\u7F8E\u7684\u5730\u7532\u866B\uFF01"), "\u68D2\u68D2\u7CD6\u5473\u732B\u8C93\u53EC\u5524\u4E86\u5B8C\u7F8E\u7684\u5730\u7532\u866B\uFF01");
assert.equal(applyBannerOcrReplace("\u68D2\u68D2\u7CD6\u5473\u83C7\u53EC\u6620\u4E86\u5B8C\u5173\u7684\u5730\u7532\u866B\uFF01"), "\u68D2\u68D2\u7CD6\u5473\u83C7\u53EC\u5524\u4E86\u5B8C\u5173\u7684\u5730\u7532\u866B\uFF01");
assert.equal(applyBannerOcrReplace("XX\u53EC\u9178\u4E86YY"), "XX\u53EC\u5524\u4E86YY");
assert.equal(applyBannerOcrReplace("XX\u53EC\u819C\u4E86YY"), "XX\u53EC\u5524\u4E86YY");
assert.equal(applyBannerOcrReplace("XX\u53EC\u63DB\u4E86YY"), "XX\u53EC\u5524\u4E86YY");
assert.equal(applyBannerOcrReplace("\u5BA0\u7269\u76EE\u7684\u6076\u7EA2\u94B4\u4F7F\u4F7F\u51FA\u4E86\u866B\u5E02\uFF01"), "\u5BA0\u7269\u76EE\u7684\u6076\u7EA2\u94B4\u4F7F\u51FA\u4E86\u866B\u5E02\uFF01");
assert.equal(applyBannerOcrReplace("XX\u4F7F\u4FBF\u51FA\u4E86YY"), "XX\u4F7F\u51FA\u4E86YY");
assert.equal(applyBannerOcrReplace("XX\u4FBF\u51FA\u4E86YY"), "XX\u4F7F\u51FA\u4E86YY");
assert.equal(applyBannerOcrReplace("\u6B66\u8005\u9E21\u51FA\u4E86\u98DF3\u56DE\u7167"), "\u6B66\u8005\u9E21\u4F7F\u51FA\u4E86\u98DF3\u56DE\u7167");
assert.equal(applyBannerOcrReplace("\u6B66\u8005\u9E21\u51FA\u4E86\u67032\u5E94\u5BF9!\u866B\u7ED3\u9635!"), "\u6B66\u8005\u9E21\u4F7F\u51FA\u4E86\u67032\u5E94\u5BF9!\u866B\u7ED3\u9635!");
assert.equal(applyBannerOcrReplace("\u5B8C\u7F8E\u7684\u53EC\u5524\u4E86\u5E7B\u5F71\u7075\u83C7\uFF01"), "\u5B8C\u7F8E\u7684\u53EC\u5524\u4E86\u5E7B\u5F71\u7075\u83C7\uFF01");
assert.equal(applyBannerOcrReplace("\u4ED6\u8D70\u51FA\u4E86\u623F\u95F4"), "\u4ED6\u8D70\u51FA\u4E86\u623F\u95F4");
assert.equal(applyBannerOcrReplace("\u4F7F\u51FA\u4E86\u529B\u91CF\u589E\u6548"), "\u4F7F\u51FA\u4E86\u529B\u91CF\u589E\u6548");
for (const sample of [
  "\u68D2\u68D2\u7CD6\u5473\u732B\u8C93\u53EC\u665A\u4E86\u5B8C\u7F8E\u7684\u5730\u7532\u866B\uFF01",
  "\u6B66\u8005\u9E21\u51FA\u4E86\u98DF3\u56DE\u7167",
  "\u5BA0\u7269\u76EE\u7684\u6076\u7EA2\u94B4\u4F7F\u4F7F\u51FA\u4E86\u866B\u5E02\uFF01",
  "XX\u53EC\u559A\u4E86YY",
  "\u5B8C\u5168\u4E0D\u76F8\u5173\u7684\u6587\u672C"
]) {
  const once = applyBannerOcrReplace(sample);
  assert.equal(applyBannerOcrReplace(once), once, `\u5E42\u7B49\u5931\u8D25: ${sample}`);
}
console.log(`[1] \u89C4\u5219\u8868 ${BANNER_OCR_REPLACE.length} \u6761 + \u5E42\u7B49 \u2713`);
assert.equal(isBannerText("\u68D2\u68D2\u7CD6\u5473\u732B\u8C93\u53EC\u665A\u4E86\u5B8C\u7F8E\u7684\u5730\u7532\u866B\uFF01"), true, "\u53EC\u665A\u4E86 \u95E8\u63A7\u4E0D\u8FC7\u8868 = \u6362\u4EBA\u6574\u6761\u4E22\u5931");
assert.equal(isBannerText("\u6B66\u8005\u9E21\u51FA\u4E86\u98DF3\u56DE\u7167\uFF01"), true, "\u4F7F\u5B57\u4E22\u5931 \u95E8\u63A7\u4E0D\u8FC7\u8868 = \u6280\u80FD\u6574\u6761\u4E22\u5931");
assert.equal(isBannerText("\u968F\u4FBF\u4E00\u53E5\u6CA1\u6709\u6807\u8BB0\u7684\u8BDD"), false);
var pets = [
  { name: "\u5730\u7532\u866B", candidateNames: ["\u5730\u7532\u866B"] },
  { name: "\u56DE\u7167", candidateNames: ["\u56DE\u7167"] }
];
var sw = parseBannerText("my", "\u68D2\u68D2\u7CD6\u5473\u732B\u8C93\u53EC\u665A\u4E86\u5B8C\u7F8E\u7684\u5730\u7532\u866B\uFF01", pets, []);
assert.equal(sw.type, "switch", `\u53EC\u665A\u4E86 \u5E94\u89E3\u6790\u4E3A switch\uFF0C\u5F97 ${sw.type}`);
if (sw.type === "switch") assert.equal(sw.pet?.name, "\u5730\u7532\u866B");
var sk = parseBannerText("my", "\u6B66\u8005\u9E21\u51FA\u4E86\u98DF3\u56DE\u7167\uFF01", pets, [], ["\u56DE\u7167"]);
assert.equal(sk.type, "use_skill", `\u4F7F\u5B57\u4E22\u5931 \u5E94\u89E3\u6790\u4E3A use_skill\uFF0C\u5F97 ${sk.type}`);
if (sk.type === "use_skill") {
  assert.equal(sk.star, 3);
  assert.equal(sk.skillName, "\u56DE\u7167");
}
console.log("[2] \u95E8\u63A7+\u89E3\u6790\u8FC7\u8868\u8054\u52A8 \u2713");
console.log("smoke_ocr_replace: ALL PASS");
