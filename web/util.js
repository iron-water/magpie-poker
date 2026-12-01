// Small shared helpers: formatting, DOM lookup, avatars.

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

export const AVATARS = [
  { emoji: "🦊", key: "fox", label: "狐狸" },
  { emoji: "🐼", key: "panda", label: "熊猫" },
  { emoji: "🐯", key: "tiger", label: "老虎" },
  { emoji: "🐺", key: "wolf", label: "狼" },
  { emoji: "🦉", key: "owl", label: "猫头鹰" },
  { emoji: "🐙", key: "octopus", label: "章鱼" },
  { emoji: "🦄", key: "unicorn", label: "独角兽" },
  { emoji: "🐱", key: "cat", label: "猫" },
];

const AVATAR_KEYS = new Map();
for (const a of AVATARS) {
  AVATAR_KEYS.set(a.emoji, a.key);
  AVATAR_KEYS.set(a.key, a.key);
}
AVATAR_KEYS.set("🐸", "frog");
AVATAR_KEYS.set("frog", "frog");

export function avatarKey(value) {
  return AVATAR_KEYS.get(String(value ?? "").trim().toLowerCase()) || AVATAR_KEYS.get(String(value ?? "").trim()) || "";
}

export function avatarOf(value) {
  const text = String(value || "").trim();
  if (!text) return "♠";
  const hit = AVATARS.find((a) => a.key === text.toLowerCase());
  if (hit) return hit.emoji;
  return Array.from(text).length <= 4 ? text : "♠";
}

export function initialOf(name) {
  const text = String(name || "").trim();
  return text ? Array.from(text)[0].toUpperCase() : "?";
}

export function fmtChips(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "0";
  return Math.round(number).toLocaleString("en-US");
}

// 12,400 -> 12.4K on cramped plates.
export function shortChips(value) {
  const n = Math.round(Number(value) || 0);
  if (Math.abs(n) < 10000) return n.toLocaleString("en-US");
  if (Math.abs(n) < 1_000_000) return `${trimTo(n / 1000, 1)}K`;
  return `${trimTo(n / 1_000_000, 2)}M`;
}

function trimTo(n, digits) {
  return Number(n.toFixed(digits)).toString();
}

export function trimNumber(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "0";
  return number.toLocaleString("en-US", { maximumFractionDigits: 4 });
}

export function currencySymbol(currency) {
  const code = String(currency || "USD").toUpperCase();
  if (code === "USD") return "$";
  if (code === "CNY" || code === "RMB" || code === "JPY") return "¥";
  if (code === "EUR") return "€";
  if (code === "GBP") return "£";
  return `${code} `;
}

export function formatAmount(amount, unit, currency) {
  const number = Number(amount);
  if (!Number.isFinite(number)) return "—";
  if (unit === "tokens") return `${trimNumber(number)} tokens`;
  const sign = number < 0 ? "−" : "";
  return `${sign}${currencySymbol(currency)}${Math.abs(number).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  })}`;
}

export function fiatFromChips(chips, config) {
  if (!config || !Number.isFinite(Number(config.chipValue))) return "";
  const value = (Number(chips) || 0) * Number(config.chipValue);
  if (config.unit === "tokens") return `≈ ${trimNumber(value)} tokens`;
  return `≈ ${currencySymbol(config.currency)}${value.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function formatExpiry(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleDateString("zh-CN", { month: "2-digit", day: "2-digit" });
}

export function formatClock(value) {
  const date = new Date(Number(value) || value);
  if (Number.isNaN(date.getTime())) return "--:--";
  return date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
}

export function formatUptime(seconds) {
  const total = Number(seconds);
  if (!Number.isFinite(total) || total < 0) return "—";
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  return `${hours} 小时 ${minutes % 60} 分`;
}

export function clampInt(value, min, max) {
  const number = Math.round(Number(value));
  if (!Number.isFinite(number)) return Math.round(Number(min) || 0);
  return Math.min(Math.max(number, Math.round(Number(min) || 0)), Math.round(Number(max) || 0));
}

export function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => {
    if (character === "&") return "&amp;";
    if (character === "<") return "&lt;";
    if (character === ">") return "&gt;";
    if (character === '"') return "&quot;";
    return "&#39;";
  });
}

// Chip denomination art for an amount; used for bet stacks and the pot.
export function chipDenoms(amount, bigBlind = 50) {
  const n = Math.max(0, Number(amount) || 0);
  const unit = Math.max(1, Number(bigBlind) || 50);
  const ratio = n / unit;
  const list = [];
  if (ratio >= 100) list.push(5000);
  if (ratio >= 20) list.push(1000);
  if (ratio >= 6) list.push(500);
  if (ratio >= 2) list.push(100);
  list.push(25);
  return list.slice(0, 3);
}

export function stackHeight(amount, bigBlind = 50) {
  const bb = Math.max(1, Number(bigBlind) || 50);
  const ratio = (Number(amount) || 0) / bb;
  if (ratio <= 0) return 0;
  return Math.max(1, Math.min(7, Math.round(Math.log2(ratio + 1) * 1.6)));
}

export function parseWinners(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.map((w) => (typeof w === "string" ? w : w?.id)).filter(Boolean);
}

export const reducedMotion = () =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
