// Client-side best-five finder. The server is authoritative for who wins; this
// only answers "which five cards make this hand" so the table can light them up,
// and powers the offline demo's showdown.

const RANKS = "23456789TJQKA";
const NAMES = ["高牌", "一对", "两对", "三条", "顺子", "同花", "葫芦", "四条", "同花顺"];
const RANK_ZH = { T: "10", J: "J", Q: "Q", K: "K", A: "A" };

function parse(card) {
  const text = String(card ?? "");
  const r = RANKS.indexOf(text[0]?.toUpperCase());
  const s = text[1]?.toLowerCase();
  if (r < 0 || !"shdc".includes(s || "x")) return null;
  return { card: `${RANKS[r]}${s}`, r: r + 2, s };
}

function rankName(r) {
  const ch = RANKS[r - 2];
  return RANK_ZH[ch] || ch;
}

// Score a five-card hand: [category, ...tiebreak ranks]; also which cards "make" it.
function score5(cards) {
  const sorted = [...cards].sort((a, b) => b.r - a.r);
  const flush = sorted.every((c) => c.s === sorted[0].s);
  const ranks = sorted.map((c) => c.r);
  const unique = [...new Set(ranks)];
  let straightHigh = 0;
  if (unique.length === 5) {
    if (ranks[0] - ranks[4] === 4) straightHigh = ranks[0];
    else if (ranks.join() === "14,5,4,3,2") straightHigh = 5;
  }
  const groups = new Map();
  for (const c of sorted) groups.set(c.r, [...(groups.get(c.r) || []), c]);
  const byCount = [...groups.entries()].sort((a, b) => b[1].length - a[1].length || b[0] - a[0]);
  const counts = byCount.map(([, list]) => list.length);
  const order = byCount.map(([r]) => r);

  if (straightHigh && flush) return { cat: 8, key: [8, straightHigh], made: sorted };
  if (counts[0] === 4) return { cat: 7, key: [7, ...order], made: byCount[0][1] };
  if (counts[0] === 3 && counts[1] === 2) return { cat: 6, key: [6, ...order], made: sorted };
  if (flush) return { cat: 5, key: [5, ...ranks], made: sorted };
  if (straightHigh) return { cat: 4, key: [4, straightHigh], made: sorted };
  if (counts[0] === 3) return { cat: 3, key: [3, ...order], made: byCount[0][1] };
  if (counts[0] === 2 && counts[1] === 2) {
    return { cat: 2, key: [2, ...order], made: [...byCount[0][1], ...byCount[1][1]] };
  }
  if (counts[0] === 2) return { cat: 1, key: [1, ...order], made: byCount[0][1] };
  return { cat: 0, key: [0, ...ranks], made: [sorted[0]] };
}

function compareKey(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const d = (a[i] || 0) - (b[i] || 0);
    if (d) return d;
  }
  return 0;
}

function describe(result) {
  const k = result.key;
  switch (result.cat) {
    case 8:
      return k[1] === 14 ? "皇家同花顺" : `同花顺，${rankName(k[1])} 高`;
    case 7:
      return `四条 ${rankName(k[1])}`;
    case 6:
      return `葫芦，${rankName(k[1])} 带 ${rankName(k[2])}`;
    case 5:
      return `同花，${rankName(k[1])} 高`;
    case 4:
      return `顺子，${rankName(k[1])} 高`;
    case 3:
      return `三条 ${rankName(k[1])}`;
    case 2:
      return `两对，${rankName(k[1])} 与 ${rankName(k[2])}`;
    case 1:
      return `一对 ${rankName(k[1])}`;
    default:
      return `高牌 ${rankName(k[1])}`;
  }
}

// best(["Ah","Kh","As","Kd","7c"]) -> { cards, made, cat, name, key }
// `cards` are the best five; `made` the subset that forms the category.
export function best(cardList) {
  const parsed = (cardList || []).map(parse).filter(Boolean);
  if (parsed.length < 5) {
    if (parsed.length < 2) return null;
    // Preflop / partial: only pairs are worth naming.
    const pair = parsed.length === 2 && parsed[0].r === parsed[1].r;
    return {
      cards: parsed.map((c) => c.card),
      made: pair ? parsed.map((c) => c.card) : [],
      cat: pair ? 1 : 0,
      key: pair ? [1, parsed[0].r] : [0, ...parsed.map((c) => c.r).sort((a, b) => b - a)],
      name: pair ? `一对 ${rankName(parsed[0].r)}` : `高牌 ${rankName(Math.max(...parsed.map((c) => c.r)))}`,
    };
  }
  let top = null;
  const n = parsed.length;
  for (let a = 0; a < n; a += 1)
    for (let b = a + 1; b < n; b += 1)
      for (let c = b + 1; c < n; c += 1)
        for (let d = c + 1; d < n; d += 1)
          for (let e = d + 1; e < n; e += 1) {
            const hand = [parsed[a], parsed[b], parsed[c], parsed[d], parsed[e]];
            const result = score5(hand);
            if (!top || compareKey(result.key, top.result.key) > 0) top = { hand, result };
          }
  return {
    cards: top.hand.map((c) => c.card),
    made: top.result.made.map((c) => c.card),
    cat: top.result.cat,
    key: top.result.key,
    name: describe(top.result),
  };
}

export function compare(a, b) {
  return compareKey(a?.key || [], b?.key || []);
}

export const CATEGORY_NAMES = NAMES;
