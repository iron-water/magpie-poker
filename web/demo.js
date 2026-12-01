// ?demo=1: a small offline hold'em engine against five bots, producing the same
// state shapes as docs/API.md so every screen and animation can be played
// without a server. Not the real rules engine — that lives in internal/game.

import { demoState, demoSettlement } from "./demo-state.js";
import { best, compare } from "./handeval.js";

const ME = "p_mio";
const BOTS = [
  { id: "p_lan", name: "阿岚", avatar: "🐼", style: 0.9 },
  { id: "p_yu", name: "小雨", avatar: "🐱", style: 1.25 },
  { id: "p_kai", name: "Kai", avatar: "🦉", style: 1.45 },
  { id: "p_chen", name: "陈默", avatar: "🐯", style: 1.0 },
  { id: "p_nova", name: "Nova", avatar: "🦄", style: 1.15 },
  { id: "p_owl", name: "老周", avatar: "🐺", style: 0.95 },
  { id: "p_oct", name: "八爪", avatar: "🐙", style: 1.3 },
  { id: "p_fox", name: "阿狸", avatar: "🦊", style: 1.05 },
];
const CHAT = ["好牌", "这把我认了", "下手见", "你是真敢", "嗯……", "运气不错", "再来"];
const RANKS = "23456789TJQKA";

