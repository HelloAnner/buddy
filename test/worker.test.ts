import { expect, test } from "bun:test";
import { submissionSucceeded } from "../src/worker.ts";

test("treats only an explicit failure submission as failure", () => {
  expect(submissionSucceeded("success")).toBeTrue();
  expect(submissionSucceeded("completed")).toBeTrue();
  expect(submissionSucceeded("implemented")).toBeTrue();
  expect(submissionSucceeded("ready_for_human_review")).toBeTrue();
  expect(submissionSucceeded("failure")).toBeFalse();
});
