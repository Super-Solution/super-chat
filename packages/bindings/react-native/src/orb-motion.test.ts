import { describe, expect, it } from "vitest";
import { ORB_VARIANTS } from "@supersolutions/super-chat-ui-core";
import { follow, orbMotion } from "./orb-motion.js";

describe("the native orb", () => {
  it("has a figure for every variant, with finite poses that stay on the stage", () => {
    for (const variant of ORB_VARIANTS) {
      const { dots } = orbMotion(variant);
      expect(dots.length, variant).toBeGreaterThan(1);
      for (const dot of dots) {
        for (let i = 0; i <= 80; i++) {
          const pose = dot.at(i / 80);
          for (const value of Object.values(pose)) expect(Number.isFinite(value), `${variant} ${dot.key}`).toBe(true);
          expect(Math.abs(pose.x), variant).toBeLessThanOrEqual(14);
          expect(Math.abs(pose.y), variant).toBeLessThanOrEqual(14);
          expect(pose.opacity).toBeGreaterThanOrEqual(0);
          expect(pose.opacity).toBeLessThanOrEqual(1);
        }
      }
    }
  });

  it("ends a loop where it began, so it does not jump", () => {
    for (const variant of ORB_VARIANTS) {
      for (const dot of orbMotion(variant).dots) {
        const start = dot.at(0);
        const end = dot.at(1);
        // The ring turns and G3, G4 end a different pose of the same set of points.
        if (variant === "G3" || variant === "G4") continue;
        expect(Math.abs(end.x - start.x), `${variant} ${dot.key}`).toBeLessThan(0.05);
        expect(Math.abs(end.y - start.y), `${variant} ${dot.key}`).toBeLessThan(0.05);
      }
    }
  });

  it("follows a track between its points", () => {
    expect(follow([[0, 0], [0.5, 1], [1, 0]], 0.25, (t) => t)).toBeCloseTo(0.5);
    expect(follow([[0, 2]], 0.9)).toBe(2);
  });
});
