// What each orb variant does over one loop, as numbers: the Web says the same with CSS keyframes. A native view cannot
// run those, so every dot is sampled here and the samples are played by the native driver. Blur is left out.

import { ORB_STAGE, globeDots, isHelix, isLattice, isMorph, isRing, latticeCells, morphDots, ringDots, type OrbVariant } from "@supersolutions/super-chat-ui-core";

/** One dot at a moment: where it is from the middle of the stage, and how it looks. */
export type OrbPose = { x: number; y: number; opacity: number; scale: number };
export type OrbDot = { key: string; size: number; duration: number; at: (phase: number) => OrbPose };
export type OrbMotion = {
  dots: OrbDot[];
  /** The whole figure also turns, once per this many ms. */
  turn?: number;
};

/** `[where in the loop, value]`, in order. Between two points the value eases. */
type Track = readonly (readonly [number, number])[];
const ease = (t: number) => t * t * (3 - 2 * t);
export function follow(track: Track, phase: number, curve: (t: number) => number = ease): number {
  if (phase <= track[0]![0]) return track[0]![1];
  for (let i = 1; i < track.length; i++) {
    const [at, value] = track[i]!;
    if (phase > at) continue;
    const [from, before] = track[i - 1]!;
    return before + (value - before) * curve(at === from ? 1 : (phase - from) / (at - from));
  }
  return track[track.length - 1]![1];
}
const linear = (t: number) => t;

/** A CSS `animation-delay`, as where in its loop a dot is at `phase`. */
const delayed = (phase: number, delay: number, duration: number) => (((phase - delay / duration) % 1) + 1) % 1;

const num = (text: string) => Number.parseFloat(text);
const pair = (text: string): [number, number] => {
  const [x, y] = text.split(",");
  return [num(x!), num(y!)];
};

function lattice(variant: Parameters<typeof latticeCells>[0]): OrbDot[] {
  const comet = variant === "S3" || variant === "S5";
  const duration = variant === "S4" ? 1600 : 1700;
  return latticeCells(variant).map((cell) => ({
    key: cell.key,
    size: 3,
    duration,
    at: (phase) => {
      const x = cell.left + 1.5 - 7.5;
      const y = cell.top + 1.5 - 7.5;
      if (cell.still) return { x, y, opacity: 0.08, scale: 1 };
      const t = delayed(phase, cell.delay, duration);
      return comet
        ? { x, y, opacity: follow([[0, 1], [0.45, 0.17], [1, 0.17]], t, linear), scale: follow([[0, 1.2], [0.45, 1], [1, 1]], t, linear) }
        : { x, y, opacity: follow([[0, 0.17], [0.28, 1], [0.56, 0.17], [1, 0.17]], t), scale: follow([[0, 1], [0.28, 1.18], [0.56, 1], [1, 1]], t) };
    },
  }));
}

function ring(variant: Parameters<typeof ringDots>[0]): OrbDot[] {
  const duration = variant === "C1" || variant === "C4" ? 1600 : variant === "C2" ? 2000 : 1800;
  return ringDots(variant).map((dot) => ({
    key: String(dot.key),
    size: 3,
    duration,
    at: (phase) => {
      const t = delayed(phase, dot.delay, duration);
      const x = dot.rx;
      const y = dot.ry;
      if (variant === "C1") return { x, y, opacity: follow([[0, 1], [0.11, 1], [0.125, 0.26], [1, 0.26]], t, linear), scale: 1 };
      if (variant === "C2") return { x, y, opacity: follow([[0, 0.18], [0.5, 1], [1, 0.18]], t), scale: follow([[0, 0.7], [0.5, 1.15], [1, 0.7]], t) };
      if (variant === "C4") return { x, y, opacity: follow([[0, 1], [0.5, 0.15], [1, 1]], t), scale: 1 };
      return { x, y, opacity: follow([[0, 0.08], [0.12, 1], [0.35, 0.5], [0.6, 0.12], [1, 0.08]], t), scale: 1 };
    },
  }));
}

