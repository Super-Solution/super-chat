// The smallest renderer this package needs: describe the DOM with `h`, and `render` changes only what differs, so a
// streaming reply keeps its scroll position, focus and half-typed input. No framework and no dependency.
//
// A `view` is a piece with its own local state (a sorted table, an open row). It returns one element; its state lives as
// long as that element does. `key` keeps a child matched to the same element when its neighbours change.

export type Child = VNode | string | number | boolean | null | undefined | readonly Child[];

export type Props = Record<string, unknown> & { key?: string | number };

export type VNode = {
  tag: string;
  props: Props;
  children: Child[];
  view?: View<any, any>;
};

export type ViewApi = {
  /** Draw this view again after its state changed. */
  redraw(): void;
  /** The view's element, once it exists. */
  el(): HTMLElement | undefined;
  /** An id unique to this instance, stable across draws. */
  id: string;
};

export type View<P, S> = {
  state: (props: P) => S;
  render: (props: P, state: S, api: ViewApi) => VNode;
  /** Skip the draw while these are unchanged (and the view did not ask for one). */
  memo?: (props: P) => readonly unknown[];
  /** Runs after each draw, with the element in the document. */
  effect?: (el: HTMLElement, props: P, state: S, api: ViewApi) => void;
  destroy?: (state: S, el: HTMLElement) => void;
};

type Instance = { view: View<any, any>; props: any; state: any; memo?: readonly unknown[]; api: ViewApi; depth: number; el?: Element; dead?: boolean };

type Meta = {
  tag: string;
  key: string | number | undefined;
  props: Props;
  /** Outermost view first. */
  views: Instance[];
  /** Drawn after the element's own children, whichever view drew them (a `append` prop). */
  append?: Child;
  handlers: Record<string, ((event: Event) => unknown) | undefined>;
};

const metaOf = new WeakMap<Node, Meta>();
const SVG = "http://www.w3.org/2000/svg";
let serial = 0;
let effects: (() => void)[] = [];
let depthOfRender = 0;

export function h(tag: string, props?: Props | null, ...children: Child[]): VNode {
  return { tag, props: props ?? {}, children };
}

/** A view used like a tag: `table({ spec, key })`. */
export function view<P, S>(def: View<P, S>): (props: P & { key?: string | number }) => VNode {
  return (props) => ({ tag: "", props: props as unknown as Props, children: [], view: def });
}

function flatten(children: readonly Child[], out: (VNode | string)[]): (VNode | string)[] {
  for (const child of children) {
    if (child === null || child === undefined || typeof child === "boolean" || child === "") continue;
    if (Array.isArray(child)) flatten(child, out);
    else if (typeof child === "number") out.push(String(child));
    else out.push(child as VNode | string);
  }
  return out;
}

const sameMemo = (a: readonly unknown[] | undefined, b: readonly unknown[] | undefined) =>
  Boolean(a && b && a.length === b.length && a.every((x, i) => Object.is(x, b[i])));

/** Make `container`'s children match `children`. The only entry point. */
export function render(container: Element, children: Child): void {
  batched(() => patchChildren(container, flatten([children], [])));
}

/** Remove everything `render` put in `container`, running every view's `destroy`. */
export function unmount(container: Element): void {
  for (const node of [...container.childNodes]) {
    release(node);
    container.removeChild(node);
  }
}

function batched(work: () => void): void {
  depthOfRender++;
  try {
    work();
  } finally {
    depthOfRender--;
    if (depthOfRender === 0) {
      while (effects.length) {
        const run = effects;
        effects = [];
        for (const effect of run) guard(effect);
      }
    }
  }
}

function guard(work: () => void): void {
  try {
    work();
  } catch (error) {
    console.error("[super-chat]", error);
  }
}

function release(node: Node): void {
  for (const child of node.childNodes) release(child);
  const meta = metaOf.get(node);
  if (meta) destroyFrom(meta, node as HTMLElement, 0);
}

