import { cardEl, cardBack, emptyCard } from "./cards.js";
import { applySkin, getSkin, skinAsset, SKINS } from "./skins.js";
import { best } from "./handeval.js";
import { createFx } from "./fx.js";
import {
  $,
  $$,
  AVATARS,
  avatarKey,
  avatarOf,
  chipDenoms,
  clampInt,
  esc,
  fiatFromChips,
  fmtChips,
  formatAmount,
  formatClock,
  formatExpiry,
  formatUptime,
  parseWinners,
  reducedMotion,
  shortChips,
  stackHeight,
  trimNumber,
} from "./util.js";

const params = new URLSearchParams(location.search);
const DEMO = params.get("demo") === "1";
const LOCAL_TOKEN = document.querySelector('meta[name="magpie-poker-token"]')?.content || "";
const DIALOG_IDS = { invite: "modal-invite", settings: "modal-settings", confirm: "modal-confirm" };
const NARROW = matchMedia("(max-width: 760px)");

let state = null;
let view = "lounge";
let sheet = "home";
let selectedAvatar = "🦊";
let avatarTouched = false;
let pending = new Set();
let awaitingState = false;
let lastInvite = null;
let rebuyOpen = false;
let keysInfo = null;
let tailscaleInfo = null;
let healthInfo = null;
let confirmResolve = null;
let demo = null;
let dockOpen = !NARROW.matches;
let push = 0;
let pushKey = "";
let preAction = null;
let preTimer = null;
let bannerTimer = null;
let settledKey = "";
let turnShownAt = 0;

// Render memo + previous-frame snapshot for motion.
const memo = new Map();
let prev = null;
const pops = new Map(); // seatId -> { text, kind, at }
const wins = new Map(); // seatId -> { amount, at }

let fx = null;

/* ============================== boot ============================== */

boot();

async function boot() {
  const requested = params.get("skin");
  let saved = "gilded";
  try {
    saved = localStorage.getItem("poker-skin") || "gilded";
  } catch {
    /* sandboxed */
  }
  applySkin(requested === "saintdenis" || requested === "gilded" ? requested : saved);
  fx = createFx($("#stage"), $("#fx"));
  buildAvatarPickers();
  updateSkinButtons();
  bindTopbar();
  bindLounge();
  bindHud();
  bindTable();
  bindDialogs();
  bindKeyboard();
  window.setInterval(updateClock, 200);
  NARROW.addEventListener?.("change", () => {
    memo.clear();
    render();
  });
  window.addEventListener("resize", () => {
    memo.delete("bets");
    memo.delete("dealer");
  });

  if (DEMO) {
    try {
      const mod = await import("./demo.js");
      demo = mod.createDemo({
        params,
        getState: () => state,
        changed: () => applyState(state),
        toast,
      });
      state = demo.boot();
      selectedAvatar = avatarOf(state.profile?.avatar);
      setConnection("demo", "演示");
      view = state.table?.settlement ? "settlement" : state.table ? "table" : "lounge";
      settledKey = state.table?.settlement ? "demo" : "";
      render();
    } catch (error) {
      setConnection("error", "演示加载失败");
      view = "lounge";
      render();
      toast(`演示加载失败：${error.message}`, "error");
    }
    return;
  }

  try {
    state = await request("/api/state");
    selectedAvatar = avatarOf(state.profile?.avatar);
    setConnection("open", "已连接");
    view = state.table ? (state.table.settlement ? "settlement" : "table") : "lounge";
    settledKey = state.table?.settlement ? String(state.table.settlement.at || "1") : "";
    render();
  } catch (error) {
    setConnection("error", "未连接");
    render();
    toast(`无法连接本机牌局服务：${error.message}`, "error");
  }
  connectEvents();
}

function connectEvents() {
  if (DEMO) return;
  let events;
  try {
    events = new EventSource(`/api/events?token=${encodeURIComponent(LOCAL_TOKEN)}`);
  } catch {
    setConnection("error", "连接失败");
    return;
  }
  events.onopen = () => setConnection("open", "已连接");
  events.addEventListener("state", (event) => {
    try {
      const next = JSON.parse(event.data);
      setConnection("open", "已连接");
      applyState(next);
    } catch {
      toast("收到无法解析的牌桌状态", "warn");
    }
  });
  events.addEventListener("notice", (event) => {
    let notice = null;
    try {
      notice = JSON.parse(event.data);
    } catch {
      notice = { level: "info", text: event.data };
    }
    const level = notice?.level === "error" || notice?.level === "warn" ? notice.level : "info";
    if (notice?.text) toast(String(notice.text), level);
  });
  events.onerror = () => setConnection("error", "重连中");
  window.addEventListener("beforeunload", () => events.close(), { once: true });
}

function applyState(next) {
  if (!next || typeof next !== "object") return;
  state = next;
  awaitingState = false;
  if (state.mode === "guest" && state.connection) {
    const status = String(state.connection.status || "");
    if (status === "online") setConnection("open", "已连接主机");
    else if (status === "connecting") setConnection("connecting", "连接主机中");
    else if (status === "offline" || status === "closed") setConnection("error", "主机已断开");
  }
  if (state.profile && !avatarTouched) selectedAvatar = avatarOf(state.profile.avatar);
  const settlement = state.table?.settlement;
  const key = settlement ? String(settlement.at || "1") : "";
  if (!state.table) {
    view = "lounge";
  } else if (key && key !== settledKey) {
    view = "settlement";
  } else if (view === "lounge") {
    view = "table";
  }
  settledKey = key;
  render();
  schedulePreAction();
}

/* ============================== rendering ============================== */

function render() {
  const table = state?.table || null;
  if (!table) view = "lounge";
  if (view === "settlement" && !table?.settlement) view = "table";

  $("#app").dataset.view = view;
  $("#app").classList.toggle("dock-hidden", !dockOpen);
  $("#lounge-view").hidden = view !== "lounge";
  $("#table-view").hidden = view !== "table";
  $("#settlement-view").hidden = view !== "settlement";

  renderTopbar();
  if (view === "lounge") renderLounge();
  if (table && view === "table") renderTable();
  else prev = snapshot(table);
  if (table && view === "settlement") renderSettlement();
  if ($("#modal-invite")?.open && table?.invite) showInvite(table.invite);
  applyPending();
  updateClock();
}

function renderTopbar() {
  const table = state?.table;
  $("#table-plate").hidden = !table;
  if (table) {
    const c = table.config || {};
    $("#plate-name").textContent = table.name || "牌桌";
    $("#plate-stakes").textContent =
      `${fmtChips(c.smallBlind)}/${fmtChips(c.bigBlind)}` + (Number(c.ante) > 0 ? ` · 前注 ${fmtChips(c.ante)}` : "");
    $("#plate-hand").textContent = Number(table.handNo) > 0 ? `第 ${table.handNo} 手` : "未开局";
  }
  const hasTable = Boolean(table);
  $("#btn-invite").hidden = !(hasTable && (table.invite || lastInvite) && table.phase !== "ended");
  $("#btn-log").hidden = !(hasTable && view === "table");
  $("#btn-log").classList.toggle("is-on", dockOpen);
  $("#btn-leave").hidden = !hasTable;
  $("#btn-settlement").hidden = !(table?.settlement && view !== "settlement");
  $("#btn-end").hidden = !(table && state?.me?.isHost && table.phase !== "ended" && table.phase !== "hand");
  document.title = table ? `${table.name || "牌桌"} · 德州扑克` : "德州扑克 · 牌桌";
}

/* ============================== lobby ============================== */

function renderLounge() {
  const profile = state?.profile || {};
  $("#pc-name").textContent = profile.name || "无名玩家";
  paintAvatar($("#pc-avatar"), profile.avatar);
  setUnlessActive("#lounge-name", profile.name || "");
  const hostName = $("#host-name");
  if (hostName && !hostName.value) hostName.value = profile.name ? `${profile.name}的牌局` : "周五牌局";

  $("#lobby-home").hidden = sheet !== "home";
  $("#host-form").hidden = sheet !== "host";
  $("#join-form").hidden = sheet !== "join";
  $("#lounge-profile-form").hidden = sheet !== "profile";
  if (sheet === "profile") paintAvatar($("#avatar-hero"), selectedAvatar);
  if (sheet === "host") syncHostForm();
  applyAvatarSelection();
}

function setSheet(next) {
  sheet = next;
  renderLounge();
  if (next === "join") $("#join-code")?.focus();
  if (next === "profile") $("#lounge-name")?.focus();
  $("#lounge-view").scrollTop = 0;
}

function syncHostForm() {
  const sb = Number($("#host-sb").value);
  const bb = Number($("#host-bb").value);
  const chips = Number($("#host-chips").value);
  const seats = clampInt(Number($("#host-seats").value) || 6, 2, 9);
  const seconds = Number($("#host-seconds").value);
  const config = hostConfigPreview();

  for (const tile of $$(".stake")) {
    const on = Number(tile.dataset.sb) === sb && Number(tile.dataset.bb) === bb && Number(tile.dataset.buyin) === chips;
    tile.classList.toggle("is-selected", on);
    tile.setAttribute("aria-checked", on ? "true" : "false");
    const value = $("[data-stake-value]", tile);
    if (value) value.textContent = fiatFromChips(Number(tile.dataset.buyin), config).replace("≈ ", "≈");
  }
  for (const pill of $$("#speed .pill")) {
    const on = Number(pill.dataset.seconds) === seconds;
    pill.classList.toggle("is-selected", on);
    pill.setAttribute("aria-checked", on ? "true" : "false");
  }

  $("#seat-count").textContent = String(seats);
  const mini = $("#mini-table");
  if (mini && mini.childElementCount !== seats) {
    mini.textContent = "";
    for (let i = 0; i < seats; i += 1) {
      const a = Math.PI / 2 + (i * 2 * Math.PI) / seats;
      const dot = document.createElement("span");
      dot.className = `mini-seat${i === 0 ? " is-host" : ""}`;
      dot.style.left = `${50 + Math.cos(a) * 44}%`;
      dot.style.top = `${50 + Math.sin(a) * 40}%`;
      dot.style.animationDelay = `${i * 25}ms`;
      mini.append(dot);
    }
  }
  $$("[data-seats-step]").forEach((b) => {
    b.disabled = (b.dataset.seatsStep === "-1" && seats <= 2) || (b.dataset.seatsStep === "1" && seats >= 9);
  });

  const ante = Number($("#host-ante").value) || 0;
  $("#rules-summary").textContent =
    `${fmtChips(sb)}/${fmtChips(bb)}${ante ? ` 前注 ${fmtChips(ante)}` : ""} · 带入 ${fmtChips(chips)} · ${seconds} 秒 · ` +
    (config.unit === "tokens" ? `1 筹码 = ${trimNumber(config.chipValue)} tokens` : `1 筹码 = $${trimNumber(config.chipValue)}`);
  updateUnitHint();
  $("#host-cta-sub").textContent = `${seats} 人桌 · 盲注 ${fmtChips(sb)}/${fmtChips(bb)} · 带入 ${fmtChips(chips)} ${fiatFromChips(chips, config)}`;
}

function hostConfigPreview() {
  const unit = $("#host-unit").value === "tokens" ? "tokens" : "cost";
  return {
    unit,
    chipValue: Number($("#host-chip-value").value) || 0,
    currency: unit === "tokens" ? "TOKENS" : "USD",
  };
}

function updateUnitHint() {
  const hint = $("#host-unit-hint");
  if (!hint) return;
  const unit = $("#host-unit").value;
  const chipValue = Number($("#host-chip-value").value) || 0;
  const chips = Number($("#host-chips").value) || 10000;
  const sample = chips * chipValue;
  hint.textContent =
    unit === "tokens"
      ? `1 筹码 = ${trimNumber(chipValue)} tokens · ${fmtChips(chips)} 筹码 ≈ ${trimNumber(sample)} tokens。输家用 magpie gateway key 结算。`
      : `1 筹码 = $${trimNumber(chipValue)} · ${fmtChips(chips)} 筹码 ≈ $${sample.toFixed(2)}。输家用 magpie gateway key 结算。`;
}

/* ============================== table ============================== */

function tableContext() {
  const table = state.table;
  const seats = Array.isArray(table.seats) ? table.seats : [];
  const myId = table.me?.id || state.me?.id;
  const maxSeats = clampInt(Number(table.config?.maxSeats) || 9, 2, 9);
  const meSeat = seats.find((s) => s.id === myId || s.isMe);
  const meIndex = clampInt(Number(meSeat?.seat ?? table.me?.seat ?? state.me?.seat ?? 0), 0, maxSeats - 1);
  const showdown = table.phase === "showdown" || table.phase === "ended" ? table.showdown : null;
  const winners = new Set();
  if (showdown) {
    for (const pot of showdown.pots || []) for (const id of parseWinners(pot.winners)) winners.add(id);
    for (const r of showdown.revealed || []) if (Number(r.won) > 0) winners.add(r.id);
  }
  const board = Array.isArray(table.board) ? table.board : [];
  const bets = seats.reduce((sum, s) => sum + (Number(s.bet) || 0), 0);
  return {
    table,
    seats,
    myId,
    meSeat,
    maxSeats,
    meIndex,
    showdown,
    winners,
    board,
    bets,
    portrait: NARROW.matches,
    layout: layoutFor(maxSeats, meIndex, NARROW.matches),
  };
}

