import { Database } from "bun:sqlite";
import * as pi from "@earendil-works/pi-coding-agent";
import { Container, SelectList } from "@earendil-works/pi-tui";

const db = new Database(":memory:");
db.run("create table checks (name text primary key)");
db.run("insert into checks values (?)", ["bun:sqlite"]);

const checks = {
  sqlite: db.query("select name from checks").get() !== null,
  piSdk: typeof pi.createAgentSession === "function" && typeof pi.defineTool === "function",
  piTui: typeof Container === "function" && typeof SelectList === "function",
};

console.log(JSON.stringify(checks, null, 2));
if (Object.values(checks).some((ok) => !ok)) process.exit(1);
