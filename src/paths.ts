import { homedir } from "node:os";
import { resolve } from "node:path";

export function buddyHome(env = process.env): string {
  return resolve(env.BUDDY_HOME ?? `${homedir()}/.buddy`);
}
