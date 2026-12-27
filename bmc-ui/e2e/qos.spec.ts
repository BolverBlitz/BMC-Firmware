import { expect, type Page, test } from "@playwright/test";

test.use({ viewport: { width: 1366, height: 930 }, locale: "de-DE" });

async function setup(page: Page, supported: boolean) {
  await page.addInitScript(() => {
    sessionStorage.setItem("token", "A".repeat(64));
    localStorage.setItem("i18nextLng", "de");
  });
  const links = ["node1", "node2", "node3", "node4", "ge0", "ge1"].map(
    (name, i) => ({ name, link: i < 5, speed: i < 5 ? 1000 : null })
  );
  await page.route("**/api/bmc?*type=about*", async (r) => {
    const response = await r.fetch();
    const body = (await response.json()) as {
      response: { result: { version: string } }[];
    };
    body.response[0].result.version = "v2.3.0";
    await r.fulfill({ json: body });
  });
  await page.route("**/api/bmc/switch", async (r) =>
    r.fulfill({
      json: {
        current: {
          enabled: false,
          ports: links.map(() => ({ native: 1, tags: [] })),
        },
        links,
        linkSpeeds: true,
        editable: true,
        candidate: null,
        busy: false,
        seconds: 0,
        id: "",
        failed: false,
      },
    })
  );
  await page.route("**/api/bmc/switch/metrics", async (r) =>
    r.fulfill({
      json: {
        uptime: 1,
        ports: links.map((p) => ({
          name: p.name,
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
          carrier_changes: 0,
        })),
        bond: { mode: "independent", active: "", slaves: [] },
      },
    })
  );
  await page.route("**/api/bmc/switch/macs", async (r) =>
    r.fulfill({ json: { entries: [] } })
  );
  await page.route("**/api/bmc/switch/qos", async (r) =>
    r.fulfill({
      json: {
        supported,
        ports: links.map((p) => ({
          name: p.name,
          ingress: 0,
          egress: 0,
          priority: 0,
        })),
        pending: false,
        seconds: 0,
        id: "",
      },
    })
  );
}

test("node network grants leave both uplinks and global controls locked", async ({
  page,
}) => {
  await setup(page, true);
  await page.route("**/api/bmc/permissions", (route) =>
    route.fulfill({
      json: {
        admin: false,
        network: false,
        node_power: false,
        node_firmware: false,
        node_terminal: false,
        nodes: [0, 1, 2, 3].map((i) => ({
          power: false,
          terminal_read: false,
          network: i === 2,
        })),
      },
    })
  );
  await page.goto("/switch");
  await page.getByRole("button", { name: "Ports / VLANs" }).click();
  await expect(page.getByLabel("VLAN-Filterung")).toBeDisabled();
  await expect(page.getByLabel("Node 3 Link-Speed")).toBeEnabled();
  for (const name of ["Node 1", "GE0", "GE1"]) {
    await expect(page.getByLabel(name + " Link-Speed")).toBeDisabled();
  }
  await page.getByRole("button", { name: "QoS & Limits" }).click();
  await expect(page.getByLabel("Node 3 Senden (Mbit/s)")).toBeEnabled();
  for (const name of ["Node 1", "GE0", "GE1"]) {
    await expect(page.getByLabel(name + " Senden (Mbit/s)")).toBeDisabled();
  }
});

test("shows safe unsupported state", async ({ page }) => {
  await setup(page, false);
  await page.goto("/switch");
  await page.getByRole("button", { name: "QoS & Limits" }).click();
  await expect(
    page.getByText(
      "QoS-Portlimits werden von dieser Firmware noch nicht unterstützt."
    )
  ).toBeVisible();
  await expect(page.getByLabel("Node 1 Senden (Mbit/s)")).toBeDisabled();
});