function layoutFor(maxSeats, meIndex, portrait) {
  const out = [];
  const rx = portrait ? 47 : 48.5;
  const ry = portrait ? 47.5 : 46.5;
  const bx = portrait ? 19 : 31;
  const by = portrait ? 33 : 27;
  for (let index = 0; index < maxSeats; index += 1) {
    const rel = (index - meIndex + maxSeats) % maxSeats;
    const a = Math.PI / 2 + (rel * 2 * Math.PI) / maxSeats;
    const pos = {
      rel,
      x: 50 + Math.cos(a) * rx,
      y: 50 + Math.sin(a) * ry,
      bx: 50 + Math.cos(a) * bx,
      by: 50 + Math.sin(a) * by,
      dx: 50 + Math.cos(a - 0.36) * (portrait ? 34 : 37),
      dy: 50 + Math.sin(a - 0.36) * (portrait ? 36 : 33),
    };
    if (rel === 0) {
      pos.bx = portrait ? 34 : 40;
      pos.by = portrait ? 72 : 70;
      pos.px = portrait ? 74 : 62;
      pos.py = portrait ? 72 : 74;
    }
    out.push(pos);
  }
  return out;
}

function renderTable() {
  const ctx = tableContext();
  const before = captureRects();
  const next = snapshot(ctx.table);
  const diff = diffFrames(prev, next, ctx);

  renderSeats(ctx);
  renderBets(ctx);
  renderPending(ctx);
  renderDealer(ctx);
  renderPot(ctx);
  renderBoard(ctx);
  renderCenterNote(ctx);
  renderHud(ctx);
  renderDock();
  playMotion(diff, before, ctx);
  prev = next;
}

/* ---------- diffing ---------- */

function snapshot(table) {
  if (!table) return null;
  const seats = {};
  for (const s of table.seats || []) {
    seats[s.id] = {
      seat: Number(s.seat),
      bet: Number(s.bet) || 0,
      folded: Boolean(s.folded),
      action: s.lastAction || "",
      shown: Array.isArray(s.cards) && s.cards.length > 0,
      count: Number(s.cardsCount) || 0,
    };
  }
  const sd = table.showdown;
  return {
    hand: Number(table.handNo) || 0,
    phase: table.phase,
    board: (table.board || []).length,
    pot: Number(table.pot) || 0,
    seats,
    showdownKey: sd && (table.phase === "showdown" || table.phase === "ended") ? `${table.handNo}:${sd.total}:${sd.reason}` : "",
    mine: (table.me?.cards || []).join(""),
  };
}

function diffFrames(a, b, ctx) {
  const d = {
    newHand: false,
    newBoard: [],
    betUp: [],
    collect: false,
    folded: [],
    showdown: false,
    reveal: [],
  };
  if (!b || ctx.table.phase === "lobby") return d;
  if (!a || a.hand !== b.hand) {
    d.newHand = b.phase === "hand" && Boolean(a);
    if (a) {
      pops.clear();
      wins.clear();
    }
    for (let i = 0; i < b.board; i += 1) if (a) d.newBoard.push(i);
    if (a) for (const id of Object.keys(b.seats)) if (b.seats[id].bet > 0) d.betUp.push(id);
    return d;
  }
  for (let i = a.board; i < b.board; i += 1) d.newBoard.push(i);
  let prevBets = 0;
  let nowBets = 0;
  for (const [id, s] of Object.entries(b.seats)) {
    const p = a.seats[id];
    nowBets += s.bet;
    if (!p) continue;
    prevBets += p.bet;
    if (s.bet > p.bet) d.betUp.push(id);
    if (s.folded && !p.folded) d.folded.push(id);
    if (s.shown && !p.shown) d.reveal.push(id);
    if (s.action && s.action !== p.action) pops.set(id, { text: s.action, kind: actionKind(s.action), at: Date.now() });
  }
  if (prevBets > 0 && nowBets < prevBets && (b.board > a.board || b.phase !== "hand" || nowBets === 0)) d.collect = true;
  if (b.showdownKey && b.showdownKey !== a.showdownKey) {
    d.showdown = true;
    const now = Date.now();
    for (const r of ctx.showdown?.revealed || []) if (Number(r.won) > 0) wins.set(r.id, { amount: Number(r.won), at: now });
    if (!ctx.showdown?.revealed?.length || ![...wins.keys()].length) {
      for (const pot of ctx.showdown?.pots || []) {
        for (const w of pot.winners || []) {
          const id = typeof w === "string" ? w : w?.id;
          const amount = typeof w === "object" ? Number(w.chips) : Number(pot.amount);
          if (id && !wins.has(id)) wins.set(id, { amount: amount || Number(ctx.showdown.total) || 0, at: now });
        }
      }
    }
  }
  return d;
}

function actionKind(text) {
  const t = String(text);
  if (t.includes("全下")) return "allin";
  if (t.includes("弃")) return "fold";
  if (t.includes("过牌")) return "check";
  if (t.includes("跟注")) return "call";
  if (t.includes("加注") || t.includes("下注")) return "raise";
  return "check";
}

function captureRects() {
  const out = { bets: new Map(), holes: new Map(), pot: null, avatars: new Map() };
  for (const node of $$("#bets .bet")) out.bets.set(node.dataset.id, node.getBoundingClientRect());
  for (const node of $$("#seats .seat[data-id]")) {
    out.holes.set(node.dataset.id, $$(".hole .card", node).map((c) => c.getBoundingClientRect()));
  }
  const pot = $("#pot");
  if (pot && !pot.hidden) out.pot = $("#pot-chips").getBoundingClientRect();
  return out;
}

/* ---------- seats ---------- */

function renderSeats(ctx) {
  const holder = $("#seats");
  const { table, seats, layout, maxSeats } = ctx;
  const bySeat = new Map(seats.map((s) => [Number(s.seat), s]));
  const now = Date.now();
  const heroBest = heroHand(ctx);
  const winnerBest = winnerHand(ctx);
  const canInvite = Boolean(table.invite || lastInvite) && table.phase !== "ended";

  for (const node of $$(".seat", holder)) {
    if (Number(node.dataset.index) >= maxSeats) node.remove();
  }

  for (let index = 0; index < maxSeats; index += 1) {
    const seat = bySeat.get(index);
    const pos = layout[index];
    let node = $(`.seat[data-index="${index}"]`, holder);
    if (!node) {
      node = document.createElement("div");
      node.dataset.index = String(index);
      holder.append(node);
      memo.delete(`seat${index}`);
    }
    node.style.left = `${pos.x.toFixed(3)}%`;
    node.style.top = `${pos.y.toFixed(3)}%`;

    if (!seat) {
      const sig = `empty:${table.phase}:${canInvite}`;
      if (memo.get(`seat${index}`) === sig) continue;
      memo.set(`seat${index}`, sig);
      node.className = "seat is-empty";
      delete node.dataset.id;
      node.removeAttribute("aria-label");
      node.innerHTML =
        table.phase === "lobby" && canInvite
          ? `<button class="seat-invite" type="button" data-invite-seat><b>+</b>邀请</button>`
          : `<div class="av" aria-hidden="true">空</div>`;
      continue;
    }

    const isMe = Boolean(seat.isMe || seat.id === ctx.myId);
    const isTurn = table.phase === "hand" && table.toAct === seat.id;
    const reveal = Array.isArray(seat.cards) && seat.cards.length > 0 && !isMe;
    const isWinner = ctx.winners.has(seat.id);
    const inShowdown = Boolean(ctx.showdown);
    const pop = pops.get(seat.id);
    const popLive = pop && now - pop.at < 2600 ? pop : null;
    const win = wins.get(seat.id);
    const winLive = win && now - win.at < 2400 ? win : null;
    let holeCards = null;
    if (isMe && Array.isArray(table.me?.cards) && table.me.cards.length) holeCards = table.me.cards;
    else if (Array.isArray(seat.cards) && seat.cards.length) holeCards = seat.cards;
    const showBacks = !holeCards && !seat.folded && !seat.out && table.phase !== "lobby" && Number(seat.cardsCount) > 0;
    const made = isWinner && winnerBest?.[seat.id] ? winnerBest[seat.id].cards : isMe && !inShowdown && heroBest?.cat >= 1 ? heroBest.made : [];
    const handLabel = isMe && !seat.folded && table.phase === "hand" ? heroBest?.name || table.me?.handStrength?.label || "" : "";
    const revealLabel = inShowdown && (reveal || (isMe && holeCards && !seat.folded)) ? revealHandName(ctx, seat, holeCards) : "";
    const avKey = avatarKey(seat.avatar);

    const sideR = !isMe && pos.x > 52;
    const live = isMe && !seat.folded && myTurn(ctx) && Boolean(table.me?.legal?.fold);
    const sig = JSON.stringify([
      seat.name, seat.avatar, seat.chips, seat.folded, seat.allIn, seat.out, seat.sittingOut, seat.isSB, seat.isBB,
      isMe, isTurn, holeCards, showBacks, isWinner, inShowdown, made, handLabel, revealLabel,
      popLive && popLive.at, winLive && winLive.at, getSkin(), table.phase, sideR, live,
    ]);
    if (memo.get(`seat${index}`) === sig) continue;
    memo.set(`seat${index}`, sig);

    const cls = ["seat"];
    if (sideR) cls.push("side-r");
    if (isMe) cls.push("is-me");
    if (live) cls.push("is-live");
    if (isTurn) cls.push("is-turn");
    if (seat.folded) cls.push("is-folded");
    if (seat.allIn) cls.push("is-allin");
    if (seat.out) cls.push("is-out");
    if (seat.sittingOut) cls.push("is-sittingout");
    if (reveal || (isMe && inShowdown)) cls.push("is-reveal");
    if (inShowdown && isWinner) cls.push("is-winner");
    if (inShowdown && !isWinner && (reveal || isMe) && !seat.folded) cls.push("is-loser");
    node.className = cls.join(" ");
    node.dataset.id = seat.id;
    node.setAttribute("role", "group");
    node.setAttribute(
      "aria-label",
      [seat.name || "玩家", `${fmtChips(seat.chips)} 筹码`, seat.isDealer ? "庄家" : "", seat.folded ? "已弃牌" : "", seat.allIn ? "全下" : ""]
        .filter(Boolean)
        .join("，"),
    );

    let tag = "";
    if (seat.out) tag = `<span class="state-tag away">出局</span>`;
    else if (seat.sittingOut) tag = `<span class="state-tag away">暂离</span>`;
    else if (seat.allIn && table.phase === "hand") tag = `<span class="state-tag allin">ALL IN</span>`;
    else if (seat.folded && table.phase === "hand" && !isMe) tag = `<span class="state-tag fold">弃牌</span>`;

    const blind = seat.isBB ? `<span class="blind-tag bb">BB</span>` : seat.isSB ? `<span class="blind-tag">SB</span>` : "";
    const popHtml = popLive
      ? `<span class="act-pop k-${popLive.kind}" style="animation-delay:-${now - popLive.at}ms">${esc(popLive.text)}</span>`
      : "";
    const winHtml = winLive
      ? `<span class="win-amount" style="animation-delay:-${now - winLive.at}ms">+${fmtChips(winLive.amount)}</span>`
      : "";
    const label = handLabel || revealLabel;

    node.innerHTML =
      `<div class="hole"></div>` +
      `<div class="av" aria-hidden="true">${avatarInner(seat.avatar, avKey)}</div>` +
      `<span class="ring" aria-hidden="true"></span>` +
      tag +
      `<div class="plate">${blind}<span class="pname">${esc(seat.name || "玩家")}</span>` +
      `<span class="pstack">${seat.out ? "—" : shortChips(seat.chips)}</span>` +
      (label ? `<span class="hand-name">${esc(label)}</span>` : "") +
      `</div>` +
      popHtml +
      winHtml +
      (live ? `<span class="fold-hint" aria-hidden="true">拖牌向牌心 · 扣牌</span>` : "");

    const hole = $(".hole", node);
    if (holeCards && !(seat.folded && !isMe) && !seat.out) {
      for (const card of holeCards) {
        const el = cardEl(card, { size: "sm" });
        if (made.includes(card)) el.classList.add(inShowdown ? "is-made" : "is-hint");
        if (isMe && seat.folded) el.classList.add("is-dim");
        hole.append(el);
      }
    } else if (showBacks) {
      const count = Math.min(2, Number(seat.cardsCount) || 2);
      for (let i = 0; i < count; i += 1) hole.append(cardBack({ size: "sm" }));
    }
  }
}

function avatarInner(value, key) {
  const url = key ? skinAsset(key) : "";
  if (url) return `<img class="av-img" src="${esc(url)}" alt="" draggable="false">`;
  return esc(avatarOf(value));
}

function paintAvatar(el, value) {
  if (!el) return;
  el.classList.add("av");
  el.innerHTML = avatarInner(value, avatarKey(value));
}

