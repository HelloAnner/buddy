import { cp, mkdir, readFile, readdir, rename, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parse } from "yaml";
import { assertCanonicalContained, assertResourceId, assertSafePackage, assertSafeWritePath } from "./path-safety.ts";

export interface SkillDefinition { name: string; description: string; file: string; baseDir: string }
export interface ResolvedSkill extends SkillDefinition { id: string; scope: "project" | "global"; packageRoot: string; shadowsGlobal: boolean }

export async function readSkill(file: string): Promise<SkillDefinition> {
  const path = resolve(file);
  const text = await readFile(path, "utf8");
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) throw new Error(`${file}: missing YAML frontmatter`);
  const metadata = parse(match[1]!) as { name?: unknown; description?: unknown };
  if (typeof metadata?.name !== "string" || !/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(metadata.name)) throw new Error(`${file}: invalid skill name`);
  if (typeof metadata.description !== "string" || !metadata.description.trim()) throw new Error(`${file}: missing skill description`);
  return { name: metadata.name, description: metadata.description.trim(), file: path, baseDir: dirname(path) };
}

export class SkillStore {
  readonly root: string;
  constructor(readonly home: string, readonly projectHome?: string | null, writeHome?: string) { this.root = join(writeHome ?? projectHome ?? home, "definitions", "skills"); }
  file(id: string) { assertResourceId(id, "skill ID"); return join(this.root, id, "SKILL.md"); }
  private globalFile(id: string) { assertResourceId(id, "skill ID"); return join(this.home, "definitions", "skills", id, "SKILL.md"); }
  private async assertWritable(target = this.root) { await assertSafeWritePath(dirname(dirname(this.root)), target); }
  async resolve(id: string): Promise<ResolvedSkill> {
    assertResourceId(id, "skill ID");
    const projectPackage = this.projectHome ? join(this.projectHome, "definitions", "skills", id) : undefined;
    let scope: "project" | "global" = "global", file = this.globalFile(id);
    if (projectPackage) try { await readdir(projectPackage); scope = "project"; file = join(projectPackage, "SKILL.md"); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    const packageRoot = dirname(file), definitionsHome = scope === "project" ? this.projectHome! : this.home;
    if (scope === "project") await assertSafeWritePath(definitionsHome, packageRoot);
    await assertCanonicalContained(join(definitionsHome, "definitions", "skills"), packageRoot);
    await assertSafePackage(packageRoot);
    const skill = await readSkill(file);
    if (skill.name !== id) throw new Error(`${file}: package ID ${id} does not match skill name ${skill.name}`);
    return { ...skill, id, scope, packageRoot, shadowsGlobal: scope === "project" && await Bun.file(this.globalFile(id)).exists() };
  }
  async listResolved(): Promise<ResolvedSkill[]> {
    const ids = new Set<string>();
    for (const home of [this.projectHome, this.home]) {
      if (!home) continue;
      try { for (const entry of await readdir(join(home, "definitions", "skills"), { withFileTypes: true })) if (entry.isDirectory() && !entry.name.startsWith(".")) ids.add(entry.name); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    }
    return Promise.all([...ids].sort().map((id) => this.resolve(id)));
  }
  async list() { return (await this.listResolved()).map((item) => item.id); }
  async load(id: string) { const { scope: _scope, packageRoot: _root, shadowsGlobal: _shadow, id: _id, ...skill } = await this.resolve(id); return skill; }
  async install(source: string, overwrite = false) {
    const skill = await readSkill(source); assertResourceId(skill.name, "skill ID"); await assertSafePackage(skill.baseDir); await this.assertWritable();
    const target = join(this.root, skill.name); await this.assertWritable(target); const staging = `${target}.tmp-${crypto.randomUUID()}`;
    if (!overwrite && await Bun.file(this.file(skill.name)).exists()) throw new Error(`skill already exists: ${skill.name}`);
    if (overwrite && !await Bun.file(this.file(skill.name)).exists()) throw new Error(`skill does not exist in the writable scope: ${skill.name}`);
    await mkdir(this.root, { recursive: true }); await cp(skill.baseDir, staging, { recursive: true });
    if (overwrite) await rm(target, { recursive: true, force: true }); await rename(staging, target); return skill.name;
  }
  async remove(id: string) { assertResourceId(id, "skill ID"); await this.assertWritable(join(this.root, id)); if (!await Bun.file(this.file(id)).exists()) throw new Error(`skill does not exist in the writable scope: ${id}`); await rm(join(this.root, id), { recursive: true, force: true }); }
  async export(id: string, destination?: string) { const target = resolve(destination ?? `${id}-skill`); await cp((await this.resolve(id)).packageRoot, target, { recursive: true, force: true }); return target; }
}
