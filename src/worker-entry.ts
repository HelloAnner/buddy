#!/usr/bin/env bun

import { runWorker } from "./worker.ts";

const job = process.argv[2];
if (!job) throw new Error("Missing worker job");
runWorker(job).catch((error) => {
  console.error(`buddy-worker: ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
});