/** When each pose of a helix variant is reached, and held until. */
function helixTimes(variant: string): [number, number][] {
  if (variant === "G1" || variant === "G2") return Array.from({ length: 9 }, (_, k) => [k / 8, k % 8]);
  if (variant === "G5") return [0, 0.19, 0.25, 0.44, 0.5, 0.69, 0.75, 0.94, 1].map((at, k) => [at, k]);
  // G3, G4: ten half-turns, each sampled three times and then held.
  const times: [number, number][] = [[0, 0]];
  for (let turn = 0; turn < 10; turn++) {
    for (let step = 1; step <= 3; step++) times.push([(turn * 10 + step * 2.5) / 100, turn * 3 + step]);
    times.push([(turn + 1) / 10, turn * 3 + 3]);
  }
  return times;
}

function helix(variant: Parameters<typeof globeDots>[0]): OrbDot[] {
  const duration = variant === "G1" ? 4500 : variant === "G2" || variant === "G5" ? 3600 : 2800;
  const times = helixTimes(variant);
  return globeDots(variant).map((dot) => {
    const track = (axis: "x" | "y" | "o"): Track => times.map(([at, pose]) => [at, num(dot.style[`--sc-g${pose}${axis}`]!)]);
    const x = track("x");
    const y = track("y");
    const o = track("o");
    return {
      key: String(dot.key),
      size: 2,
      duration,
      at: (phase) => ({ x: follow(x, phase, linear), y: follow(y, phase, linear), opacity: follow(o, phase, linear), scale: 1 }),
    };
  });
}

function morph(variant: Parameters<typeof morphDots>[0]): OrbMotion {
  const scatter = variant === "M5";
  const duration = scatter ? 2800 : 4800;
  const dots = morphDots(variant).map((dot): OrbDot => {
    const shapes = [dot.m1, dot.m2, dot.m3, dot.m4].map(pair);
    const track = (axis: 0 | 1): Track =>
      scatter
        ? [[0, shapes[0]![axis]], [0.12, shapes[0]![axis]], [0.38, shapes[1]![axis]], [0.62, shapes[1]![axis]], [0.88, shapes[0]![axis]], [1, shapes[0]![axis]]]
        : [
            [0, shapes[0]![axis]], [0.05, shapes[0]![axis]], [0.25, shapes[1]![axis]], [0.3, shapes[1]![axis]],
            [0.5, shapes[2]![axis]], [0.55, shapes[2]![axis]], [0.75, shapes[3]![axis]], [0.8, shapes[3]![axis]], [1, shapes[0]![axis]],
          ];
    const x = track(0);
    const y = track(1);
    const dim = scatter ? 1 - 0.6 * num(dot.depth ?? "0") : 1;
    return {
      key: String(dot.key),
      size: 3,
      duration,
      at: (phase) => {
        const t = scatter ? delayed(phase, num(dot.delay ?? "0"), duration) : phase;
        return { x: follow(x, t), y: follow(y, t), opacity: follow([[0, 1], [0.12, 1], [0.38, dim], [0.62, dim], [0.88, 1], [1, 1]], t), scale: 1 };
      },
    };
  });
  return { dots, ...(variant === "M2" || variant === "M4" ? { turn: 9600 } : {}) };
}

/** A shape of the lens family: `x`, `y`, `opacity` and `scale` each over the loop. */
function shape(key: string, size: number, duration: number, delay: number, tracks: { x?: Track; y?: Track; opacity?: Track; scale?: Track }, curve = ease): OrbDot {
  const read = (track: Track | undefined, otherwise: number, t: number) => (track ? follow(track, t, curve) : otherwise);
  return {
    key,
    size,
    duration,
    at: (phase) => {
      const t = delayed(phase, delay, duration);
      return { x: read(tracks.x, 0, t), y: read(tracks.y, 0, t), opacity: read(tracks.opacity, 1, t), scale: read(tracks.scale, 1, t) };
    },
  };
}

const BREATHE = { opacity: [[0, 0.16], [0.5, 0.32], [1, 0.16]], scale: [[0, 1.2], [0.5, 0.98], [1, 1.2]] } satisfies Record<string, Track>;

