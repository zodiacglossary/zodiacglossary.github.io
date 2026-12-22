import { useEffect, useMemo, useRef, useState } from "react";
import * as d3 from "d3";
import LemmaLink from "./LemmaLink";
import { buildCategoryModel } from "./categoryModel.js";
import { arrangeFamilies } from "./categoryFamilies.js";
import "../styles/category-map.css";

// The category map: every category is a circle sized by its number of
// lemmata, and a grey line joins it to its parent. Clicking a category lists its
// lemmata below, together with the lemmata of its subcategories.
// Each top-level category with everything below it forms a "family". Families
// that have many lemmata in common are placed next to each other; no line is
// drawn for that, only the position shows it (see categoryFamilies.js).
// The map can be zoomed and panned; labels keep their size on screen, so zooming
// in makes room for more names.

// Where the map gets its data.
// - While you work locally (npm run dev), it loads the newest export straight
//   from GitHub, so the local map always shows the data that is on GitHub.
// - On the published site it loads /data.json. The GitHub build copies that
//   file from the same dataset/data.json, so it is GitHub's data as well.
const DATA_URL = import.meta.env.DEV
  ? "https://raw.githubusercontent.com/zodiacglossary/zodiacglossary.github.io/main/dataset/data.json"
  : "/data.json";

const lem = (k: number) => `${k} ${k === 1 ? "lemma" : "lemmata"}`;
const headword = (l: any) =>
  ((l.language_id === 1 ? l.transliteration : l.original) || l.original || l.transliteration || "").trim();

