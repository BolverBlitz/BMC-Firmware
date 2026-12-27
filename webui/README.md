# Turing Pi 2 WebUI extension

The [RTL8370MB test build](kernel/TEST.md) adds hardware port limits, ingress priority and a six-port octet snapshot. The standalone web overlay detects whether the kernel supports these features. Building the overlay alone leaves an older kernel unchanged. See [kernel/BUILD.md](kernel/BUILD.md) for the kernel and offline OTA build.

This optional overlay is for the local PR #258 test image based on the [community v2.3.0 release](https://github.com/danste22/Turing-pi-BMC-Firmware/releases/tag/v2.3.0). See [Anleitung.md](Anleitung.md) for deployment, access control, use and removal. The network profile and the WebUI have separate persistence controls.

The [UI](../bmc-ui/) and [daemon](../bmcd/) are part of this repository. Edit them directly. The [monorepo guide](../README.md#local-components) records their upstream revisions and explains the firmware build. Keep the original upstream licenses when distributing changes.

## Build

On Linux use Node 24, npm, Python 3, Perl, make, pkg-config, host OpenSSL and libusb development files, Rust with Cargo and the armv7-unknown-linux-gnueabi target, and a soft-float arm-linux-gnueabi-gcc toolchain with libc headers. Use a standard installed cross toolchain or set CROSS_SYSROOT for a relocated sysroot with the cross binaries already on PATH. With a matching Playwright browser installed set RUN_E2E=1 to run the browser suite. Set BROWSER_CHANNEL=chrome for a system installation of Chrome.

```sh
rustup target add armv7-unknown-linux-gnueabi
bash webui/build.sh
```

Run from the repository root. The script runs npm ci in bmc-ui (replacing its node_modules), tests both local projects, cross-compiles bmcd, and writes the overlay to `dist/TP2-WebUI`. Use a separate Linux checkout if you also develop on Windows. The delivered build used Windows for Vite, TypeScript and Playwright, Linux under WSL for the Rust build and the packaging step. Release build times can vary. The installer checks the BMC executable, UI index, network script and packaged files before enabling the preview. The Windows launchers assume the existing trusted host file for this particular board. For other boards review the destination and establish a trusted SSH identity independently.

## Tests

The original community daemon and the first overlay both acquired the four node enable GPIOs as outputs without initial values. When the service restarted, all four EN signals went low while the slot regulators still reported enabled. The restart coincided with four link losses, and UARTs 2–4 reported Linux powering down. The corrected daemon supplies explicit output values in the first GPIO v2 request. Before requesting any enable line it reads all four regulator states on v2.4 or the boot cookie and latch shadow on v2.5 and later. The latter preserves running nodes even when Linux reports every regulator disabled after a BMC warm reboot. See the [OTA hardware check](../OTA.md#node-versorgung-beim-bmc-upgrade-auf-board-252). The maintenance test and recovery require all supplies to be off.

The separate experimental 1b launcher requires explicit opt-in before upload. It checks each supply, carrier and carrier change counter before swapping services and again after startup and a 30-second observation period. The live path never automatically starts the original daemon. Failure can leave HTTPS unavailable. SSH and the private log under /run/tp2-web remain the diagnostic path. The GPIO simulation cannot establish electrical continuity during the actual transfer of line ownership.

Run the GPIO regression test on Linux with a C compiler, Linux GPIO v2 headers, Rust, Python and unprivileged user namespaces. It links the production power controller and the locked gpiod dependency to a test driver. All chip paths point at /dev/null and all ioctl calls are handled locally. A private tmpfs supplies the simulated sysfs. The test checks the initial output attributes for all 16 masks on each board family, live readback, cold startup and failed snapshots.

```sh
bash webui/tests/gpio.sh
```

For comparison, pass `bmcd` as the first argument and an absolute path to the unpatched `power_controller.rs` as a second argument. It should fail on the first case with four enabled supplies and no explicit output values.

The Windows launchers sign in as the firmware operator `turing`. OpenSSH transfers the archive to a temporary file with SCP, then opens a separate interactive SSH session with a TTY for sudo. The privileged installer checks its private copy against the build digest before unpacking it. To regenerate the launchers for an existing verified archive, use `python3 webui/package.py --launchers`. The removal command changes into the root-owned directory inside sudo. Direct root SSH remains disabled.

With the matching firmware rootfs extracted, the integration checks below run under Linux with unshare, iproute2 and mount privileges. They create private namespace mounts and a temporary bridge. The second test uses real bind mounts with stand-ins for the service and its health check.

```sh
sudo bash webui/tests/bridge.sh "$ROOTFS" bmcd/bmcd/src/switch.sh
sudo bash webui/tests/overlay.sh "$ROOTFS" dist/TP2-WebUI/TP2-WebUI.tar.gz
```

The bridge test uses the firmware VLAN script with a reduced four-second confirmation timer. The packaged version uses 120 seconds. The browser test uses simulated DHCP-independent link state and serial data. The Rust serial test uses four pseudo terminals and a real local WebSocket. The browser passes its BMC session as an additional WebSocket subprotocol over TLS. Only the protocol name is negotiated. The daemon checks the HTTPS origin and applies its existing bearer validation. Do not log request headers.

## Scope

The editor manages the standard six-port DHCP bridge and its own profiles. The BMC stays on native VID 1. GE0 and GE1 can use independent links, active-backup or 802.3ad. Bonded ports must share one VLAN profile. External profiles, routing and IP changes stay outside the editor. The bridge test uses veth peers for failover, LACP negotiation, missing-partner rejection and rollback. It requires a Linux kernel with bonding support. A separate local worker stages validated VLAN IDs, applies them via the existing firmware post-up hook, handles timeout or cancellation and updates the boot profile on confirmation. The UI displays stored profiles and live port status. Confirm ASIC forwarding on the physical board before relying on VLAN isolation. The console is shared UART text using the existing node login and device baud rate. It does not provide video or USB HID.
