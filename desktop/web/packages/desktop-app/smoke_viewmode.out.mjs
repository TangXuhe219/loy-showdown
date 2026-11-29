// src/lib/assistantViewMode.ts
var state = {
  epochHighWater: 0,
  epochAtBattleStart: 0,
  saw0x130b: false,
  roundsClosed: 0,
  identityVerdict: null,
  override: null,
  locked: false,
  saw0x3bc: false,
  pending3xbcFromEpoch: false,
  stickyParticipate: false
};
function noteEpochForViewMode(epoch) {
  if (Number.isFinite(epoch) && epoch > state.epochHighWater) {
    state.pending3xbcFromEpoch = true;
    state.epochHighWater = Math.floor(epoch);
    state.stickyParticipate = true;
  }
}
function noteEvidence0x130b() {
  state.saw0x130b = true;
  state.stickyParticipate = true;
}
function noteRoundClosed() {
  state.roundsClosed += 1;
}
function noteIdentityVerdict(mode) {
  if (mode === "unknown") return;
  state.identityVerdict = mode;
}
function getIdentityVerdict() {
  return state.identityVerdict;
}
function getViewMode() {
  if (state.locked && state.override) return state.override;
  if (state.stickyParticipate || state.saw0x130b || state.saw0x3bc || state.epochHighWater > state.epochAtBattleStart) {
    return "participate";
  }
  if (state.identityVerdict) return state.identityVerdict;
  if (state.roundsClosed >= 2) return "spectate";
  return "unknown";
}
function getViewModeOverride() {
  return state.locked ? state.override : null;
}
function applyViewModeOverride(action) {
  if (action === "auto") {
    state.locked = false;
    state.override = null;
  } else {
    state.locked = true;
    state.override = action;
  }
  return getViewMode();
}
function viewModeEvidenceDigest() {
  return `mode=${getViewMode()} epoch=${state.epochAtBattleStart}\u2192${state.epochHighWater} 0x130b=${state.saw0x130b ? 1 : 0} identity=${state.identityVerdict ?? "-"} roundsClosed=${state.roundsClosed} override=${state.locked ? state.override : "-"} saw3bc=${state.saw0x3bc ? 1 : 0} sticky=${state.stickyParticipate ? 1 : 0}`;
}
function resetViewModeForNewBattle() {
  state.saw0x3bc = state.pending3xbcFromEpoch;
  state.stickyParticipate = state.saw0x3bc;
  state.pending3xbcFromEpoch = false;
  state.epochAtBattleStart = state.epochHighWater;
  state.saw0x130b = false;
  state.identityVerdict = null;
  state.roundsClosed = 0;
  state.override = null;
  state.locked = false;
}