test("validates limits, sends kbit values and confirms pending test", async ({
  page,
}) => {
  await setup(page, true);
  let posted: unknown;
  let pending = false;
  await page.unroute("**/api/bmc/switch/qos");
  await page.route("**/api/bmc/switch/qos", async (r) => {
    if (r.request().method() === "POST") {
      posted = r.request().postDataJSON();
      pending = (posted as { action: string }).action === "test";
      await r.fulfill({
        json: {
          supported: true,
          ports: [],
          pending: true,
          seconds: 120,
          id: "qos-120",
        },
      });
    } else {
      await r.fulfill({
        json: {
          supported: true,
          ports: ["node1", "node2", "node3", "node4", "ge0", "ge1"].map(
            (name) => ({ name, ingress: 0, egress: 0, priority: 0 })
          ),
          pending,
          seconds: pending ? 120 : 0,
          id: pending ? "qos-120" : "",
        },
      });
    }
  });
  await page.goto("/switch");
  await page.getByRole("button", { name: "QoS & Limits" }).click();
  const input = page.getByLabel("Node 1 Senden (Mbit/s)");
  if (process.env.RK_SHOTS)
    await page.screenshot({ path: "../qos.png", fullPage: true });
  await expect(input).toHaveAttribute("placeholder", "Unbegrenzt");
  await input.fill("1000.001");
  await expect(page.getByRole("button", { name: "Testen" })).toBeDisabled();
  await input.fill("-1");
  await expect(page.getByRole("button", { name: "Testen" })).toBeDisabled();
  await input.fill("100.004");
  await page.getByLabel("Node 1 Empfangen (Mbit/s)").fill("250.003");
  await page.getByLabel("GE0 Senden (Mbit/s)").fill("0.0001");
  await page.getByLabel("Node 1 Priorität").selectOption("7");
  await page.getByRole("button", { name: "Testen" }).click();
  await expect(page.getByText(/QoS-Test läuft noch.*120/)).toBeVisible();
  expect(posted).toMatchObject({
    action: "test",
    ports: expect.arrayContaining([
      expect.objectContaining({ ingress: 100004, egress: 250003, priority: 7 }),
      expect.objectContaining({ name: "ge0", ingress: 1, egress: 0 }),
    ]),
  });
  await page.getByRole("button", { name: "Zurücksetzen" }).click();
  await expect
    .poll(() => posted)
    .toMatchObject({ action: "revert", id: "qos-120" });
  await expect(input).toBeEnabled();
  await input.fill("8");
  await page.getByRole("button", { name: "Änderungen testen" }).click();
  await page.getByRole("button", { name: "Einstellungen behalten" }).click();
  await expect
    .poll(() => posted)
    .toMatchObject({ action: "confirm", id: "qos-120" });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(input).toBeEnabled();
  expect(
    await page.evaluate(() => document.body.scrollWidth)
  ).toBeLessThanOrEqual(390);
  if (process.env.RK_SHOTS)
    await page.screenshot({ path: "../qos-mobile.png", fullPage: true });
});

test("Netzwerk ohne Schreibrecht zeigt Messwerte und sperrt VLAN und QoS", async ({
  page,
}) => {
  await setup(page, true);
  await page.route("**/api/bmc/permissions", (route) =>
    route.fulfill({
      json: {
        node_power: true,
        node_terminal: true,
        node_firmware: true,
        network: false,
        admin: false,
      },
    })
  );
  const metrics = page.waitForResponse("**/api/bmc/switch/metrics");
  await page.goto("/switch");
  expect((await metrics).ok()).toBe(true);
  await page
    .getByRole("button", { name: "Ports / VLANs", exact: true })
    .click();
  await expect(page.getByRole("switch")).toBeDisabled();
  await expect(page.getByLabel("Node 1 Link-Speed")).toBeDisabled();
  await page.getByRole("button", { name: "QoS & Limits" }).click();
  await expect(page.getByLabel("Node 1 Senden (Mbit/s)")).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Änderungen testen" })
  ).toBeDisabled();
});
