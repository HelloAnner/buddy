import { lstat, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

export function buddyHome(env = process.env): string {
  return resolve(env.BUDDY_HOME ?? `${homedir()}/.buddy`);
}

export interface BuddyContext {
  cwd: string;
  globalHome: string;
  projectHome: string | null;
  activeDefinitionHome: string;
  runtimeHome: string;
  searchOrder: string[];
}

export async function findProjectHome(cwd = process.cwd(), globalHome = buddyHome()): Promise<string | null> {
  const excluded = resolve(globalHome);
  const canonicalExcluded = await realpath(excluded).catch(() => excluded);
  let directory = resolve(cwd);
  while (true) {
    const candidate = resolve(join(directory, ".buddy"));
    if (candidate !== excluded) {
      try {
        const info = await lstat(candidate);
        if (info.isSymbolicLink()) throw new Error(`Project .buddy must be a real directory, not a symlink: ${candidate}`);
        if (info.isDirectory()) {
          if (await realpath(candidate) === canonicalExcluded) throw new Error(`Project .buddy aliases the global Buddy home: ${candidate}`);
          return candidate;
        }
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    }
    const parent = dirname(directory);
    if (parent === directory) return null;
    directory = parent;
  }
}

export async function buddyContext(options: { cwd?: string; env?: NodeJS.ProcessEnv; globalHome?: string } = {}): Promise<BuddyContext> {
  const cwd = resolve(options.cwd ?? process.cwd());
  const globalHome = resolve(options.globalHome ?? buddyHome(options.env ?? process.env));
  const projectHome = await findProjectHome(cwd, globalHome);
  return {
    cwd, globalHome, projectHome,
    activeDefinitionHome: projectHome ?? globalHome,
    runtimeHome: globalHome,
    searchOrder: projectHome ? [projectHome, globalHome] : [globalHome],
  };
}
