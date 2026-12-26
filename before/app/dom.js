// DOM を組み立てる小さな関数。innerHTML は使わない（相手が書いた文字列を、そのまま文字として出すため）。
const SVG_NS = 'http://www.w3.org/2000/svg';

export function append(node, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'vt') node.style.viewTransitionName = value;
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
    else if (value === true) node.setAttribute(key, '');
    else node.setAttribute(key, String(value));
  }
  return append(node, children);
}

// parent の中身を children に替える。kept（children の一つ）が、すでに parent の中にあれば、それだけは外さず、まわりを替える。
// 動画は、文書から一度でも外すと止まるため（読む画面は、状態が変わるたびに組み直す）
export function replaceAround(parent, children, kept) {
  const nodes = children.filter(Boolean);
  const index = nodes.indexOf(kept);
  if (index < 0 || kept.parentNode !== parent) {
    parent.replaceChildren(...nodes);
    return;
  }
  for (const child of [...parent.childNodes]) if (child !== kept) child.remove();
  kept.before(...nodes.slice(0, index));
  kept.after(...nodes.slice(index + 1));
}

// 線のアイコン（sprite の symbol を参照する）。太さは CSS で1.75px に揃える
export function icon(name, extraClass = '') {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', ['icon', extraClass].filter(Boolean).join(' '));
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}