function heroHand(ctx) {
  const mine = ctx.table.me?.cards;
  if (!Array.isArray(mine) || mine.length < 2) return null;
  return best([...mine, ...ctx.board]);
}

function winnerHand(ctx) {
  if (!ctx.showdown || ctx.board.length < 3) return null;
  const out = {};
  for (const r of ctx.showdown.revealed || []) {
    if (!ctx.winners.has(r.id) || !Array.isArray(r.cards)) continue;
    const result = best([...r.cards, ...ctx.board]);
    if (result) out[r.id] = result;
  }
  return out;
}

function revealHandName(ctx, seat, cards) {
  const r = ctx.showdown?.revealed?.find((x) => x.id === seat.id);
  if (r?.hand) return r.hand;
  if (ctx.showdown?.reason === "fold" || ctx.board.length < 3) return "";
  const result = best([...(cards || seat.cards || []), ...ctx.board]);
  return result?.name || "";
}

/* ---------- bets, dealer, pot, board ---------- */

function chipArt(amount, bb) {
  return chipDenoms(amount, bb).map((d) => `var(--chip-${d})`);
}

function stackHtml(amount, bb, maxHeight = 7) {
  const art = chipArt(amount, bb);
  const height = Math.min(maxHeight, stackHeight(amount, bb));
  let html = "";
  for (let i = 0; i < height; i += 1) {
    html += `<span class="chip" style="top:${-i * 3}px;background-image:${art[i % art.length]}"></span>`;
  }
  return html;
}

function renderBets(ctx) {
  const { seats, layout, table } = ctx;
  const bb = Number(table.config?.bigBlind) || 50;
  const live = seats.filter((s) => Number(s.bet) > 0);
  const sig = JSON.stringify([live.map((s) => [s.id, s.seat, s.bet]), ctx.meIndex, ctx.portrait, getSkin()]);
  if (memo.get("bets") === sig) return;
  memo.set("bets", sig);
  $("#bets").innerHTML = live
    .map((s) => {
      const pos = layout[Number(s.seat)] || layout[0];
      return (
        `<div class="bet" data-id="${esc(s.id)}" style="left:${pos.bx.toFixed(2)}%;top:${pos.by.toFixed(2)}%">` +
        `<span class="stack">${stackHtml(s.bet, bb, 5)}</span>` +
        `<span class="bet-amt">${shortChips(s.bet)}</span></div>`
      );
    })
    .join("");
}

function renderDealer(ctx) {
  const chip = $("#dealer-chip");
  const dealer = ctx.seats.find((s) => s.isDealer) || ctx.seats.find((s) => Number(s.seat) === Number(ctx.table.dealerSeat));
  if (!dealer || ctx.table.phase === "lobby") {
    chip.hidden = true;
    return;
  }
  const pos = ctx.layout[Number(dealer.seat)];
  chip.hidden = false;
  chip.style.left = `${pos.dx.toFixed(2)}%`;
  chip.style.top = `${pos.dy.toFixed(2)}%`;
}

function renderPot(ctx) {
  const { table, bets } = ctx;
  const total = Number(table.pot) || 0;
  const collected = Math.max(0, total - bets);
  const sdTotal = ctx.showdown ? Number(ctx.showdown.total) || 0 : 0;
  const shown = collected > 0 ? collected : 0;
  const pot = $("#pot");
  const sig = JSON.stringify([shown, total, table.pots, ctx.seats.map((s) => s.allIn), getSkin()]);
  if (memo.get("pot") === sig) return;
  memo.set("pot", sig);
  pot.hidden = total <= 0;
  const bb = Number(table.config?.bigBlind) || 50;
  // The pile is what has been gathered; the number counts the bets in front too.
  $("#pot-chips").innerHTML = shown > 0 ? stackHtml(shown, bb, 6) : "";
  $("#pot-amount").textContent = fmtChips(total);
  // Mid-street the pot layers are just unmatched bets; they only mean side pots
  // once somebody is all-in.
  const pots = Array.isArray(table.pots) ? table.pots : [];
  const allIn = ctx.seats.some((s) => s.allIn && !s.folded);
  $("#pot-side").innerHTML =
    pots.length > 1 && allIn
      ? pots.map((p, i) => `<span class="side-pot">${i === 0 ? "主池" : `边池${i}`} ${shortChips(p.amount)}</span>`).join("")
      : "";
  pot.title = fiatFromChips(total || sdTotal, table.config);
}

function renderBoard(ctx) {
  const holder = $("#board");
  const winners = winnerHand(ctx);
  const winnerCards = winners ? Object.values(winners).flatMap((w) => w.cards) : [];
  const winnerMade = winnerCards.length ? winnerCards : null;
  const hero = !ctx.showdown ? heroHand(ctx) : null;
  const hint = hero && hero.cat >= 1 ? hero.made : [];
  const sig = JSON.stringify([ctx.board, winnerMade, hint, getSkin(), ctx.table.phase]);
  if (memo.get("board") === sig) return;
  memo.set("board", sig);
  holder.textContent = "";
  for (let i = 0; i < 5; i += 1) {
    const card = ctx.board[i];
    if (!card) {
      holder.append(emptyCard({ size: "lg" }));
      continue;
    }
    const el = cardEl(card, { size: "lg" });
    el.dataset.index = String(i);
    if (winnerMade) el.classList.add(winnerMade.includes(card) ? "is-made" : "is-dim");
    else if (hint.includes(card)) el.classList.add("is-hint");
    holder.append(el);
  }
}

function renderCenterNote(ctx) {
  const { table } = ctx;
  const note = $("#center-note");
  const isHost = Boolean(state.me?.isHost);
  const deck = (kind, label, disabled = false) =>
    `<button class="deck" type="button" data-host="${kind}" data-pending-key="${kind}"${disabled ? " disabled" : ""}>` +
    `<span class="deck-cards" aria-hidden="true"><i></i><i></i><i></i></span><span class="deck-label">${label}</span></button>`;
  let html = "";
  if (table.phase === "lobby") {
    const seated = ctx.seats.length;
    if (isHost) {
      html =
        seated < 2
          ? `<p class="note">至少两人才能开局 · 点空椅邀请朋友</p>`
          : `<p class="note">${seated} / ${ctx.maxSeats} 人入座</p>` + deck("start", "发牌");
    } else {
      html = `<p class="note">${seated} 人入座 · 等庄家发牌</p>`;
    }
  } else if (ctx.showdown) {
    html = `<p class="note">${showdownSummary(ctx)}</p>` + (isHost && table.phase === "showdown" ? deck("next", "下一手") : "");
  } else if (table.phase === "ended") {
    html = `<p class="note">牌局已结束</p>`;
  } else if (table.phase === "hand" && ctx.board.length === 0 && !table.toAct) {
    html = `<p class="note">发牌中…</p>`;
  }
  const sig = html + (pending.has("start") ? "1" : "0");
  if (memo.get("note") === sig) return;
  memo.set("note", sig);
  note.innerHTML = html;
}

function showdownSummary(ctx) {
  const sd = ctx.showdown;
  const names = [...ctx.winners].map((id) => ctx.seats.find((s) => s.id === id)?.name || "玩家");
  const total = fmtChips(sd.total);
  if (sd.reason === "fold") return `<span class="note-strong">${esc(names[0] || "")}</span> 赢得 ${total} · 其余弃牌`;
  const hands = [...ctx.winners]
    .map((id) => sd.revealed?.find((r) => r.id === id)?.hand)
    .filter(Boolean);
  const hand = hands[0] ? ` · ${esc(hands[0])}` : "";
  if (names.length > 1) return `<span class="note-strong">${esc(names.join("、"))}</span> 平分 ${total}${hand}`;
  return `<span class="note-strong">${esc(names[0] || "")}</span> 赢得 ${total}${hand}`;
}

function showBanner(ctx) {
  const banner = $("#win-banner");
  const sd = ctx.showdown;
  if (!sd) return;
  const names = [...ctx.winners].map((id) => ctx.seats.find((s) => s.id === id)?.name || "玩家");
  const meWon = ctx.winners.has(ctx.myId);
  const hand = sd.reason === "fold" ? "其余玩家弃牌" : sd.revealed?.find((r) => ctx.winners.has(r.id))?.hand || "";
  const title = meWon
    ? names.length > 1
      ? `你平分了 ${fmtChips(sd.total)}`
      : `你赢了 ${fmtChips(sd.total)}`
    : `${names.join("、")} ${names.length > 1 ? "平分" : "赢得"} ${fmtChips(sd.total)}`;
  banner.innerHTML = `<span class="wb-title">${esc(title)}</span>${hand ? `<span class="wb-hand">${esc(hand)}</span>` : ""}`;
  banner.hidden = false;
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => {
    banner.hidden = true;
  }, 3600);
}

/* ---------- motion ---------- */

function playMotion(diff, before, ctx) {
  if (!diff) return;
  const tableRect = $("#table").getBoundingClientRect();
  const centerRect = $("#board").getBoundingClientRect();
  const potRect = () => $("#pot-chips").getBoundingClientRect();
  const bb = Number(ctx.table.config?.bigBlind) || 50;
  let lag = 0;

  // Chips gather into the middle at the end of a street.
  if (diff.collect) {
    const target = before.pot || { left: tableRect.left + tableRect.width / 2 - 10, top: centerRect.top - 30, width: 20, height: 20 };
    for (const [id, rect] of before.bets) {
      const s = ctx.seats.find((x) => x.id === id);
      const amount = prev?.seats?.[id]?.bet || 0;
      if (s && Number(s.bet) >= amount) continue;
      fx.chips(rect, $("#pot").hidden ? target : potRect(), { count: 4, art: chipArt(amount, bb), duration: 520, size: chipSize() });
    }
    lag = 380;
  }

  // Fresh hand: cards fly out of the dealer's hands, one round at a time.
  if (diff.newHand) {
    fx.clear();
    const dealer = $("#dealer-chip");
    const from = dealer && !dealer.hidden ? dealer.getBoundingClientRect() : centerRect;
    const order = [...ctx.seats]
      .filter((s) => !s.out && !s.sittingOut)
      .sort((a, b) => ringOrder(a, ctx) - ringOrder(b, ctx));
    order.forEach((s, i) => {
      const node = $(`#seats .seat[data-id="${cssId(s.id)}"]`);
      const cards = node ? $$(".hole .card", node) : [];
      cards.forEach((card, round) => {
        fx.arrive(card, from, { delay: (round * order.length + i) * 90, rotate: -120, scale: 0.4, duration: 420 });
      });
    });
  }

  // Bets slide from the player to the felt.
  for (const id of diff.betUp) {
    const bet = $(`#bets .bet[data-id="${cssId(id)}"]`);
    const seat = $(`#seats .seat[data-id="${cssId(id)}"] .av`);
    if (bet && seat) fx.arrive(bet, seat.getBoundingClientRect(), { duration: 420, scale: 0.5, delay: diff.newHand ? 200 : 0 });
  }

  // Folded hands go to the muck.
  for (const id of diff.folded) {
    const rects = before.holes.get(id);
    const isMe = id === ctx.myId;
    if (rects?.length && !isMe) fx.muck(rects, centerRect);
  }

  // Board cards turn over.
  diff.newBoard.forEach((index, i) => {
    const card = $(`#board .card[data-index="${index}"]`);
    if (card) fx.flip(card, { delay: lag + i * 150 });
  });

  // Showdown: hands flip, then the pot goes to the winner.
  if (diff.reveal.length) {
    diff.reveal.forEach((id, i) => {
      const cards = $$(`#seats .seat[data-id="${cssId(id)}"] .hole .card`);
      cards.forEach((c, j) => fx.flip(c, { delay: lag + i * 120 + j * 80 }));
    });
  }

  if (diff.showdown) {
    const from = before.pot || centerRect;
    const delay = lag + (diff.reveal.length ? 650 : 250);
    const total = Number(ctx.showdown?.total) || 0;
    setTimeout(() => {
      for (const id of ctx.winners) {
        const av = $(`#seats .seat[data-id="${cssId(id)}"] .av`);
        if (av) fx.chips(from, av.getBoundingClientRect(), { count: 8, art: chipArt(total, bb), duration: 760, stagger: 55, lift: -60, size: chipSize() });
      }
      showBanner(ctx);
    }, delay);
  }
}

function chipSize() {
  const w = $("#table")?.getBoundingClientRect().width || 1000;
  return Math.max(16, Math.min(28, w * 0.024));
}

function ringOrder(seat, ctx) {
  const dealer = Number(ctx.table.dealerSeat) || 0;
  return (Number(seat.seat) - dealer - 1 + ctx.maxSeats * 2) % ctx.maxSeats;
}

