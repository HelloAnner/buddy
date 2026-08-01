import { describe, expect, test } from "bun:test";
import { buddyHome } from "../src/paths.ts";

describe("buddyHome", () => {
  test("uses BUDDY_HOME when set", () => {
    expect(buddyHome({ BUDDY_HOME: "./tmp/buddy" })).toEndWith("/tmp/buddy");
  });
});
