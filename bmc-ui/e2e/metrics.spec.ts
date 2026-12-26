import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 1366, height: 930 }, locale: "de-DE" });

const links = ["node1", "node2", "node3", "node4", "ge0", "ge1"].map(
  (name, index) => ({
    name,
    link: index < 5,
    speed: index < 5 ? 1000 : null,
  })
);
const ports = links.map((port, index) => ({
  name: port.name,
  rx_bytes: 1000 + index,
  tx_bytes: 2000 + index,
  rx_packets: 10 + index,
  tx_packets: index === 1 ? 1234567 : 20 + index,
  rx_errors: index === 0 ? 4 : 0,
  tx_errors: index === 0 ? 1 : 0,
  rx_crc_errors: index === 0 ? 3 : 0,
  rx_dropped: index === 0 ? 11 : 0,
  tx_dropped: index === 0 ? 2 : 0,
  collisions: 0,
  carrier_changes: 15 + index,
}));
const switchStatus = {
  current: {
    enabled: false,
    ports: links.map(() => ({ native: 1, tags: [] })),
  },
  links,
  editable: true,
  candidate: null,
  busy: false,
  seconds: 0,
  id: "",
  failed: false,
};

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    sessionStorage.setItem("token", "A".repeat(64));
    localStorage.setItem("i18nextLng", "de");
  });
  await page.route("**/api/bmc?*type=about*", async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as {
      response: { result: { version: string } }[];
    };
    body.response[0].result.version = "v2.3.0";
    await route.fulfill({ json: body });
  });

  await page.route("**/api/bmc/switch", async (route) => {
    await route.fulfill({ json: switchStatus });
  });
  // Node 2 sends 800 Mbit/s to Node 3, independently of GE0.
  const ingress = [0.032, 800, 0, 0.063, 42, 0];
  const egress = [0.032, 0, 800, 0, 42.063, 0];
  let sample = 0;
  await page.route("**/api/bmc/switch/metrics", async (route) => {
    await route.fulfill({
      json: {
        uptime: 100 + sample,
        history: Object.fromEntries(
          ports.map(({ name }, i) => [
            name,
            Array.from({ length: 60 }, () => [ingress[i], egress[i]]),
          ])
        ),
        bond: { mode: "independent", active: "", slaves: [] },
        ports: ports.map((port, i) => ({
          ...port,
          rx_bytes: port.rx_bytes + sample * 125000 * ingress[i],
          tx_bytes: port.tx_bytes + sample * 125000 * egress[i],
        })),
      },
    });
    sample++;
  });
  await page.route("**/api/bmc/switch/macs", async (route) => {
    await route.fulfill({
      json: {
        entries: [
          { port: "node1", mac: "02:aa:bb:00:00:01", vlan: 1 },
          { port: "ge0", mac: "02:cc:dd:00:00:02", vlan: 12 },
        ],
      },
    });
  });
});

