// Places the "families" of the category map.
//
// A family is one top-level category together with everything below it — one
// of the separate little trees on the map. This file does not change the shape
// of any tree. It only decides WHERE each whole tree sits: two families that
// have many lemmata in common are put next to each other, and families that
// have none in common are pushed apart.
//
// How it works, in three steps:
//   1. Count, for every pair of families, the lemmata that sit in both.
//   2. Treat every family as one round disc and let the discs pull each other:
//      the more lemmata two families share, the stronger the pull. Discs can
//      never overlap. This is tried from several starting positions and the
//      best result is kept.
//   3. Slide each family, as a whole, to the place its disc ended up.
//   4. Where two trees still reach into each other, nudge them apart until
//      there is a clear strip of empty space between them.

import * as d3 from "d3";

// Settings of step 2. They were chosen by trying many values on the glossary
// data and keeping the ones where closeness followed shared lemmata best.
const SMOOTHING = 2; // keeps a family of one or two lemmata from counting as much as a big one
const MIN_RADIUS = 40; // a family of a single small circle still needs room for its name
const SHRINK = 0.75; // trees are not round, so their discs may overlap a little at the edges
const PADDING = 14; // free space between two neighbouring families
const PULL = 0.3; // how strongly sharing families pull each other
const PUSH = 25; // how strongly all families push each other away
const GRAVITY = 0.03; // keeps the whole map together …
const FLATTEN = 2.5; // … and wider than tall, like the page
const TICKS = 300;
const STARTS = 8;
const CLEAR = 34; // step 4: the empty space kept between circles of two different families

/**
 * @param {Array<{ id: number, parent: number | null, own: number[], x: number, y: number }>} nodes
 *        the categories, already laid out (x and y are changed in place)
 * @param {(node: any) => number} radius  the radius of a category's circle
 * @param {{ width: number, height: number }} size  the drawing area
 * @returns {{ families: number, pairs: number }} how many families there are and how many pairs share lemmata
 */
export function arrangeFamilies(nodes, radius, size) {
  const byId = new Map(nodes.map((n) => [n.id, n]));

  // ---- which family does each category belong to? ------------------------
  // Walk up the parents until there is none left. The "seen" set stops the
  // walk if the data ever contains a loop.
  const rootOf = (n) => {
    const seen = new Set();
    while (n.parent != null && byId.has(n.parent) && !seen.has(n.id)) {
      seen.add(n.id);
      n = byId.get(n.parent);
    }
    return n.id;
  };
  const families = d3
    .groups(nodes, (n) => rootOf(n))
    .map(([id, members]) => {
      const x = d3.mean(members, (m) => m.x);
      const y = d3.mean(members, (m) => m.y);
      const reach = d3.max(members, (m) => Math.hypot(m.x - x, m.y - y) + radius(m));
      return {
        id,
        members,
        x, // the middle of the family …
        y,
        reach, // … and how far its outermost circle is from that middle
        R: Math.max(MIN_RADIUS, SHRINK * reach),
        lemmata: new Set(members.flatMap((m) => m.own)),
      };
    });

  // ---- step 1: lemmata that two families have in common ------------------
  // weight = shared lemmata, as a share of the smaller family
  const pairs = [];
  for (let i = 0; i < families.length; i++) {
    for (let j = i + 1; j < families.length; j++) {
      const a = families[i];
      const b = families[j];
      let n = 0;
      for (const lemma of a.lemmata) if (b.lemmata.has(lemma)) n++;
      const weight = n / (Math.min(a.lemmata.size, b.lemmata.size) + SMOOTHING);
      pairs.push({ a: i, b: j, n, weight });
    }
  }
  const sharing = pairs.filter((p) => p.n > 0);
  if (families.length < 3 || !sharing.length) return { families: families.length, pairs: sharing.length };

  // ---- step 2: let the discs find their places ---------------------------
  const cx = size.width / 2;
  const cy = size.height / 2;
  const settle = (start) => {
    const discs = families.map((f, i) => ({ i, R: f.R, x: start[i].x, y: start[i].y }));
    const links = sharing.map((p) => ({ source: p.a, target: p.b, pull: Math.sqrt(p.weight) }));
    const sim = d3
      .forceSimulation(discs)
      .force(
        "link",
        d3
          .forceLink(links)
          .distance((l) => l.source.R + l.target.R + PADDING)
          .strength((l) => PULL * l.pull),
      )
      .force("charge", d3.forceManyBody().strength((d) => -PUSH * d.R))
      .force("collide", d3.forceCollide((d) => d.R + PADDING / 2).iterations(4))
      .force("x", d3.forceX(cx).strength(GRAVITY))
      .force("y", d3.forceY(cy).strength(GRAVITY * FLATTEN))
      .stop();
    for (let t = 0; t < TICKS; t++) sim.tick();

    // How good is this result? Sharing families should be close (weighted by
    // how much they share), compared with families that share nothing.
    const gap = (p) =>
      Math.max(0, Math.hypot(discs[p.a].x - discs[p.b].x, discs[p.a].y - discs[p.b].y) - discs[p.a].R - discs[p.b].R);
    const near = d3.sum(sharing, (p) => p.weight * gap(p)) / d3.sum(sharing, (p) => p.weight);
    const far = d3.mean(pairs.filter((p) => !p.n), gap) ?? 1;
    return { discs, cost: near / (far || 1) };
  };

  // First try: start from where the families are now. The other tries start
  // from scattered positions. The numbers come from a fixed formula, not from
  // chance, so the map looks the same on every visit.
  let seed = 12345;
  const next = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  let best = settle(families);
  for (let s = 1; s < STARTS; s++) {
    const result = settle(families.map(() => ({ x: next() * size.width, y: next() * size.height })));
    if (result.cost < best.cost) best = result;
  }

  // ---- step 3: slide every family to its new place -----------------------
  const shift = (f, dx, dy) => {
    f.x += dx;
    f.y += dy;
    for (const m of f.members) {
      m.x += dx;
      m.y += dy;
    }
  };
  families.forEach((f, i) => shift(f, best.discs[i].x - f.x, best.discs[i].y - f.y));

  // ---- step 4: keep a clear strip between every two families -------------
  // For two families, find the two circles (one from each) that are nearest
  // to each other. If they are closer than CLEAR, move both families apart,
  // away from each other's middle. Repeat until nothing is too close.
  for (let round = 0; round < 200; round++) {
    let moved = false;
    for (const p of pairs) {
      const A = families[p.a];
      const B = families[p.b];
      const apart = Math.hypot(B.x - A.x, B.y - A.y);
      if (apart - A.reach - B.reach >= CLEAR) continue; // far apart, no need to look closer
      let gap = Infinity;
      for (const a of A.members) {
        for (const b of B.members) {
          gap = Math.min(gap, Math.hypot(a.x - b.x, a.y - b.y) - radius(a) - radius(b));
        }
      }
      if (gap >= CLEAR) continue;
      const ux = apart > 1e-6 ? (B.x - A.x) / apart : 1;
      const uy = apart > 1e-6 ? (B.y - A.y) / apart : 0;
      const push = Math.min(12, CLEAR - gap) + 0.5;
      const shareA = B.members.length / (A.members.length + B.members.length); // the bigger family moves less
      shift(A, -ux * push * shareA, -uy * push * shareA);
      shift(B, ux * push * (1 - shareA), uy * push * (1 - shareA));
      moved = true;
    }
    if (!moved) break;
  }
  return { families: families.length, pairs: sharing.length };
}
