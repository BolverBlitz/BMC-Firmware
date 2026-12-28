# bmcd

`bmcd` or 'BMC Daemon' is part of the
[BMC-Firmware](https://www.github.com/turing-machines/BMC-Firmware) and is
responsible for hosting Restful APIs related to node management, and
configuration of a Turing-Pi 2 board.

The web UI it serves is [BMC-UI](https://github.com/turing-machines/BMC-UI). Agent instructions for building, testing, and changing this repo are in [AGENTS.md](AGENTS.md).

## Building

This package will be built as part of the buildroot firmware located
[here](https://www.github.com/turing-machines/BMC-Firmware). If you want to
build bmcd in isolation, we recommend to use `cargo cross`. Given you have a
Rust toolchain installed, execute the following commands:

```bash
# Install cross environment
cargo install cross --git https://github.com/cross-rs/cross

# Execute cross build command for the Turing-Pi target.
cross build --target armv7-unknown-linux-gnueabi --release --features vendored
# A self contained binary is build when the "vendored" feature flag is defined.
# i.e. Openssl will be statically linked into the binary. This is not desirable
# when building the actual BMC-Firmware, but works great for debugging scenario's.

# Copy to turing-pi.
scp target/armv7-unknown-linux-gnueabi/release/bmcd root@turingpi.local:/usr/bin/
```

## BMC users

For a trial image with the original SSH configuration, build with
`--features password-only`. The user list then returns `ssh_keys: null`.
The UI hides key management, and the API rejects managed keys and SSH-only
accounts. Passwords still apply to both web and SSH logins. Existing
`~/.ssh/authorized_keys` files continue to work under the stock SSH configuration.

Sign in to the web UI as `turing` or `root` and open **Settings → Users**.
A password enables web and SSH sign-in. An SSH-only account needs at least one
OpenSSH public key. SSH public keys are also supported on password accounts.
New Linux accounts have their own home directory and group. The built-in
`turing` account can update its password and public keys.

Only `root` and `turing` grant or revoke permissions at creation or through
`PUT /api/bmc/users/{username}/permissions`. The user list and create/update
requests use a separate `manage_users` boolean and a `permissions` object with
four global booleans and an optional `nodes` array. Omitting the object on
update preserves existing rights. Supplying it replaces the entire grant.
`GET /api/bmc/permissions` returns the authenticated account's rights and
`admin` at the top level.

- `node_firmware` allows module flashing and USB routing, boot and mass storage.
  Flashing can power-cycle the target. BMC upgrades and backups require an
  administrator. Non-admins can view status, upload or cancel only for their own
  module transfer. Reading the USB configuration also requires `node_firmware`.
- `node_power` allows power changes, resets and BMC reboot, which can interrupt
  node power.
- `node_terminal` allows serial WebSockets, UART reads and writes, serial status
  and baud changes on all nodes.
- `network` allows network reset and changes to link speeds, VLANs, bonding and QoS. Switch
  status, counters, MAC addresses and QoS settings remain readable.

The four entries of `nodes` correspond to Node 1 through Node 4 in order.
For example, the following account can switch Node 1 on and off, read and
write to Node 2's serial console and configure Node 3's network port.

```json
{
  "node_firmware": false, "node_power": false, "node_terminal": false, "network": false,
  "nodes": [
    { "power": true,  "terminal_read": false, "network": false },
    { "power": false, "terminal_read": true,  "network": false },
    { "power": false, "terminal_read": false, "network": true  },
    { "power": false, "terminal_read": false, "network": false }
  ]
}
```

Global rights take precedence. An absent array grants no additional access.
The Nodes page and API show a slot if the account can control its power,
use its terminal or flash it. A switch port grant alone only applies to the
switch. Global firmware, power or terminal access makes all four slots visible.
For power access to only Nodes 3 and 4, clear all three global node rights and
select only those two power checkboxes.

The `node_info` array keeps four positions with `null` for hidden slots.
The keyed `nodeinfo` and `power` results omit hidden keys. Users may rename
any node visible to them. Only administrators may change the module type
(`module_name`), change manual cooling or reload the daemon.
Accounts with global terminal access may submit baud-only updates.

Node power excludes reset and BMC reboot. A multi-node request must be allowed
for every target.

The existing `terminal_read` field now grants both read and write access to
that node over UART and serial WebSocket, including console history. This
also applies to previously saved grants. To allow only Nodes 3 and 4, leave
`node_terminal` off and enable `terminal_read` on those two nodes. Removing
access to a node disconnects its active console sessions. Serial status and
baud changes still require global terminal access.

Network access covers port speed, native and tagged VLANs
when filtering is enabled, and supported QoS limits and priority. Both trial
and confirmation check all changed ports. GE0, GE1, bonding, bridge filtering
and network reset require global network access. A user who controls a node's
VLAN memberships can join networks carried by the switch.

On first use, bmcd snapshots existing accounts with all four rights into
`/etc/bmcd/user-permissions.json`. New accounts default to none. The daemon
publishes changes to active sessions after persisting the file. The older
`/etc/bmcd/user-managers.json` still controls **Manage users** independently.
Managers may create ordinary accounts without grants and edit or delete only
ordinary accounts whose rights are a subset of their own. They cannot change
other managers, themselves or the built-in account. None of these permissions
changes SSH shell privileges, Linux groups or sudo access.

The first account created through the UI also enables authentication
for local `tpi` requests on the persistent overlay. Account deletion removes the
home directory and prevents new logins. A password change or user deletion revokes
that account’s web sessions.

OpenSSH reads the managed public keys from
`/etc/ssh/bmc-authorized-keys/%u` alongside `~/.ssh/authorized_keys`. Custom
`sshd_config` files must include both paths in `AuthorizedKeysFile` to use managed
keys alongside existing keys.

## BMC temperature

`GET /api/bmc?opt=get&type=temperature` returns the BMC CPU temperature
in millidegrees Celsius, for example `{"response":[{"result":{"cpu_millicelsius":48500}}]}`.
The value is `null` if the `cpu-thermal` zone is missing or unreadable or the
reading is invalid. The endpoint is read-only and independent of the fan setting.

## Node power

`GET /api/bmc?opt=get&type=power` returns a one-element result array with
`node1` through `node4`. Each slot reports `"1"` when its supply and enable
line are both active, `"0"` when disabled, or `"Unknown"` when the required
signal cannot be read. Each slot is read independently. The stored
`power_on_time` is historical information. A powered slot can contain a
module whose operating system has shut down.

## BMC shutdown

After shutting down each node from its own operating system, sign in as
`turing` or `root` and choose **Settings → System → Shut down**. This sends
`POST /api/bmc/shutdown` with no body. It leaves the node power settings
unchanged. The daemon flushes pending settings and requests a SysV halt with
`/sbin/shutdown -h now`. A busy transfer or firmware update returns HTTP 409.

HTTP 202 means the shutdown request was accepted. The web session will
disconnect before shutdown finishes. Watch the front panel status LED turn on
and then off, or check the BMC serial console for the final halt message.
Disconnect and reconnect the supply to restart the BMC.

## Switch link speeds

`GET /api/bmc/switch` reports `linkSpeeds: true` when the daemon supports
speed selection. The optional profile field `speeds` contains six entries in
the order node1, node2, node3, node4, ge0, ge1. Each entry is `null` for
automatic negotiation or a number in Mbit/s (10, 100, 1000). Status responses
and saved profiles omit the field when all ports use automatic negotiation.
The live value in `links[].speed` can differ while negotiating and is null
when the link is down.

For `POST /api/bmc/switch/trial`, send the current profile as `base`.
Omitting `next.speeds` preserves the configured speeds, including when a
legacy client omits the field from both profiles. To reset every port to
automatic negotiation, send `"speeds": [null, null, null, null, null, null]`
in `next`. A single `null` or a partial array is invalid.

Use the existing switch trial and decision endpoints even with VLAN filtering
off. The daemon restricts advertised copper modes while keeping autonegotiation
enabled. LACP requires matching speeds on both uplinks. Unconfirmed trials
roll back after 120 seconds. On startup bmcd reapplies confirmed speeds from
the managed profile in `/etc/tp2/network.conf`.

## Boot mode

`GET /api/bmc?opt=get&type=about` includes `boot_mode` with values `trial`,
`production`, `safe` or `unknown`. The active EROFS volume behind `/mnt/rom`
determines whether the boot is temporary or permanent, even after promotion
without a reboot. Explicit safe mode overrides the volume. If sysfs is unavailable,
the daemon falls back to the initial boot arguments. A version string or an
inactive volume named `rootfs_new` is insufficient to identify a trial boot.

For a verified `tp2trial` boot, the same response includes a nonempty
`trial_id` tied to the current boot. An authenticated `turing` or `root`
session can send `POST /api/bmc/firmware/confirm` with JSON
`{"trial_id":"<value from about>"}`. The daemon checks the live EROFS
mount and UBI state again, renames the running and previous firmware in one
operation, and returns `{"boot_mode":"production"}` only after verifying
both names. The operation does not reboot. A stale ID, an active transfer,
missing primary or existing `rootfs_prev` causes HTTP 409. Refresh the boot
mode before retrying after an uncertain result.

## Testing

`cargo test` covers the daemon logic that does not touch the board: the about payload, USB node names, power keys, and firmware-status JSON. It needs Linux, because `gpiod` does not build on macOS. GitHub runs that suite from `.github/workflows/cargo_ci.yml` on every push.

A Linux container keeps the build off the host disk. Put the Cargo target directory in a volume (`CARGO_TARGET_DIR`) and install `libusb-1.0-0-dev`, `libssl-dev`, and `pkg-config` in the image. The exact command is in [AGENTS.md](AGENTS.md).

`--features stubbed` replaces the GPIO power and pin controllers with in-process stand-ins. USB flashing, `osupdate`, and the real GPIO chip still need a Turing Pi.

