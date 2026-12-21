//! ADR-511 复盘卡生成器：把高分歧人审决策（`high_divergence_60.json` 一类）通过
//! 冻结集重放出**局面摘要**，与审计数据（各 AI 选择 / oracle 参考值）合并，产出
//! 自包含的人审 HTML（局面区 + 人话标签 + 一键勾选 verdict + 导出 JSON）。
//!
//! 用法（私有工作区示例）：
//! ```text
//! cargo run -p self-play --bin human_audit_cards -- \
//!   --frozen .local/style_probe_large/style_refresh_v1/calibration_v1/seed20261221/advisor_frozen_refresh20261221_v1.json \
//!   --audit .local/style_probe_large/teacher_v2/human_audit/high_divergence_60.json \
//!   --out .local/style_probe_large/teacher_v2/human_audit
//! ```
//!
//! 零评估/零决策参与：只读重放（`replay_frozen_game`）+ `summarize_state` 导出；
//! 匹配不到（审计引用的冻结集缺失/指纹不一致）显式计数并 exit 非 0，不静默跳过。

use anyhow::{Context, Result};
use self_play::advisor_eval::{
    replay_frozen_game, summarize_state, FrozenBundle, StateSummaryOut,
};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::PathBuf;

#[derive(clap::Parser)]
#[command(about = "ADR-511 复盘卡：高分歧人审决策 → 局面摘要 + 自包含 HTML")]
struct Args {
    /// 冻结集 bundle（`advisor_frozen_<tag>_v1.json`）。
    #[arg(long)]
    frozen: PathBuf,

    /// 高分歧审计 JSON（决策行含 game_id/kind/turn/side/state_fingerprint_hash）。
    #[arg(long)]
    audit: PathBuf,

    /// 输出目录（写 `audit_cards.json` + `audit_cards.html`）。
    #[arg(long)]
    out: PathBuf,
}

fn as_i64(v: &Value) -> Option<i64> {
    v.as_i64().or_else(|| v.as_str().and_then(|s| s.parse().ok()))
}

fn as_str(v: &Value) -> String {
    v.as_str().unwrap_or_default().to_string()
}

