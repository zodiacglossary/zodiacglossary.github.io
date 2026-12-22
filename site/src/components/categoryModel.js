// Turns the exported data (data.json) into what the category map draws:
// one entry per category, with its place in the hierarchy and its lemmata.
//
// Only published lemmata are counted. data.json lists published lemmata only,
// but it also carries the meanings and category links of unpublished ones, so
// every link is checked against the lemma list first.

/**
 * @param {any} data  the parsed data.json
 * @returns {null | {
 *   nodes: Array<{ id: number, label: string, parent: number | null,
 *                  extraParents: number[], children: number[],
 *                  own: number[], all: number[], total: number }>,
 *   hidden: string[],
 * }}
 */
export function buildCategoryModel(data) {
  const tree = data?.categoryTree ?? [];
  if (!tree.length) return null;

  // ---- which meaning belongs to which published lemma --------------------
  const published = new Set(data.lemmata.map((l) => l.lemma_id));
  const lemmaOfMeaning = new Map();
  for (const m of data.meanings) {
    if (published.has(m.lemma_id)) lemmaOfMeaning.set(m.meaning_id, m.lemma_id);
  }

  // ---- the tree ---------------------------------------------------------
  const node = new Map(tree.map((n) => [n.node_id, n]));
  const idByLabel = new Map();
  for (const n of tree) if (!idByLabel.has(n.label)) idByLabel.set(n.label, n.node_id);

  const parentOf = (id) => {
    const p = node.get(id)?.parent_id;
    return p != null && node.has(p) ? p : null;
  };
  const children = new Map(tree.map((n) => [n.node_id, []]));
  for (const n of tree) {
    const p = parentOf(n.node_id);
    if (p != null) children.get(p).push(n.node_id);
  }
  // ---- lemmata directly in each category --------------------------------
  const own = new Map(tree.map((n) => [n.node_id, new Set()]));
  for (const mc of data.meaningCategories) {
    const lemma = lemmaOfMeaning.get(mc?.meaning_id);
    const id = idByLabel.get(mc?.category);
    if (lemma != null && id != null) own.get(id).add(lemma);
  }

  // ---- lemmata in each category including its subcategories --------------
  const total = new Map();
  const collect = (id, trail) => {
    if (total.has(id)) return total.get(id);
    if (trail.has(id)) return new Set(); // loop guard
    trail.add(id);
    const all = new Set(own.get(id));
    for (const c of children.get(id)) for (const l of collect(c, trail)) all.add(l);
    total.set(id, all);
    return all;
  };
  for (const n of tree) collect(n.node_id, new Set());

  // ---- second parents ---------------------------------------------------
  const extraParents = new Map(tree.map((n) => [n.node_id, []]));
  for (const e of data.categoryEdges ?? []) {
    if (!node.has(e.child_id) || !node.has(e.parent_id)) continue;
    if (parentOf(e.child_id) === e.parent_id) continue;
    if (e.child_id === e.parent_id) continue;
    extraParents.get(e.child_id).push(e.parent_id);
  }

  // ---- keep only categories that have a published lemma ------------------
  const visible = new Set(tree.filter((n) => total.get(n.node_id).size > 0).map((n) => n.node_id));
  const hidden = tree.filter((n) => !visible.has(n.node_id)).map((n) => n.label).sort();

  const nodes = tree
    .filter((n) => visible.has(n.node_id))
    .map((n) => {
      const p = parentOf(n.node_id);
      return {
        id: n.node_id,
        label: n.label,
        parent: p != null && visible.has(p) ? p : null,
        extraParents: extraParents.get(n.node_id).filter((x) => visible.has(x)),
        children: children.get(n.node_id).filter((x) => visible.has(x)),
        // own: lemmata directly in this category
        // all: the same plus the lemmata of every subcategory below it
        own: [...own.get(n.node_id)],
        all: [...total.get(n.node_id)],
        total: total.get(n.node_id).size,
      };
    });

  return { nodes, hidden };
}
