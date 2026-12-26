// Evaluate as one expression in the page. Measurements are CSS pixels.
// Read-only. Return element positions, never form values or page text.
(() => {
  const leads = []
  const round = value => Math.round(value * 10) / 10
  const describe = node => {
    const { x, y } = node.getBoundingClientRect()
    return node.localName + '@' + round(x) + ',' + round(y)
  }
  const controls = 'button, a[href], input, select, textarea, summary, [role=button], [role=tab]'
  const labels = 'h1, h2, h3, h4, h5, h6, label, dt, th, [role=heading]'
  const groups = new Map()
  const range = document.createRange()

  for (const node of document.querySelectorAll(controls + ', ' + labels)) {
    const box = node.getBoundingClientRect()
    if (!box.width || !box.height || box.right <= 0 || box.bottom <= 0 ||
        box.left >= innerWidth || box.top >= innerHeight) continue

    // Skip content under a modal, behind sticky chrome or outside its scrollport.
    const x = (Math.max(0, box.left) + Math.min(innerWidth, box.right)) / 2
    const y = (Math.max(0, box.top) + Math.min(innerHeight, box.bottom)) / 2
    if (!node.contains(document.elementFromPoint(x, y))) continue
    if (node.matches(controls)) {
      const parent = node.parentElement
      if (!groups.has(parent)) groups.set(parent, [])
      groups.get(parent).push({ node, box })
    }
    if (node.matches('input, textarea, select') || node.isContentEditable) continue

    const css = getComputedStyle(node)
    for (const axis of ['Width', 'Height']) {
      const overflow = axis === 'Width' ? css.overflowX : css.overflowY
      const excess = node['scroll' + axis] - node['client' + axis]
      if (excess > 1 && (overflow === 'hidden' || overflow === 'clip')) {
        leads.push({ kind: 'clip', at: describe(node), axis, excess })
      }
    }

    // Count distinct line tops for a single word, not all lines in a label.
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
    let split = false
    for (let text = walker.nextNode(); text && !split; text = walker.nextNode()) {
      if (text.parentElement.closest(controls + ', ' + labels) !== node) continue
      for (const match of text.data.matchAll(/[\p{Script=Latin}\p{M}\d]{2,}/gu)) {
        range.setStart(text, match.index)
        range.setEnd(text, match.index + match[0].length)
        const rects = [...range.getClientRects()].filter(r => r.width && r.height)
        if (rects.some(r => Math.abs(r.top - rects[0].top) > r.height / 2)) {
          leads.push({ kind: 'split-word', at: describe(node), tops: rects.map(r => round(r.top)) })
          split = true
          break
        }
      }
    }
  }

  // Sibling border boxes only. A wrapped row can touch a nonconsecutive sibling.
  for (const group of groups.values()) {
    for (const [i, a] of group.entries()) {
      for (const b of group.slice(i + 1)) {
        const dx = Math.max(a.box.left - b.box.right, b.box.left - a.box.right)
        const dy = Math.max(a.box.top - b.box.bottom, b.box.top - a.box.bottom)
        if (Math.max(dx, dy) > 1 || Math.min(dx, dy) >= 0) continue
        leads.push({
          kind: dx < 0 && dy < 0 ? 'overlap' : 'near',
          pair: [describe(a.node), describe(b.node)],
          axis: dx >= dy ? 'x' : 'y', gap: round(Math.max(dx, dy)),
        })
      }
    }
  }
  return { width: innerWidth, height: innerHeight, leads }
})()