export default function CategoryMap() {
  const [data, setData] = useState<any | null>(null);
  const [failed, setFailed] = useState(false);
  const [labelAll, setLabelAll] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const [query, setQuery] = useState("");

  const svgRef = useRef<SVGSVGElement | null>(null);
  const tipRef = useRef<HTMLDivElement | null>(null);
  // Functions of the drawn map that the controls call (set by the drawing effect).
  const api = useRef<any>(null);

  useEffect(() => {
    fetch(DATA_URL)
      .then((r) => r.json())
      .then((d) => setData(d))
      .catch(() => setFailed(true));
  }, []);

  const model = useMemo(() => (data ? buildCategoryModel(data) : null), [data]);
  const byId = useMemo(
    () => new Map<number, any>((model?.nodes ?? []).map((n: any) => [n.id, n])),
    [model],
  );
  const lemmaById = useMemo(
    () => new Map<number, any>((data?.lemmata ?? []).map((l: any) => [l.lemma_id, l])),
    [data],
  );
  const pathOf = (n: any) => {
    const out: any[] = [];
    const seen = new Set<number>([n.id]);
    let p = n.parent;
    while (p != null && byId.has(p) && !seen.has(p)) {
      out.unshift(byId.get(p));
      seen.add(p);
      p = byId.get(p).parent;
    }
    return out;
  };

  // ------------------------------------------------------------------
  // Draw the map with D3. Runs once per data load.
  // ------------------------------------------------------------------
  useEffect(() => {
    if (!model || !svgRef.current) return;
    const svg = d3.select(svgRef.current);
    svg.selectAll("*").remove();

    const W = 1000;
    const H = 700;
    const maxTotal = d3.max(model.nodes, (n: any) => n.total) || 1;
    const r = d3.scaleSqrt().domain([0, maxTotal]).range([4, 30]);

    const N: any[] = model.nodes.map((n: any) => ({ ...n }));
    const nById = new Map<number, any>(N.map((n) => [n.id, n]));
    const parentLinks: any[] = [];
    N.forEach((n) => {
      if (n.parent != null) parentLinks.push({ source: n.id, target: n.parent });
      n.extraParents.forEach((p: number) => parentLinks.push({ source: n.id, target: p }));
    });
    const gZoom = svg.append("g");
    const gParent = gZoom.append("g");
    const gNodes = gZoom.append("g");
    let k = 1; // current zoom factor

    // ---- layout ----
    // First the simulation gives every family its tree shape. Then the families
    // are moved, each as a whole, so that those sharing lemmata are neighbours.
    let sim: any;
    let links: any[] = [];
    function layout() {
      N.forEach((n) => {
        delete n.x; delete n.y; delete n.vx; delete n.vy; delete n.fx; delete n.fy;
      });
      links = parentLinks.map((l) => ({ source: l.source, target: l.target }));
      sim = d3
        .forceSimulation(N)
        .force(
          "link",
          d3.forceLink(links).id((d: any) => d.id)
            .distance((l: any) => 26 + r(l.source.total) + r(l.target.total))
            .strength(0.8),
        )
        .force("charge", d3.forceManyBody().strength((d: any) => -95 - r(d.total) * 10))
        .force("collide", d3.forceCollide((d: any) => r(d.total) + 9))
        .force("x", d3.forceX(W / 2).strength(0.05))
        .force("y", d3.forceY(H / 2).strength(0.078))
        .stop();
      for (let i = 0; i < 420; i++) sim.tick();
      arrangeFamilies(N, (n: any) => r(n.total), { width: W, height: H });
    }
    layout();

    let parentSel = gParent.selectAll("line").data(links).join("line").attr("class", "cm-parent-link");
    const nodeSel = gNodes
      .selectAll("g")
      .data(N)
      .join("g")
      .attr("class", (d: any) => "cm-node" + (d.parent == null ? " is-top" : ""))
      .attr("tabindex", 0)
      .attr("role", "button")
      .attr("aria-label", (d: any) => `${d.label}, ${lem(d.total)}`);
    nodeSel.append("circle").attr("class", "cm-hit").attr("r", (d: any) => Math.max(12, r(d.total) + 3));
    nodeSel.append("circle").attr("class", "cm-dot").attr("r", (d: any) => r(d.total));
    nodeSel.append("text").attr("class", "cm-label").attr("x", (d: any) => r(d.total) + 4).attr("y", 4).text((d: any) => d.label);
    nodeSel.each(function (this: any, d: any) {
      d.tw = this.querySelector("text").getComputedTextLength() || d.label.length * 7.5;
    });

    // ---- state held by the drawing ----
    let allLabels = false;
    let selectedId: number | null = null;

    // ---- labels ----
    // Every category wants a label. They are placed in order of importance
    // (top-level first, then by size), each in the first spot where it covers
    // no other label and no circle. A label that fits nowhere stays hidden
    // until the reader zooms in, hovers, or switches on "Label every category".
    // Text is counter-scaled by the zoom factor k, so it keeps its size on screen.
    const fontSize = (d: any) => (d.parent == null || d.id === selectedId ? 13.5 : 12.5) / k;
    const labelled = (d: any) => allLabels || d.labelOK || d.id === selectedId;
    function positionLabels() {
      const gap = 4 / k;
      nodeSel
        .select("text")
        .style("font-size", (d: any) => `${fontSize(d)}px`)
        .style("stroke-width", `${3.5 / k}px`)
        .attr("x", (d: any) => (d.side === "r" ? r(d.total) + gap : d.side === "l" ? -(r(d.total) + gap) : 0))
        .attr("y", (d: any) => (d.side === "t" ? -(r(d.total) + 6 / k) : d.side === "b" ? r(d.total) + 15 / k : 4 / k))
        .attr("text-anchor", (d: any) => (d.side === "r" ? "start" : d.side === "l" ? "end" : "middle"));
    }
    function placeLabels() {
      const inter = (a: any, b: any) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
      const dots = N.map((n) => ({
        id: n.id,
        x0: n.x - r(n.total) - 1, x1: n.x + r(n.total) + 1,
        y0: n.y - r(n.total) - 1, y1: n.y + r(n.total) + 1,
      }));
      const boxes: any[] = [];
      const hits = (b: any, self: number) =>
        boxes.some((o) => inter(b, o)) || dots.some((o) => o.id !== self && inter(b, o));
      const order = [...N].sort(
        (a, b) => (a.parent == null ? 0 : 1) - (b.parent == null ? 0 : 1) || b.total - a.total,
      );
      N.forEach((d) => { d.labelOK = false; d.side = "r"; });
      order.forEach((d) => {
        const w = (d.tw + 6) / k, off = r(d.total) + 4 / k, h = 9 / k;
        const candidates = [
          { side: "r", x0: d.x + off, x1: d.x + off + w, y0: d.y - h, y1: d.y + h },
          { side: "l", x0: d.x - off - w, x1: d.x - off, y0: d.y - h, y1: d.y + h },
          { side: "b", x0: d.x - w / 2, x1: d.x + w / 2, y0: d.y + off, y1: d.y + off + 2 * h },
          { side: "t", x0: d.x - w / 2, x1: d.x + w / 2, y0: d.y - off - 2 * h, y1: d.y - off },
        ];
        let pick = candidates.find((c) => !hits(c, d.id));
        if (!pick && d.parent == null) pick = candidates[0];
        if (pick) { d.labelOK = true; d.side = pick.side; boxes.push(pick); }
      });
      positionLabels();
    }
    function showLabels(extra?: Set<number>) {
      nodeSel.select("text").attr("display", (d: any) => (labelled(d) || extra?.has(d.id) ? null : "none"));
    }

    // ---- frame the drawing: the view box is set to the whole map at zoom 1 ----
    function fit() {
      const pad = 24;
      const left = (d: any) => (labelled(d) ? (d.side === "l" ? d.tw + 8 : d.side === "r" ? 0 : d.tw / 2 - r(d.total)) : 0);
      const right = (d: any) => (labelled(d) ? (d.side === "r" ? d.tw + 8 : d.side === "l" ? 0 : d.tw / 2 - r(d.total)) : 0);
      const x0 = (d3.min(N, (d: any) => d.x - r(d.total) - Math.max(0, left(d))) ?? 0) - pad;
      const x1 = (d3.max(N, (d: any) => d.x + r(d.total) + Math.max(0, right(d))) ?? W) + pad;
      const y0 = (d3.min(N, (d: any) => d.y - r(d.total)) ?? 0) - pad - 14;
      const y1 = (d3.max(N, (d: any) => d.y + r(d.total)) ?? H) + pad + 14;
      svg.attr("viewBox", [x0, y0, x1 - x0, y1 - y0].join(" "));
    }

    function draw() {
      parentSel
        .attr("x1", (d: any) => d.source.x).attr("y1", (d: any) => d.source.y)
        .attr("x2", (d: any) => d.target.x).attr("y2", (d: any) => d.target.y);
      nodeSel.attr("transform", (d: any) => `translate(${d.x},${d.y})`);
    }

    // ---- tooltip: built with textContent, never innerHTML ----
    const tip = tipRef.current!;
    function showTip(lines: [string, string][], x: number, y: number) {
      tip.replaceChildren(
        ...lines.map(([cls, text]) => {
          const el = document.createElement("div");
          el.className = cls;
          el.textContent = text;
          return el;
        }),
      );
      tip.hidden = false;
      const box = tip.getBoundingClientRect();
      let left = x + 14, top = y + 14;
      if (left + box.width > window.innerWidth - 8) left = Math.max(8, x - box.width - 14);
      if (top + box.height > window.innerHeight - 8) top = Math.max(8, y - box.height - 14);
      tip.style.left = `${left}px`;
      tip.style.top = `${top}px`;
    }
    const hideTip = () => { tip.hidden = true; };
    const nodeLines = (d: any): [string, string][] => {
      const out: [string, string][] = [["cm-tip-name", d.label]];
      const path = pathOf(byId.get(d.id)).map((p: any) => p.label);
      if (path.length) out.push(["cm-tip-path", path.join(" › ")]);
      out.push([
        "cm-tip-value",
        d.own.length === d.total ? lem(d.total) : `${lem(d.total)} with subcategories, ${d.own.length} directly`,
      ]);
      return out;
    };

    // ---- hover: light up a category with its parents and children ----
    function related(d: any) {
      const set = new Set<number>([d.id, ...d.children, ...d.extraParents]);
      pathOf(byId.get(d.id)).forEach((p: any) => set.add(p.id));
      N.forEach((n) => { if (n.extraParents.includes(d.id)) set.add(n.id); });
      return set;
    }
    function highlight(d: any) {
      const set = related(d);
      nodeSel.classed("is-dimmed", (n: any) => !set.has(n.id));
      parentSel.classed("is-dimmed", (l: any) => !(set.has(l.source.id) && set.has(l.target.id)));
      showLabels(set);
    }
    function clearHighlight() {
      nodeSel.classed("is-dimmed", false);
      parentSel.classed("is-dimmed", false);
      showLabels();
    }

    nodeSel
      .on("pointerenter", (_ev: any, d: any) => highlight(d))
      .on("pointermove", (ev: any, d: any) => showTip(nodeLines(d), ev.clientX, ev.clientY))
      .on("pointerleave", () => { clearHighlight(); hideTip(); })
      .on("focus", function (this: any, _ev: any, d: any) {
        const b = this.getBoundingClientRect();
        highlight(d);
        showTip(nodeLines(d), b.right, b.top);
      })
      .on("blur", () => { clearHighlight(); hideTip(); })
      .on("click", (_ev: any, d: any) => setSelected(d.id))
      .on("keydown", (ev: any, d: any) => {
        if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); setSelected(d.id); }
      });

    // ---- drag: a category moves together with everything below it ----
    // Nothing else moves, so the arrangement of the families stays as it is.
    const withSubcategories = (d: any) => {
      const out: any[] = [];
      const seen = new Set<number>();
      const walk = (n: any) => {
        if (!n || seen.has(n.id)) return;
        seen.add(n.id);
        out.push(n);
        n.children.forEach((c: number) => walk(nById.get(c)));
      };
      walk(d);
      return out;
    };
    let moving: any[] = [];
    nodeSel.call(
      d3.drag<any, any>()
        .on("start", (_ev: any, d: any) => { moving = withSubcategories(d); hideTip(); })
        .on("drag", (ev: any) => {
          moving.forEach((n) => { n.x += ev.dx; n.y += ev.dy; });
          draw();
        })
        .on("end", () => { moving = []; placeLabels(); showLabels(); }),
    );

    // ---- zoom and pan ----
    // Plain scrolling still scrolls the page; zooming needs the buttons, a
    // pinch, or the Ctrl / Cmd key held while scrolling. One finger scrolls the
    // page on a phone, two fingers move and zoom the map.
    const zoom = d3
      .zoom<any, any>()
      .scaleExtent([0.6, 8])
      // A trackpad pinch arrives as small wheel steps with Ctrl set and needs a
      // boost; a mouse wheel with Ctrl held arrives in big steps and does not.
      .wheelDelta(
        (ev: any) =>
          -ev.deltaY *
          (ev.deltaMode === 1 ? 0.05 : ev.deltaMode ? 1 : 0.002) *
          (ev.ctrlKey && Math.abs(ev.deltaY) < 40 ? 10 : 1),
      )
      .filter((ev: any) => {
        if (ev.type === "wheel") return ev.ctrlKey || ev.metaKey;
        if (ev.type.startsWith("touch")) return ev.touches.length > 1;
        return !ev.button;
      })
      .on("zoom", (ev: any) => {
        gZoom.attr("transform", ev.transform);
        if (ev.transform.k !== k) { k = ev.transform.k; positionLabels(); }
      })
      .on("end", () => { placeLabels(); showLabels(); });
    svg.call(zoom).on("dblclick.zoom", null);
    const zoomBy = (factor: number) => svg.transition().duration(220).call(zoom.scaleBy, factor);
    const zoomReset = () => svg.transition().duration(220).call(zoom.transform, d3.zoomIdentity);

    // ---- what the controls call ----
    function setLabelAll(on: boolean) {
      allLabels = on;
      showLabels();
    }
    function setSelectedNode(id: number | null) {
      selectedId = id;
      nodeSel.classed("is-selected", (d: any) => d.id === id);
      positionLabels();
      showLabels();
    }
    function reset() {
      sim.stop();
      layout();
      parentSel = gParent.selectAll("line").data(links).join("line").attr("class", "cm-parent-link");
      svg.call(zoom.transform, d3.zoomIdentity);
      placeLabels();
      showLabels();
      fit();
      draw();
    }
    api.current = { setLabelAll, setSelectedNode, reset, zoomBy, zoomReset };

    placeLabels();
    showLabels();
    fit();
    draw();

    return () => {
      sim.stop();
      api.current = null;
      svg.selectAll("*").remove();
    };
  }, [model]);

  useEffect(() => { api.current?.setLabelAll(labelAll); }, [labelAll, model]);
  useEffect(() => { api.current?.setSelectedNode(selected); }, [selected, model]);

  // ------------------------------------------------------------------
  // What is shown around the map
  // ------------------------------------------------------------------
  // The outer element is the same in every state, so the page keeps its width while loading.
  if (failed) return <div className="category-map"><p>The glossary data could not be loaded.</p></div>;
  if (!data) return <div className="category-map"><p aria-busy="true">Loading…</p></div>;
  if (!model) {
    return (
      <div className="category-map">
        <p>
          The category tree is not part of the glossary data yet. It appears here after the next data export.
        </p>
      </div>
    );
  }

  const sortedNodes = [...model.nodes].sort((a: any, b: any) => a.label.localeCompare(b.label));
  const sel = selected != null ? byId.get(selected) : null;
  // The list under the map shows every lemma of the selected category,
  // including the lemmata of its subcategories. `via` remembers, for a lemma
  // that only sits further down, which subcategories hold it.
  const selOwn = new Set<number>(sel ? sel.own : []);
  const via = new Map<number, string[]>();
  if (sel) {
    const seen = new Set<number>([sel.id]);
    const walk = (id: number) => {
      const n = byId.get(id);
      if (!n || seen.has(id)) return;
      seen.add(id);
      n.own.forEach((lemmaId: number) => {
        if (selOwn.has(lemmaId)) return;
        const labels = via.get(lemmaId) ?? [];
        if (!labels.includes(n.label)) labels.push(n.label);
        via.set(lemmaId, labels);
      });
      n.children.forEach(walk);
    };
    sel.children.forEach(walk);
  }
  const selLemmata = sel
    ? sel.all
        .map((id: number) => lemmaById.get(id))
        .filter(Boolean)
        .sort((a: any, b: any) => headword(a).localeCompare(headword(b)))
    : [];

  const pick = (value: string) => {
    setQuery(value);
    const hit = model.nodes.find((n: any) => n.label.toLowerCase() === value.trim().toLowerCase());
    if (hit) setSelected(hit.id);
  };
  const chip = (n: any) => (
    <button key={n.id} type="button" className="cm-chip" onClick={() => { setSelected(n.id); setQuery(n.label); }}>
      {n.label} <span className="cm-chip-count">{n.total}</span>
    </button>
  );

  return (
    <div className="category-map">
      <div className="cm-controls">
        <label className="cm-find">
          Find a category
          <input
            type="search"
            list="cm-category-list"
            value={query}
            placeholder="Type a name…"
            onChange={(e) => pick(e.target.value)}
          />
          <datalist id="cm-category-list">
            {sortedNodes.map((n: any) => (
              <option key={n.id} value={n.label} />
            ))}
          </datalist>
        </label>
        <label>
          <input type="checkbox" checked={labelAll} onChange={(e) => setLabelAll(e.target.checked)} />
          Label every category
        </label>
        <span className="cm-zoom">
          <button type="button" className="outline secondary cm-reset" aria-label="Zoom in" onClick={() => api.current?.zoomBy(1.5)}>
            +
          </button>
          <button type="button" className="outline secondary cm-reset" aria-label="Zoom out" onClick={() => api.current?.zoomBy(1 / 1.5)}>
            −
          </button>
          <button type="button" className="outline secondary cm-reset" onClick={() => api.current?.zoomReset()}>
            Whole map
          </button>
        </span>
        <button type="button" className="outline secondary cm-reset" onClick={() => api.current?.reset()}>
          Reset layout
        </button>
      </div>

      <div className="cm-legend" aria-label="Legend">
        <span><i className="cm-key-dot" /> category, sized by its lemmata</span>
        <span><i className="cm-key-line" /> link to a broader category</span>
      </div>

      <div className="cm-scroll">
        <svg ref={svgRef} role="group" aria-label="Map of the glossary's categories" />
      </div>
      <div ref={tipRef} className="cm-tip" hidden />

      <section className="cm-panel" aria-live="polite">
        {!sel && (
          <p className="cm-hint">
            Select a category on the map, or type its name above, to list its lemmata.
          </p>
        )}
        {sel && (
          <>
            <header>
              {pathOf(sel).length > 0 && (
                <p className="cm-path">
                  {pathOf(sel).map((p: any) => (
                    <span key={p.id}>
                      <button type="button" className="cm-crumb" onClick={() => { setSelected(p.id); setQuery(p.label); }}>
                        {p.label}
                      </button>{" "}
                      ›{" "}
                    </span>
                  ))}
                </p>
              )}
              <h2>{sel.label}</h2>
              <p className="cm-count">
                {sel.own.length === sel.total
                  ? lem(sel.total)
                  : `${lem(sel.total)}: ${sel.own.length} directly in this category, ${sel.total - sel.own.length} in its subcategories`}
              </p>
            </header>
            {sel.extraParents.length > 0 && (
              <p className="cm-chips">
                <span className="cm-chips-label">Also under</span>
                {sel.extraParents.map((id: number) => chip(byId.get(id)))}
              </p>
            )}
            {sel.children.length > 0 && (
              <p className="cm-chips">
                <span className="cm-chips-label">Subcategories</span>
                {[...sel.children]
                  .map((id: number) => byId.get(id))
                  .sort((a: any, b: any) => b.total - a.total)
                  .map(chip)}
              </p>
            )}
            <ul className="cm-lemmata">
              {selLemmata.map((l: any) => (
                <li key={l.lemma_id}>
                  <LemmaLink lemma={l} />
                  {via.has(l.lemma_id) && (
                    <span className="cm-via"> · {via.get(l.lemma_id)!.join(", ")}</span>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    </div>
  );
}