function lens(variant: OrbVariant): OrbDot[] {
  if (variant === "B1") {
    const at = (x: number, y: number): Track[] => [[[0, x]], [[0, y]]];
    return ([["a", -4.5, -4.5, 0], ["b", 4.5, -4.5, -3000], ["c", 4.5, 4.5, -2000], ["d", -4.5, 4.5, -1000]] as const).map(([key, x, y, delay]) => {
      const [tx, ty] = at(x, y);
      return shape(key, 6, 4000, delay, {
        x: tx!,
        y: ty!,
        opacity: [[0, 0.05], [0.12, 1], [0.22, 1], [0.38, 0.3], [0.58, 0.1], [0.82, 0.05], [1, 0.05]],
        scale: [[0, 1.12], [0.12, 1], [0.22, 1], [0.38, 1.06], [0.58, 1.1], [0.82, 1.12], [1, 1.12]],
      });
    });
  }
  if (variant === "B2") {
    // Three shapes on a circle of 6.5, a third of a loop apart, fading as they pass the top.
    const around = Array.from({ length: 33 }, (_, i) => i / 32);
    const orbit: Track[] = [around.map((t) => [t, -6.5 * Math.sin(t * Math.PI * 2)]), around.map((t) => [t, 6.5 * Math.cos(t * Math.PI * 2)])];
    return ["a", "b", "c"].map((key, i) =>
      shape(key, 7, 3300, -1100 * i, {
        x: orbit[0]!,
        y: orbit[1]!,
        opacity: [[0, 1], [0.25, 0.55], [0.5, 0.28], [0.75, 0.55], [1, 1]],
        scale: [[0, 1], [0.25, 0.82], [0.5, 0.66], [0.75, 0.82], [1, 1]],
      }, linear),
    );
  }
  if (variant === "B3") {
    return ["a", "b", "c"].map((key, i) =>
      shape(key, 7, 4200, -1400 * i, {
        opacity: [[0, 0], [0.08, 1], [0.24, 1], [0.42, 0.1], [0.62, 0], [1, 0]],
        scale: [[0, 0.35], [0.08, 0.55], [0.24, 0.72], [0.42, 1.5], [0.62, 2.4], [1, 2.4]],
      }),
    );
  }
  if (variant === "B4") {
    const times = [0, 0.1, 0.22, 0.33, 0.43, 0.55, 0.66, 0.77, 0.88, 1];
    const track = (values: number[]): Track => times.map((t, i) => [t, values[i]!]);
    return [
      shape("a", 7, 3600, 0, {
        x: track([0, 0, 2.15, 4.3, 4.3, 0, -4.3, -4.3, -2.15, 0]),
        y: track([-5, -5, -1.25, 2.5, 2.5, 2.5, 2.5, 2.5, -1.25, -5]),
        scale: track([1, 1, 0.72, 1, 1, 0.72, 1, 1, 0.72, 1]),
      }),
      shape("b", 7, 3600, 0, BREATHE),
    ];
  }
  const handoff = {
    x: [[0, -11], [0.22, -1], [0.37, 0], [0.52, 1], [0.7, 11], [1, 11]],
    opacity: [[0, 0], [0.22, 1], [0.52, 1], [0.7, 0], [1, 0]],
    scale: [[0, 0.55], [0.22, 1], [0.52, 1], [0.7, 0.55], [1, 0.55]],
  } satisfies Record<string, Track>;
  return [shape("a", 7, 2800, 0, handoff), shape("b", 7, 3600, 0, BREATHE), shape("c", 7, 2800, -1400, handoff)];
}

export function orbMotion(variant: OrbVariant): OrbMotion {
  if (isLattice(variant)) return { dots: lattice(variant) };
  if (isRing(variant)) return { dots: ring(variant) };
  if (isHelix(variant)) return { dots: helix(variant) };
  if (isMorph(variant)) return morph(variant);
  return { dots: lens(variant) };
}

export const ORB_STAGE_SIZE = ORB_STAGE;
