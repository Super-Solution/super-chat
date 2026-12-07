// The card registry.
//
// One registration binds four things that MUST NOT drift apart:
//   schema     — what the model is told it may send
//   validate   — what we actually accept (and the error we hand back)
//   interactive— whether this card participates in control flow
//   renderer   — resolved by the UI package from the same `kind` key
//
// The reference implementation this is modelled on keeps parsers and render
// branches in two hand-maintained lists, and its own comments record the
// consequence: a card that had a parser but no render branch disappeared into a
// generic "ran ✓" chip and nobody noticed. Binding them at registration makes
// that failure unrepresentable — `renderers` is derived from the same map, so a
// kind is either fully present or absent.

import type { Card, CardPlacement, CardSpec } from "./types.js";
import type { JSONSchema } from "../providers/types.js";

export type CardValidation = { ok: true } | { ok: false; error: string; expected?: string };

export type CardKindDefinition = {
  kind: string;
  /** One line for the `visualize` tool description — this is what steers model choice. */
  summary: string;
  schema: JSONSchema;
  validate: (spec: unknown) => CardValidation;
  /** Interactive cards must render at top level and never collapse. */
  interactive?: boolean;
  /** Approximate token cost of the spec, for context budgeting of replayed cards. */
  estimateTokens?: (spec: CardSpec) => number;
  /**
   * Derive a renderable spec from one that is still streaming in — keep what
   * has fully arrived, drop the entry still being written when the renderer
   * cannot show it yet. Return `undefined` until there is something worth
   * drawing. The result must pass `validate`: `CardRegistry.partial` checks
   * it, so a preview is a VALID card that is merely incomplete, never a
   * malformed one.
   *
   * Omit for kinds that should keep a skeleton until they are whole. Ignored
   * on interactive kinds: a control the user can act on must never be shown
   * before the spec behind it is complete and validated.
   */
  partial?: (spec: Record<string, unknown>) => CardSpec | undefined;
};

export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Small validator helpers — enough to give the model an actionable correction. */
export const check = {
  object(spec: unknown, kind: string): CardValidation | Record<string, unknown> {
    if (!isObj(spec)) return { ok: false as const, error: `${kind} spec must be an object.` };
    return spec;
  },
  arrayField(spec: Record<string, unknown>, field: string, kind: string, minLength = 1): CardValidation | unknown[] {
    const value = spec[field];
    if (!Array.isArray(value)) {
      return { ok: false as const, error: `${kind}.${field} must be an array.`, expected: `${field}: [...]` };
    }
    if (value.length < minLength) {
      return { ok: false as const, error: `${kind}.${field} must have at least ${minLength} item(s).` };
    }
    return value;
  },
};

const typeName = (v: unknown): string => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);
const isType = (t: unknown, v: unknown): boolean =>
  t === "string" ? typeof v === "string"
  : t === "number" || t === "integer" ? typeof v === "number"
  : t === "boolean" ? typeof v === "boolean"
  : t === "array" ? Array.isArray(v)
  : t === "object" ? isObj(v)
  : t === "null" ? v === null
  : true;
/** Items checked per array: a 10,000-row table is one pass over the first 500 rows, not ten thousand. */
const SHAPE_ITEMS = 500;

/**
 * The first place a value breaks the types its JSON Schema declares, as `path must be a <type> (got <type>)`, or
 * `undefined`. Types only (not enums, lengths, formats or which fields are required: a card that leaves out a field the
 * renderer can do without is drawn, as before): a field the renderer reads as a string must be one. An
 * optional property may be absent or null. This is what the model was told it may send, enforced where the card is
 * accepted, so a wrong field comes back to the model as an error instead of failing in the renderer.
 */
export function shapeError(value: unknown, schema: unknown, path: string, optional = false): string | undefined {
  if (!isObj(schema)) return undefined;
  if ((value === undefined || value === null) && optional) return undefined;
  const alts = (schema["anyOf"] ?? schema["oneOf"]) as unknown;
  if (Array.isArray(alts)) {
    const errors = alts.map((alt) => shapeError(value, alt, path, optional));
    return errors.some((e) => e === undefined) ? undefined : errors[0];
  }
  const type = schema["type"];
  if (type !== undefined) {
    const types = Array.isArray(type) ? type : [type];
    if (!types.some((t) => isType(t, value))) return `${path} must be ${types.length === 1 ? `${/^[aeiou]/.test(String(types[0])) ? "an" : "a"} ${types[0]}` : `one of ${types.join(", ")}`} (got ${typeName(value)}).`;
  }
  if (Array.isArray(value) && isObj(schema["items"])) {
    for (let i = 0; i < Math.min(value.length, SHAPE_ITEMS); i++) {
      const e = shapeError(value[i], schema["items"], `${path}[${i}]`);
      if (e) return e;
    }
  } else if (isObj(value) && isObj(schema["properties"])) {
    const required = Array.isArray(schema["required"]) ? schema["required"] : [];
    for (const [key, sub] of Object.entries(schema["properties"])) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
      const e = shapeError(value[key], sub, `${path}.${key}`, !required.includes(key));
      if (e) return e;
    }
  }
  return undefined;
}