function destroyFrom(meta: Meta, el: HTMLElement, depth: number): void {
  for (const inst of meta.views.splice(depth)) {
    inst.dead = true;
    if (inst.view.destroy) guard(() => inst.view.destroy!(inst.state, el));
  }
}

function matches(node: Node, next: VNode | string): boolean {
  if (typeof next === "string") return node.nodeType === 3;
  const meta = metaOf.get(node);
  if (!meta || meta.key !== next.props.key) return false;
  return next.view ? meta.views[0]?.view === next.view : meta.views.length === 0 && meta.tag === next.tag;
}

function patchChildren(parent: Element, next: (VNode | string)[]): void {
  const old = [...parent.childNodes];
  const keyed = new Map<string | number, Node>();
  for (const node of old) {
    const key = metaOf.get(node)?.key;
    if (key !== undefined && !keyed.has(key)) keyed.set(key, node);
  }
  const used = new Set<Node>();
  let cursor = 0;
  const placed = next.map((child) => {
    const key = typeof child === "string" ? undefined : child.props.key;
    let found: Node | undefined;
    if (key !== undefined) {
      const candidate = keyed.get(key);
      if (candidate && !used.has(candidate) && matches(candidate, child)) found = candidate;
    } else {
      for (let i = cursor; i < old.length; i++) {
        const candidate = old[i]!;
        if (used.has(candidate) || metaOf.get(candidate)?.key !== undefined) continue;
        if (matches(candidate, child)) {
          found = candidate;
          cursor = i + 1;
        }
        break;
      }
    }
    if (found) used.add(found);
    return found;
  });
  // What nothing claimed leaves first, so the survivors need no moving past it (moving an element drops its focus).
  for (const node of old) {
    if (used.has(node)) continue;
    release(node);
    parent.removeChild(node);
  }
  next.forEach((child, index) => {
    const at = parent.childNodes[index] ?? null;
    const found = placed[index];
    if (!found) {
      const node = create(child, parent);
      parent.insertBefore(node, parent.childNodes[index] ?? null);
      return;
    }
    if (found !== at) parent.insertBefore(found, at);
    if (typeof child === "string") {
      if (found.nodeValue !== child) found.nodeValue = child;
    } else {
      patchElement(found as HTMLElement, child, 0);
    }
  });
}

function instantiate(def: View<any, any>, props: any, depth: number): Instance {
  const inst: Instance = { view: def, props, state: def.state(props), depth, api: undefined as unknown as ViewApi };
  let queued = false;
  inst.api = {
    id: `sc-${++serial}`,
    el: () => inst.el as HTMLElement | undefined,
    redraw: () => {
      if (queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        if (inst.dead || !inst.el) return;
        batched(() => draw(inst));
      });
    },
  };
  return inst;
}

/** Draw one instance again in place. */
function draw(inst: Instance): void {
  const out = inst.view.render(inst.props, inst.state, inst.api);
  inst.memo = inst.view.memo?.(inst.props);
  patchElement(inst.el as HTMLElement, out, inst.depth + 1);
  after(inst);
}

function after(inst: Instance): void {
  if (!inst.view.effect) return;
  effects.push(() => {
    if (!inst.dead) inst.view.effect!(inst.el as HTMLElement, inst.props, inst.state, inst.api);
  });
}

function create(next: VNode | string, parent: Element): Node {
  if (typeof next === "string") return document.createTextNode(next);
  const chain: Instance[] = [];
  let out = next;
  while (out.view) {
    const inst = instantiate(out.view, out.props, chain.length);
    chain.push(inst);
    const drawn: VNode = out.view.render(inst.props, inst.state, inst.api);
    inst.memo = out.view.memo?.(inst.props);
    out = drawn;
  }
  const svg = out.tag === "svg" || parent.namespaceURI === SVG;
  const el = svg ? document.createElementNS(SVG, out.tag) : document.createElement(out.tag);
  const meta: Meta = { tag: out.tag, key: next.props.key, props: {}, views: chain, handlers: {}, append: next.props["append"] as Child };
  metaOf.set(el, meta);
  for (const inst of chain) inst.el = el;
  apply(el as HTMLElement, meta, out);
  for (const inst of [...chain].reverse()) after(inst);
  return el;
}