function cssId(id) {
  return String(id).replace(/["\\]/g, "\\$&");
}

/* ---------- HUD ---------- */

function myTurn(ctx) {
  const legal = ctx.table.me?.legal;
  const s = ctx.meSeat;
  return (
    ctx.table.phase === "hand" &&
    Boolean(legal) &&
    ctx.table.toAct === ctx.myId &&
    !peerDown() &&
    !s?.folded &&
    !s?.out &&
    !s?.allIn
  );
}

function renderHud(ctx) {
  const hud = $("#action-bar");
  const { table } = ctx;
  const isHost = Boolean(state.me?.isHost);
  const s = ctx.meSeat;
  const turn = myTurn(ctx);
  const actor = table.seats?.find((x) => x.id === table.toAct);
  const toCall = Math.max(0, (Number(table.currentBet) || 0) - (Number(s?.bet) || 0));
  if (preAction && !preActionValid(ctx)) preAction = null;
  syncPushKey(ctx, turn);

  const sig = JSON.stringify([
    table.phase, turn, table.me?.legal, table.currentBet, table.pot, s?.bet, s?.chips, s?.folded, s?.allIn, s?.out, s?.sittingOut,
    actor?.id, isHost, preAction, rebuyOpen, peerDown(), toCall, Boolean(table.settlement), table.handNo, push, getSkin(),
  ]);
  if (memo.get("hud") === sig) return;
  memo.set("hud", sig);
  if (turn && !hud.querySelector(".slip.is-turn")) turnShownAt = Date.now();

  const link = (label, attrs, cls = "") => `<button class="ql${cls ? ` ${cls}` : ""}" type="button" ${attrs}>${label}</button>`;
  const links = (items) =>
    items.length ? `<div class="slip-links">${items.join(`<span class="sep" aria-hidden="true">·</span>`)}</div>` : "";
  const slip = (head, body = "", extra = "") => `<div class="slip${extra}"><div class="slip-head">${head}</div>${body}</div>`;
  const clock = `<span class="hud-clock" id="hud-clock"></span>`;
  const seated = s && !s.out && !s.sittingOut;
  const rack = table.phase === "hand" && seated && !s.folded && !s.allIn ? rackHtml(ctx, turn) : "";
  const rebuy = rebuyOpen
    ? `<form class="rebuy-form" id="rebuy-form" novalidate><label class="rebuy-line">补码<input class="rebuy-amount" id="rebuy-amount" type="number" min="1" step="1" value="${Number(table.config?.startingChips) || 10000}" inputmode="numeric" aria-label="补码筹码"></label>` +
      `<button class="ql ql-go" type="submit" data-pending-key="rebuy">补入</button></form>`
    : "";

  let html;
  if (peerDown()) {
    html = slip("<strong>庄家断了线</strong> · 正在重连");
  } else if (table.phase === "lobby") {
    html = slip(
      isHost ? "<strong>你坐庄</strong> · 人齐了，点牌堆发牌" : "<strong>已入座</strong> · 等庄家发牌",
      links(table.invite || lastInvite ? [link("邀请朋友", 'data-hud="invite"')] : []),
    );
  } else if (table.phase === "showdown") {
    const out = s?.out || (Number(s?.chips) <= 0 && s);
    html = slip(
      isHost ? "<strong>本手结束</strong> · 点牌堆发下一手" : "<strong>本手结束</strong> · 等庄家发牌",
      links([
        ...(isHost ? [link("下一手", 'data-host="next" data-pending-key="next"', "ql-go")] : []),
        link(out ? "补码再战" : "补码", 'data-hud="rebuy"'),
        ...(isHost ? [link("收桌结算", 'data-host="end" data-pending-key="end"')] : []),
      ]) + rebuy,
    );
  } else if (table.phase === "ended") {
    html = slip("<strong>牌局结束</strong> · 输家签发，赢家验证", links(table.settlement ? [link("查看结算", 'data-hud="settle"', "ql-go")] : []));
  } else if (!s || s.out) {
    html = slip(s?.out ? "<strong>你已出局</strong> · 这手结束后可补码" : "旁观中");
  } else if (s.sittingOut) {
    html = slip("<strong>暂离中</strong> · 下一手前可回来");
  } else if (s.folded) {
    html = slip(`已扣牌 · 等 <strong>${esc(actor?.name || "其他人")}</strong>${clock}`);
  } else if (s.allIn) {
    html = slip("<strong>你已全下</strong> · 看公共牌说话");
  } else if (turn) {
    html = turnSlip(ctx) + rack;
  } else {
    const callTo = Number(table.currentBet) || 0;
    const opts =
      toCall > 0
        ? [
            ["fold", "扣牌"],
            ["call", `跟 ${shortChips(Math.min(toCall, Number(s.chips) || 0))}`],
            ["callany", "跟任何注"],
          ]
        : [
            ["checkfold", "过或扣"],
            ["check", "过牌"],
            ["callany", "跟任何注"],
          ];
    const ticks = opts
      .map(([kind, label]) => {
        const on = preAction?.kind === kind;
        return `<button class="tick${on ? " is-on" : ""}" type="button" data-pre="${kind}" data-call="${callTo}" aria-pressed="${on}"><i class="box" aria-hidden="true"></i>${label}</button>`;
      })
      .join("");
    html = slip(actor ? `等 <strong>${esc(actor.name || "对手")}</strong> 出手${clock}` : "发牌中…", `<div class="ticks">${ticks}</div>`) + rack;
  }
  hud.innerHTML = html;
  // Only a new situation slides a fresh note in; edits to the same one stay put.
  const mode = [table.phase, table.handNo, turn, s?.folded, s?.allIn, s?.out, peerDown()].join(":");
  if (hud.dataset.mode !== mode) {
    hud.dataset.mode = mode;
    hud.querySelector(".slip")?.classList.add("is-enter");
  }
}

/* What the chips I've pushed forward would mean if I let go of them now. */
function intent(ctx) {
  const { table } = ctx;
  const legal = table.me?.legal;
  const s = ctx.meSeat;
  if (!legal || !s) return null;
  const bounds = raiseBounds(table, legal, s);
  const chips = Number(s.chips) || 0;
  const toCall = Math.max(0, Number(legal.call) || 0);
  const ghost = push <= 0;
  const amount = ghost ? toCall : push;
  const to = bounds.myBet + amount;
  if (amount <= 0) return { kind: legal.check ? "check" : "none", amount: 0, to, ok: Boolean(legal.check), ghost, bounds };
  const allIn = amount >= chips;
  if (allIn) return { kind: to <= bounds.callTo || !bounds.hasRaise ? "call" : "allin", amount, to, ok: true, ghost, bounds, allIn };
  if (toCall > 0 && to === bounds.callTo) return { kind: "call", amount, to, ok: true, ghost, bounds };
  if (to < bounds.callTo) return { kind: "short", amount, to, ok: false, ghost, bounds, label: `还差 ${fmtChips(bounds.callTo - to)} 才够跟注` };
  if (bounds.hasRaise && to >= bounds.min) {
    const raise = bounds.callTo > 0;
    return { kind: raise ? "raise" : "bet", amount, to, ok: true, ghost, bounds, label: raise ? "加注到" : "下注" };
  }
  return { kind: "short", amount, to, ok: false, ghost, bounds, label: `最少${bounds.callTo > 0 ? "加注到" : "下注"} ${fmtChips(bounds.min)}` };
}

function intentText(it) {
  if (!it) return "";
  if (it.kind === "check") return "过牌";
  if (it.kind === "call") return it.allIn ? `全下跟注 ${fmtChips(it.amount)}` : `跟注 ${fmtChips(it.amount)}`;
  if (it.kind === "allin") return `全下 ${fmtChips(it.amount)}`;
  if (it.kind === "short") return it.label;
  return `${it.label} ${fmtChips(it.to)}`;
}

function turnSlip(ctx) {
  const it = intent(ctx);
  const legal = ctx.table.me.legal;
  const { bounds } = it;
  const head =
    it.kind === "check"
      ? `<strong>轮到你</strong> · 敲桌过牌，或推出筹码下注`
      : it.ghost
        ? `<strong>轮到你</strong> · 点桌上的筹码跟注，或从盘里加`
        : it.ok
          ? `<strong>${esc(intentText(it))}</strong>`
          : `<span class="ink-red">${esc(intentText(it))}</span>`;
  const key = (k) => `<kbd>${k}</kbd>`;
  // Each decision is a brass medallion from the skin, laid on the note.
  const medal = (icon, name, k, attrs, cls = "") =>
    `<button class="medal${cls ? ` ${cls}` : ""}" type="button" ${attrs} style="--art:var(--icon-${icon})">` +
    `<span class="medal-coin" aria-hidden="true"></span><span class="medal-name">${name}</span>${k ? key(k) : ""}</button>`;
  const medals = [];
  if (legal.fold) medals.push(medal("fold", "扣牌", "F", 'data-act="fold"', "medal-fold"));
  const goIcon = { check: "check", call: "call", raise: "raise", bet: "raise", allin: "allin", short: "raise" }[it.kind] || "call";
  const go =
    it.kind === "check"
      ? "过牌"
      : it.kind === "allin" || it.allIn
        ? `全下 ${shortChips(it.amount)}`
        : it.kind === "call"
          ? `跟注 ${shortChips(it.amount)}`
          : it.kind === "raise"
            ? `加注到 ${shortChips(it.to)}`
            : it.kind === "bet"
              ? `下注 ${shortChips(it.amount)}`
              : "还差筹码";
  medals.push(medal(goIcon, go, it.kind === "check" || it.ghost ? "C" : "↵", `data-go${it.ok ? "" : " disabled"}`, "medal-go"));
  if (bounds.hasRaise && push <= 0) {
    medals.push(medal("raise", bounds.callTo > 0 ? "加注" : "下注", "R", `data-push-to="${bounds.min}"`));
    if (bounds.max > bounds.min) medals.push(medal("allin", "全下", "", `data-push-to="${bounds.max}"`));
  }
  const sizes = [];
  if (push > 0) sizes.push(`<button class="ql" type="button" data-clear>${key("Esc")}收回筹码</button>`);
  if (bounds.hasRaise) {
    const presets = presetList(ctx.table, bounds);
    const half = presets.find((p) => p.label === "½池");
    const full = presets.find((p) => p.label === "底池");
    if (half && !half.disabled && half.value < bounds.max) sizes.push(`<button class="ql" type="button" data-push-to="${half.value}">半池</button>`);
    if (full && !full.disabled && full.value < bounds.max) sizes.push(`<button class="ql" type="button" data-push-to="${full.value}">满池</button>`);
    if (push > 0) sizes.push(`<button class="ql" type="button" data-push-to="${bounds.max}">全下</button>`);
  }
  return (
    `<div class="slip is-turn"><div class="slip-head">${head}<span class="hud-clock" id="hud-clock"></span></div>` +
    `<div class="medals">${medals.join("")}</div>` +
    (sizes.length
      ? `<div class="slip-links"><span class="slip-cap">${key("↑↓")}加减一个大盲</span>${sizes.join(`<span class="sep" aria-hidden="true">·</span>`)}</div>`
      : "") +
    `</div>`
  );
}

function trayDenoms(table) {
  const bb = Math.max(2, Number(table.config?.bigBlind) || 50);
  const sb = Math.max(1, Number(table.config?.smallBlind) || Math.floor(bb / 2));
  return [
    { v: sb, art: "--chip-25" },
    { v: bb, art: "--chip-100" },
    { v: bb * 5, art: "--chip-500" },
    { v: bb * 25, art: "--chip-1000" },
    { v: bb * 100, art: "--chip-5000" },
  ];
}

function pushCap(ctx) {
  const legal = ctx.table.me?.legal;
  const s = ctx.meSeat;
  if (!legal || !s) return 0;
  const bounds = raiseBounds(ctx.table, legal, s);
  const chips = Number(s.chips) || 0;
  if (bounds.hasRaise) return Math.max(0, Math.min(chips, bounds.max - bounds.myBet));
  return Math.min(chips, Math.max(0, Number(legal.call) || 0));
}

function rackHtml(ctx, turn) {
  const cap = turn ? pushCap(ctx) : 0;
  const slots = trayDenoms(ctx.table)
    .map((d) => {
      const can = turn && push + d.v <= cap;
      let stack = "";
      for (let i = 0; i < 6; i += 1) stack += `<i style="--i:${i}"></i>`;
      return (
        `<button class="slot" type="button" data-chip="${d.v}" style="--art:var(${d.art})"${can ? "" : " disabled"} title="推出 ${fmtChips(d.v)} · 右键收回">` +
        `<span class="slot-stack" aria-hidden="true">${stack}</span><span class="slot-val">${shortChips(d.v)}</span></button>`
      );
    })
    .join("");
  return `<div class="rack${turn ? " is-live" : ""}" role="group" aria-label="筹码盘">${slots}</div>`;
}

function syncPushKey(ctx, turn) {
  const key = `${ctx.table.handNo}:${ctx.board.length}:${ctx.table.currentBet}:${turn ? 1 : 0}`;
  if (key !== pushKey) {
    pushKey = key;
    push = 0;
  }
}

function setPush(value) {
  const ctx = tableContext();
  if (!myTurn(ctx)) return;
  const next = clampInt(Math.round(Number(value) || 0), 0, pushCap(ctx));
  if (next === push) return;
  push = next;
  memo.delete("hud");
  memo.delete("pending");
  render();
}

function setPushTo(to) {
  const ctx = tableContext();
  const myBet = Number(ctx.meSeat?.bet) || 0;
  setPush(Number(to) - myBet);
}

/* The chips I'm holding over the line, and the bare felt I can knock on. */
function renderPending(ctx) {
  const el = $("#mybet");
  const knockEl = $("#knock");
  const turn = myTurn(ctx);
  const it = turn ? intent(ctx) : null;
  const bb = Number(ctx.table.config?.bigBlind) || 50;
  const sig = JSON.stringify([turn, it && [it.kind, it.amount, it.to, it.ok, it.ghost], ctx.portrait, ctx.meIndex, ctx.maxSeats, getSkin()]);
  if (memo.get("pending") === sig) return;
  memo.set("pending", sig);
  const p = ctx.layout[ctx.meIndex];
  if (!it || it.kind === "none" || !p) {
    el.hidden = true;
    knockEl.hidden = true;
    return;
  }
  knockEl.hidden = it.kind !== "check";
  el.hidden = it.kind === "check";
  for (const node of [el, knockEl]) {
    node.style.left = `${p.px.toFixed(2)}%`;
    node.style.top = `${p.py.toFixed(2)}%`;
  }
  if (el.hidden) return;
  el.className = `mybet${it.ghost ? " is-ghost" : ""}${it.ok ? "" : " is-bad"}${it.kind === "allin" || it.allIn ? " is-allin" : ""}`;
  el.disabled = !it.ok;
  el.innerHTML =
    `<span class="stack">${stackHtml(it.amount, bb, 9)}</span>` +
    `<span class="mybet-label">${esc(intentText(it))}</span>` +
    `<span class="mybet-hint">${it.ok ? (it.ghost ? "点筹码跟注" : "点筹码推出") : "再加些筹码"}</span>`;
}

async function commitPush() {
  const ctx = tableContext();
  if (!myTurn(ctx)) return;
  const it = intent(ctx);
  if (!it) return;
  if (it.kind === "check") return knock();
  if (!it.ok) {
    $("#mybet")?.animate?.(
      [{ transform: "translate(-50%, -50%)" }, { transform: "translate(calc(-50% - 4px), -50%)" }, { transform: "translate(calc(-50% + 4px), -50%)" }, { transform: "translate(-50%, -50%)" }],
      { duration: 220 },
    );
    return;
  }
  if (it.kind === "call") return sendAction("call");
  if (it.kind === "allin") return sendAction("allin", it.bounds.max);
  return sendAction(it.kind, it.to);
}

function knock() {
  const ctx = tableContext();
  if (!myTurn(ctx) || !ctx.table.me?.legal?.check) return;
  const k = $("#knock");
  k?.classList.add("is-knocked");
  if (!reducedMotion()) {
    $("#table")?.animate?.(
      [{ translate: "0 0" }, { translate: "0 2px" }, { translate: "0 0" }, { translate: "0 2px" }, { translate: "0 0" }],
      { duration: 280, easing: "ease-out" },
    );
  }
  setTimeout(() => sendAction("check"), 240);
}

function foldMine() {
  const ctx = tableContext();
  if (!myTurn(ctx) || !ctx.table.me?.legal?.fold) return;
  const hole = $("#seats .seat.is-me .hole");
  if (hole) {
    const rects = $$(".card", hole).map((c) => c.getBoundingClientRect());
    fx.muck(rects, $("#board").getBoundingClientRect());
    hole.style.visibility = "hidden";
  }
  sendAction("fold");
}

function presetList(table, bounds) {
  const pot = Number(table.pot) || 0;
  const callTo = bounds.callTo;
  const toCall = Math.max(0, callTo - bounds.myBet);
  const potAfterCall = pot + toCall;
  const at = (fraction) => clampInt(Math.round(callTo + potAfterCall * fraction), bounds.min, bounds.max);
  const list = [
    { label: "最小", value: bounds.min },
    { label: "⅓池", value: at(1 / 3) },
    { label: "½池", value: at(0.5) },
    { label: "⅔池", value: at(2 / 3) },
    { label: "底池", value: at(1) },
    { label: "全下", value: bounds.max },
  ];
  return list.map((p, i) => ({ ...p, disabled: i > 0 && i < 5 && p.value >= bounds.max && list[i - 1].value >= bounds.max }));
}

function raiseBounds(table, legal, mySeat) {
  const callTo = Math.max(0, Number(table.currentBet) || 0);
  const myBet = Math.max(0, Number(mySeat?.bet) || 0);
  const allIn = Math.max(0, Number(legal.allIn) || 0);
  let max = Number(legal.raise?.max);
  if (!Number.isFinite(max)) max = myBet + allIn;
  max = Math.max(0, Math.floor(max));
  let min = Number(legal.raise?.min);
  if (!Number.isFinite(min)) {
    if (typeof legal.bet === "number" && Number.isFinite(legal.bet)) min = legal.bet;
    else min = Math.max(callTo + (Number(table.config?.bigBlind) || 1), myBet + 1);
  }
  min = Math.ceil(min);
  if (min < callTo) min = callTo;
  if (min > max) min = max;
  const hasBet = legal.bet !== null && legal.bet !== undefined && legal.bet !== false;
  const canAggress = Boolean(legal.raise) || hasBet;
  return {
    hasRaise: canAggress && max > myBet && min > 0 && max >= min,
    min,
    max,
    callTo,
    myBet,
    fullStackTo: myBet + allIn,
  };
}

/* ---------- pre-actions ---------- */

function preActionValid(ctx) {
  if (!preAction) return false;
  const { table } = ctx;
  if (table.phase !== "hand") return false;
  if (preAction.hand !== table.handNo || preAction.street !== ctx.board.length) return false;
  if ((preAction.kind === "check" || preAction.kind === "call") && preAction.callTo !== (Number(table.currentBet) || 0)) return false;
  const s = ctx.meSeat;
  return Boolean(s && !s.folded && !s.allIn && !s.out);
}

function schedulePreAction() {
  clearTimeout(preTimer);
  if (!preAction || !state?.table) return;
  const ctx = tableContext();
  if (!preActionValid(ctx)) {
    preAction = null;
    return;
  }
  if (!myTurn(ctx)) return;
  preTimer = setTimeout(() => {
    const now = tableContext();
    if (!preAction || !myTurn(now) || !preActionValid(now)) return;
    const legal = now.table.me.legal;
    const kind = preAction.kind;
    preAction = null;
    if (kind === "checkfold" || kind === "fold") sendAction(legal.check ? "check" : "fold");
    else if (kind === "check") legal.check ? sendAction("check") : render();
    else if (kind === "call") Number(legal.call) > 0 ? sendAction("call") : legal.check ? sendAction("check") : render();
    else if (kind === "callany") sendAction(legal.check ? "check" : "call");
  }, 380);
}

/* ---------- dock ---------- */

function renderDock() {
  if (!dockOpen) return;
  const list = $("#log-list");
  const logs = Array.isArray(state?.table?.log) ? state.table.log : [];
  const sig = `${logs.length}:${logs.at(-1)?.at}`;
  if (memo.get("dock") === sig) return;
  memo.set("dock", sig);
  const stick = list.scrollHeight - list.scrollTop - list.clientHeight < 30;
  list.innerHTML = logs.length
    ? logs
        .slice(-80)
        .map(
          (e) =>
            `<li class="log-item" data-kind="${esc(e.kind || "system")}"><span class="log-time">${formatClock(e.at)}</span>${esc(e.text || "")}</li>`,
        )
        .join("")
    : `<li class="log-item" data-kind="system">还没有记录</li>`;
  if (stick || list.dataset.init !== "1") list.scrollTop = list.scrollHeight;
  list.dataset.init = "1";
}

function toggleDock(open = !dockOpen) {
  dockOpen = open;
  memo.delete("dock");
  render();
  if (dockOpen && NARROW.matches) $("#chat-text")?.focus();
}

/* ============================== actions ============================== */

async function sendAction(type, amount) {
  const table = state?.table;
  if (!table || table.phase !== "hand" || !table.me?.legal) return;
  if (peerDown()) {
    toast("主机连接已断开", "error");
    return;
  }
  if (pending.has("action") || awaitingState) return;
  pending.add("action");
  preAction = null;
  if (!DEMO) awaitingState = true;
  applyPending();
  try {
    const body = { type };
    if (amount !== undefined && amount !== null) body.amount = Math.round(Number(amount));
    if (DEMO) {
      const result = demo.post("/api/action", body);
      if (!result.ok) toast(result.error || "这个动作现在不可用", "warn");
      return;
    }
    const data = await request("/api/action", body);
    if (data?.state) applyState(data.state);
  } catch (error) {
    awaitingState = false;
    toast(error.message || "操作失败", "error");
  } finally {
    pending.delete("action");
    applyPending();
  }
}

/* ============================== settlement ============================== */

function standings() {
  const table = state.table;
  const transfers = table.settlement?.transfers || [];
  const config = table.config || {};
  const rows = new Map();
  const ensure = (id, name, avatar) => {
    if (!rows.has(id)) rows.set(id, { id, name: name || "玩家", avatar: avatar || "", chips: 0, amount: 0 });
    const row = rows.get(id);
    if (name && row.name === "玩家") row.name = name;
    if (avatar && !row.avatar) row.avatar = avatar;
    return row;
  };
  for (const s of table.seats || []) ensure(s.id, s.name, s.avatar);
  if (transfers.length) {
    for (const t of transfers) {
      const from = ensure(t.from, t.fromName);
      const to = ensure(t.to, t.toName);
      from.chips -= Number(t.amountChips) || 0;
      to.chips += Number(t.amountChips) || 0;
      from.amount -= Number(t.amount) || 0;
      to.amount += Number(t.amount) || 0;
    }
  } else {
    for (const s of table.seats || []) {
      const row = ensure(s.id);
      row.chips = (Number(s.chips) || 0) - (Number(config.startingChips) || 0);
      row.amount = row.chips * (Number(config.chipValue) || 0);
    }
  }
  return [...rows.values()].sort((a, b) => b.chips - a.chips);
}

function netClass(n) {
  return n > 0 ? "up" : n < 0 ? "down" : "even";
}

function signed(n, fmt) {
  if (n > 0) return `+${fmt(n)}`;
  if (n < 0) return `−${fmt(Math.abs(n))}`;
  return fmt(0);
}

function renderSettlement() {
  const table = state.table;
  const settlement = table.settlement;
  const transfers = Array.isArray(settlement.transfers) ? settlement.transfers : [];
  const myId = state?.me?.id || table.me?.id;
  const config = table.config || {};
  const unit = transfers[0]?.unit || config.unit || "cost";
  const money = (n) => formatAmount(n, unit, config.currency);
  const open = transfers.filter((t) => t.status !== "verified" && t.status !== "small").length;

  const rows = standings();
  const me = rows.find((r) => r.id === myId);
  const myRank = rows.indexOf(me) + 1;
  $("#settle-title").textContent =
    me && rows.length > 1 ? (myRank === 1 && me.chips > 0 ? "今夜，你是赢家" : me.chips > 0 ? "今夜小有斩获" : me.chips < 0 ? "今夜手气欠佳" : "今夜不输不赢") : "今夜战绩";
  $("#settle-sub").textContent = `${table.name || "牌桌"} · 共 ${fmtChips(table.handNo)} 手 · ${rows.length} 位玩家`;

  const step = (row, place) => {
    const inner =
      (place === 1 ? `<span class="step-trophy" aria-hidden="true"></span>` : "") +
      `<div class="av" aria-hidden="true">${avatarInner(row.avatar, avatarKey(row.avatar))}</div>` +
      `<span class="step-name">${esc(row.name)}${row.id === myId ? "（你）" : ""}</span>` +
      `<span class="step-net ${netClass(row.chips)}">${signed(row.chips, fmtChips)}</span>` +
      `<span class="step-money">${esc(signed(row.amount, (n) => money(n)))}</span>` +
      `<span class="plinth">${place}</span>`;
    return `<div class="step step-${place}">${inner}</div>`;
  };
  const top = rows.slice(0, 3);
  const order = top.length === 3 ? [top[1], top[0], top[2]] : top.length === 2 ? [top[1], top[0]] : top;
  const places = top.length === 3 ? [2, 1, 3] : top.length === 2 ? [2, 1] : [1];
  const podiumSig = JSON.stringify([rows.slice(0, 3), getSkin()]);
  if (memo.get("podium") !== podiumSig) {
    memo.set("podium", podiumSig);
    $("#podium").innerHTML = rows.length >= 2 ? order.map((r, i) => step(r, places[i])).join("") : "";
    $("#podium").style.gridTemplateColumns = `repeat(${order.length}, minmax(0, 220px))`;
  }
  $("#ranks").innerHTML = rows
    .slice(3)
    .map(
      (r, i) =>
        `<li class="rank-row"><span class="rank-no">${i + 4}</span>` +
        `<div class="av" aria-hidden="true">${avatarInner(r.avatar, avatarKey(r.avatar))}</div>` +
        `<span>${esc(r.name)}${r.id === myId ? "（你）" : ""}</span>` +
        `<span class="rank-net ${netClass(r.chips)}">${signed(r.chips, fmtChips)}<small>${esc(signed(r.amount, (n) => money(n)))}</small></span></li>`,
    )
    .join("");

  $("#ledger-count").textContent = transfers.length ? `${transfers.length} 笔 · ${open} 笔未结清` : "";
  const toIssue = transfers.filter((t) => t.from === myId && (t.status === "pending" || t.status === "failed")).length;
  const toVerify = transfers.filter((t) => t.to === myId && t.key && t.status !== "verified").length;
  const issueAll = $("#settle-issue-all");
  const verifyAll = $("#settle-verify-all");
  if (!pending.has("settle-issue-all")) {
    issueAll.hidden = toIssue < 2;
    issueAll.textContent = `一键签发（${toIssue}）`;
  }
  if (!pending.has("settle-verify-all")) {
    verifyAll.hidden = toVerify < 2;
    verifyAll.textContent = `一键验证（${toVerify}）`;
  }

  const holder = $("#settle-cards");
  const avatars = new Map((table.seats || []).map((s) => [s.id, s.avatar]));
  holder.innerHTML = transfers.length
    ? transfers.map((t) => billHtml(t, myId, config, avatars)).join("")
    : `<div class="settle-empty">今晚没有需要结算的账。</div>`;
}

function billHtml(t, myId, config, avatars) {
  const isPayer = t.from === myId;
  const isPayee = t.to === myId;
  const status = t.status || "pending";
  const hasKey = Boolean(t.key);
  const role = isPayer ? `<span class="bill-role">你付</span>` : isPayee ? `<span class="bill-role in">你收</span>` : "";
  const keyHelp = isPayee
    ? hasKey
      ? "只有你看得到这把 key"
      : "等对方签发"
    : isPayer
      ? status === "issued" || status === "verified"
        ? "已签发，收款人可见"
        : "签发后只交给收款人"
      : "仅交易双方可见";

  const actions = [];
  if (isPayer && (status === "pending" || status === "failed")) {
    actions.push(`<button class="btn btn-primary btn-sm" type="button" data-issue="${esc(t.id)}" data-pending-key="settle:${esc(t.id)}">签发 key 付账</button>`);
    if (!state.profile?.gatewayUrl) {
      actions.push(`<button class="btn btn-ghost btn-sm" type="button" data-share-gateway data-pending-key="share-gateway">共享网关</button>`);
    }
  }
  if (isPayee && hasKey && status !== "verified") {
    actions.push(`<button class="btn btn-primary btn-sm" type="button" data-verify="${esc(t.id)}" data-pending-key="settle:${esc(t.id)}">验证 key 收账</button>`);
  }
  if (isPayee && hasKey) {
    actions.push(`<button class="btn btn-outline btn-sm" type="button" data-copy-value="${esc(t.key)}">复制 key</button>`);
    actions.push(`<button class="btn btn-ghost btn-sm" type="button" data-copy-transfer="${esc(t.id)}">复制接入信息</button>`);
  }
  if (!actions.length) {
    const note = { verified: "已结清", failed: "等待重新签发", issued: "等待收款人验证", small: "低于最小结算额，免结", pending: "等待付款人签发" }[status] || "";
    if (note) actions.push(`<span class="bill-note">${note}</span>`);
  }

  return (
    `<article class="bill${isPayer || isPayee ? " is-mine" : ""}" data-status="${esc(status)}">` +
    `<div class="bill-top"><span>欠条 · IOU</span><span class="bill-status">${esc(statusLabel(status, isPayer, isPayee))}</span></div>` +
    `<div class="bill-parties">` +
    `<div class="av" aria-hidden="true">${avatarInner(avatars.get(t.from), avatarKey(avatars.get(t.from)))}</div>` +
    `<span class="bill-who">${esc(t.fromName || "玩家")}</span><span class="bill-arrow" aria-hidden="true"></span>` +
    `<span class="bill-who">${esc(t.toName || "玩家")}</span>` +
    `<div class="av" aria-hidden="true">${avatarInner(avatars.get(t.to), avatarKey(avatars.get(t.to)))}</div>` +
    `</div>` +
    `<div class="bill-amount">${esc(formatAmount(t.amount, t.unit || config.unit, config.currency))}${role}</div>` +
    `<div class="bill-chips">${fmtChips(t.amountChips)} 筹码</div>` +
    `<div class="bill-key"><span class="key-help">${esc(keyHelp)}</span>` +
    (hasKey ? `<code>${esc(t.key)}</code>` : "") +
    `</div>` +
    `<div class="bill-meta">` +
    (t.expires ? `<span>key 到期 ${esc(formatExpiry(t.expires))}</span>` : "") +
    (t.error ? `<span class="bill-error">${esc(t.error)}</span>` : "") +
    `</div>` +
    `<div class="bill-actions">${actions.join("")}</div>` +
    (status === "verified" ? `<span class="bill-stamp" aria-hidden="true"></span>` : "") +
    `</article>`
  );
}

function statusLabel(status, isPayer, isPayee) {
  if (status === "pending") return isPayee ? "待对方签发" : "待签发";
  if (status === "issued") return isPayee ? "待你验证" : "已签发";
  if (status === "failed") return "失败";
  if (status === "small") return "免结";
  if (status === "verified") return "已结清";
  return String(status || "未知");
}

async function issueTransfer(id) {
  const result = await post("/api/settlement/issue", { transferId: id }, `settle:${id}`);
  if (result.ok) toast("已签发 key，等待对方验证", "info");
}

async function verifyTransfer(id) {
  const result = await post("/api/settlement/verify", { transferId: id }, `settle:${id}`);
  if (result.ok) toast("key 验证通过，这笔已结清", "info");
}

async function bulk(kind) {
  const busyKey = kind === "issue" ? "settle-issue-all" : "settle-verify-all";
  if (pending.has(busyKey) || [...pending].some((key) => key.startsWith("settle:"))) return;
  const transfers = state?.table?.settlement?.transfers || [];
  const myId = state?.me?.id;
  const ids = transfers
    .filter((t) =>
      kind === "issue"
        ? t.from === myId && (t.status === "pending" || t.status === "failed")
        : t.to === myId && t.key && t.status !== "verified",
    )
    .map((t) => t.id);
  if (!ids.length) return;
  const btn = kind === "issue" ? $("#settle-issue-all") : $("#settle-verify-all");
  let done = 0;
  for (const id of ids) {
    if (btn) btn.textContent = `${kind === "issue" ? "签发" : "验证"}中 ${done + 1}/${ids.length}…`;
    const result = await post(kind === "issue" ? "/api/settlement/issue" : "/api/settlement/verify", { transferId: id }, busyKey);
    if (!result.ok) break;
    done += 1;
  }
  if (done) toast(`已${kind === "issue" ? "签发" : "验证"} ${done} 笔`, "info");
  render();
}

async function shareGateway() {
  const result = await post("/api/tailscale/serve-gateway", { port: 8444 }, "share-gateway");
  if (result.ok) toast(`网关已共享：${result.url}`, "info");
}

function copyTransferInfo(id) {
  const transfer = state?.table?.settlement?.transfers?.find((t) => t.id === id);
  if (!transfer?.key) {
    toast("还没有收到 key", "warn");
    return;
  }
  const url = transfer.gatewayUrl || "(对方没有填网关地址)";
  copyText(
    `网关地址：${url}\nAPI key：${transfer.key}\n用法：OpenAI 兼容客户端，base URL 指向网关（通常加 /v1），API key 填上一行。`,
    "接入信息已复制",
  );
}

/* ============================== confirm ============================== */

function askConfirm(text, title = "确认", okLabel = "确认") {
  if (confirmResolve) return Promise.resolve(false);
  return new Promise((resolve) => {
    confirmResolve = resolve;
    $("#confirm-title").textContent = title;
    $("#confirm-text").textContent = text;
    $("#confirm-ok").textContent = okLabel;
    const dialog = $("#modal-confirm");
    if (dialog && !dialog.open) dialog.showModal();
  });
}

function finishConfirm(value) {
  const resolve = confirmResolve;
  confirmResolve = null;
  const dialog = $("#modal-confirm");
  if (dialog?.open) dialog.close();
  if (resolve) resolve(value);
}

/* ============================== host / table lifecycle ============================== */

async function startHand() {
  const result = await post("/api/table/start", {}, "start");
  if (result.ok) setView("table");
}

async function nextHand() {
  const result = await post("/api/table/next", {}, "next");
  if (result.ok) setView("table");
}

async function endTable() {
  const table = state?.table;
  if (!table) return;
  if (table.phase === "hand") {
    toast("先打完这一手再收桌", "warn");
    return;
  }
  if (!(await askConfirm("收桌后进入结算，不能再发牌。", "收桌结算", "收桌"))) return;
  const result = await post("/api/table/end", {}, "end");
  if (result.ok) toast("正在生成结算…", "info");
}

async function leaveTable() {
  const table = state?.table;
  if (!table) return;
  const host = Boolean(state.me?.isHost);
  if (host && table.phase === "hand") {
    toast("先打完这一手再离桌", "warn");
    return;
  }
  const unsettled = (table.settlement?.transfers || []).filter((t) => t.status === "pending" || t.status === "issued").length;
  let message = host ? "你是房主，离桌会解散牌局。" : "";
  if (unsettled) message += `还有 ${unsettled} 笔未结清，离桌后不会自动完成。`;
  message += "确认离桌？";
  if (!(await askConfirm(message, "离桌", "离桌"))) return;
  const result = await post("/api/table/leave", { force: unsettled > 0 }, "leave");
  if (result.ok) {
    sheet = "home";
    memo.clear();
    prev = null;
    fx.clear();
    if (DEMO) setView("lounge");
  }
}

async function submitRebuy() {
  const amount = Number($("#rebuy-amount")?.value);
  if (!Number.isInteger(amount) || amount <= 0) {
    toast("补码数量需要是正整数", "warn");
    return;
  }
  const result = await post("/api/table/rebuy", { amount }, "rebuy");
  if (result.ok) {
    rebuyOpen = false;
    toast(`已补入 ${fmtChips(amount)} 筹码`, "info");
    memo.delete("hud");
    render();
  }
}

/* ============================== lobby handlers ============================== */

function bindLounge() {
  // The magpie page frame is sandbox="allow-scripts" (no allow-forms), so the
  // browser refuses native form submission. Turn a submit-button click or an
  // Enter press into the same submit event our handlers already listen for.
  document.addEventListener(
    "click",
    (event) => {
      const button = event.target.closest?.('button[type="submit"]');
      const form = button?.form;
      if (!form) return;
      event.preventDefault();
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    },
    true,
  );
  document.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Enter" || event.target.matches?.("textarea")) return;
      const form = event.target.closest?.("form");
      if (!form || !form.querySelector('button[type="submit"]')) return;
      event.preventDefault();
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    },
    true,
  );

  $("#player-card").addEventListener("click", () => setSheet("profile"));
  $("#lounge-view").addEventListener("click", (event) => {
    const go = event.target.closest?.("[data-sheet]");
    if (go) {
      setSheet(go.dataset.sheet);
      return;
    }
    const stake = event.target.closest?.(".stake");
    if (stake) {
      $("#host-sb").value = stake.dataset.sb;
      $("#host-bb").value = stake.dataset.bb;
      $("#host-chips").value = stake.dataset.buyin;
      syncHostForm();
      return;
    }
    const speed = event.target.closest?.("#speed .pill");
    if (speed) {
      $("#host-seconds").value = speed.dataset.seconds;
      syncHostForm();
      return;
    }
    const step = event.target.closest?.("[data-seats-step]");
    if (step) {
      const input = $("#host-seats");
      input.value = String(clampInt(Number(input.value) + Number(step.dataset.seatsStep), 2, 9));
      syncHostForm();
    }
  });

  $("#host-form").addEventListener("submit", onHostSubmit);
  $("#host-form").addEventListener("input", syncHostForm);
  $("#host-unit").addEventListener("change", () => {
    const unit = $("#host-unit").value;
    const input = $("#host-chip-value");
    const current = Number(input.value);
    const otherDefault = unit === "tokens" ? 0.0005 : 100;
    if (!Number.isFinite(current) || current <= 0 || current === otherDefault) {
      input.value = unit === "tokens" ? "100" : "0.0005";
    }
    syncHostForm();
  });
  $("#join-form").addEventListener("submit", onJoinSubmit);
  $("#lounge-profile-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const result = await saveProfile("#lounge-name", null);
    if (result.ok) setSheet("home");
  });

  document.addEventListener("click", (event) => {
    const avatarButton = event.target.closest?.("[data-avatar]");
    if (avatarButton) {
      selectedAvatar = avatarButton.dataset.avatar || "🦊";
      avatarTouched = true;
      applyAvatarSelection();
      if (sheet === "profile") paintAvatar($("#avatar-hero"), selectedAvatar);
      return;
    }
    const copyButton = event.target.closest?.("[data-copy-value]");
    if (copyButton) {
      copyText(copyButton.dataset.copyValue || "", "已复制");
      return;
    }
    const closeButton = event.target.closest?.("[data-close]");
    if (closeButton) {
      const dialog = document.getElementById(DIALOG_IDS[closeButton.dataset.close]);
      if (dialog?.open) dialog.close();
    }
  });
}

