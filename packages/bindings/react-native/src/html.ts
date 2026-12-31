// Reads the HTML `renderMarkdown` writes into a small tree, so the native views draw exactly what the web draws: the
// same Markdown rules, links already checked, everything else already text. It reads that output only, not any HTML.

export type HtmlNode = string | { tag: string; attrs: Record<string, string>; children: HtmlNode[] };
export type HtmlElement = Exclude<HtmlNode, string>;

const VOID = new Set(["br", "hr", "img", "input"]);
const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0", ndash: "–", mdash: "—", hellip: "…", copy: "©", reg: "®", trade: "™", deg: "°", plusmn: "±", times: "×", divide: "÷", larr: "←", rarr: "→", middot: "·", bull: "•" };
const TOKEN = /<\/([a-z][a-z0-9]*)\s*>|<([a-z][a-z0-9]*)((?:\s+[a-zA-Z_:][-\w:.]*(?:="[^"]*")?)*)\s*\/?>|([^<]+|<)/g;
const ATTRIBUTE = /([a-zA-Z_:][-\w:.]*)(?:="([^"]*)")?/g;

export const decodeEntities = (text: string): string =>
  text.replace(/&(#x[\da-f]+|#\d+|[a-z][a-z\d]*);/gi, (whole, name: string) => {
    if (name[0] !== "#") return NAMED[name.toLowerCase()] ?? whole;
    const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });

export function parseHtmlTree(html: string): HtmlNode[] {
  const root: HtmlElement = { tag: "", attrs: {}, children: [] };
  const open: HtmlElement[] = [root];
  const top = () => open[open.length - 1]!;
  TOKEN.lastIndex = 0;
  for (let found = TOKEN.exec(html); found; found = TOKEN.exec(html)) {
    const [, closing, tag, attributes, text] = found;
    if (text !== undefined) top().children.push(decodeEntities(text));
    else if (closing) {
      // Tags the renderer crossed (`<strong><em></strong></em>`) close what they can and are otherwise ignored.
      const at = open.map((node) => node.tag).lastIndexOf(closing);
      if (at > 0) open.length = at;
    } else {
      const attrs: Record<string, string> = {};
      for (const [, name, value] of attributes!.matchAll(ATTRIBUTE)) attrs[name!] = decodeEntities(value ?? "");
      const node: HtmlElement = { tag: tag!, attrs, children: [] };
      top().children.push(node);
      if (!VOID.has(node.tag)) open.push(node);
    }
  }
  return root.children;
}

/** All the words under a node, for copying a code block or naming a link. */
export const textOf = (node: HtmlNode): string => (typeof node === "string" ? node : node.tag === "br" ? "\n" : node.children.map(textOf).join(""));

export function findTag(node: HtmlElement, tag: string): HtmlElement | undefined {
  for (const child of node.children) {
    if (typeof child === "string") continue;
    if (child.tag === tag) return child;
    const found = findTag(child, tag);
    if (found) return found;
  }
  return undefined;
}
