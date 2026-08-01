import { afterEach, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readSkill, SkillStore } from "../src/skills.ts";

const roots: string[] = [];
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))));

test("validates and installs a skill directory", async () => {
  const root = await mkdtemp(join(tmpdir(), "buddy-skill-")); roots.push(root);
  const source = join(root, "source"); await mkdir(join(source, "references"), { recursive: true });
  await writeFile(join(source, "SKILL.md"), "---\nname: demo-skill\ndescription: Use for demo tasks.\n---\n\n# Demo\n");
  await writeFile(join(source, "references", "guide.md"), "guide");
  expect((await readSkill(join(source, "SKILL.md"))).name).toBe("demo-skill");
  const store = new SkillStore(join(root, "home"));
  expect(await store.install(join(source, "SKILL.md"))).toBe("demo-skill");
  expect(await store.list()).toEqual(["demo-skill"]);
  expect(await Bun.file(join(root, "home", "definitions", "skills", "demo-skill", "references", "guide.md")).exists()).toBeTrue();
});