async function onHostSubmit(event) {
  event.preventDefault();
  const name = ($("#host-name").value || "").trim() || `${state?.profile?.name || "我的"}牌局`;
  const sb = Number($("#host-sb").value);
  const bb = Number($("#host-bb").value);
  const ante = Number($("#host-ante").value);
  const starting = Number($("#host-chips").value);
  const maxSeats = Number($("#host-seats").value);
  const seconds = Number($("#host-seconds").value);
  const unit = $("#host-unit").value === "tokens" ? "tokens" : "cost";
  const chipValue = Number($("#host-chip-value").value);

  if (!Number.isFinite(sb) || !Number.isFinite(bb) || sb < 1 || bb < sb) {
    toast("大盲需要大于等于小盲", "warn");
    return;
  }
  if (!Number.isFinite(starting) || starting < bb * 2) {
    toast("带入至少是两个大盲", "warn");
    return;
  }
  if (!Number.isFinite(chipValue) || chipValue <= 0) {
    toast("筹码价值需要大于 0", "warn");
    return;
  }
  if (!Number.isFinite(maxSeats) || maxSeats < 2 || maxSeats > 9) {
    toast("座位数需要在 2 – 9 之间", "warn");
    return;
  }

  const config = {
    smallBlind: Math.round(sb),
    bigBlind: Math.round(bb),
    ante: Math.max(0, Math.round(Number.isFinite(ante) ? ante : 0)),
    startingChips: Math.round(starting),
    maxSeats: Math.round(maxSeats),
    unit,
    chipValue,
    currency: unit === "tokens" ? "TOKENS" : "USD",
    actionSeconds: clampInt(Number(seconds) || 30, 5, 300),
  };
  const result = await post("/api/table/host", { name, config }, "host");
  if (result.ok) {
    lastInvite = result.invite || state?.table?.invite || lastInvite;
    sheet = "home";
    setView("table");
    if (lastInvite) showInvite(lastInvite);
  }
}