export const failed = (v: unknown): v is CardValidation => isObj(v) && "ok" in v && (v as { ok: unknown }).ok === false;

/** A card kind as its author writes it for `defineCardKind`: `validate` may be left out when the schema's types are the whole check. */
export type CardKindInput = Omit<CardKindDefinition, "validate"> & { validate?: CardKindDefinition["validate"] };

// Definitions `defineCardKind` returned, so wrapping one again (a plugin kind its author already
// defined, then installed) does not check the same spec twice.
const typedKinds = /* @__PURE__ */ new WeakSet<CardKindDefinition>();

/**
 * A card kind whose `validate` also enforces the types its `schema` declares. Its own `validate` runs first and its
 * error wins; a spec it accepts is then checked against the schema, so `rows: [null]` or `detail: {}` comes back to the
 * model as `kind.rows[0] must be an object (got null).` instead of reaching a renderer that cannot draw it. Types only:
 * enums, lengths, formats and required fields stay the kind's own `validate`'s business.
 *
 * Every built-in kind is defined with it. Use it for kinds registered with `CardRegistry.register`; plugin kinds get it
 * from `installChatPlugin`.
 */
export function defineCardKind(def: CardKindInput): CardKindDefinition {
  if (typedKinds.has(def as CardKindDefinition)) return def as CardKindDefinition;
  const own = def.validate;
  const typed: CardKindDefinition = {
    ...def,
    validate(spec) {
      const result: CardValidation = own ? own(spec) : { ok: true };
      if (!result.ok) return result;
      const wrong = shapeError(spec, def.schema, def.kind);
      return wrong ? { ok: false, error: wrong, expected: "the types in the card's schema" } : result;
    },
  };
  typedKinds.add(typed);
  return typed;
}

export class CardRegistry {
  private kinds = new Map<string, CardKindDefinition>();

  constructor(definitions: readonly CardKindDefinition[] = []) {
    for (const d of definitions) this.register(d);
  }

  register(def: CardKindDefinition): this {
    this.kinds.set(def.kind, def);
    return this;
  }

  has(kind: string): boolean {
    return this.kinds.has(kind);
  }

  get(kind: string): CardKindDefinition | undefined {
    return this.kinds.get(kind);
  }

  list(): CardKindDefinition[] {
    return [...this.kinds.values()];
  }

  isInteractive(kind: string): boolean {
    return this.kinds.get(kind)?.interactive === true;
  }

  /**
   * Validate a spec. An unknown kind is a hard failure with the list of valid
   * kinds attached — a model that receives "unknown kind: barchart, valid kinds
   * are: chart, table, …" fixes itself on the next step, whereas one that
   * receives a silently-dropped card repeats the mistake forever.
   */
  validate(spec: unknown): CardValidation {
    if (!isObj(spec)) return { ok: false, error: "Card spec must be an object with a `kind` field." };
    const kind = spec["kind"];
    if (typeof kind !== "string") return { ok: false, error: "Card spec is missing a string `kind`." };
    const def = this.kinds.get(kind);
    if (!def) {
      return {
        ok: false,
        error: `Unknown card kind "${kind}".`,
        expected: `One of: ${this.list().map((k) => k.kind).join(", ")}`,
      };
    }
    return def.validate(spec);
  }

  /**
   * A preview of a spec that is still streaming, or `undefined` when there
   * should not be one: an unknown kind, an interactive kind, a kind with no
   * `partial`, or a derived spec its own validator rejects. The one place that
   * decides whether a partial spec may reach a renderer.
   */
  partial(spec: unknown): CardSpec | undefined {
    if (!isObj(spec) || typeof spec["kind"] !== "string") return undefined;
    const def = this.kinds.get(spec["kind"]);
    if (!def?.partial || def.interactive) return undefined;
    let preview: CardSpec | undefined;
    try {
      preview = def.partial(spec);
    } catch {
      return undefined; // a preview must never be able to fail the call it previews
    }
    if (!isObj(preview) || preview["kind"] !== def.kind) return undefined;
    return def.validate(preview).ok ? preview : undefined;
  }

  /** The catalogue text embedded in the `visualize` tool description. */
  describe(): string {
    return this.list()
      .map((k) => `- ${k.kind}${k.interactive ? " (interactive)" : ""}: ${k.summary}`)
      .join("\n");
  }

  /** Per-kind schemas, for hosts that prefer one tool per card kind. */
  schemas(): Record<string, JSONSchema> {
    return Object.fromEntries(this.list().map((k) => [k.kind, k.schema]));
  }
}

let cardCounter = 0;
export function makeCard(spec: CardSpec, callId?: string, id?: string, placement?: CardPlacement): Card {
  const where = placement && placement !== "inline" ? { placement } : {};
  // An explicit id means "replace that card": the reducer upserts by id, so
  // reusing one turns an append into an in-place update (`updateCard`).
  if (id) return { id, spec, ...(callId ? { callId } : {}), ...where };
  cardCounter += 1;
  return { id: `card_${Date.now().toString(36)}${cardCounter.toString(36)}`, spec, ...(callId ? { callId } : {}), ...where };
}