/** Make `el` match `next`, whose first `depth` views are already drawn. */
function patchElement(el: HTMLElement, next: VNode, depth: number): void {
  const meta = metaOf.get(el)!;
  const appended = depth === 0 ? (next.props["append"] as Child) : meta.append;
  const sameAppend = appended === meta.append;
  meta.append = appended;
  if (next.view) {
    const inst = meta.views[depth];
    if (inst && inst.view === next.view) {
      inst.props = next.props;
      const memo = next.view.memo?.(next.props);
      if (memo && sameAppend && sameMemo(memo, inst.memo)) return;
      draw(inst);
      return;
    }
    destroyFrom(meta, el, depth);
    const fresh = instantiate(next.view, next.props, depth);
    fresh.el = el;
    meta.views.push(fresh);
    draw(fresh);
    return;
  }
  destroyFrom(meta, el, depth);
  if (meta.tag !== next.tag) {
    // The view now returns another tag: swap the element and carry the views over.
    const parent = el.parentElement!;
    const swap = document.createElement(next.tag);
    const carried: Meta = { tag: next.tag, key: meta.key, props: {}, views: meta.views, handlers: {}, append: meta.append };
    metaOf.set(swap, carried);
    for (const child of el.childNodes) release(child);
    metaOf.delete(el);
    for (const inst of carried.views) inst.el = swap;
    parent.replaceChild(swap, el);
    apply(swap, carried, next);
    return;
  }
  apply(el, meta, next);
}

const PROPERTIES = new Set(["value", "checked", "disabled", "indeterminate", "selected"]);

const css = (style: unknown): string =>
  typeof style === "string"
    ? style
    : Object.entries((style ?? {}) as Record<string, unknown>)
        .filter(([, v]) => v !== undefined && v !== null && v !== "")
        .map(([k, v]) => `${k.startsWith("--") ? k : k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}:${v}`)
        .join(";");

function attribute(el: Element, name: string, value: unknown): void {
  // ARIA and data states are words ("false" means something); a plain boolean attribute is present or absent.
  const spelled = name.startsWith("aria-") || name.startsWith("data-");
  if (value === undefined || value === null || (value === false && !spelled)) el.removeAttribute(name);
  else {
    const text = value === true && !spelled ? "" : String(value);
    if (el.getAttribute(name) !== text) el.setAttribute(name, text);
  }
}

function apply(el: HTMLElement, meta: Meta, next: VNode): void {
  const before = meta.props;
  const props = next.props;
  meta.props = props;
  const names = new Set([...Object.keys(before), ...Object.keys(props)]);
  let value: unknown;
  for (const name of names) {
    if (name === "key" || name === "html" || name === "external" || name === "ref" || name === "append") continue;
    const now = props[name];
    if (name.startsWith("on")) {
      const type = name.slice(2).toLowerCase();
      if (!(type in meta.handlers)) el.addEventListener(type, (event) => meta.handlers[type]?.(event));
      meta.handlers[type] = typeof now === "function" ? (now as (event: Event) => unknown) : undefined;
    } else if (name === "class") attribute(el, "class", now || undefined);
    else if (name === "style") attribute(el, "style", css(now) || undefined);
    else if (PROPERTIES.has(name)) {
      if (name === "value") value = now;
      else (el as unknown as Record<string, unknown>)[name] = Boolean(now);
    } else attribute(el, name, now);
  }
  if (typeof props["html"] === "string") {
    if (before["html"] !== props["html"]) el.innerHTML = props["html"];
  } else if (!props["external"]) {
    patchChildren(el, flatten(meta.append ? [next.children, meta.append] : next.children, []));
  }
  // After the children: a <select> can only take a value one of its options has.
  if (value !== undefined && value !== null) {
    const field = el as HTMLInputElement;
    if (field.value !== String(value)) field.value = String(value);
  }
  if (typeof props["ref"] === "function" && before["ref"] === undefined) (props["ref"] as (el: HTMLElement) => void)(el);
}
