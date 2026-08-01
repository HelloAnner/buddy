import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import {
  Container, Input, Key, matchesKey, ProcessTerminal, SelectList, Text, TUI, truncateToWidth,
  type Component, type SelectItem,
} from "@earendil-works/pi-tui";
import type { BuddyDb, NodeRow } from "./db.ts";
import type { DefinitionStore, GraphDefinition } from "./definitions.ts";
import type { RunInput } from "./scheduler.ts";

const color = {
  accent: (s: string) => `\x1b[36m${s}\x1b[39m`, success: (s: string) => `\x1b[32m${s}\x1b[39m`,
  error: (s: string) => `\x1b[31m${s}\x1b[39m`, warning: (s: string) => `\x1b[33m${s}\x1b[39m`,
  dim: (s: string) => `\x1b[2m${s}\x1b[22m`, bold: (s: string) => `\x1b[1m${s}\x1b[22m`,
};
const selectTheme = { selectedPrefix: color.accent, selectedText: color.accent, description: color.dim, scrollInfo: color.dim, noMatch: color.warning };

export async function selectWorkflow(store: DefinitionStore): Promise<string | undefined> {
  const ids = await store.list("graph");
  if (!ids.length) throw new Error("No workflows installed. Use buddy workflow create --file <graph.json>");
  const items: SelectItem[] = await Promise.all(ids.map(async (id) => {
    const graph = await store.load("graph", id);
    return { value: id, label: graph.name ?? id, description: `${id} · ${graph.version}` };
  }));
  return showSelect("Select a Workflow", items);
}

async function showSelect(title: string, items: SelectItem[]): Promise<string | undefined> {
  const terminal = new ProcessTerminal(); const tui = new TUI(terminal); const root = new Container();
  root.addChild(new Text(color.bold(title), 1, 1));
  const list = new SelectList(items, Math.min(items.length, 15), selectTheme);
  root.addChild(list); root.addChild(new Text(color.dim("↑↓ navigate  enter select  esc cancel"), 1, 1));
  tui.addChild(root); tui.setFocus(list);
  return new Promise((resolve) => {
    const done = (value?: string) => { tui.stop(); resolve(value); };
    list.onSelect = (item) => done(item.value); list.onCancel = () => done(); tui.start();
  });
}

export async function collectInputs(graph: GraphDefinition, preset: Record<string, RunInput>): Promise<Record<string, RunInput> | undefined> {
  const result = { ...preset };
  for (const [name, spec] of Object.entries(graph.inputs ?? {})) {
    if (result[name]) continue;
    const entered = await showInput(`${name}${spec.required ? " (required)" : ""}`, spec.description ?? (spec.type === "file" ? "File path" : "Value"));
    if (entered === undefined) return undefined;
    if (entered) result[name] = { kind: spec.type, value: entered };
    else if (spec.required) throw new Error(`Missing required input: ${name}`);
  }
  return result;
}

async function showInput(title: string, hint: string): Promise<string | undefined> {
  const terminal = new ProcessTerminal(); const tui = new TUI(terminal); const root = new Container(); const input = new Input();
  root.addChild(new Text(`${color.bold(title)}\n${color.dim(hint)}`, 1, 1)); root.addChild(input);
  root.addChild(new Text(color.dim("enter confirm  esc cancel"), 1, 1)); tui.addChild(root); tui.setFocus(input);
  return new Promise((resolve) => {
    const done = (value?: string) => { tui.stop(); resolve(value); };
    input.onSubmit = done; input.onEscape = () => done(); tui.start();
  });
}

const symbol: Record<string, string> = { PENDING: "○", RUNNING: "◉", SUCCEEDED: "●", FAILED: "×", SKIPPED: "–", CANCELED: "–" };
class RunView implements Component {
  selected = 0; done = false;
  constructor(readonly db: BuddyDb, readonly runId: string, readonly graph: GraphDefinition, readonly request: () => void, readonly close: () => void) {}
  handleInput(data: string) {
    const count = this.db.listNodes(this.runId).length;
    if (matchesKey(data, Key.up)) this.selected = Math.max(0, this.selected - 1);
    else if (matchesKey(data, Key.down)) this.selected = Math.min(count - 1, this.selected + 1);
    else if (matchesKey(data, Key.ctrl("c"))) {
      this.db.db.query("update runs set status='CANCELED' where id=? and status in ('PENDING','RUNNING')").run(this.runId);
      this.db.event(this.runId, "run.cancel_requested");
    } else if (data === "q") this.close();
    this.request();
  }
  invalidate() {}
  render(width: number): string[] {
    const run = this.db.getRun(this.runId)!; const nodes = this.db.listNodes(this.runId); const selected = nodes[this.selected] ?? nodes[0];
    const succeeded = nodes.filter((n) => n.status === "SUCCEEDED").length;
    const header = `${color.bold(this.graph.name ?? this.graph.id)}  ${paint(run.status, run.status)}  ${color.dim(this.runId)}`;
    const left = nodes.map((row, i) => {
      const deps = this.graph.nodes[row.node_id].dependsOn ?? [];
      const line = `${i === this.selected ? ">" : " "} ${paint(row.status, symbol[row.status] ?? "?")} ${deps.length ? `${deps.join(",")} → ` : ""}${row.node_id}`;
      return i === this.selected ? color.accent(line) : line;
    });
    if (width < 100 || !selected) return [header, "", ...left, "", color.dim(`Progress ${succeeded}/${nodes.length}  q quit`)];
    const split = Math.floor(width * 0.56); const details = [
      color.bold(selected.node_id), `Status    ${paint(selected.status, selected.status)}`, `Agent     ${selected.agent_id}`,
      `Attempt   ${selected.attempt}`, `Activity  ${selected.activity ?? "Waiting"}`, selected.error ? color.error(`Error     ${selected.error}`) : "",
    ];
    const rows = Math.max(left.length, details.length); const body: string[] = [];
    for (let i = 0; i < rows; i++) body.push(`${truncateToWidth(left[i] ?? "", split - 2, "").padEnd(split)}│ ${details[i] ?? ""}`);
    return [header, "", ...body, "", color.dim(`Progress ${succeeded}/${nodes.length}  ↑↓ select  q quit`)];
  }
}
function paint(status: string, text: string) { return status === "SUCCEEDED" ? color.success(text) : status === "FAILED" ? color.error(text) : status === "RUNNING" ? color.accent(text) : color.dim(text); }

export async function showRun(db: BuddyDb, runId: string, graph: GraphDefinition, execute: () => Promise<void>): Promise<void> {
  const terminal = new ProcessTerminal(); const tui = new TUI(terminal);
  let resolve!: () => void; const closed = new Promise<void>((r) => { resolve = r; });
  const view = new RunView(db, runId, graph, () => tui.requestRender(), () => {
    if (["PENDING", "RUNNING"].includes(db.getRun(runId)?.status ?? "")) return;
    tui.stop(); resolve();
  });
  tui.addChild(view); tui.setFocus(view); tui.start();
  const timer = setInterval(() => tui.requestRender(), 100);
  execute().catch(() => {}).finally(() => tui.requestRender());
  await closed; clearInterval(timer);
}