test("shows traffic counters, errors, MAC table and VLAN tabs", async ({
  page,
}) => {
  await page.goto("/switch");

  await expect(
    page.getByRole("button", { name: "Datenverkehr" })
  ).toBeVisible();
  await expect(
    page.getByText(/^Node 1/).filter({ visible: true })
  ).toBeVisible();
  await expect(
    page.getByText("1 kB · 10 Pakete", { exact: true })
  ).toBeVisible();
  await expect(
    page.getByText("2 kB · 20 Pakete", { exact: true })
  ).toBeVisible();
  if (process.env.RK_SHOTS)
    await page.screenshot({ path: "../stats.png", fullPage: true });

  await page.getByRole("button", { name: "Fehler & Drops" }).click();
  await expect(
    page.getByText("CRC-Fehler", { exact: true }).filter({ visible: true })
  ).toBeVisible();
  await expect(page.getByText("11", { exact: true })).toBeVisible();
  if (process.env.RK_SHOTS)
    await page.screenshot({ path: "../errors.png", fullPage: true });

  await page.getByRole("button", { name: "MAC-Tabelle" }).click();
  await expect(
    page.getByText("02:aa:bb:00:00:01", { exact: true })
  ).toBeVisible();
  await expect(
    page.getByText("02:cc:dd:00:00:02", { exact: true })
  ).toBeVisible();
  if (process.env.RK_SHOTS)
    await page.screenshot({ path: "../macs.png", fullPage: true });

  await page.getByPlaceholder("MAC-Adresse suchen").fill("02:cc");
  await expect(
    page.getByText("02:aa:bb:00:00:01", { exact: true })
  ).toHaveCount(0);
  await expect(
    page.getByText("02:cc:dd:00:00:02", { exact: true })
  ).toBeVisible();
  await page.getByLabel("Nach Port filtern").selectOption("node1");
  await expect(
    page.getByText("02:cc:dd:00:00:02", { exact: true })
  ).toHaveCount(0);

  await page.getByRole("button", { name: "VLANs" }).click();
  await expect(page.getByText("VLAN-Filterung", { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(() => document.body.scrollWidth)
  ).toBeLessThanOrEqual(390);
});

test("shows a readable metrics error", async ({ page }) => {
  await page.route("**/api/bmc/switch/metrics", async (route) => {
    await route.fulfill({ status: 503, body: "unavailable" });
  });
  await page.goto("/switch");
  await page.getByRole("button", { name: "Datenverkehr" }).click();
  await expect(
    page.getByText("Messwerte nicht verfügbar", { exact: false })
  ).toBeVisible();
});

test("shows node downloads and switch uplink RX in the same column", async ({
  page,
}) => {
  await page.goto("/switch");
  const totals = page.locator('[title*=" B · "]');
  await expect(page.getByText(/1,2 Mio. Pakete/)).toHaveAttribute(
    "title",
    /1\.234\.567 Pakete/
  );
  await expect(totals.nth(0)).toContainText("20 Pakete");
  await expect(totals.nth(1)).toContainText("10 Pakete");
  await expect(totals.nth(8)).toContainText("14 Pakete");
  const toggle = page.getByRole("button", { name: "Datenfluss" });
  const flow = page.getByRole("dialog", { name: "Datenfluss" });
  const node = flow.getByText("Node 1").locator("..");
  await expect(node).toBeHidden();
  await toggle.click();
  const chip = flow.getByText("TP2 Switch").locator("..");
  await expect(chip).toContainText(/842[,.]10 Mbit\/s/);
  await page.waitForResponse((r) => r.url().endsWith("/switch/metrics"), {
    timeout: 3000,
  });
  await expect(node).toContainText(/RX 0[,.]03/, { timeout: 12000 });
  await expect(chip).toContainText(/842[,.]10 Mbit\/s/);
  const width = async (port: string) =>
    Number(
      await flow.locator(`[data-port="${port}"]`).getAttribute("stroke-width")
    );
  expect(await width("node2")).toBe(await width("node3"));
  expect(await width("node2")).toBeGreaterThan(await width("ge0"));
  expect(await width("ge0")).toBeGreaterThan(await width("node1"));
  expect(await width("ge1")).toBe(1.5);
  const lanes = (port: string) =>
    flow.locator(`[data-port="${port}"] [data-direction]`);
  await expect(lanes("node1")).toHaveCount(2);
  await expect(lanes("node2")).toHaveAttribute("data-direction", "upload");
  await expect(lanes("node3")).toHaveAttribute("data-direction", "download");
  await expect(lanes("ge1")).toHaveCount(0);
  await expect(lanes("node4")).toHaveCount(0); // 63 kbit/s, carrier still up
  const color = (port: string) =>
    lanes(port).evaluate((el) => getComputedStyle(el).stroke);
  expect(await color("node2")).not.toBe(await color("node3"));
  if (process.env.RK_SHOTS)
    await page.screenshot({
      path: "../color-desktop.png",
      animations: "disabled",
    });
  await expect(node).toContainText(/TX 0[,.]03/);
  await expect(flow.getByText("GE0").locator("..")).toContainText(
    /RX 42[,.]00/
  );
  await expect(flow.getByText("GE1").locator("..")).toContainText("Kein Link");
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(() => document.body.scrollWidth)
  ).toBeLessThanOrEqual(390);
  await expect
    .poll(() =>
      flow.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return r.left >= 0 && r.right <= innerWidth;
      })
    )
    .toBe(true);
  expect(await flow.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  if (process.env.RK_SHOTS)
    await page.screenshot({ path: "../color-mobile.png" });
  await page.mouse.click(2, 2);
  await expect(flow).toBeHidden();
  await expect(toggle).toBeFocused();
  await toggle.click();
  await expect(flow).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(flow).toBeHidden();
  await toggle.click();
  await flow.getByRole("button", { name: "Close" }).click();
  await expect(flow).toBeHidden();
});

test("first metrics response includes rates and one minute of history", async ({
  page,
}) => {
  let calls = 0;
  await page.route("**/api/bmc/switch/metrics", async (route) => {
    if (++calls === 1) await route.fallback();
    else await route.abort();
  });
  await page.goto("/switch");
  const line = page.locator("svg polyline").first();
  await expect(line).toBeAttached();
  expect((await line.getAttribute("points"))?.split(" ")).toHaveLength(60);
  expect(calls).toBe(1);
});

test("keeps earlier traffic visible when a port goes down and comes back up", async ({
  page,
}) => {
  let changes = 0;
  await page.route("**/api/bmc/switch", async (route) => {
    await route.fulfill({
      json: {
        ...switchStatus,
        links: links.map((port) =>
          port.name === "node1" && changes === 1
            ? { ...port, link: false, speed: null }
            : port
        ),
      },
    });
  });
  await page.route("**/api/bmc/switch/metrics", async (route) => {
    const nodeHistory = [
      Array.from({ length: 60 }, () => [10, 0]),
      [],
      [[12, 0]],
    ];
    await route.fulfill({
      json: {
        uptime: 100 + changes,
        history: Object.fromEntries(
          ports.map(({ name }) => [
            name,
            name === "node1" ? nodeHistory[changes] : [[0, 0]],
          ])
        ),
        bond: { mode: "independent", active: "", slaves: [] },
        ports: ports.map((port) => ({
          ...port,
          carrier_changes:
            port.carrier_changes + (port.name === "node1" ? changes : 0),
        })),
      },
    });
  });

  await page.goto("/switch");
  const graph = page.locator("svg polyline").nth(1);
  const row = graph.locator("../..");
  const refresh = page.getByRole("button", { name: "Aktualisieren" });
  await expect(row).toContainText("10,00");

  changes = 1;
  await refresh.click();
  await expect(row).toContainText("Kein Link");
  await expect(graph).toHaveAttribute("points", /^0,(?!36 ).* 118,36$/);

  changes = 2;
  await refresh.click();
  await expect(row).toContainText("1000 Mbit/s");
  await expect(row).toContainText("12,00");
  await expect(graph).toHaveAttribute(
    "points",
    /^0,(?!36 ).* 116,36 118,(?!36$)/
  );
});