// smoke_viewmode.ts
var pass = 0;
var fail = 0;
function ok(name, cond) {
  if (cond) {
    pass += 1;
    console.log(`  ok ${name}`);
  } else {
    fail += 1;
    console.log(`FAIL ${name}`);
  }
}
resetViewModeForNewBattle();
ok("\u51B7\u542F\u52A8 unknown", getViewMode() === "unknown");
noteEpochForViewMode(5);
resetViewModeForNewBattle();
ok("\u590D\u4F4D\u540E 0x3bc \u8BC1\u636E\u8F6C\u5316 \u21D2 participate\uFF08\u57FA\u7EBF\u62AC\u5230\u9AD8\u6C34\u4F4D\uFF0C\u8BC1\u636E\u968F\u5C40\u4FDD\u7559\uFF09", getViewMode() === "participate");
noteEpochForViewMode(6);
ok("\u7EAA\u5143\u8D85\u57FA\u7EBF \u21D2 participate\uFF080x3bc \u8BC1\u636E\uFF09", getViewMode() === "participate");
resetViewModeForNewBattle();
resetViewModeForNewBattle();
ok("\u590D\u4F4D\u540E\u540C\u7EAA\u5143 \u21D2 unknown\uFF08\u4E0D\u6B8B\u7559\u4E0A\u5C40\u8BC1\u636E\uFF09", getViewMode() === "unknown");
noteEpochForViewMode(6);
ok("\u540C\u7EAA\u5143\u91CD\u62A5\u4E0D\u4EA7\u751F\u8BC1\u636E", getViewMode() === "unknown");
noteEvidence0x130b();
ok("0x130b \u21D2 participate", getViewMode() === "participate");
resetViewModeForNewBattle();
ok("\u590D\u4F4D\u6E05 0x130b", getViewMode() === "unknown");
noteRoundClosed();
ok("\u6536\u675F 1 \u6B21 \u21D2 \u4ECD unknown", getViewMode() === "unknown");
noteRoundClosed();
ok("\u6536\u675F 2 \u6B21 \u21D2 spectate", getViewMode() === "spectate");
noteEvidence0x130b();
ok("spectate \u4E0B 0x130b \u540E\u5230 \u21D2 \u5347 participate", getViewMode() === "participate");
applyViewModeOverride("spectate");
ok("\u624B\u52A8\u9501 spectate \u21D2 \u76D6\u8FC7 0x130b \u8BC1\u636E", getViewMode() === "spectate");
ok("\u9501\u5B9A\u6001\u8BFB\u9762\u4E00\u81F4", getViewModeOverride() === "spectate");
noteEpochForViewMode(99);
ok("\u9501\u5B9A\u671F\u95F4\u7EAA\u5143\u8BC1\u636E\u4E0D\u7FFB\u8F6C", getViewMode() === "spectate");
applyViewModeOverride("auto");
ok("auto \u89E3\u9664 \u21D2 \u56DE\u8BC1\u636E\u9A71\u52A8\uFF080x130b/\u7EAA\u5143\u5728\uFF09\u21D2 participate", getViewMode() === "participate");
applyViewModeOverride("spectate");
resetViewModeForNewBattle();
resetViewModeForNewBattle();
ok("\u590D\u4F4D\u6E05\u624B\u52A8\u9501\u5B9A", getViewMode() === "unknown" && getViewModeOverride() === null);
resetViewModeForNewBattle();
noteEvidence0x130b();
noteRoundClosed();
noteRoundClosed();
noteIdentityVerdict("spectate");
ok("ADR-414 \u2460\uFF1A0x130b \u6B63\u8BC1\u7C98\u6EDE\uFF0C\u6536\u675F/\u8EAB\u4EFD\u5224\u89C2\u6218\u90FD\u4E0D\u5F97\u964D\u7EA7", getViewMode() === "participate");
resetViewModeForNewBattle();
noteRoundClosed();
noteRoundClosed();
ok("ADR-414 \u2461\uFF1A\u6536\u675F\u22652 \u96F6\u6B63\u8BC1 \u21D2 spectate", getViewMode() === "spectate");
noteEvidence0x130b();
ok("ADR-414 \u2461\uFF1A\u8FDF\u5230 0x130b \u21D2 \u5355\u5411\u5347\u683C participate", getViewMode() === "participate");
resetViewModeForNewBattle();
ok("ADR-414 \u2463\uFF1A\u6362\u5C40\u590D\u4F4D\u56DE unknown\uFF08\u7C98\u6EDE/\u8BC1\u636E\u4E0D\u8DE8\u5C40\uFF09", getViewMode() === "unknown");
resetViewModeForNewBattle();
noteIdentityVerdict("participate");
ok("\u8EAB\u4EFD\u5224\u53C2\u6218 \u21D2 participate", getViewMode() === "participate");
ok("\u8EAB\u4EFD\u5224\u5B9A\u53EF\u8BFB", getIdentityVerdict() === "participate");
resetViewModeForNewBattle();
noteIdentityVerdict("spectate");
ok("\u8EAB\u4EFD\u5224\u89C2\u6218 \u21D2 spectate\uFF08\u65E0\u9700\u7B49\u6536\u675F\u22652\uFF09", getViewMode() === "spectate");
resetViewModeForNewBattle();
noteIdentityVerdict("unknown");
ok("\u8EAB\u4EFD\u5224\u5B9A unknown \u4E0D\u5199\u5165\u8BC1\u636E\uFF08\u4E8C\u4E49\u2260\u5224\u975E\u53C2\u6218\uFF09", getIdentityVerdict() === null && getViewMode() === "unknown");
resetViewModeForNewBattle();
noteIdentityVerdict("spectate");
noteEvidence0x130b();
ok("\u8EAB\u4EFD\u5224\u89C2\u6218\u540E 0x130b \u21D2 \u81EA\u6108\u56DE participate\uFF08\u884C\u52A8\u94C1\u8BC1\u4F18\u5148\uFF09", getViewMode() === "participate");
resetViewModeForNewBattle();
noteIdentityVerdict("spectate");
applyViewModeOverride("participate");
ok("\u624B\u52A8\u9501\u5B9A\u4ECD\u538B\u8FC7\u8EAB\u4EFD\u5224\u5B9A", getViewMode() === "participate");
resetViewModeForNewBattle();
noteIdentityVerdict("spectate");
resetViewModeForNewBattle();
ok("\u590D\u4F4D\u6E05\u8EAB\u4EFD\u5224\u5B9A", getIdentityVerdict() === null && getViewMode() === "unknown");
var d = viewModeEvidenceDigest();
ok("digest \u542B\u6A21\u5F0F\u4E0E\u8BC1\u636E\u952E", d.includes("mode=") && d.includes("epoch=") && d.includes("0x130b=") && d.includes("identity="));
console.log(fail === 0 ? `smoke_viewmode: ${pass} passed` : `smoke_viewmode: ${pass} passed, ${fail} FAILED`);
if (fail > 0) process.exitCode = 1;
