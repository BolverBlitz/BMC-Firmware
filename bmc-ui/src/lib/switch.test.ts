import { describe, expect, it } from "vitest";

import { editRows, flatProfile, readRow } from "./switch";
describe("VLAN profiles", () => {
  it("round trips all six factory access ports", () =>
    expect(editRows(flatProfile()).map(readRow)).toEqual(flatProfile().ports));
  it("allows an alternate untagged VLAN only on GE1 in access mode", () => {
    expect(readRow({ native: "20", trunk: false, tags: "" }, 4)).toBeNull();
    expect(readRow({ native: "20", trunk: true, tags: "30" }, 5)).toBeNull();
    expect(readRow({ native: "30", trunk: false, tags: "" }, 5)).toEqual({
      native: 30,
      tags: [],
    });
  });
  it("parses tags as integers", () =>
    expect(
      readRow({ native: "1", trunk: true, tags: " 20,  4094 " }, 4)
    ).toEqual({ native: 1, tags: [20, 4094] }));
  it.each([
    "",
    "0",
    "4095",
    "-1",
    "1",
    "20,20",
    "12,",
    "1e2",
    "5x",
    "20; echo",
    "10 11",
  ])("rejects malformed or duplicate tag %s", (tags) =>
    expect(readRow({ native: "1", trunk: true, tags }, 0)).toBeNull()
  );
});
