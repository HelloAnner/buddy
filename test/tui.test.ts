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

test("stages parallel investigations, review, approvals, repair, and PR", () => {
  const graph = {
    id: "bug-workflow", version: "1", nodes: {
      intake: { agent: "intake" },
      runtime_analysis: { agent: "investigator", dependsOn: ["intake"] },
      code_analysis: { agent: "investigator", dependsOn: ["intake"] },
      report_review: { agent: "reviewer", dependsOn: ["runtime_analysis", "code_analysis"] },
      approve_analysis: { type: "approval", dependsOn: ["report_review"] },
      fix: { agent: "fixer", dependsOn: ["report_review", "approve_analysis"] },
      approve_pr: { type: "approval", dependsOn: ["fix"] },
      publish_pr: { agent: "publisher", dependsOn: ["fix", "approve_pr"] },
    },
  } satisfies GraphDefinition;
  expect(topologicalStages(graph)).toEqual([
    ["intake"], ["runtime_analysis", "code_analysis"], ["report_review"], ["approve_analysis"], ["fix"], ["approve_pr"], ["publish_pr"],
  ]);
});