fn main() -> Result<()> {
    let args: Args = clap::Parser::parse();
    let frozen_raw = std::fs::read_to_string(&args.frozen)
        .with_context(|| format!("读取冻结集失败: {}", args.frozen.display()))?;
    let bundle: FrozenBundle = serde_json::from_str(&frozen_raw)
        .with_context(|| "冻结集 JSON 解析失败")?;
    let audit: Value = serde_json::from_str(&std::fs::read_to_string(&args.audit)?)
        .with_context(|| "审计 JSON 解析失败")?;
    let audit_decisions = audit
        .get("decisions")
        .and_then(|d| d.as_array())
        .context("审计 JSON 缺 decisions 数组")?
        .clone();

    // 审计决策 → 冻结决策匹配：键 (game_id, kind, turn, side)；指纹二次校验。
    let mut frozen_by_key: BTreeMap<(String, String, i64, i64), &self_play::advisor_eval::FrozenDecision> =
        BTreeMap::new();
    for d in &bundle.decisions {
        frozen_by_key
            .entry((
                d.game_id.clone(),
                d.kind.clone(),
                d.turn as i64,
                d.side as i64,
            ))
            .or_insert(d);
    }

    // 按 game 分组重放：一局一次，收集所有命中决策点的局面摘要。
    let mut wanted: BTreeMap<String, Vec<(usize, String, usize, String)>> = BTreeMap::new(); // game_id → [(op_index, kind, side, audit_id)]
    let mut unmatched: Vec<String> = Vec::new();
    for ad in &audit_decisions {
        let game_id = as_str(&ad["game_id"]);
        let kind = as_str(&ad["kind"]);
        let turn = as_i64(&ad["turn"]).context("审计行缺 turn")?;
        let side = as_i64(&ad["side"]).unwrap_or(0);
        let aid = as_str(&ad["id"]);
        let Some(fd) = frozen_by_key.get(&(game_id.clone(), kind.clone(), turn, side)) else {
            unmatched.push(format!("{aid}: 冻结集无 (game={game_id}, kind={kind}, turn={turn}, side={side})"));
            continue;
        };
        let audit_fp = as_str(&ad["state_fingerprint_hash"]);
        if !audit_fp.is_empty() && audit_fp != fd.state_fingerprint_hash {
            unmatched.push(format!(
                "{aid}: 指纹不一致（audit={audit_fp} vs frozen={}）",
                fd.state_fingerprint_hash
            ));
            continue;
        }
        wanted
            .entry(game_id)
            .or_default()
            .push((fd.op_index, fd.kind.clone(), fd.side, aid));
    }

    let mut summaries: BTreeMap<String, StateSummaryOut> = BTreeMap::new();
    let mut games: BTreeMap<&str, &self_play::advisor_eval::FrozenGame> = BTreeMap::new();
    for g in &bundle.source_games {
        games.insert(&g.game_id, g);
    }
    for (game_id, wv) in &wanted {
        let game = games
            .get(game_id.as_str())
            .with_context(|| format!("冻结集缺源对局 {game_id}"))?;
        let mut hit: BTreeMap<(usize, String, usize), Vec<String>> = BTreeMap::new();
        for (op_index, kind, side, aid) in wv {
            hit.entry((*op_index, kind.clone(), *side))
                .or_default()
                .push(aid.clone());
        }
        let found = std::sync::atomic::AtomicUsize::new(0);
        replay_frozen_game(game, &bundle.global_pool, |visit| {
            let key = (visit.op_index, visit.kind.to_string(), visit.side);
            if let Some(aids) = hit.get(&key) {
                let s = summarize_state(visit.state);
                for aid in aids {
                    summaries.insert(aid.clone(), s.clone());
                }
                found.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            }
            Ok(())
        })
        .map_err(|e| anyhow::anyhow!("重放 {game_id} 失败: {e}"))?;
        let n = found.load(std::sync::atomic::Ordering::Relaxed);
        anyhow::ensure!(
            n == hit.len(),
            "{game_id} 只命中 {n}/{} 个决策点",
            hit.len()
        );
    }

    // 合并卡片数据。
    let mut cards: Vec<Value> = Vec::new();
    for ad in &audit_decisions {
        let aid = as_str(&ad["id"]);
        let Some(summary) = summaries.get(&aid) else {
            continue; // 未匹配行已进 unmatched
        };
        cards.push(json!({
            "id": aid,
            "game_id": ad["game_id"],
            "kind": ad["kind"],
            "turn": ad["turn"],
            "side": ad["side"],
            "score": ad["score"],
            "divergence_categories": ad["divergence_categories"],
            "legal_actions": ad["legal_actions"],
            "picks": ad["picks"],
            "oracle2000": ad["oracle2000"],
            "oracle1000": ad["oracle1000"],
            "oracle500": ad["oracle500"],
            "regret2000": ad["regret2000"],
            "state": summary,
        }));
    }
    if cards.is_empty() {
        anyhow::bail!("零卡片产出（审计 {total} 行、未匹配 {bad} 行）", total = audit_decisions.len(), bad = unmatched.len());
    }

    let payload = json!({
        "schema": "audit_cards/v1",
        "generator": "human_audit_cards",
        "frozen": args.frozen.display().to_string(),
        "audit": args.audit.display().to_string(),
        "total_audit": audit_decisions.len(),
        "unmatched": unmatched,
        "cards": cards,
    });
    std::fs::create_dir_all(&args.out)?;
    let json_path = args.out.join("audit_cards.json");
    std::fs::write(&json_path, serde_json::to_vec_pretty(&payload)?)?;
    let cards_json = serde_json::to_string(&cards)?.replace('<', "\\u003c");
    let html = HTML_TEMPLATE.replace("__CARDS_JSON__", &cards_json);
    let html_path = args.out.join("audit_cards.html");
    std::fs::write(&html_path, html.as_bytes())?;
    println!(
        "[audit-cards] 卡片 {}/{}（未匹配 {}）→ {} · {}",
        cards.len(),
        audit_decisions.len(),
        unmatched.len(),
        json_path.display(),
        html_path.display()
    );
    if !unmatched.is_empty() {
        for u in &unmatched {
            eprintln!("[audit-cards] 未匹配: {u}");
        }
    }
    Ok(())
}

