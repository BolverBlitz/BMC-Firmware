import { describe, expect, it } from "vitest";

import { measure, type Rate } from "./api/metrics";
import { packetCount, trendScale } from "./switchDisplay";

function snapshot(uptime: number, first: number, changes = 3) {
  return {
    uptime,
    sample_ms: 500,
    history: {
      node1: Array.from({ length: 60 }, (_, i): Rate => [first + 2 * i, 0]),
    },
    bond: { mode: "independent", active: "", slaves: [] },
    ports: [
      {
        name: "node1",
        rx_bytes: 0,
        tx_bytes: 0,
        rx_packets: 0,
        tx_packets: 0,
        rx_errors: 0,
        tx_errors: 0,
        rx_crc_errors: 0,
        rx_dropped: 0,
        tx_dropped: 0,
        collisions: 0,
        carrier_changes: changes,
      },
    ],
  };
}
describe("switch display", () => {
  it("preserves old seconds while alternating half-second samples update the live value", () => {
    const a = measure(snapshot(598.6, 0));
    const b = measure(snapshot(599.1, 1), a);
    const c = measure(snapshot(599.61, 2), b);
    expect(b.trend?.node1.slice(0, 59)).toEqual(a.history.node1.slice(1));
    expect(c.trend?.node1).toEqual(b.trend?.node1);
    expect(c.history.node1[59]).toEqual([120, 0]);
    const d = measure(snapshot(602.1, 7), c);
    expect(d.trend?.node1.slice(-3)).toEqual([
      [121, 0],
      [123, 0],
      [125, 0],
    ]);
    expect(d.trend?.node1).toHaveLength(60);
    for (const fresh of [snapshot(1, 13), snapshot(700, 20)]) {
      expect(measure(fresh, d).trend?.node1).toEqual(fresh.history.node1);
    }
    expect(trendScale([[10.1, 0]])).toEqual(trendScale([[9.9, 0]]));
  });
  it("keeps the graph through a link drop and recovery with a shortened server history", () => {
    const before = measure(snapshot(598.6, 0));
    const down = measure(
      { ...snapshot(599.1, 0, 4), history: { node1: [] } },
      before
    );
    expect(down.history.node1).toEqual([]);
    expect(down.trend?.node1).toEqual([
      ...before.history.node1.slice(1),
      [null, null],
    ]);
    const up = measure(
      { ...snapshot(601.1, 0, 5), history: { node1: [[12, 4]] } },
      down
    );
    expect(up.history.node1).toEqual([[12, 4]]);
    expect(up.trend?.node1).toEqual([
      ...before.history.node1.slice(3),
      [null, null],
      [null, null],
      [12, 4],
    ]);
  });
  it("abbreviates packet totals without rounding to 1000 Tsd.", () => {
    expect(
      [null, 999, 1000, 12345, 999999, 1234567, 5400000000].map((n) =>
        packetCount(n, "de-DE")
      )
    ).toEqual([
      "—",
      "999",
      "1 Tsd.",
      "12,3 Tsd.",
      "1 Mio.",
      "1,2 Mio.",
      "5,4 Mrd.",
    ]);
    expect(packetCount(1200000, "en")).toBe("1.2M");
  });
});
