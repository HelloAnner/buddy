import { cp, mkdir, readFile, readdir, rename, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parse } from "yaml";

export interface SkillDefinition { name: string; description: string; file: string; baseDir: string }

export async function readSkill(file: string): Promise<SkillDefinition> {
  const path = resolve(file);
  const text = await readFile(path, "utf8");
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) throw new Error(`${file}: missing YAML frontmatter`);
  const metadata = parse(match[1]!) as { name?: unknown; description?: unknown };
  if (typeof metadata?.name !== "string" || !/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(metadata.name))
    throw new Error(`${file}: invalid skill name`);
  if (typeof metadata.description !== "string" || !metadata.description.trim())
    throw new Error(`${file}: missing skill description`);
  return { name: metadata.name, description: metadata.description.trim(), file: path, baseDir: dirname(path) };
}

export class SkillStore {
  readonly root: string;
  constructor(home: string) { this.root = join(home, "definitions", "skills"); }
  file(id: string) { return join(this.root, id, "SKILL.md"); }
  async list() {
    await mkdir(this.root, { recursive: true });
    return (await readdir(this.root, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  }
  load(id: string) { return readSkill(this.file(id)); }
  async install(source: string, overwrite = false) {
    const skill = await readSkill(source); const target = join(this.root, skill.name); const staging = `${target}.tmp-${crypto.randomUUID()}`;
    if (!overwrite && await Bun.file(this.file(skill.name)).exists()) throw new Error(`skill already exists: ${skill.name}`);
    await mkdir(this.root, { recursive: true }); await cp(skill.baseDir, staging, { recursive: true });
    if (overwrite) await rm(target, { recursive: true, force: true }); await rename(staging, target); return skill.name;
  }
  async remove(id: string) { await rm(join(this.root, id), { recursive: true, force: true }); }
  async export(id: string, destination?: string) {
    const target = resolve(destination ?? `${id}-skill`); await cp(join(this.root, id), target, { recursive: true, force: true }); return target;
  }
}
