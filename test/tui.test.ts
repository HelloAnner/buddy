import { expect, test } from "bun:test";
import { topologicalStages } from "../src/tui.ts";
import type { GraphDefinition } from "../src/definitions.ts";

test("groups a DAG into display stages", () => {
  const graph = {
    id: "demo", version: "1", nodes: {
      requirements: { agent: "a" },
      frontend: { agent: "a", dependsOn: ["requirements"] },
      backend: { agent: "a", dependsOn: ["requirements"] },
      review: { agent: "a", dependsOn: ["frontend", "backend"] },
    },
  } satisfies GraphDefinition;
  expect(topologicalStages(graph)).toEqual([["requirements"], ["frontend", "backend"], ["review"]]);
});
