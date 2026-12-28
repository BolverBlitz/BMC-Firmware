import { describe, expect, it } from "vitest";

import { cpuUsage } from "@/lib/api/get";
import { switchTrialBody } from "@/lib/api/hardware";
import { canConfigurePort, terminalNodes, visibleNodes } from "@/lib/api/users";
import { resolveFlashOutcome } from "@/lib/flash-status";
import { parseNodeNumber } from "@/lib/node-id";

import {
  aboutFixture,
  currentPermissionsFixture,
  firmwareDoneFixture,
  firmwareErrorFixture,
  passwordOnlyUsersFixture,
  powerFixture,
  resetSpeedsFixture,
  resourceFixture,
  scopedNodeSlots,
  scopedPermissionsFixture,
  scopedPower,
  switchFixture,
  temperatureFixture,
  usbFixture,
  usersFixture,
  wrapResult,
} from "./bmcd-fixtures";

describe("bmcd response contracts", () => {
  it("measures CPU usage between valid samples, including zero and reset", () => {
    const sample = resourceFixture;
    expect(cpuUsage(null, sample)).toBeNull();
    expect(cpuUsage(sample, sample)).toBeNull();
    expect(cpuUsage(sample, { ...sample, cpu_total_ticks: 900 })).toBeNull();
    expect(
      cpuUsage(sample, {
        ...sample,
        cpu_total_ticks: 1100,
        cpu_idle_ticks: 715,
      })
    ).toBe(25);
    expect(
      cpuUsage(sample, {
        ...sample,
        cpu_total_ticks: 1100,
        cpu_idle_ticks: 740,
      })
    ).toBe(0);
    expect(cpuUsage(sample, { ...sample, cpu_idle_ticks: null })).toBeNull();
  });
  it("reports CPU temperature in millidegrees or null when unavailable", () => {
    expect(wrapResult(temperatureFixture).response[0].result).toEqual({
      cpu_millicelsius: 48500,
    });
    expect(
      wrapResult({ cpu_millicelsius: null }).response[0].result.cpu_millicelsius
    ).toBeNull();
  });

  it("keeps configured speeds separate from the negotiated link rates", () => {
    const { current, candidate, links } = switchFixture;
    expect(current).not.toHaveProperty("speeds");
    expect(candidate.speeds).toHaveLength(links.length);
    expect(candidate.speeds[0]).toBe(10);
    expect(links[0].speed).toBe(1000);
    expect(candidate.speeds[3]).toBeNull();
  });

  it("sends an explicit reset without changing the status profiles", () => {
    const { current, candidate } = switchFixture;
    expect(switchTrialBody(resetSpeedsFixture.base, current)).toEqual(
      resetSpeedsFixture
    );
    expect(current).not.toHaveProperty("speeds");
    expect(switchTrialBody(current, candidate).next).toEqual(candidate);
    expect(
      switchTrialBody(current, { ...current, enabled: true }).next
    ).not.toHaveProperty("speeds");
  });

  it("wraps results as { response: [{ result }] }", () => {
    const body = wrapResult(aboutFixture);
    expect(body.response[0].result).toEqual(aboutFixture);
  });

  it("limits console and switch access to delegated nodes", () => {
    const rights = scopedPermissionsFixture;
    expect(visibleNodes(rights)).toEqual([0, 1]);
    expect(visibleNodes({ ...rights, nodes: [], network: true })).toEqual([]);
    expect(visibleNodes({ ...rights, node_firmware: true })).toEqual([
      0, 1, 2, 3,
    ]);
    expect(terminalNodes(rights)).toEqual([1]);
    expect(
      [0, 1, 2, 3, 4, 5].filter((i) => canConfigurePort(rights, i))
    ).toEqual([2]);
    expect(terminalNodes(currentPermissionsFixture)).toEqual([0, 1, 2, 3]);
    expect(canConfigurePort(currentPermissionsFixture, 5)).toBe(true);
  });

  it("preserves physical slots in filtered node and power responses", () => {
    expect(scopedNodeSlots.map((node) => node?.name ?? null)).toEqual([
      null,
      null,
      "Third",
      "Fourth",
    ]);
    expect(Object.keys(scopedPower)).toEqual(["node3", "node4"]);
  });

  it("uses the same four rights for the session and both account formats", () => {
    const { admin, ...rights } = currentPermissionsFixture;
    expect(admin).toBe(true);
    expect(Object.keys(rights).sort()).toEqual([
      "network",
      "node_firmware",
      "node_power",
      "node_terminal",
    ]);
    for (const [builtin] of [usersFixture, passwordOnlyUsersFixture]) {
      expect(builtin.permissions).toEqual(rights);
      expect(builtin.manage_users).toBe(true);
    }
  });

  describe("about (type=about)", () => {
    it("sends exactly the fields the UI reads", () => {
      expect(Object.keys(aboutFixture).sort()).toEqual(
        [
          "api",
          "board_model",
          "board_revision",
          "bmcd_version",
          "boot_mode",
          "trial_id",
          "buildroot",
          "kernel",
          "uboot",
          "buildtime",
          "hostname",
          "version",
        ].sort()
      );
    });

    it("does not send build_version (BMC-UI #240 showed vundefined)", () => {
      expect(aboutFixture).not.toHaveProperty("build_version");
    });

    it("gives a parseable build time", () => {
      expect(Number.isNaN(new Date(aboutFixture.buildtime).getTime())).toBe(
        false
      );
    });
  });

  describe("usb (type=usb)", () => {
    it("names the node with api_name and the UI parses it (BMC-Firmware #164)", () => {
      expect(usbFixture.node).toBe("node3");
      expect(parseNodeNumber(usbFixture.node)).toBe(3);
    });
  });

  describe("power (type=power)", () => {
    it("keeps an unreadable slot distinct from a powered-off slot", () => {
      const body = wrapResult([powerFixture]);
      expect(body.response[0].result[0].node3).toBe("Unknown");
      expect(Object.keys(powerFixture).sort()).toEqual([
        "node1",
        "node2",
        "node3",
        "node4",
      ]);
      for (const value of Object.values(powerFixture)) {
        expect(["0", "1", "Unknown"]).toContain(value);
      }
    });
  });

  describe("firmware status (type=firmware)", () => {
    it("reports failure as HTTP 200 + Error, and the UI treats it as a failure (BMC-UI #19)", () => {
      expect(
        resolveFlashOutcome({
          status: firmwareErrorFixture,
          flashType: "firmware",
          isFlashing: true,
          startedAt: 1,
          dataUpdatedAt: 2,
        })
      ).toEqual({
        kind: "error",
        message: "failed os_update (exit status: 255)",
      });
    });

    it("reports success as Done and the UI reboots the BMC", () => {
      expect(
        resolveFlashOutcome({
          status: firmwareDoneFixture,
          flashType: "firmware",
          isFlashing: true,
          startedAt: 1,
          dataUpdatedAt: 2,
        })
      ).toEqual({ kind: "done", nodeImage: false });
    });
  });
});