async function onJoinSubmit(event) {
  event.preventDefault();
  const code = extractInviteCode(($("#join-code").value || "").trim());
  if (!code) {
    toast("先粘贴邀请码或带邀请码的链接", "warn");
    return;
  }
  const result = await post("/api/table/join", { code }, "join");
  if (result.ok) {
    sheet = "home";
    toast("已入座", "info");
  }
}

async function saveProfile(nameSelector, gatewaySelector) {
  const name = ($(nameSelector).value || "").trim();
  if (!name) {
    toast("昵称不能为空", "warn");
    return { ok: false };
  }
  const gatewayUrl = gatewaySelector ? ($(gatewaySelector).value || "").trim() : state?.profile?.gatewayUrl || "";
  const result = await post("/api/profile", { name, avatar: selectedAvatar, gatewayUrl }, "profile");
  if (result.ok) {
    avatarTouched = false;
    memo.clear();
    toast("资料已保存", "info");
    render();
  }
  return result;
}

/* ============================== table / HUD handlers ============================== */

function bindTable() {
  $("#table").addEventListener("click", (event) => {
    if (event.target.closest?.("[data-invite-seat]")) {
      showInvite();
      return;
    }
    if (event.target.closest?.("#mybet")) {
      if (Date.now() - turnShownAt >= 450) commitPush();
      return;
    }
    if (event.target.closest?.("#knock")) {
      if (Date.now() - turnShownAt >= 450) knock();
      return;
    }
    const host = event.target.closest?.("[data-host]");
    if (host) hostAction(host.dataset.host);
  });
  $("#table").addEventListener("dblclick", (event) => {
    if (event.target.closest?.(".seat.is-me.is-live .hole")) foldMine();
  });
  // Push your cards toward the middle to fold, the way you would at a real table.
  $("#seats").addEventListener("pointerdown", (event) => {
    const hole = event.target.closest?.(".seat.is-me.is-live .hole");
    if (!hole || event.button > 0) return;
    event.preventDefault();
    try {
      hole.setPointerCapture(event.pointerId);
    } catch {}
    const sx = event.clientX;
    const sy = event.clientY;
    const move = (ev) => {
      const dx = ev.clientX - sx;
      const dy = Math.min(12, ev.clientY - sy);
      hole.classList.add("is-drag");
      hole.style.translate = `calc(-50% + ${dx}px) ${dy}px`;
      hole.style.rotate = `${dx * 0.04}deg`;
    };
    const up = (ev) => {
      hole.removeEventListener("pointermove", move);
      hole.removeEventListener("pointerup", up);
      hole.removeEventListener("pointercancel", up);
      hole.classList.remove("is-drag");
      const far = sy - ev.clientY > Math.max(60, hole.getBoundingClientRect().height * 0.7);
      if (far && ev.type === "pointerup") {
        foldMine();
        return;
      }
      hole.style.translate = "";
      hole.style.rotate = "";
    };
    hole.addEventListener("pointermove", move);
    hole.addEventListener("pointerup", up);
    hole.addEventListener("pointercancel", up);
  });
  $("#dock-close").addEventListener("click", () => toggleDock(false));
  $("#chat-form").addEventListener("submit", onChat);
}