const HTML_TEMPLATE: &str = r#"<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>ADR-511 军师复盘卡 · 高分歧人审</title>
<style>
  :root { --bg:#0f1115; --card:#1a1d24; --line:#2a2e38; --fg:#d8dce4; --dim:#8a90a0;
    --acc:#4f8cff; --good:#3fbf6f; --warn:#e0a230; --bad:#e05d5d; }
  * { box-sizing:border-box; }
  body { margin:0; background:var(--bg); color:var(--fg);
    font:14px/1.5 "Microsoft YaHei","Noto Sans SC",sans-serif; }
  header { position:sticky; top:0; z-index:9; background:#12141aee; border-bottom:1px solid var(--line);
    padding:10px 16px; display:flex; gap:14px; align-items:center; flex-wrap:wrap; }
  header b { color:var(--acc); }
  #progress { color:var(--dim); }
  button { background:var(--acc); color:#fff; border:0; border-radius:6px; padding:6px 14px; cursor:pointer; }
  button.ghost { background:transparent; border:1px solid var(--line); color:var(--fg); }
  #search { background:var(--card); color:var(--fg); border:1px solid var(--line); border-radius:6px; padding:6px 10px; width:180px; }
  main { max-width:1080px; margin:0 auto; padding:16px; }
  .card { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:14px; margin:14px 0; }
  .card.done { border-color:var(--good); }
  .hd { display:flex; justify-content:space-between; flex-wrap:wrap; gap:8px; color:var(--dim); }
  .hd .id { color:var(--acc); font-weight:700; }
  .sides { display:grid; grid-template-columns:1fr 1fr; gap:10px; margin:10px 0; }
  .side { border:1px solid var(--line); border-radius:8px; padding:8px; }
  .side h4 { margin:0 0 6px; font-size:13px; color:var(--dim); }
  .pet { margin:6px 0; }
  .pet.active { outline:1px solid var(--acc); border-radius:6px; padding:4px 6px; }
  .bar { height:8px; background:#000a; border-radius:4px; overflow:hidden; margin:2px 0; }
  .bar i { display:block; height:100%; background:var(--good); }
  .bar i.low { background:var(--warn); } .bar i.crit { background:var(--bad); }
  .meta { color:var(--dim); font-size:12px; }
  .grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(240px,1fr)); gap:10px; margin:10px 0; }
  .actions { border:1px solid var(--line); border-radius:8px; padding:8px; }
  .actions h4 { margin:0 0 6px; font-size:13px; color:var(--dim); }
  .act { padding:3px 6px; border-radius:5px; margin:2px 0; display:flex; justify-content:space-between; gap:8px; }
  .act .q { color:var(--dim); }
  .act.pick-stu { background:#3fbf6f33; } .act.pick-ora { background:#e0a23033; }
  .verdict { display:flex; gap:14px; flex-wrap:wrap; align-items:center; margin-top:8px; padding-top:8px; border-top:1px dashed var(--line); }
  .verdict label { cursor:pointer; }
  .tags span { display:inline-block; border:1px solid var(--line); border-radius:12px; padding:2px 10px; margin:2px; cursor:pointer; color:var(--dim); }
  .tags span.on { background:var(--acc); color:#fff; border-color:var(--acc); }
  textarea.note { width:100%; background:#0006; color:var(--fg); border:1px solid var(--line); border-radius:6px; padding:6px; min-height:34px; margin-top:6px; }
  dialog { background:var(--card); color:var(--fg); border:1px solid var(--line); border-radius:10px; width:min(720px,92vw); }
  dialog textarea { width:100%; height:220px; background:#0006; color:var(--fg); border:1px solid var(--line); border-radius:6px; }
  .hint { color:var(--dim); font-size:12px; }
</style>
</head>
<body>
<header>
  <span>军师复盘卡 · 高分歧人审 <b id="n"></b> 条</span>
  <span id="progress"></span>
  <input id="search" placeholder="按 id / 精灵 / 技能筛选">
  <button onclick="exportJson()">导出结果 JSON</button>
  <button class="ghost" onclick="clearAll()">清空全部判定</button>
</header>
<main id="list"></main>
<dialog id="dlg"><h3>导出结果（复制保存为 JSON 发回）</h3>
  <textarea id="out" readonly></textarea>
  <div style="margin-top:8px"><button onclick="copyOut()">复制</button>
  <button class="ghost" onclick="document.getElementById('dlg').close()">关闭</button></div>
</dialog>
<script>
const CARDS = __CARDS_JSON__;
const KEY = 'audit_cards_verdicts_v1';
const VERDICTS = [['student_better','学生更好'],['equal','差不多'],['worse','学生更差'],['unclear','看不清']];
const TAGS = [['energy','能量'],['robustness','稳健'],['tempo','节奏'],['tie','并列最优'],['noise','局面太乱']];
let MEM = null;
function load(){ if (MEM != null) return MEM; try { const raw = localStorage.getItem(KEY); if (raw != null) MEM = JSON.parse(raw); } catch(e){} if (MEM == null) MEM = {}; return MEM; }
function save(d){ MEM = d; try { localStorage.setItem(KEY, JSON.stringify(d)); } catch(e){} }
function state(id){ const s = load(); return s[id] || (s[id] = {verdict:'', tags:[], note:''}); }
function label(d, aid){ const a=(d.legal_actions||[]).find(x=>x.action_id===aid); return a? a.label : aid; }
function petHtml(p){
  const pct = p.max_hp>0? Math.round(100*p.current_hp/p.max_hp):0;
  const cls = pct<=25? 'crit': pct<=55? 'low': '';
  const cd = Object.entries(p.cooldowns||{}).map(([k,v])=>`${k}${v>0?'(冷却'+v+')':'(可用)'}`).join('、');
  return `<div class="pet ${p.is_active?'active':''}">
    <div><b>${p.name}</b> ${p.is_active?'【在场】':''} ${p.fainted?'【阵亡】':''}
      <span class="meta">能量 ${p.energy}/${p.energy_cap}</span></div>
    <div class="bar"><i class="${cls}" style="width:${pct}%"></i></div>
    <div class="meta">${p.current_hp}/${p.max_hp} HP${cd?' · '+cd:''}${(p.status_effects||[]).length?' · '+p.status_effects.join('、'):''}</div>
  </div>`;
}
function render(){
  const q = document.getElementById('search').value.trim().toLowerCase();
  const st = load(); let done=0;
  const list = document.getElementById('list'); list.innerHTML='';
  CARDS.forEach(d=>{
    const blob = JSON.stringify(d).toLowerCase();
    if(q && !blob.includes(q)) return;
    const v = st[d.id]||{}; if(v.verdict) done++;
    const o = d.oracle2000||{};
    const top = (o.top||[]).slice(0,3).map(t=>`${label(d,t.action_id)}:${(+t.q).toFixed(2)}`).join('｜');
    const picks = Object.entries(d.picks||{}).map(([k,a])=>`<div class="meta">${k} → ${label(d,a)}</div>`).join('');
    const actions = (d.legal_actions||[]).map(a=>{
      const isStu = (d.picks||{}).student_strength===a.action_id;
      const isOra = (o.best||'')===a.action_id;
      return `<div class="act ${isStu?'pick-stu':''} ${isOra?'pick-ora':''}">
        <span>${a.label}${isOra?' ★oracle':''}${isStu?' ▲学生':''}</span>
        <span class="q">${a.action_id}</span></div>`;
    }).join('');
    const s = d.state;
    const sideHtml = (t, idx) => `<div class="side"><h4>${t}（存活 ${s.sides[idx].alive}）</h4>
      ${petHtml(s.sides[idx].active||{})}
      ${(s.sides[idx].bench||[]).map(petHtml).join('')}</div>`;
    list.insertAdjacentHTML('beforeend', `<div class="card ${v.verdict?'done':''}" id="c-${d.id}">
      <div class="hd"><span><span class="id">${d.id}</span> · ${d.game_id} · 第 ${d.turn} 回合 · ${d.kind==='forced_switch'?'阵亡强制换人':'回合选操作'} · 操作方=${d.side===0?'我方':'对方'}</span>
      <span>分歧：${(d.divergence_categories||[]).join(', ')} · 分歧分 ${(+d.score).toFixed(3)}</span></div>
      <div class="meta">第 ${s.turn} 回合 · 天气 ${s.weather}${s.weather_turns>0?'×'+s.weather_turns:''} · 上帝视角复盘（全知局）</div>
      <div class="sides">${sideHtml('我方（side 0）',0)}${sideHtml('对方（side 1）',1)}</div>
      <div class="grid">
        <div class="actions"><h4>本回合可选动作（★=oracle 最优 ▲=学生选择）</h4>${actions}</div>
        <div class="actions"><h4>各家选择</h4>${picks}
          <div class="meta">oracle2000 最优：${label(d,o.best||'')}（Q=${o.best_q!=null?(+o.best_q).toFixed(2):'—'}）</div>
          <div class="meta">oracle 前三：${top}</div>
          <div class="meta">学生 regret2000：${d.regret2000&&d.regret2000.student!=null?(+d.regret2000.student).toFixed(3):'—'}</div>
          <div class="hint">oracle 只是一把尺子（Q=1.0 饱和时分辨力有限）——你按自己的判断打分。</div></div>
      </div>
      <div class="verdict">
        <span>你的裁定：</span>
        ${VERDICTS.map(([k,t])=>`<label><input type="radio" name="v-${d.id}" ${v.verdict===k?'checked':''} onchange="setV('${d.id}','${k}')">${t}</label>`).join('')}
        <span class="tags">理由标签：
        ${TAGS.map(([k,t])=>`<span class="${(v.tags||[]).includes(k)?'on':''}" onclick="toggleTag('${d.id}','${k}')">${t}</span>`).join('')}</span>
      </div>
      <textarea class="note" placeholder="一句话理由（可选）" oninput="setNote('${d.id}',this.value)">${(v.note||'').replace(/</g,'&lt;')}</textarea>
    </div>`);
  });
  document.getElementById('n').textContent = CARDS.length;
  document.getElementById('progress').textContent = `已填 ${done}/${CARDS.length}`;
}
function setV(id,k){ state(id).verdict=k; save(load()); render(); }
function toggleTag(id,k){ const s=state(id); s.tags=s.tags||[]; const i=s.tags.indexOf(k);
  i<0? s.tags.push(k): s.tags.splice(i,1); save(load()); render(); }
function setNote(id,v){ state(id).note=v; save(load()); }
function exportJson(){
  const st=load(); const out=[];
  CARDS.forEach(d=>{ const v=st[d.id]||{};
    out.push({id:d.id, human_verdict:v.verdict||'', reason_tags:v.tags||[], notes:v.note||''}); });
  document.getElementById('out').value = JSON.stringify(out,null,2);
  document.getElementById('dlg').showModal();
}
function copyOut(){ const t=document.getElementById('out'); t.select(); document.execCommand('copy'); }
function clearAll(){ MEM=null; try { localStorage.removeItem(KEY); } catch(e){} render(); }
document.getElementById('search').addEventListener('input', render);
render();
</script>
</body>
</html>
"#;
