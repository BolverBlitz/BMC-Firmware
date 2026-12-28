/**
 * Responses as bmcd emits them today, copied from bmcd `bmcd/src/api/legacy.rs`.
 *
 * Typed against the UI response interfaces, so `tsc` fails when a field the UI
 * reads is renamed or removed. Excess properties are rejected too, so fields the
 * UI no longer uses must be dropped here. If bmcd changes, update the fixture
 * and the test that depends on it together.
 */
import type {
  AboutTabResponse,
  FanCurve,
  FlashStatus,
  NodeSlots,
  PowerTabResponse,
  ResourceSample,
  TemperatureResponse,
  USBTabResponse,
} from "@/lib/api/get";
import type { Profile, SwitchStatus } from "@/lib/api/hardware";
import type { BmcTimeStatus } from "@/lib/api/time";
import type { BmcUser, CurrentPermissions } from "@/lib/api/users";

export const bmcTimeFixture = {
  unix_time_ms: 1767268800000,
  ntp_server: null,
} satisfies BmcTimeStatus;

export const temperatureFixture = {
  cpu_millicelsius: 48500,
} satisfies TemperatureResponse;

export const resourceFixture = {
  cpu_total_ticks: 1000,
  cpu_idle_ticks: 640,
  ram_total_kib: 114688,
  ram_used_kib: 57344,
} satisfies ResourceSample;

export const fanCurveFixture = {
  enabled: false,
  points: [
    { temperature_c: 35, pwm_percent: 25 },
    { temperature_c: 50, pwm_percent: 40 },
    { temperature_c: 65, pwm_percent: 65 },
    { temperature_c: 80, pwm_percent: 100 },
  ],
} satisfies FanCurve;

/** GET /api/bmc/switch during a trial, before the links have renegotiated. */
export const switchFixture = {
  linkSpeeds: true,
  bonding: true,
  staticLag: true,
  splitUplinks: true,
  links: ["node1", "node2", "node3", "node4", "ge0", "ge1"].map((name, i) => ({
    name,
    link: i < 5,
    speed: i < 5 ? 1000 : null,
  })),
  current: {
    enabled: false,
    ports: Array.from({ length: 6 }, () => ({ native: 1, tags: [] })),
  },
  candidate: {
    enabled: false,
    ports: Array.from({ length: 6 }, () => ({ native: 1, tags: [] })),
    bond: "balance-xor",
    speeds: [10, 100, 1000, null, 100, 100],
  },
  editable: true,
  busy: true,
  seconds: 114,
  id: "a".repeat(32),
  failed: false,
} satisfies SwitchStatus;

/** POST /api/bmc/switch/trial when the last fixed speed is cleared. */
export const resetSpeedsFixture = {
  base: {
    ...switchFixture.current,
    speeds: [100, null, null, null, null, null],
  },
  next: {
    ...switchFixture.current,
    speeds: [null, null, null, null, null, null],
  },
} satisfies { base: Profile; next: Profile };

export const scopedPermissionsFixture = {
  admin: false,
  node_firmware: false,
  node_power: false,
  node_terminal: false,
  network: false,
  nodes: [
    { power: true, terminal_read: false, network: false },
    { power: false, terminal_read: true, network: false },
    { power: false, terminal_read: false, network: true },
    { power: false, terminal_read: false, network: false },
  ],
} satisfies CurrentPermissions;

export const scopedNodeSlots = [
  null,
  null,
  { name: "Third", module_name: null, power_on_time: 12, uart_baud: null },
  { name: "Fourth", module_name: null, power_on_time: null, uart_baud: null },
] satisfies NodeSlots;

export const scopedPower = {
  node3: "1",
  node4: "0",
} satisfies PowerTabResponse;

const allPermissions = {
  node_firmware: true,
  node_power: true,
  node_terminal: true,
  network: true,
};
export const currentPermissionsFixture = {
  ...allPermissions,
  admin: true,
} satisfies CurrentPermissions;

/** JSON from GET /api/bmc/users. */
export const usersFixture = [
  {
    username: "turing",
    builtin: true,
    password_enabled: true,
    ssh_keys: [],
    manage_users: true,
    permissions: allPermissions,
    can_edit: true,
    can_delegate: true,
  },
] satisfies BmcUser[];

export const passwordOnlyUsersFixture = [
  {
    username: "turing",
    builtin: true,
    password_enabled: true,
    ssh_keys: null,
    manage_users: true,
    permissions: allPermissions,
    can_edit: true,
    can_delegate: true,
  },
] satisfies BmcUser[];

/** `get_about`, legacy.rs ~L266-L296. `version` is os-release VERSION (firmware). */
export const aboutFixture = {
  boot_mode: "trial",
  trial_id: "test-boot-id",
  board_model: "Turing RK1 / Turing Pi 2.5",
  board_revision: "1.0",
  hostname: "turingpi",
  api: "1.1",
  version: "2.3.4",
  bmcd_version: "2.4.0",
  buildtime: "2026-11-06 10:00:00-00:00",
  buildroot: "Buildroot 2026.08",
  kernel: "7.3.11",
  uboot: "2026.10",
} satisfies AboutTabResponse;

/** `usb_mode_body`, legacy.rs. `node` is `NodeId::api_name` (`node1` … `node4`). */
export const usbFixture = {
  mode: "Host",
  node: "node3",
  route: "Bmc",
  bus_type: "Single bus",
} satisfies USBTabResponse;

/** Inner object of `node_power_body`. The daemon sends that object inside a one-element array. */
export const powerFixture = {
  node1: "1",
  node2: "0",
  node3: "Unknown",
  node4: "0",
} satisfies PowerTabResponse;

/** Upgrade failure: HTTP 200 with an Error field (upgrade_worker.rs:202, BMC-UI #19). */
export const firmwareErrorFixture = {
  Error: "failed os_update (exit status: 255)",
} satisfies FlashStatus;

/** Upgrade success, `Done` is `[Duration, u8]` in bmcd. */
export const firmwareDoneFixture = {
  Done: [{ secs: 42, nanos: 0 }, 0],
} satisfies FlashStatus;

/** Wrap a result the way every legacy `/bmc` GET does: `{ response: [{ result }] }`. */
export function wrapResult<T>(result: T): { response: { result: T }[] } {
  return { response: [{ result }] };
}