function hostAction(kind) {
  if (kind === "start") startHand();
  else if (kind === "next") nextHand();
  else if (kind === "end") endTable();
}

function bindHud() {
  const hud = $("#action-bar");
  hud.addEventListener("click", (event) => {
    const button = event.target.closest?.("button");
    if (!button || button.disabled) return;
    if (button.dataset.chip) {
      setPush(push + Number(button.dataset.chip));
      return;
    }
    if (button.dataset.pushTo) {
      setPushTo(Number(button.dataset.pushTo));
      return;
    }
    if (button.hasAttribute("data-clear")) {
      setPush(0);
      return;
    }
    if (button.hasAttribute("data-go") || button.dataset.act === "fold") {
      // The slip changes under the pointer when the turn arrives; a click that
      // lands right then was meant for the old one.
      if (Date.now() - turnShownAt < 450) return;
      if (button.dataset.act === "fold") foldMine();
      else commitPush();
      return;
    }
    if (button.dataset.host) {
      hostAction(button.dataset.host);
      return;
    }
    if (button.dataset.pre) {
      const kind = button.dataset.pre;
      const table = state.table;
      preAction =
        preAction?.kind === kind
          ? null
          : { kind, hand: table.handNo, street: (table.board || []).length, callTo: Number(table.currentBet) || 0 };
      memo.delete("hud");
      render();
      return;
    }
    if (button.dataset.hud === "invite") showInvite();
    else if (button.dataset.hud === "settle") setView("settlement");
    else if (button.dataset.hud === "rebuy") {
      rebuyOpen = !rebuyOpen;
      memo.delete("hud");
      render();
      if (rebuyOpen) $("#rebuy-amount")?.focus();
    }
  });
  hud.addEventListener("contextmenu", (event) => {
    const slot = event.target.closest?.("[data-chip]");
    if (!slot) return;
    event.preventDefault();
    setPush(push - Number(slot.dataset.chip));
  });
  hud.addEventListener(
    "wheel",
    (event) => {
      if (!event.target.closest?.(".rack.is-live")) return;
      event.preventDefault();
      const bb = Number(state?.table?.config?.bigBlind) || 1;
      setPush(push + (event.deltaY < 0 ? bb : -bb));
    },
    { passive: false },
  );
  hud.addEventListener("submit", (event) => {
    if (event.target.id === "rebuy-form") {
      event.preventDefault();
      submitRebuy();
    }
  });
}

/* ============================== dialogs ============================== */

function bindDialogs() {
  $("#btn-invite").addEventListener("click", () => showInvite());
  $("#btn-settlement").addEventListener("click", () => setView("settlement"));
  $("#btn-settings").addEventListener("click", openSettings);
  $("#btn-log").addEventListener("click", () => toggleDock());
  $("#btn-leave").addEventListener("click", leaveTable);
  $("#btn-end").addEventListener("click", endTable);
  $("#confirm-ok").addEventListener("click", () => finishConfirm(true));
  $("#confirm-cancel").addEventListener("click", () => finishConfirm(false));
  $("#modal-confirm").addEventListener("close", () => {
    if (confirmResolve) {
      const resolve = confirmResolve;
      confirmResolve = null;
      resolve(false);
    }
  });
  $("#settle-back").addEventListener("click", () => setView("table"));
  $("#settle-issue-all").addEventListener("click", () => bulk("issue"));
  $("#settle-verify-all").addEventListener("click", () => bulk("verify"));
  $("#settle-cards").addEventListener("click", (event) => {
    if (event.target.closest?.("[data-share-gateway]")) {
      shareGateway();
      return;
    }
    const info = event.target.closest?.("[data-copy-transfer]");
    if (info) {
      copyTransferInfo(info.dataset.copyTransfer);
      return;
    }
    const issue = event.target.closest?.("[data-issue]");
    if (issue) {
      issueTransfer(issue.dataset.issue);
      return;
    }
    const verify = event.target.closest?.("[data-verify]");
    if (verify) verifyTransfer(verify.dataset.verify);
  });

  $("#copy-code").addEventListener("click", () => copyText($("#invite-code").value, "邀请码已复制"));
  $("#copy-direct").addEventListener("click", () => copyText($("#invite-direct").value, "直连地址已复制"));

  $("#settings-profile-form").addEventListener("submit", (event) => {
    event.preventDefault();
    saveProfile("#settings-name", "#settings-gateway");
  });
  $("#health-check").addEventListener("click", checkHealth);
  $("#btn-tailscale-serve").addEventListener("click", () => serveTailscale("table"));
  $("#btn-tailscale-gateway").addEventListener("click", () => serveTailscale("gateway"));
  $("#btn-bank-key").addEventListener("click", createBankKey);
  $("#verify-form").addEventListener("submit", onVerifyKey);

  for (const id of Object.values(DIALOG_IDS)) {
    const dialog = document.getElementById(id);
    if (!dialog) continue;
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) dialog.close();
    });
  }
}

function bindTopbar() {
  $("#btn-skin").addEventListener("click", () => setActiveSkin(getSkin() === "gilded" ? "saintdenis" : "gilded"));
  document.addEventListener("click", (event) => {
    const option = event.target.closest?.("[data-skin-choice]");
    if (option) setActiveSkin(option.dataset.skinChoice);
  });
  $("#modal-settings").addEventListener("close", () => $("#settings-key-list")?.replaceChildren());
}

function showInvite(invite) {
  const value = invite || state?.table?.invite || lastInvite;
  if (!value?.code) {
    toast("邀请码还没生成，稍等一下", "warn");
    return;
  }
  lastInvite = value;
  $("#invite-code").value = value.servedCode || value.code || "";
  $("#invite-direct").value = value.served || value.direct || "";
  $("#invite-served").textContent = value.served ? `Serve：${value.served}` : "";
  const dialog = $("#modal-invite");
  if (dialog && !dialog.open) dialog.showModal();
}

async function onChat(event) {
  event.preventDefault();
  const input = $("#chat-text");
  const text = (input.value || "").trim();
  if (!text) return;
  const result = await post("/api/chat", { text }, "chat");
  if (result.ok) {
    input.value = "";
    memo.delete("dock");
    renderDock();
    const list = $("#log-list");
    if (list) list.scrollTop = list.scrollHeight;
  }
}

function openSettings() {
  const profile = state?.profile || {};
  $("#settings-name").value = profile.name || "";
  $("#settings-gateway").value = profile.gatewayUrl || "";
  applyAvatarSelection();
  renderSettingsData();
  const dialog = $("#modal-settings");
  if (dialog && !dialog.open) dialog.showModal();
  loadSettingsData();
}

async function loadSettingsData() {
  if (DEMO) {
    keysInfo = state?.keys || {};
    tailscaleInfo = {
      installed: Boolean(state?.host?.tailscale),
      name: state?.host?.name || "",
      ip: state?.host?.ip || "",
      dns: state?.host?.dns || "",
      serve: state?.host?.serve || "",
    };
    healthInfo = { ok: true, uptime: 3725, version: state?.version || "0.1.0" };
    renderSettingsData();
    return;
  }
  const [keysResult, tailscaleResult, healthResult] = await Promise.allSettled([
    request("/api/keys"),
    request("/api/tailscale"),
    request("/api/health"),
  ]);
  keysInfo = keysResult.status === "fulfilled" ? keysResult.value : { magpie: false, error: keysResult.reason?.message || "读取失败" };
  tailscaleInfo =
    tailscaleResult.status === "fulfilled" ? tailscaleResult.value : { installed: false, error: tailscaleResult.reason?.message || "读取失败" };
  healthInfo = healthResult.status === "fulfilled" ? healthResult.value : { ok: false, error: healthResult.reason?.message || "读取失败" };
  renderSettingsData();
}

