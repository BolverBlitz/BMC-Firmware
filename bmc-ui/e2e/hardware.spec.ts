import { expect, test } from "@playwright/test";

interface Profile {
  enabled: boolean;
  ports: { native: number; tags: number[] }[];
  bond?: "802.3ad" | "active-backup";
}

test.use({ viewport: { width: 1366, height: 930 }, locale: "de-DE" });
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    sessionStorage.setItem("token", "A".repeat(64));
    localStorage.setItem("i18nextLng", "de");
  });
  await page.route("**/api/bmc?*type=about*", async (r) => {
    const resp = await r.fetch();
    const body = (await resp.json()) as {
      response: { result: { version: string } }[];
    };
    body.response[0].result.version = "v2.3.0";
    await r.fulfill({ json: body });
  });
});
test("switch edits, validation, pending test, confirm and reset", async ({
  page,
}) => {
  let current: Profile = {
    enabled: false,
    ports: Array.from({ length: 6 }, () => ({ native: 1, tags: [] })),
  };
  let staged: Profile | null = null;
  const id = "a".repeat(32);
  const links = ["node1", "node2", "node3", "node4", "ge0", "ge1"].map(
    (name, i) => ({ name, link: i < 5, speed: i < 5 ? 1000 : null })
  );
  await page.route("**/api/bmc/switch**", async (route) => {
    const req = route.request();
    expect(req.headers().authorization).toBe("Bearer " + "A".repeat(64));
    if (req.url().endsWith("/trial")) {
      const body = req.postDataJSON() as { base: Profile; next: Profile };
      expect(body.base).toEqual(current);
      staged = body.next;
    }
    if (req.url().endsWith("/decide")) {
      const body = req.postDataJSON() as { id: string; keep: boolean };
      expect(body.id).toBe(id);
      if (body.keep && staged) current = staged;
      staged = null;
    }
    const reply = {
      current,
      links,
      editable: true,
      failed: false,
      bonding: true,
      candidate: staged,
      busy: !!staged,
      id: staged ? id : "",
      seconds: staged ? 114 : 0,
    };
    await route.fulfill({ json: reply });
  });
  await page.goto("/switch");
  await page.getByRole("button", { name: "VLANs / GE", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: /Switch-Ports|Switch/ })
  ).toBeVisible();
  await expect(page.getByText("v2.3.0", { exact: true })).toBeVisible();
  const uplink = page.getByLabel("GE-Uplink-Modus");
  for (const mode of ["active-backup", "802.3ad", "independent"]) {
    await uplink.selectOption(mode);
    await page.getByRole("button", { name: "Änderungen testen" }).click();
    await expect(page.getByText(/Test läuft/)).toBeVisible();
    expect(staged).toEqual({
      enabled: false,
      ports: current.ports,
      ...(mode === "independent" ? {} : { bond: mode }),
    });
    await page.getByRole("button", { name: "Einstellungen behalten" }).click();
    await expect(uplink).toBeEnabled();
    await expect(uplink).toHaveValue(mode);
  }
  await page.getByRole("switch").click();
  await page.getByLabel("GE0 Modus").selectOption("trunk");
  await page.getByLabel("GE0 Getaggte VLANs").fill("20");
  const bond = page.getByLabel("GE-Uplink-Modus");
  await bond.selectOption("802.3ad");
  await expect(page.getByRole("alert")).toContainText(
    "identische VLAN-Profile"
  );
  await expect(
    page.getByRole("button", { name: "Änderungen testen" })
  ).toBeDisabled();
  await bond.selectOption("independent");
  await page.getByLabel("Node 2 Natives VLAN").fill("20");
  await page.getByLabel("GE0 Modus").selectOption("trunk");
  const tags = page.getByLabel("GE0 Getaggte VLANs");
  await tags.fill("20,20");
  const button = page.getByRole("button", { name: "Änderungen testen" });
  await expect(button).toBeDisabled();
  await expect(page.getByLabel("GE0 Natives VLAN")).toBeDisabled();
  await tags.fill("20, 30");
  await tags.blur();
  await expect(button).toBeEnabled();
  if (process.env.RK_SHOTS)
    await page.screenshot({ path: "../switch.png", fullPage: true });
  await button.click();
  await expect(page.getByText(/Test läuft/)).toBeVisible();
  await page.getByRole("button", { name: "Einstellungen behalten" }).click();
  await expect(page.getByLabel("Node 2 Natives VLAN")).toHaveValue("20");
  await expect(button).toBeDisabled();
  await page.getByRole("switch").click();
  await button.click();
  await page.getByRole("button", { name: "Zurücksetzen" }).click();
  await expect(page.getByRole("switch")).toBeChecked();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByLabel("GE1 Modus")).toBeVisible();
  expect(
    await page.evaluate(() => document.body.scrollWidth)
  ).toBeLessThanOrEqual(390);
});
test("idle console requests a prompt only on explicit Enter", async ({
  page,
}) => {
  const sent: string[] = [];
  let reply: (data: string) => void = () => {
    throw new Error("Serial socket is not open");
  };
  await page.routeWebSocket("**/api/bmc/serial/ws?*", (ws) => {
    reply = (data) => ws.send(Buffer.from(data));
    ws.onMessage((data) => {
      sent.push(data.toString());
    });
  });
  await page.goto("/console");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const empty = page
    .getByText("Noch keine Ausgabe", { exact: true })
    .filter({ visible: true });
  await button("Verbinden").click();
  await expect(empty).toBeVisible();
  await expect(button("Enter senden")).toHaveCount(0);
  reply("\x00\r\n\x1b[0m");
  await expect(page.getByText(/Der Node wartet/)).toBeVisible();
  if (process.env.RK_SHOTS)
    await page.screenshot({ path: "../console-empty.png", fullPage: true });
  await button("Eingabe erlauben").click();
  await expect(button("Enter senden")).toBeVisible();
  await expect(page.getByText(/Bereits eingegebener Text/)).toBeVisible();
  await button("Nur lesen").click();
  await expect(button("Enter senden")).toHaveCount(0);
  await button("Eingabe erlauben").click();
  if (process.env.RK_SHOTS)
    await page.screenshot({ path: "../console-enter.png", fullPage: true });
  expect(sent).toEqual([]);
  await button("Enter senden").click();
  await expect.poll(() => sent).toEqual(["\r"]);
  await expect(page.getByText(/Enter gesendet/)).toBeVisible();
  reply("\r\nturing-rk1 login: ");
  await expect(empty).toHaveCount(0);
  await expect(page.locator(".xterm-rows")).toContainText("login:");
  await page.keyboard.type("abc");
  await expect.poll(() => sent.join("")).toBe("\rabc");
  await button("Node 2").click();
  await button("Verbinden").click();
  await expect(empty).toBeVisible();
  await expect(button("Enter")).toBeDisabled();
  await page.setViewportSize({ width: 390, height: 844 });
  await button("Eingabe erlauben").click();
  await expect(button("Enter senden")).toBeInViewport();
  await page.keyboard.press("Enter");
  await expect(page.getByText(/Enter gesendet/)).toBeVisible();
  await expect.poll(() => sent.join("")).toBe("\rabc\r");
  await button("Trennen").click();
  await expect(empty).toHaveCount(0);
});
test("switching nodes preserves sockets, output and input mode until leaving the page", async ({
  page,
}) => {
  const opened: number[] = [];
  const closed: number[] = [];
  const sent = ["", "", "", ""];
  const output = new Map<number, (text: string) => void>();
  await page.routeWebSocket("**/api/bmc/serial/ws?*", (ws) => {
    const node = Number(new URL(ws.url()).searchParams.get("node"));
    opened.push(node);
    ws.onClose(() => {
      closed.push(node);
    });
    ws.onMessage((data) => {
      sent[node] += data.toString();
    });
    output.set(node, (text) => ws.send(Buffer.from(text)));
    ws.send(Buffer.from("RK" + (node + 1) + " ready\r\n"));
  });
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const term = page.locator(".xterm-rows:visible");
  await page.goto("/console");
  await expect(
    page.getByText(/Die serielle Konsole ist eine gemeinsame Sitzung/)
  ).toHaveCount(0);
  await button("Verbinden").click();
  await expect(term).toContainText("RK1 ready");
  await button("Eingabe erlauben").click();
  await page.keyboard.type("abc");
  await button("Node 2").click();
  await button("Verbinden").click();
  await expect(term).toContainText("RK2 ready");
  await expect(button("Enter")).toBeDisabled();
  output.get(0)?.("background update\r\n");
  await button("Eingabe erlauben").click();
  await page.keyboard.type("def");
  await button("Node 1").click();
  await expect(term).toContainText("RK1 ready");
  await expect(term).toContainText("background update");
  await expect(term).not.toContainText("RK2");
  await expect(button("Enter")).toBeEnabled();
  await page.keyboard.type("ghi");
  await expect.poll(() => sent).toEqual(["abcghi", "def", "", ""]);
  expect(opened).toEqual([0, 1]);
  expect(closed).toEqual([]);
  if (process.env.RK_SHOTS)
    await page.screenshot({ path: "../console-tabs.png", fullPage: true });
  await button("Trennen").click();
  await expect.poll(() => closed).toEqual([0]);
  await button("Node 2").click();
  await expect(term).toContainText("RK2 ready");
  await page.locator('a[href="/info"]:visible').first().click();
  await expect.poll(() => closed).toEqual([0, 1]);
  expect(opened).toEqual([0, 1]);
});
test("serial data, read lock, Enter and four isolated node selectors", async ({
  page,
}) => {
  const received: string[] = [];
  const urls: string[] = [];
  await page.routeWebSocket("**/api/bmc/serial/ws?*", (ws) => {
    urls.push(ws.url());
    ws.onMessage((msg) => {
      received.push(msg.toString());
    });
    ws.send(
      Buffer.from(
        "Armbian Community  ·  RK3588\r\n\r\nLinux 6.1.172-vendor-rk35xx  ttyS0\r\n\r\nturing-rk1 login: "
      )
    );
  });
  await page.goto("/console");
  await page.getByRole("button", { name: "Verbinden", exact: true }).click();
  await expect(
    page.getByText("Verbunden", { exact: true }).filter({ visible: true })
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Enter", exact: true })
  ).toBeDisabled();
  expect(received).toEqual([]);
  await page.getByRole("button", { name: "Eingabe erlauben" }).click();
  await page.keyboard.type("rk1");
  await page.keyboard.press("Enter");
  await expect.poll(() => received.join("")).toBe("rk1\r");
  if (process.env.RK_SHOTS) {
    await page.waitForFunction(() =>
      document.querySelector(".xterm-rows")?.textContent?.includes("login:")
    );
    await page.screenshot({ path: "../console.png", fullPage: true });
  }
  await page.getByRole("button", { name: "Vollbild", exact: true }).click();
  await page.getByRole("button", { name: "Vollbild verlassen" }).click();
  for (let n = 2; n <= 4; n++) {
    await page.getByRole("button", { name: "Node " + n, exact: true }).click();
    await page.getByRole("button", { name: "Verbinden", exact: true }).click();
    await expect(
      page.getByText("Verbunden", { exact: true }).filter({ visible: true })
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Enter", exact: true })
    ).toBeDisabled();
  }
  expect(urls.map((url) => new URL(url).search)).toEqual([
    "?node=0",
    "?node=1",
    "?node=2",
    "?node=3",
  ]);
  await page.getByRole("button", { name: "Trennen", exact: true }).click();
  await expect(
    page.getByText("Getrennt", { exact: true }).filter({ visible: true })
  ).toBeVisible();
});