export function createDemo({ params, changed, toast }) {
  let state = null;
  const timers = new Set();
  let clock = null;

  const later = (ms, fn) => {
    const id = setTimeout(() => {
      timers.delete(id);
      fn();
    }, ms);
    timers.add(id);
  };
  const clearTimers = () => {
    for (const id of timers) clearTimeout(id);
    timers.clear();
  };
  const t = () => state.table;
  const cfg = () => t().config;
  const log = (kind, text) => t().log.push({ at: Date.now(), kind, text });
  const fmt = (n) => Math.round(n).toLocaleString("en-US");

  /* ---------- setup ---------- */

  function player(id, name, avatar, seat, chips, isMe = false, style = 1) {
    return {
      seat,
      id,
      name,
      avatar,
      chips,
      bet: 0,
      committed: 0,
      folded: false,
      allIn: false,
      out: false,
      sittingOut: false,
      isDealer: false,
      isSB: false,
      isBB: false,
      cards: null,
      cardsCount: 0,
      lastAction: "",
      isMe,
      mayRaise: true,
      timeLeft: null,
      _hole: [],
      _acted: false,
      _buyIn: chips,
      _won: 0,
      _style: style,
      _inHand: false,
    };
  }

  function makeTable(name, config) {
    return {
      id: "t_demo",
      name,
      phase: "lobby",
      handNo: 0,
      config,
      dealerSeat: -1,
      toAct: null,
      currentBet: 0,
      minRaiseTo: config.bigBlind,
      pot: 0,
      pots: [],
      board: [],
      seats: [],
      me: { id: ME, seat: 0, cards: null, legal: null, handStrength: null },
      log: [],
      showdown: null,
      deadline: null,
      invite: structuredClone(demoState.table.invite),
      _deck: [],
      _lastRaise: config.bigBlind,
    };
  }

  function me() {
    return t()?.seats.find((p) => p.id === ME);
  }

  function seatBots(count, startSeat = 1) {
    const table = t();
    const taken = new Set(table.seats.map((p) => p.seat));
    let added = 0;
    for (const bot of BOTS) {
      if (added >= count) break;
      if (table.seats.some((p) => p.id === bot.id)) continue;
      let seat = startSeat;
      while (taken.has(seat) && seat < table.config.maxSeats) seat += 1;
      if (seat >= table.config.maxSeats) break;
      taken.add(seat);
      table.seats.push(player(bot.id, bot.name, bot.avatar, seat, table.config.startingChips, false, bot.style));
      added += 1;
    }
    table.seats.sort((a, b) => a.seat - b.seat);
  }

  function boot() {
    state = structuredClone(demoState);
    state.table = null;
    state.mode = "idle";
    state.me = { id: ME, seat: 0, name: state.profile.name, isHost: true };
    if (params.get("lobby") === "1") return state;

    const config = structuredClone(demoState.table.config);
    const seats = Math.min(9, Math.max(2, Number(params.get("seats")) || 6));
    config.maxSeats = seats;
    state.mode = "host";
    state.table = makeTable("周五牌局", config);
    t().seats.push(player(ME, state.profile.name, state.profile.avatar, 0, config.startingChips, true));
    seatBots(seats - 1);

    if (params.get("settle") === "1") {
      t().phase = "ended";
      t().handNo = 7;
      t().settlement = structuredClone(demoSettlement);
      return state;
    }
    startHand(true);
    startClock();
    return state;
  }

  function startClock() {
    clearInterval(clock);
    clock = setInterval(() => {
      const table = t();
      if (!table || table.phase !== "hand" || table.toAct !== ME || !table.deadline) return;
      if (Date.now() < table.deadline) return;
      const legal = table.me.legal;
      const p = me();
      if (!legal || !p) return;
      act(p, legal.check ? "check" : "fold");
    }, 400);
  }

  /* ---------- hand flow ---------- */

  function shuffle() {
    const deck = [];
    for (const r of RANKS) for (const s of "shdc") deck.push(r + s);
    for (let i = deck.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }
    return deck;
  }

  function nextSeat(from, ok) {
    const table = t();
    const size = table.config.maxSeats;
    for (let step = 1; step <= size; step += 1) {
      const seat = (from + step + size) % size;
      const p = table.seats.find((x) => x.seat === seat);
      if (p && ok(p)) return p;
    }
    return null;
  }

  function startHand(silent = false) {
    const table = t();
    clearTimers();
    const c = cfg();
    for (const p of table.seats) {
      if (!p.isMe && p.chips <= 0) {
        p.chips = c.startingChips;
        p._buyIn += c.startingChips;
        log("system", `${p.name} 补码 ${fmt(c.startingChips)}`);
      }
      if (p.isMe) p.out = p.chips <= 0;
    }
    const eligible = (p) => !p.out && !p.sittingOut && p.chips > 0;
    if (table.seats.filter(eligible).length < 2) {
      table.phase = "lobby";
      toast("人不够，补码后再开", "warn");
      if (!silent) changed();
      return;
    }
    for (const p of table.seats) {
      Object.assign(p, {
        bet: 0,
        committed: 0,
        folded: false,
        allIn: false,
        cards: null,
        cardsCount: 0,
        lastAction: "",
        isDealer: false,
        isSB: false,
        isBB: false,
        _hole: [],
        _acted: false,
        _won: 0,
        _inHand: eligible(p),
      });
    }
    table.handNo += 1;
    table.phase = "hand";
    table.board = [];
    table.showdown = null;
    table._deck = shuffle();
    table._lastRaise = c.bigBlind;

    const dealer = nextSeat(table.dealerSeat < 0 ? -1 : table.dealerSeat, (p) => p._inHand);
    table.dealerSeat = dealer.seat;
    dealer.isDealer = true;
    const live = table.seats.filter((p) => p._inHand);
    const sb = live.length === 2 ? dealer : nextSeat(dealer.seat, (p) => p._inHand);
    const bb = nextSeat(sb.seat, (p) => p._inHand);
    sb.isSB = true;
    bb.isBB = true;
    log("system", `第 ${table.handNo} 手 · 盲注 ${fmt(c.smallBlind)}/${fmt(c.bigBlind)}`);
    if (c.ante > 0) for (const p of live) pay(p, c.ante, false);
    pay(sb, c.smallBlind, true);
    pay(bb, c.bigBlind, true);

    for (let round = 0; round < 2; round += 1) {
      let p = sb;
      for (let i = 0; i < live.length; i += 1) {
        p._hole.push(table._deck.pop());
        p.cardsCount = p._hole.length;
        p = nextSeat(p.seat, (x) => x._inHand);
      }
    }
    const mine = me();
    table.me.seat = mine?.seat ?? 0;
    table.me.cards = mine?._inHand ? [...mine._hole] : null;
    if (mine) mine.cards = table.me.cards;
    table.currentBet = Math.max(...live.map((p) => p.bet));
    table.minRaiseTo = table.currentBet + c.bigBlind;
    refreshPot();
    const first = live.length === 2 ? sb : nextSeat(bb.seat, (p) => p._inHand && !p.allIn);
    // Let the deal land before anyone has to think.
    table.toAct = null;
    table.deadline = null;
    table.me.legal = null;
    later(silent ? 300 : 1300, () => {
      setTurn(first);
      changed();
    });
    if (!silent) changed();
  }

  function pay(p, amount, asBet) {
    const paid = Math.min(amount, p.chips);
    p.chips -= paid;
    p.committed += paid;
    if (asBet) p.bet += paid;
    if (p.chips === 0) p.allIn = true;
    return paid;
  }

  function refreshPot() {
    const table = t();
    table.pot = table.seats.reduce((sum, p) => sum + p.committed, 0);
    table.pots = computePots(table.seats);
  }

  function legalFor(p) {
    const table = t();
    const toCall = Math.max(0, table.currentBet - p.bet);
    const maxTo = p.bet + p.chips;
    let minTo = table.currentBet > 0 ? table.currentBet + table._lastRaise : Math.min(cfg().bigBlind, maxTo);
    if (minTo > maxTo) minTo = maxTo;
    const canRaise = maxTo > table.currentBet && p.chips > toCall;
    return {
      fold: true,
      check: toCall === 0,
      call: Math.min(toCall, p.chips),
      bet: table.currentBet === 0 && p.chips > 0 ? minTo : null,
      raise: canRaise && table.currentBet > 0 ? { min: minTo, max: maxTo } : null,
      allIn: p.chips,
    };
  }

  function setTurn(p) {
    const table = t();
    if (!p || table.phase !== "hand") return;
    table.toAct = p.id;
    table.deadline = Date.now() + cfg().actionSeconds * 1000;
    if (p.isMe) {
      table.me.legal = legalFor(p);
      table.me.handStrength = { label: best([...p._hole, ...table.board])?.name || "" };
    } else {
      table.me.legal = null;
      later(700 + Math.random() * 1100, () => botAct(p));
    }
  }

  function act(p, type, amount) {
    const table = t();
    if (table.phase !== "hand" || table.toAct !== p.id) return { ok: false, error: "还没轮到你" };
    const toCall = Math.max(0, table.currentBet - p.bet);
    if (type === "fold") {
      p.folded = true;
      p.lastAction = "弃牌";
    } else if (type === "check") {
      if (toCall > 0) return { ok: false, error: `需要跟注 ${fmt(toCall)}` };
      p.lastAction = "过牌";
    } else if (type === "call") {
      if (toCall <= 0) return { ok: false, error: "没有需要跟注的额度" };
      const paid = pay(p, toCall, true);
      p.lastAction = p.allIn ? `全下 ${fmt(p.bet)}` : `跟注 ${fmt(paid)}`;
    } else if (type === "bet" || type === "raise" || type === "allin") {
      const maxTo = p.bet + p.chips;
      let target = type === "allin" ? maxTo : Math.round(Number(amount));
      if (!Number.isFinite(target)) target = maxTo;
      const minTo = table.currentBet > 0 ? table.currentBet + table._lastRaise : cfg().bigBlind;
      target = Math.min(maxTo, Math.max(target, Math.min(minTo, maxTo)));
      if (target <= table.currentBet && target < maxTo) return { ok: false, error: "加注额不够" };
      const before = table.currentBet;
      pay(p, target - p.bet, true);
      if (p.bet > before) {
        const raise = p.bet - before;
        if (raise >= table._lastRaise) table._lastRaise = raise;
        table.currentBet = p.bet;
        table.minRaiseTo = table.currentBet + table._lastRaise;
        for (const other of table.seats) if (other !== p) other._acted = false;
      }
      p.lastAction = p.allIn ? `全下 ${fmt(p.bet)}` : before === 0 ? `下注 ${fmt(p.bet)}` : `加注到 ${fmt(p.bet)}`;
    } else {
      return { ok: false, error: "未知动作" };
    }
    p._acted = true;
    log("action", `${p.name} ${p.lastAction}`);
    refreshPot();
    table.toAct = null;
    table.deadline = null;
    table.me.legal = null;
    advance(p);
    changed();
    return { ok: true };
  }

  function advance(from) {
    const table = t();
    const live = table.seats.filter((p) => p._inHand && !p.folded);
    if (live.length === 1) return foldWin(live[0]);
    const canAct = live.filter((p) => !p.allIn);
    const waiting = canAct.filter((p) => !p._acted || p.bet < table.currentBet);
    const lone = canAct.length <= 1 && (canAct.length === 0 || canAct[0].bet >= table.currentBet);
    if (!waiting.length || lone) return endStreet();
    const next = nextSeat(from.seat, (p) => waiting.includes(p));
    setTurn(next);
  }

  function endStreet() {
    const table = t();
    for (const p of table.seats) {
      p.bet = 0;
      p._acted = false;
    }
    table.currentBet = 0;
    table._lastRaise = cfg().bigBlind;
    table.minRaiseTo = cfg().bigBlind;
    table.toAct = null;
    table.deadline = null;
    table.me.legal = null;
    later(760, () => {
      if (table !== t() || table.phase !== "hand") return;
      if (table.board.length >= 5) {
        showdown();
        changed();
        return;
      }
      const n = table.board.length === 0 ? 3 : 1;
      const dealt = [];
      for (let i = 0; i < n; i += 1) dealt.push(table._deck.pop());
      table.board.push(...dealt);
      const street = table.board.length === 3 ? "翻牌" : table.board.length === 4 ? "转牌" : "河牌";
      log("deal", `${street} ${dealt.map(pretty).join(" ")}`);
      const mine = me();
      if (mine?._inHand && !mine.folded) table.me.handStrength = { label: best([...mine._hole, ...table.board])?.name || "" };
      for (const p of table.seats) if (!p.allIn && !p.folded) p.lastAction = "";
      const canAct = table.seats.filter((p) => p._inHand && !p.folded && !p.allIn);
      if (canAct.length <= 1) {
        changed();
        later(900, () => {
          endStreet();
          changed();
        });
        return;
      }
      later(table.board.length === 3 ? 700 : 450, () => {
        setTurn(nextSeat(table.dealerSeat, (p) => canAct.includes(p)));
        changed();
      });
      changed();
    });
  }

  function foldWin(winner) {
    const table = t();
    const total = table.seats.reduce((sum, p) => sum + p.committed, 0);
    winner.chips += total;
    winner._won = total;
    for (const p of table.seats) {
      p.bet = 0;
      p.committed = 0;
    }
    table.showdown = {
      reason: "fold",
      total,
      revealed: [],
      pots: [{ amount: total, eligible: [winner.id], winners: [{ id: winner.id, chips: total }] }],
    };
    finishHand(`${winner.name} 赢得 ${fmt(total)}（其余弃牌）`);
  }

  function showdown() {
    const table = t();
    const live = table.seats.filter((p) => p._inHand && !p.folded);
    const results = new Map(live.map((p) => [p.id, best([...p._hole, ...table.board])]));
    const pots = computePots(table.seats);
    const total = pots.reduce((sum, p) => sum + p.amount, 0);
    const potsOut = [];
    for (const pot of pots) {
      const contenders = live.filter((p) => pot.eligible.includes(p.id));
      if (!contenders.length) continue;
      let top = [];
      for (const p of contenders) {
        const cmp = top.length ? compare(results.get(p.id), results.get(top[0].id)) : 1;
        if (cmp > 0) top = [p];
        else if (cmp === 0) top.push(p);
      }
      const share = Math.floor(pot.amount / top.length);
      let rest = pot.amount - share * top.length;
      for (const p of top) {
        const got = share + (rest > 0 ? 1 : 0);
        rest -= rest > 0 ? 1 : 0;
        p.chips += got;
        p._won += got;
      }
      potsOut.push({ amount: pot.amount, winners: top.map((p) => p.id) });
    }
    for (const p of live) p.cards = [...p._hole];
    for (const p of table.seats) {
      p.bet = 0;
      p.committed = 0;
    }
    table.showdown = {
      reason: "showdown",
      total,
      revealed: live.map((p) => ({ id: p.id, name: p.name, cards: [...p._hole], hand: results.get(p.id)?.name || "", won: p._won })),
      pots: potsOut,
    };
    const winners = live.filter((p) => p._won > 0);
    finishHand(
      `${winners.map((p) => p.name).join("、")} 赢得 ${fmt(total)}（${results.get(winners[0]?.id)?.name || ""}）`,
    );
  }

  function finishHand(text) {
    const table = t();
    table.pot = 0;
    table.pots = [];
    table.phase = "showdown";
    table.toAct = null;
    table.deadline = null;
    table.me.legal = null;
    log("result", text);
    for (const p of table.seats) if (p.isMe) p.out = p.chips <= 0;
    if (!state.me.isHost) later(5200, () => startHand());
  }

  /* ---------- bots ---------- */

  function strength(p) {
    const table = t();
    const hole = p._hole;
    if (table.board.length === 0) {
      const r = hole.map((c) => RANKS.indexOf(c[0]) + 2).sort((a, b) => b - a);
      let s = (r[0] + r[1]) / 30;
      if (r[0] === r[1]) s = 0.55 + r[0] / 30;
      if (hole[0][1] === hole[1][1]) s += 0.05;
      if (Math.abs(r[0] - r[1]) === 1) s += 0.03;
      return Math.min(1, s);
    }
    const result = best([...hole, ...table.board]);
    const usesHole = result.made.some((c) => hole.includes(c));
    const base = [0.14, 0.42, 0.66, 0.78, 0.86, 0.9, 0.95, 0.98, 1][result.cat];
    const top = (result.key[1] || 2) / 14;
    return Math.min(1, base + (usesHole ? 0.06 : -0.12) + top * 0.06);
  }

  function botAct(p) {
    const table = t();
    if (table.phase !== "hand" || table.toAct !== p.id) return;
    const bb = cfg().bigBlind;
    const toCall = Math.max(0, table.currentBet - p.bet);
    const s = strength(p) * p._style;
    const r = Math.random();
    const round = (n) => Math.max(bb, Math.round(n / bb) * bb);
    if (toCall === 0) {
      if ((s > 0.7 && r < 0.6) || r < 0.1) {
        const size = round(Math.max(table.pot * (0.45 + Math.random() * 0.4), bb));
        return act(p, table.currentBet > 0 ? "raise" : "bet", Math.min(p.bet + p.chips, table.currentBet + size));
      }
      return act(p, "check");
    }
    const odds = toCall / (table.pot + toCall);
    if (s > 0.85 && r < 0.4 && p.chips > toCall) {
      const target = round(table.currentBet + Math.max(table._lastRaise, table.pot * 0.75));
      return act(p, "raise", Math.min(p.bet + p.chips, target));
    }
    if (s > odds * 1.5 + 0.12 || r < 0.07) return act(p, "call");
    return act(p, "fold");
  }

  /* ---------- settlement ---------- */

  function settle() {
    const table = t();
    const c = cfg();
    const nets = table.seats.map((p) => ({ p, net: p.chips - p._buyIn }));
    const losers = nets.filter((x) => x.net < 0).map((x) => ({ ...x, left: -x.net })).sort((a, b) => b.left - a.left);
    const winners = nets.filter((x) => x.net > 0).map((x) => ({ ...x, left: x.net })).sort((a, b) => b.left - a.left);
    const transfers = [];
    let n = 1;
    for (const loser of losers) {
      for (const winner of winners) {
        if (loser.left <= 0) break;
        if (winner.left <= 0) continue;
        const chips = Math.min(loser.left, winner.left);
        loser.left -= chips;
        winner.left -= chips;
        const amount = chips * c.chipValue;
        transfers.push({
          id: `x_${n++}`,
          from: loser.p.id,
          fromName: loser.p.name,
          to: winner.p.id,
          toName: winner.p.name,
          amountChips: chips,
          amount: c.unit === "tokens" ? Math.round(amount) : Math.round(amount * 10000) / 10000,
          unit: c.unit,
          status: amount < 0.01 && c.unit !== "tokens" ? "small" : "pending",
          gatewayUrl: `https://${winner.p.id.slice(2)}.example-tailnet.ts.net:8444`,
          key: null,
          expires: new Date(Date.now() + 7 * 86400000).toISOString(),
          error: null,
        });
      }
    }
    table.settlement = { at: Date.now(), transfers };
    // Bots who owe you pay up after a moment, so verifying can be tried.
    transfers
      .filter((x) => x.to === ME && x.status === "pending")
      .forEach((x, i) => {
        later(1500 + i * 900, () => {
          if (!t()?.settlement) return;
          x.status = "issued";
          x.key = `sk-demo-${Math.random().toString(16).slice(2, 14)}${Math.random().toString(16).slice(2, 10)}`;
          toast(`${x.fromName} 签发了 key 给你`, "info");
          changed();
        });
      });
  }

  /* ---------- API surface ---------- */

  function fail(error) {
    return { ok: false, error };
  }

  function post(path, body) {
    const table = t();
    switch (path) {
      case "/api/profile": {
        const name = String(body?.name || "").trim() || state.profile.name;
        state.profile.name = name;
        state.profile.avatar = String(body?.avatar || state.profile.avatar);
        state.profile.gatewayUrl = String(body?.gatewayUrl ?? state.profile.gatewayUrl ?? "");
        state.me.name = name;
        const mine = me();
        if (mine) {
          mine.name = name;
          mine.avatar = state.profile.avatar;
        }
        return { ok: true };
      }
      case "/api/table/host": {
        clearTimers();
        const config = body?.config || structuredClone(demoState.table.config);
        state.mode = "host";
        state.me.isHost = true;
        state.table = makeTable(String(body?.name || "").trim() || "周五牌局", config);
        t().seats.push(player(ME, state.profile.name, state.profile.avatar, 0, config.startingChips, true));
        log("system", `${t().name} 开桌，等朋友入座`);
        const want = Math.min(config.maxSeats - 1, 4);
        for (let i = 0; i < want; i += 1) {
          later(1400 + i * 1100, () => {
            if (!t() || t().phase !== "lobby") return;
            seatBots(1);
            const p = t().seats.at(-1);
            log("system", `${p.name} 入座`);
            changed();
          });
        }
        startClock();
        return { ok: true, invite: t().invite };
      }
      case "/api/table/join": {
        if (!String(body?.code || "").trim()) return fail("邀请码为空");
        clearTimers();
        const config = structuredClone(demoState.table.config);
        state.mode = "guest";
        state.me.isHost = false;
        state.table = makeTable("阿岚的周五局", config);
        seatBots(2, 0);
        t().seats.push(player(ME, state.profile.name, state.profile.avatar, 2, config.startingChips, true));
        seatBots(2, 3);
        t().seats.sort((a, b) => a.seat - b.seat);
        log("system", `${state.profile.name} 入座`);
        startClock();
        later(1600, () => startHand());
        return { ok: true };
      }
      case "/api/table/leave": {
        clearTimers();
        clearInterval(clock);
        state.table = null;
        state.mode = "idle";
        return { ok: true };
      }
      case "/api/table/start":
      case "/api/table/next": {
        if (!state.me.isHost) return fail("只有房主可以发牌");
        if (!table) return fail("没有牌桌");
        if (table.phase === "hand") return fail("这一手还没打完");
        startHand();
        return { ok: true };
      }
      case "/api/table/end": {
        if (!state.me.isHost) return fail("只有房主可以收桌");
        if (!table) return fail("没有牌桌");
        clearTimers();
        table.phase = "ended";
        table.toAct = null;
        table.deadline = null;
        table.me.legal = null;
        settle();
        log("result", "收桌，进入结算");
        return { ok: true };
      }
      case "/api/table/rebuy": {
        const mine = me();
        const amount = Math.round(Number(body?.amount));
        if (!mine) return fail("你不在牌桌上");
        if (table.phase === "hand" && mine._inHand && !mine.folded) return fail("两手之间才能补码");
        if (!Number.isInteger(amount) || amount <= 0) return fail("补码数量无效");
        mine.chips += amount;
        mine._buyIn += amount;
        mine.out = false;
        log("system", `${mine.name} 补码 ${fmt(amount)}`);
        return { ok: true };
      }
      case "/api/action": {
        const mine = me();
        if (!mine) return fail("你不在牌桌上");
        return act(mine, body?.type, body?.amount);
      }
      case "/api/chat": {
        const text = String(body?.text || "").trim();
        if (!text) return fail("消息为空");
        log("chat", `${state.profile.name}：${text}`);
        if (Math.random() < 0.5) {
          const bot = table.seats.filter((p) => !p.isMe)[Math.floor(Math.random() * (table.seats.length - 1))];
          if (bot) {
            later(1200 + Math.random() * 1500, () => {
              if (!t()) return;
              log("chat", `${bot.name}：${CHAT[Math.floor(Math.random() * CHAT.length)]}`);
              changed();
            });
          }
        }
        return { ok: true };
      }
      case "/api/settlement/issue": {
        const x = table?.settlement?.transfers?.find((item) => item.id === body?.transferId);
        if (!x) return fail("找不到这笔转账");
        if (x.from !== ME) return fail("只有欠款方本机可以签发");
        x.status = "issued";
        x.error = null;
        later(1800, () => {
          if (x.status !== "issued") return;
          x.status = "verified";
          toast(`${x.toName} 验证了你的 key`, "info");
          changed();
        });
        return { ok: true };
      }
      case "/api/settlement/verify": {
        const x = table?.settlement?.transfers?.find((item) => item.id === body?.transferId);
        if (!x) return fail("找不到这笔转账");
        if (x.to !== ME) return fail("只有收款方本机可以验证");
        if (!x.key) return fail("还没有收到 key");
        x.status = "verified";
        x.error = null;
        return { ok: true };
      }
      case "/api/keys/verify":
        return body?.url && body?.key ? { ok: true } : fail("地址和 key 都需要");
      case "/api/tailscale/serve-gateway":
        return { ok: true, url: "https://mio.example-tailnet.ts.net:8444" };
      case "/api/health":
        return { ok: true, uptime: 3725, version: state.version };
      default:
        return fail("演示模式暂不支持这个操作");
    }
  }

  return { boot, post };
}

function pretty(card) {
  const glyph = { s: "♠", h: "♥", d: "♦", c: "♣" }[card[1]];
  return `${card[0] === "T" ? "10" : card[0]}${glyph}`;
}

function computePots(seats) {
  const players = seats.filter((p) => p.committed > 0);
  const levels = [...new Set(players.map((p) => p.committed))].sort((a, b) => a - b);
  const pots = [];
  let previous = 0;
  for (const level of levels) {
    const contributors = players.filter((p) => p.committed >= level);
    const amount = (level - previous) * contributors.length;
    const eligible = contributors.filter((p) => !p.folded).map((p) => p.id);
    if (amount > 0) {
      // Merge a layer no live player can win into the one below.
      if (!eligible.length && pots.length) pots.at(-1).amount += amount;
      else pots.push({ amount, eligible });
    }
    previous = level;
  }
  return pots;
}