function renderSettingsData() {
  const keys = keysInfo || state?.keys || {};
  const tailscale = tailscaleInfo || {};
  const health = healthInfo || null;

  $("#health-status").innerHTML = health
    ? `<div><dt>服务</dt><dd class="${health.ok === false ? "warn" : "ok"}">${health.ok === false ? "不可用" : "正常"}</dd></div>` +
      `<div><dt>版本</dt><dd>${esc(health.version || state?.version || "—")}</dd></div>` +
      `<div><dt>运行</dt><dd>${esc(formatUptime(health.uptime))}</dd></div>` +
      (health.error ? `<div><dt>错误</dt><dd class="warn">${esc(health.error)}</dd></div>` : "")
    : `<div><dt>状态</dt><dd>未检查</dd></div>`;

  const installed = tailscale.installed === true;
  $("#settings-tailscale-status").innerHTML =
    `<div><dt>Tailscale</dt><dd class="${installed ? "ok" : "warn"}">${installed ? "已安装" : "未连接或未安装"}</dd></div>` +
    (tailscale.name ? `<div><dt>主机</dt><dd>${esc(tailscale.name)}</dd></div>` : "") +
    (tailscale.ip ? `<div><dt>IP</dt><dd>${esc(tailscale.ip)}</dd></div>` : "") +
    (tailscale.dns ? `<div><dt>DNS</dt><dd>${esc(tailscale.dns)}</dd></div>` : "") +
    `<div><dt>Serve</dt><dd>${esc(tailscale.serve || tailscale.serveGateway || "未开启")}</dd></div>` +
    (tailscale.error ? `<div><dt>错误</dt><dd class="warn">${esc(tailscale.error)}</dd></div>` : "");

  const magpie = keys.magpie === true;
  $("#settings-keys-status").innerHTML =
    `<div><dt>magpie CLI</dt><dd class="${magpie ? "ok" : "warn"}">${magpie ? `已就绪 · ${esc(keys.bin || "magpie")}` : "未找到"}</dd></div>` +
    `<div><dt>issuer</dt><dd>${keys.issuer?.name ? `${esc(keys.issuer.name)} <span class="muted">${esc(keys.issuer.id || "")}</span>` : "未设置"}</dd></div>` +
    (keys.error ? `<div><dt>错误</dt><dd class="warn">${esc(keys.error)}</dd></div>` : "");

  const all = Array.isArray(keys.all) ? keys.all : [];
  $("#settings-key-list").innerHTML = all.length
    ? all
        .map(
          (key) =>
            `<div class="key-item"><span class="key-name">${esc(key.name || key.id || "key")}</span>` +
            `<span class="key-state">${esc(key.state || "")}${key.limit ? ` · ${esc(key.limit)}` : ""}</span></div>`,
        )
        .join("")
    : `<div class="key-item"><span class="key-state">还没有 gateway key</span></div>`;

  lockButton($("#btn-tailscale-serve"), DEMO || !installed, DEMO ? "演示模式不支持" : "Tailscale 未就绪");
  lockButton($("#btn-tailscale-gateway"), DEMO || !installed, DEMO ? "演示模式不支持" : "Tailscale 未就绪");
  lockButton($("#btn-bank-key"), DEMO || !magpie, DEMO ? "演示模式不支持" : "magpie 未就绪");
  applyPending();
}

function lockButton(button, locked, title) {
  if (!button) return;
  if (locked) {
    button.dataset.locked = "1";
    if (title) button.title = title;
  } else {
    delete button.dataset.locked;
    button.removeAttribute("title");
  }
}

async function checkHealth() {
  if (DEMO) {
    healthInfo = { ok: true, uptime: 3725, version: state?.version || "0.1.0" };
    renderSettingsData();
    toast("演示模式：本机服务状态为示例", "info");
    return;
  }
  try {
    healthInfo = await request("/api/health");
    toast("本机牌局服务正常", "info");
  } catch (error) {
    healthInfo = { ok: false, error: error.message };
    toast(`服务检查失败：${error.message}`, "error");
  }
  renderSettingsData();
}

async function serveTailscale(kind) {
  if (DEMO) {
    toast("演示模式不支持 Tailscale 操作", "warn");
    return;
  }
  const path = kind === "gateway" ? "/api/tailscale/serve-gateway" : "/api/tailscale/serve";
  const port = kind === "gateway" ? 8444 : 8443;
  const result = await post(path, { port }, kind === "gateway" ? "tailscale-gateway" : "tailscale-serve");
  if (result.ok) {
    toast(`Tailscale Serve 已更新（:${port}）`, "info");
    loadSettingsData();
  }
}

async function createBankKey() {
  if (DEMO) {
    toast("演示模式不支持签发真实 key", "warn");
    return;
  }
  const result = await post("/api/keys/bank", {}, "bank-key");
  if (result.ok) {
    toast("poker-bank key 已设为 issuer", "info");
    loadSettingsData();
  }
}

async function onVerifyKey(event) {
  event.preventDefault();
  const url = ($("#verify-url").value || "").trim();
  const key = ($("#verify-key").value || "").trim();
  const status = $("#verify-status");
  if (!url || !key) {
    status.textContent = "网关地址和 key 都需要填写";
    status.className = "inline-status warn";
    return;
  }
  const result = await post("/api/keys/verify", { url, key }, "verify-key");
  status.textContent = result.ok ? "验证通过" : result.error || "验证失败";
  status.className = `inline-status ${result.ok ? "ok" : "warn"}`;
  if (result.ok) toast("对方 key 可用", "info");
}

/* ============================== keyboard & clock ============================== */

function bindKeyboard() {
  document.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.repeat) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (document.querySelector("dialog[open]")) return;
    if (event.target.closest?.("input:not([type=range]), textarea, select, [contenteditable='true']")) return;
    if (view !== "table" || !state?.table || state.table.phase !== "hand") return;
    const legal = state.table.me?.legal;
    if (!legal) return;
    const key = String(event.key || "").toLowerCase();
    const bb = Number(state.table.config?.bigBlind) || 1;
    if (key === "f" && legal.fold) {
      event.preventDefault();
      foldMine();
    } else if (key === "c") {
      event.preventDefault();
      if (legal.check) knock();
      else if (Number(legal.call) > 0) sendAction("call");
    } else if (key === "r" || key === "enter") {
      event.preventDefault();
      if (push > 0) commitPush();
      else {
        const ctx = tableContext();
        const bounds = raiseBounds(ctx.table, legal, ctx.meSeat);
        if (bounds.hasRaise) setPushTo(bounds.min);
        else if (key === "enter") commitPush();
      }
    } else if (key === "escape") {
      setPush(0);
    } else if (key === "arrowup" || key === "arrowdown") {
      event.preventDefault();
      setPush(push + (key === "arrowup" ? bb : -bb));
    }
  });
}

function updateClock() {
  const table = state?.table;
  if (!table || view !== "table") return;
  const actor = table.phase === "hand" ? table.seats?.find((seat) => seat.id === table.toAct) : null;
  const total = Math.max(1, (Number(table.config?.actionSeconds) || 30) * 1000);
  const leftMs = table.deadline
    ? Math.max(0, Number(table.deadline) - Date.now())
    : Math.max(0, Number(actor?.timeLeft) || 0) * 1000;
  const percent = Math.max(0, Math.min(100, (leftMs / total) * 100));
  for (const ring of $$(".seat.is-turn .ring")) {
    ring.style.setProperty("--p", percent.toFixed(2));
    ring.classList.toggle("is-warn", leftMs < total * 0.5 && leftMs >= 7000);
    ring.classList.toggle("is-urgent", leftMs > 0 && leftMs < 7000);
  }
  const clock = $("#hud-clock");
  if (clock) clock.textContent = actor ? `${Math.ceil(leftMs / 1000)}s` : "";

  // Expired action call-outs and win counters should leave on their own.
  const now = Date.now();
  let stale = false;
  for (const [id, p] of pops) if (now - p.at > 2700) (pops.delete(id), (stale = true));
  for (const [id, w] of wins) if (now - w.at > 2500) (wins.delete(id), (stale = true));
  if (stale && table) renderSeats(tableContext());
}

/* ============================== pending / view ============================== */

function applyPending() {
  const settleBusy = [...pending].some((key) => key.startsWith("settle"));
  for (const button of $$("[data-pending-key]")) {
    const key = button.dataset.pendingKey;
    const busy = pending.has(key) || (key === "action" && awaitingState) || (key.startsWith("settle") && settleBusy);
    const locked = button.dataset.locked === "1";
    button.disabled = busy || locked;
    button.classList.toggle("is-busy", pending.has(key) || (key === "action" && awaitingState && pending.has("action")));
    button.setAttribute("aria-busy", busy ? "true" : "false");
  }
}

function setView(next) {
  if (next === "settlement" && !state?.table?.settlement) return;
  if (next === "table" && !state?.table) return;
  view = next;
  if (next === "table") {
    memo.clear();
  }
  render();
}

/* ============================== API ============================== */

async function request(path, body) {
  const options = {
    method: body === undefined ? "GET" : "POST",
    cache: "no-store",
    headers: { accept: "application/json" },
  };
  if (path.startsWith("/api/")) options.headers["x-poker-token"] = LOCAL_TOKEN;
  if (body !== undefined) {
    options.headers["content-type"] = "application/json";
    options.headers["x-poker-local"] = "1";
    options.body = JSON.stringify(body);
  }
  const response = await fetch(path, options);
  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!response.ok || data?.ok === false) throw new Error(data?.error || `请求失败（HTTP ${response.status}）`);
  return data ?? { ok: true };
}

async function post(path, body, key = "post") {
  if (pending.has(key)) return { ok: false, error: "请求进行中" };
  pending.add(key);
  applyPending();
  try {
    const data = DEMO ? await demo.post(path, body) : await request(path, body);
    if (data?.ok === false) throw new Error(data.error || "请求失败");
    if (data?.state && !DEMO) applyState(data.state);
    if (DEMO) applyState(state);
    return data ?? { ok: true };
  } catch (error) {
    toast(error.message || "请求失败", "error");
    return { ok: false, error: error.message };
  } finally {
    pending.delete(key);
    applyPending();
  }
}

/* ============================== helpers ============================== */

function peerDown() {
  return state?.mode === "guest" && ["offline", "closed"].includes(String(state?.connection?.status || ""));
}

function setConnection(kind, text) {
  const box = $("#conn");
  if (box) box.dataset.state = kind;
  const label = $("#conn-text");
  if (label) label.textContent = text || "";
}

function buildAvatarPickers() {
  for (const picker of $$(".avatar-picker")) {
    picker.innerHTML = AVATARS.map(
      (a) =>
        `<button class="avatar-option" type="button" data-avatar="${a.emoji}" aria-label="${a.label}">` +
        avatarInner(a.emoji, a.key) +
        `</button>`,
    ).join("");
  }
  applyAvatarSelection();
}

function applyAvatarSelection() {
  for (const button of $$("[data-avatar]")) {
    const on = button.dataset.avatar === selectedAvatar;
    button.classList.toggle("is-selected", on);
    button.setAttribute("aria-pressed", on ? "true" : "false");
  }
}

function setUnlessActive(selector, value) {
  const input = $(selector);
  if (!input) return;
  if (document.activeElement !== input && input.value !== value) input.value = value;
}

function extractInviteCode(text) {
  const raw = String(text || "").trim();
  if (!raw) return "";
  const query = raw.match(/[?&#]code=([^&\s]+)/i);
  if (query) {
    try {
      return decodeURIComponent(query[1]);
    } catch {
      return query[1];
    }
  }
  const hash = raw.match(/#(POKER1\.[^\s]+)/);
  if (hash) return hash[1];
  return raw;
}

async function copyText(text, message) {
  const value = String(text || "");
  if (!value) {
    toast("没有可复制的内容", "warn");
    return;
  }
  try {
    await navigator.clipboard.writeText(value);
    toast(message || "已复制", "info");
    return;
  } catch {
    /* fallback below */
  }
  const area = document.createElement("textarea");
  area.value = value;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.left = "-9999px";
  document.body.append(area);
  area.select();
  let copied = false;
  try {
    copied = document.execCommand("copy");
  } catch {
    copied = false;
  }
  area.remove();
  toast(copied ? message || "已复制" : "复制失败，请手动选择文本", copied ? "info" : "warn");
}

function toast(text, level = "info") {
  const holder = $("#toasts");
  if (!holder) return;
  const node = document.createElement("div");
  node.className = "toast";
  node.dataset.level = level;
  const mark = document.createElement("span");
  mark.className = "toast-mark";
  mark.setAttribute("aria-hidden", "true");
  mark.textContent = level === "error" ? "!" : level === "warn" ? "△" : "♠";
  const body = document.createElement("span");
  body.textContent = String(text || "");
  node.append(mark, body);
  holder.append(node);
  while (holder.children.length > 3) holder.firstElementChild.remove();
  window.setTimeout(() => {
    node.classList.add("is-leaving");
    window.setTimeout(() => node.remove(), 220);
  }, 3600);
}

function setActiveSkin(name) {
  if (!SKINS[name]) return;
  applySkin(name);
  try {
    localStorage.setItem("poker-skin", name);
  } catch {
    /* sandboxed */
  }
  buildAvatarPickers();
  updateSkinButtons();
  memo.clear();
  render();
}

function updateSkinButtons() {
  const current = getSkin();
  $("#btn-skin").textContent = SKINS[current].short;
  for (const option of $$("[data-skin-choice]")) option.classList.toggle("is-selected", option.dataset.skinChoice === current);
}
