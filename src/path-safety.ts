import { lstat, readdir, realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

const RESOURCE_ID = /^[a-z0-9][a-z0-9_-]*$/;
const REVISION_ID = /^[0-9A-Za-z][0-9A-Za-z._-]*$/;

export function assertResourceId(id: string, label = "resource ID"): void {
  if (!RESOURCE_ID.test(id) || id === "." || id === ".." || isAbsolute(id) || id.includes("/") || id.includes("\\")) throw new Error(`Invalid ${label}: ${id}`);
}

export function assertRevisionId(id: string): void {
  if (!REVISION_ID.test(id) || id === "." || id === ".." || id.includes("/") || id.includes("\\")) throw new Error(`Invalid revision ID: ${id}`);
}

export function assertContained(root: string, target: string, label = "path"): void {
  const rel = relative(resolve(root), resolve(target));
  if (rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel))) return;
  throw new Error(`${label} escapes root: ${target}`);
}

/** Reject symlinks and special files so copied definition packages are immutable snapshots. */
export async function assertSafePackage(root: string): Promise<void> {
  const walk = async (path: string): Promise<void> => {
    const info = await lstat(path);
    if (info.isSymbolicLink()) throw new Error(`Definition packages cannot contain symlinks: ${path}`);
    if (info.isDirectory()) {
      for (const entry of await readdir(path)) await walk(resolve(path, entry));
    } else if (!info.isFile()) throw new Error(`Definition packages can contain only regular files: ${path}`);
  };
  await walk(resolve(root));
}

/** Existing components beneath a writable home must be real directories, never aliases. */
export async function assertSafeWritePath(home: string, target: string): Promise<void> {
  const root = resolve(home), destination = resolve(target);
  assertContained(root, destination, "write path");
  let current = destination;
  const paths: string[] = [];
  while (current !== root) { paths.push(current); current = dirname(current); }
  paths.push(root);
  for (const path of paths.reverse()) {
    try {
      const info = await lstat(path);
      if (info.isSymbolicLink()) throw new Error(`Writable Buddy paths cannot contain symlinks: ${path}`);
      if (path !== destination && !info.isDirectory()) throw new Error(`Writable Buddy path is not a directory: ${path}`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}

export async function assertCanonicalContained(root: string, target: string): Promise<void> {
  const [canonicalRoot, canonicalTarget] = await Promise.all([realpath(root), realpath(target)]);
  assertContained(canonicalRoot, canonicalTarget, "definition package");
}
