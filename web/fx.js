// Table motion: things that fly between seats, the pot and the dealer.
// Everything is driven by the Web Animations API on top of a pointer-free
// layer, so the DOM the renderer builds stays the single source of truth.

import { reducedMotion } from "./util.js";

const EASE = "cubic-bezier(0.22, 1, 0.36, 1)";

export function createFx(stage, layer) {
  const off = () => reducedMotion() || typeof Element.prototype.animate !== "function";

  function origin() {
    const s = stage.getBoundingClientRect();
    return { x: s.left, y: s.top };
  }

  function center(rect) {
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  }

  // Animate an element that is already in its final place as if it came from `fromRect`.
  function arrive(el, fromRect, opts = {}) {
    if (off() || !el || !fromRect) return null;
    const to = center(el.getBoundingClientRect());
    const from = center(fromRect);
    const dx = from.x - to.x;
    const dy = from.y - to.y;
    const end = getComputedStyle(el).transform;
    const tail = end && end !== "none" ? ` ${end}` : "";
    const rot = opts.rotate ?? 0;
    const scale = opts.scale ?? 0.6;
    return el.animate(
      [
        { transform: `translate(${dx}px, ${dy}px) rotate(${rot}deg) scale(${scale})${tail}`, opacity: opts.fade === false ? 1 : 0 },
        { opacity: 1, offset: 0.18 },
        { transform: tail.trim() || "none", opacity: 1 },
      ],
      { duration: opts.duration ?? 460, delay: opts.delay ?? 0, easing: opts.easing ?? EASE, fill: "backwards" },
    );
  }

  // Card turns face up in place.
  function flip(el, opts = {}) {
    if (off() || !el) return null;
    const end = getComputedStyle(el).transform;
    const tail = end && end !== "none" ? ` ${end}` : "";
    return el.animate(
      [
        { transform: `perspective(700px) translateY(-14px) rotateY(95deg)${tail}`, opacity: 0, filter: "brightness(1.6)" },
        { opacity: 1, offset: 0.25 },
        { transform: `perspective(700px) rotateY(0deg)${tail}`, opacity: 1, filter: "brightness(1)" },
      ],
      { duration: opts.duration ?? 520, delay: opts.delay ?? 0, easing: EASE, fill: "backwards" },
    );
  }

  // Loose chips flying from one rect to another, in a small arc.
  function chips(fromRect, toRect, opts = {}) {
    if (off() || !fromRect || !toRect) return Promise.resolve();
    const o = origin();
    const from = center(fromRect);
    const to = center(toRect);
    const count = Math.max(1, Math.min(10, opts.count ?? 5));
    const size = opts.size ?? 22;
    const art = opts.art?.length ? opts.art : ["var(--chip-100)"];
    const lift = opts.lift ?? -40;
    const done = [];
    for (let i = 0; i < count; i += 1) {
      const chip = document.createElement("div");
      chip.className = "fx-chip";
      chip.style.width = `${size}px`;
      chip.style.height = `${size}px`;
      chip.style.backgroundImage = art[i % art.length];
      const jx = (Math.random() - 0.5) * (opts.spread ?? 14);
      const jy = (Math.random() - 0.5) * (opts.spread ?? 14);
      const sx = from.x - o.x - size / 2 + jx;
      const sy = from.y - o.y - size / 2 + jy;
      const ex = to.x - o.x - size / 2 + jx * 0.4;
      const ey = to.y - o.y - size / 2 + jy * 0.4;
      const mx = (sx + ex) / 2;
      const my = (sy + ey) / 2 + lift;
      layer.append(chip);
      const anim = chip.animate(
        [
          { transform: `translate(${sx}px, ${sy}px) scale(1)`, opacity: 0 },
          { transform: `translate(${sx}px, ${sy}px) scale(1)`, opacity: 1, offset: 0.06 },
          { transform: `translate(${mx}px, ${my}px) scale(1.08)`, offset: 0.5 },
          { transform: `translate(${ex}px, ${ey}px) scale(0.9)`, opacity: 1, offset: 0.92 },
          { transform: `translate(${ex}px, ${ey}px) scale(0.9)`, opacity: 0 },
        ],
        {
          duration: opts.duration ?? 620,
          delay: (opts.delay ?? 0) + i * (opts.stagger ?? 45),
          easing: EASE,
          fill: "both",
        },
      );
      done.push(anim.finished.catch(() => {}).finally(() => chip.remove()));
    }
    return Promise.all(done);
  }

  // Face-down cards leaving a seat for the muck.
  function muck(rects, toRect, opts = {}) {
    if (off() || !toRect) return;
    const o = origin();
    const to = center(toRect);
    rects.forEach((rect, i) => {
      const card = document.createElement("div");
      card.className = "fx-card";
      card.style.width = `${rect.width}px`;
      const sx = rect.left - o.x;
      const sy = rect.top - o.y;
      const ex = to.x - o.x - rect.width / 2;
      const ey = to.y - o.y - rect.height / 2;
      layer.append(card);
      card
        .animate(
          [
            { transform: `translate(${sx}px, ${sy}px) rotate(0deg)`, opacity: 1 },
            { transform: `translate(${ex}px, ${ey}px) rotate(${i ? 160 : -140}deg) scale(0.55)`, opacity: 0 },
          ],
          { duration: opts.duration ?? 520, delay: i * 50, easing: "cubic-bezier(0.5, 0, 0.75, 0)", fill: "both" },
        )
        .finished.catch(() => {})
        .finally(() => card.remove());
    });
  }

  function clear() {
    layer.textContent = "";
  }

  return { arrive, flip, chips, muck, clear, off };
}
