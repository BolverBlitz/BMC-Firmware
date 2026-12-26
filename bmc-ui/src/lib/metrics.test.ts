import { describe, expect, it } from "vitest";

import { measure, rate } from "./api/metrics";

describe("port throughput", () => {
  it("uses elapsed uptime and ignores resets, missing or stale counters", () => {
    expect(rate(12, 750000012, 6)).toBe(1000);
    expect(rate(4, 4, 6)).toBe(0);
    expect(rate(4, 0, 6)).toBeNull();
    expect(rate(4, null, 6)).toBeNull();
    expect(rate(4, 5, 0)).toBeNull();
    expect(rate(4, 5, 120)).toBeNull();
  });
  it("limits history, preserves it through a flap and keeps RX and TX separate", () => {
    const sample = (n: number, changes = 3) => ({
      uptime: 6 * n,
      bond: { mode: "independent", active: "", slaves: [] },
      ports: [
        {
          name: "node1",
          rx_bytes: n * 750000,
          tx_bytes: n * 1500000,
          rx_packets: 0,
          tx_packets: 0,
          rx_errors: 0,
          tx_errors: 0,
          rx_dropped: 0,
          tx_dropped: 0,
          collisions: 0,
          rx_crc_errors: 0,
          carrier_changes: changes,
        },
      ],
    });
    let data = measure(sample(1));
    expect(data.history.node1).toEqual([]);
    for (let i = 2; i <= 40; i++) data = measure(sample(i), data);
    expect(data.history.node1).toHaveLength(30);
    expect(data.history.node1[29]).toEqual([1, 2]);
    const flap = measure(sample(41, 5), data);
    expect(flap.history.node1).toEqual([
      ...data.history.node1.slice(1),
      [null, null],
    ]);
    expect(measure(sample(42, 5), flap).history.node1.slice(-2)).toEqual([
      [null, null],
      [1, 2],
    ]);
    expect(measure(sample(1), data).history.node1).toEqual([]);
  });
});
