import { describe, expect, it } from "vitest";
import { matchSkills, scoreSkill } from "./match.js";
import type { Skill } from "./types.js";

const skill = (i: number): Skill => ({
  id: `s${i}`,
  name: `Skill ${i}`,
  description: "d",
  aliases: ["refund", `invoice ${i}`, "constructor"],
  tags: ["billing"],
  mode: "matched",
  body: "b",
});

describe("matchSkills", () => {
  it("ranks the same as scoring each skill on its own", () => {
    const skills = Array.from({ length: 12 }, (_, i) => skill(i));
    const query = "please refund invoice 3 and the constructor";
    const alone = skills.map((s) => ({ s, ...scoreSkill(s, query) })).filter((m) => m.score >= 1.5);
    expect(matchSkills(skills, query).map((m) => [m.skill.id, m.score])).toEqual(
      alone.sort((a, b) => b.score - a.score || a.s.id.localeCompare(b.s.id)).map((m) => [m.s.id, m.score]),
    );
  });

  it("reads a long query once for all skills, not once per skill", () => {
    const skills = Array.from({ length: 200 }, (_, i) => skill(i));
    const started = Date.now();
    matchSkills(skills, "refund ".repeat(150_000));
    expect(Date.now() - started).toBeLessThan(1500);
  });
});
