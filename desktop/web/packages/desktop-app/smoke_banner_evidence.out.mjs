// smoke_banner_evidence.ts
import * as assert from "node:assert";

// src/lib/bannerEvidence.ts
var TAIL_MAX = 24;
var TRAILING_JUNK = /* @__PURE__ */ new Set(["\uFF01", "!", "\u3002", "\uFF0C", ",", "\u3001", " ", "\u3000", "~", "\uFF5E", "\u2026"]);
function extractCastTail(text) {
  const t = (text ?? "").trim();
  const marker = t.lastIndexOf("\u4F7F\u51FA\u4E86");
  if (marker < 0) return null;
  let tail = t.slice(marker + 3).trim();
  while (tail.length > 0 && TRAILING_JUNK.has(tail[tail.length - 1])) {
    tail = tail.slice(0, -1);
  }
  if (tail.length === 0) return null;
  return tail.slice(0, TAIL_MAX);
}
var current = null;
function noteBannerEvidence(raw, matchedName, now = Date.now()) {
  const tail = extractCastTail(raw);
  if (tail === null) return null;
  current = { name: matchedName ?? "", tail, raw: (raw ?? "").trim(), at: now };
  return current;
}
function getBannerEvidence(ttlMs = 6e3, now = Date.now()) {
  if (!current) return null;
  if (now - current.at > ttlMs) return null;
  return current;
}
function getUnmatchedBannerEvidence(ttlMs = 6e3, now = Date.now()) {
  const ev = getBannerEvidence(ttlMs, now);
  return ev !== null && ev.name === "" ? ev : null;
}
function resetBannerEvidence() {
  current = null;
}
function peekBannerEvidence() {
  return current;
}

// smoke_banner_evidence.ts
assert.equal(extractCastTail("\u5148\u8DDD\u7684\u52A0\u6CB9\u87F9\u4F7F\u51FA\u4E86\u67034\u52A0\u6CB9\uFF01"), "\u67034\u52A0\u6CB9");
assert.equal(extractCastTail("\u5148\u8BC1\u7684\u52A0\u6CB9\u87F9\u4F7F\u51FA\u4E86\u67094\u52A0\u6CB9"), "\u67094\u52A0\u6CB9");
assert.equal(extractCastTail("\u5148\u6CE5\u7684\u52A0\u6CB9\u87F9\u4F7F\u51FA\u4E86\u542B4\u52A0\u6CB9\uFF01"), "\u542B4\u52A0\u6CB9");
assert.equal(extractCastTail("  \u67D0\u5BA0\u4F7F\u51FA\u4E86\u866B\u7ED3\u9635\uFF01\uFF01\uFF01\u3002  "), "\u866B\u7ED3\u9635");
assert.equal(extractCastTail("\u4F7F\u51FA\u4E86\u7532 \u67D0\u5BA0\u4F7F\u51FA\u4E86\u4E59"), "\u4E59");
assert.equal(extractCastTail("\u52A0\u6CB9\u87F9\u529B\u7AED"), null);
assert.equal(extractCastTail("\u67D0\u5BA0\u4F7F\u51FA\u4E86"), null);
assert.equal(extractCastTail(""), null);
assert.equal(extractCastTail("\u67D0\u5BA0\u4F7F\u51FA\u4E86" + "\u5B57".repeat(40))?.length, 24);
resetBannerEvidence();
assert.equal(getBannerEvidence(), null);
noteBannerEvidence("\u5148\u8DDD\u7684\u52A0\u6CB9\u87F9\u4F7F\u51FA\u4E86\u67034\u52A0\u6CB9\uFF01", "", 1e3);
var unmatched = peekBannerEvidence();
assert.ok(unmatched !== null);
assert.equal(unmatched.name, "");
assert.equal(unmatched.tail, "\u67034\u52A0\u6CB9");
assert.equal(unmatched.raw, "\u5148\u8DDD\u7684\u52A0\u6CB9\u87F9\u4F7F\u51FA\u4E86\u67034\u52A0\u6CB9\uFF01");
assert.equal(getUnmatchedBannerEvidence(6e3, 1500)?.tail, "\u67034\u52A0\u6CB9");
assert.equal(getBannerEvidence(6e3, 1500)?.name, "");
noteBannerEvidence("\u67D0\u5BA0\u4F7F\u51FA\u4E86\u6C34\u6CE1\u76FE", "\u6C34\u6CE1\u76FE", 2e3);
assert.equal(getBannerEvidence(6e3, 2500)?.name, "\u6C34\u6CE1\u76FE");
assert.equal(getUnmatchedBannerEvidence(6e3, 2500), null);
assert.equal(getBannerEvidence(6e3, 2e3 + 6001), null);
assert.equal(getBannerEvidence(6e3, 2e3 + 6e3)?.name, "\u6C34\u6CE1\u76FE");
noteBannerEvidence("\u5B8C\u5168\u65E0\u5173\u7684\u6587\u672C", "", 3e3);
assert.equal(getBannerEvidence(6e3, 3e3)?.name, "\u6C34\u6CE1\u76FE");
resetBannerEvidence();
assert.equal(peekBannerEvidence(), null);
assert.equal(getUnmatchedBannerEvidence(6e3, 1e3), null);
console.log("smoke_banner_evidence: all assertions passed");
