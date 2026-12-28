import { createHash } from "node:crypto";

import { expect, type Page, test } from "@playwright/test";

const MOCK = "http://127.0.0.1:18788";

async function login(page: Page) {
  await page.goto("/login");
  await page.getByRole("textbox", { name: "Username" }).fill("root");
  await page.getByRole("textbox", { name: "Password" }).fill("mock");
  await page.getByRole("button", { name: "Login" }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

test.beforeEach(async ({ request, page }) => {
  await request.post(`${MOCK}/__reset`);
  await login(page);
});

test("BMC resources, running versions and source links are visible on mobile", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/info");
  await expect(
    page.getByRole("progressbar", { name: "CPU usage" })
  ).toHaveAttribute("aria-valuenow", "25", { timeout: 7500 });
  await expect(
    page.getByRole("progressbar", { name: "RAM usage" })
  ).toHaveAttribute("aria-valuenow", "50");
  await expect(page.getByText("56 / 112 MiB")).toBeVisible();
  await page.goto("/settings");
  await expect(page.getByText("7.3.11", { exact: true })).toBeVisible();
  await expect(page.getByText("2026.10", { exact: true })).toBeVisible();
  const footer = page.locator("footer");
  await expect(footer.getByText("BolverBlitz/BMC-Firmware")).toHaveAttribute(
    "href",
    "https://github.com/BolverBlitz/BMC-Firmware"
  );
  await expect(footer.locator('a[href*="/commit/"]')).toHaveText(
    /^[0-9a-f]{10}$/
  );
});

test("Settings displays the BMC clock and saves or resets the NTP server", async ({
  page,
}) => {
  await page.goto("/settings");
  const section = page.getByRole("region", { name: "BMC time" });
  const clock = section.locator("time");
  await expect(clock).toContainText("UTC");
  const initialTime = Date.parse((await clock.getAttribute("datetime"))!);
  expect(Date.now() - initialTime).toBeGreaterThan(3_590_000);
  expect(Date.now() - initialTime).toBeLessThan(3_610_000);
  await expect
    .poll(async () => Date.parse((await clock.getAttribute("datetime"))!))
    .toBeGreaterThan(initialTime);

  const input = section.getByRole("textbox", { name: "NTP server" });
  const save = section.getByRole("button", { name: "Save NTP server" });
  await expect(save).toBeDisabled();
  await input.fill("ntp.example.org");
  await save.click();
  await expect(
    page.getByText("NTP settings saved.", { exact: true })
  ).toBeVisible();
  await page.reload();
  await expect(input).toHaveValue("ntp.example.org");
  await input.clear();
  await save.click();
  await expect(
    page.getByText("NTP settings saved.", { exact: true })
  ).toBeVisible();
  await page.reload();
  await expect(save).toBeDisabled();
  await expect(input).toHaveValue("");
});

test("Settings shows the BMC time to users without NTP editing rights", async ({
  page,
}) => {
  await page.route("**/api/bmc/permissions", (route) =>
    route.fulfill({ json: { admin: false } })
  );
  await page.goto("/settings");
  await expect(page.getByRole("region", { name: "BMC time" })).toContainText(
    "pool.ntp.org"
  );
  await expect(page.getByRole("textbox", { name: "NTP server" })).toHaveCount(
    0
  );
});

test("BMC temperature refreshes independently of the fan slider and clears stale values", async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem("i18nextLng", "de"));
  await page.route("**/api/bmc?*type=cooling*", (route) =>
    route.fulfill({
      json: {
        response: [
          { result: [{ device: "system fan", speed: 3, max_speed: 6 }] },
        ],
      },
    })
  );
  let reading: number | null = 48500;
  await page.route("**/api/bmc?*type=temperature*", (route) =>
    reading === null
      ? route.fulfill({ status: 503 })
      : route.fulfill({
          json: { response: [{ result: { cpu_millicelsius: reading } }] },
        })
  );
  await page.goto("/info");
  await expect(page.getByText("BMC-Temperatur")).toBeVisible();
  await expect(page.getByText("48,5 °C")).toBeVisible();
  const slider = page.getByRole("slider");
  await slider.focus();
  reading = 85000;
  await expect(page.getByText(/85,0 °C.*Hoch/)).toBeVisible({ timeout: 6500 });
  await expect(slider).toBeFocused();
  reading = 100000;
  await expect(page.getByText(/100,0 °C.*Kritisch/)).toBeVisible({
    timeout: 6500,
  });
  reading = null;
  await expect(page.getByText("Nicht verfügbar", { exact: true })).toBeVisible({
    timeout: 6500,
  });
  await expect(page.getByText(/100,0 °C/)).toHaveCount(0);
  reading = 0;
  await expect(page.getByText("0,0 °C", { exact: true })).toBeVisible({
    timeout: 6500,
  });
});

test("a missing BMC sensor is visible without a fan on mobile", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.route("**/api/bmc?*type=temperature*", (route) =>
    route.fulfill({
      json: { response: [{ result: { cpu_millicelsius: null } }] },
    })
  );
  await page.goto("/info");
  await expect(page.getByText("BMC temperature")).toBeVisible();
  await expect(page.getByText("Unavailable", { exact: true })).toBeVisible();
  await expect(page.getByRole("slider")).toHaveCount(0);
});

test("the fan curve replaces manual PWM control when enabled", async ({
  page,
}) => {
  let curve = {
    enabled: false,
    points: [
      { temperature_c: 35, pwm_percent: 25 },
      { temperature_c: 50, pwm_percent: 40 },
    ],
  };
  await page.route("**/api/bmc/fan", async (route) => {
    if (route.request().method() === "PUT") {
      curve = route.request().postDataJSON() as typeof curve;
      await route.fulfill({ status: 204 });
    } else {
      await route.fulfill({ json: curve });
    }
  });
  await page.route("**/api/bmc?*type=cooling*", (route) =>
    route.fulfill({
      json: {
        response: [
          { result: [{ device: "system fan", speed: 3, max_speed: 6 }] },
        ],
      },
    })
  );
  await page.goto("/info");
  await expect(page.getByRole("slider")).toBeVisible();
  await page.getByRole("button", { name: "Fan curve", exact: true }).click();
  await page.getByRole("checkbox", { name: "Automatic fan control" }).check();
  await page.getByRole("spinbutton", { name: "Temperature (°C) 2" }).fill("35");
  await expect(
    page.getByRole("button", { name: "Save fan curve" })
  ).toBeDisabled();
  await page.getByRole("spinbutton", { name: "Temperature (°C) 2" }).fill("55");
  await page.getByRole("button", { name: "Save fan curve" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(curve.enabled).toBe(true);
  expect(curve.points[1].temperature_c).toBe(55);
  await expect(page.getByRole("slider")).toHaveCount(0);

  await page.getByRole("button", { name: "Fan curve", exact: true }).click();
  await page.getByRole("checkbox", { name: "Automatic fan control" }).uncheck();
  await page.getByRole("button", { name: "Save fan curve" }).click();
  await expect(page.getByRole("slider")).toBeVisible();
});

test("USB page preselects the node the BMC reports (BMC-Firmware #164)", async ({
  page,
}) => {
  await page.goto("/usb");
  await expect(
    page.getByRole("combobox", { name: "Connected node" })
  ).toContainText("Node 3");
});

test("About shows firmware and daemon versions separately (BMC-Firmware #240)", async ({
  page,
}) => {
  await page.goto("/about");
  const main = page.locator("main");
  await expect(page).toHaveURL(/\/settings\/?$/);
  await expect(page.getByRole("link", { name: "About" })).toHaveCount(0);
  await expect(main.getByRole("heading", { name: "About" })).toBeVisible();
  await expect(main.getByText("Temporary test boot")).toBeVisible();
  await expect(
    main.getByText("TuringPi2 (v2.5.2)", { exact: true })
  ).toBeVisible();

  await expect(
    main.getByText("Firmware version", { exact: true })
  ).toBeVisible();
  await expect(main.getByText("v2.3.4", { exact: true })).toBeVisible();
  await expect(main.getByText("Daemon version", { exact: true })).toBeVisible();
  await expect(main.getByText("v2.4.0", { exact: true })).toBeVisible();
  await expect(page.locator("body")).not.toContainText("vundefined");
});

test("System shows production and falls back safely for older firmware", async ({
  page,
}) => {
  let mode: string | undefined = "production";
  await page.route(/\/api\/bmc\?opt=get&type=about$/, async (route) => {
    const response = await route.fetch();
    const json = (await response.json()) as {
      response: { result: { boot_mode?: string; board_revision: string } }[];
    };
    json.response[0].result.boot_mode = mode;
    json.response[0].result.board_revision = "2.5.1";
    await route.fulfill({ response, json });
  });
  await page.goto("/settings");
  await expect(page.getByText("Production", { exact: true })).toBeVisible();
  await expect(
    page.getByText("TuringPi2 (v2.5.1)", { exact: true })
  ).toBeVisible();
  mode = undefined;
  await page.reload();
  await expect(page.getByText("Unknown", { exact: true })).toBeVisible();
});

test("keeping the running trial needs confirmation and updates the live boot mode", async ({
  page,
}) => {
  let saved = false;
  let requests = 0;
  await page.route("**/api/bmc?*type=about*", async (route) => {
    const response = await route.fetch();
    const json = (await response.json()) as {
      response: { result: { boot_mode: string; trial_id: string | null } }[];
    };
    if (saved) {
      json.response[0].result.boot_mode = "production";
      json.response[0].result.trial_id = null;
    }
    await route.fulfill({ response, json });
  });
  await page.route("**/api/bmc/firmware/confirm", async (route) => {
    expect(route.request().method()).toBe("POST");
    expect(route.request().postDataJSON()).toEqual({
      trial_id: "test-boot-id",
    });
    requests++;
    saved = true;
    await route.fulfill({ json: { boot_mode: "production" } });
  });
  await page.goto("/settings");
  const keep = page
    .locator("main")
    .getByRole("button", { name: "Keep firmware" });
  const dialog = page.getByRole("dialog");
  await keep.click();
  await expect(dialog).toContainText("v2.3.4");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  expect(requests).toBe(0);
  await keep.click();
  await dialog.getByRole("button", { name: "Keep firmware" }).click();
  await expect(page.getByText("Production", { exact: true })).toBeVisible();
  await expect(keep).toHaveCount(0);
  expect(requests).toBe(1);
  await page.goto("/settings/firmware");
  await expect(
    page.getByRole("button", { name: "Upgrade", exact: true })
  ).toBeVisible();
  await expect(keep).toHaveCount(0);
});

test("firmware page keeps the trial visible on a rejected confirmation", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/api/bmc/firmware/confirm", (route) =>
    route.fulfill({ status: 409 })
  );
  await page.goto("/settings/firmware");
  const keep = page
    .locator("main")
    .getByRole("button", { name: "Keep firmware" });
  await keep.click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Keep firmware" })
    .click();
  await expect(page.getByText(/Confirmation failed/).first()).toBeVisible();
  await expect(keep).toBeEnabled();
  await expect(page.getByText("Temporary test boot")).toBeVisible();
});

test("node firmware permission alone does not allow confirming a BMC trial", async ({
  page,
}) => {
  await page.route("**/api/bmc/permissions", (route) =>
    route.fulfill({
      json: {
        admin: false,
        node_firmware: true,
        node_terminal: true,
        node_power: true,
        network: true,
      },
    })
  );
  await page.goto("/settings");
  await expect(page.getByText("Temporary test boot")).toBeVisible();
  await expect(page.getByRole("button", { name: "Keep firmware" })).toHaveCount(
    0
  );
});

test("failed firmware upgrade shows the BMC error (BMC-UI #19)", async ({
  page,
}) => {
  await page.goto("/firmware-upgrade");
  await expect(page).toHaveURL(/\/settings\/firmware$/);
  const fileInput = page.locator('input[name="file"]');
  const firstFile = {
    name: "bmc-test.tpu",
    mimeType: "application/octet-stream",
    buffer: Buffer.from("first-firmware"),
  };
  const checksumInput = page.getByRole("textbox", { name: /SHA-256/ });
  const upgrade = page.getByRole("button", { name: /upgrade/i });
  await fileInput.setInputFiles(firstFile);
  await expect(checksumInput).toHaveValue(
    createHash("sha256").update(firstFile.buffer).digest("hex")
  );

  const buffer = Buffer.from("fake-firmware");
  const checksum = createHash("sha256").update(buffer).digest("hex");
  await checksumInput.fill(checksum.toUpperCase());
  await expect(
    page.getByText("The entered SHA-256 does not match the selected file.")
  ).toBeVisible();
  await expect(upgrade).toBeDisabled();

  await fileInput.setInputFiles({ ...firstFile, buffer });
  await expect(checksumInput).toHaveValue(checksum.toUpperCase());
  await expect(upgrade).toBeEnabled();

  const handleRequest = page.waitForRequest((request) => {
    const url = new URL(request.url());
    return (
      url.pathname === "/api/bmc" &&
      url.searchParams.get("opt") === "set" &&
      url.searchParams.get("type") === "firmware"
    );
  });
  await upgrade.click();
  await page.getByRole("button", { name: /continue/i }).click();
  const handleUrl = new URL((await handleRequest).url());
  expect(handleUrl.searchParams.get("sha256")).toBe(checksum);

  await expect(
    page.locator("main").getByText("failed os_update (exit status: 255)")
  ).toBeVisible();
});

test("settings contain BMC maintenance and link to firmware and users", async ({
  page,
}) => {
  await page.goto("/info");
  const main = page.locator("main");
  await expect(
    main.getByRole("button", { name: "Reboot", exact: true })
  ).toHaveCount(0);
  await expect(
    main.getByRole("button", { name: /reload daemon/i })
  ).toHaveCount(0);
  await main.getByRole("link", { name: "Settings" }).click();
  const reload = page.waitForResponse(/\/api\/bmc\?opt=set&type=reload$/);
  await main.getByRole("button", { name: /reload daemon/i }).click();
  expect((await reload).ok()).toBe(true);
  await main.getByRole("button", { name: "Reboot", exact: true }).click();
  const reboot = page.waitForResponse(/\/api\/bmc\?opt=set&type=reboot$/);
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Reboot" })
    .click();
  expect((await reboot).ok()).toBe(true);
  await expect(main.getByRole("link", { name: /firmware/i })).toHaveAttribute(
    "href",
    "/settings/firmware"
  );
  await main.getByRole("link", { name: "Users" }).click();
  await expect(page).toHaveURL(/\/settings\/users$/);
  await expect(main.getByText("turing", { exact: true })).toBeVisible();
});

test("BMC shutdown requires confirmation and only requests a halt", async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem("i18nextLng", "de"));
  await page.goto("/settings");
  const requests: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (
      url.pathname === "/api/bmc/shutdown" ||
      url.searchParams.get("opt") === "set"
    )
      requests.push(`${request.method()} ${url.pathname}${url.search}`);
  });
  const button = page.getByRole("button", {
    name: "Herunterfahren",
    exact: true,
  });
  const dialog = page.getByRole("dialog", { name: "BMC herunterfahren?" });
  await button.click();
  await expect(dialog).toContainText("alle laufenden Nodes");
  await dialog.getByRole("button", { name: "Abbrechen" }).click();
  await expect(dialog).toBeHidden();
  expect(requests).toEqual([]);
  await button.click();
  await dialog.getByRole("button", { name: "Herunterfahren" }).click();
  await expect(page.locator("main").getByRole("status")).toContainText(
    "Der BMC fährt herunter"
  );
  await expect(button).toHaveCount(0);
  expect(requests).toEqual(["POST /api/bmc/shutdown"]);
});

test("rejected BMC shutdown keeps the controls available on mobile", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.route("**/api/bmc/shutdown", (route) =>
    route.fulfill({ status: 409, body: "Transfer in progress" })
  );
  await page.goto("/settings");
  const button = page.getByRole("button", { name: "Shut down", exact: true });
  await button.click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Shut down" })
    .click();
  await expect(
    page.getByText("Shutdown unconfirmed. Keep power connected.")
  ).toBeVisible();
  await expect(button).toBeEnabled();
  await expect(page.getByText(/The BMC is shutting down/)).toHaveCount(0);
});

test("node power permission alone cannot shut down the BMC", async ({
  page,
}) => {
  await page.route("**/api/bmc/permissions", (route) =>
    route.fulfill({ json: { admin: false, node_power: true } })
  );
  await page.goto("/settings");
  await expect(
    page.getByRole("button", { name: "Reboot", exact: true })
  ).toBeEnabled();
  await expect(page.getByRole("button", { name: "Shut down" })).toBeDisabled();
});

test("stock sshd allows password accounts without managed keys", async ({
  page,
}) => {
  await page.route("**/api/bmc/users", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    const users = (await response.json()) as Record<string, unknown>[];
    await route.fulfill({
      response,
      json: users.map((user) => ({ ...user, ssh_keys: null })),
    });
  });
  await page.goto("/settings/users");
  await page.getByRole("button", { name: "Add user" }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    page.getByText(/SSH public keys|Managed SSH keys|SSH only/)
  ).toHaveCount(0);
  await dialog.getByLabel("Username").fill("trialops");
  for (const label of [
    "Manage users",
    "Node Firmware",
    "Node Power",
    "Node Terminal",
    "Network",
  ]) {
    await expect(dialog.getByLabel(label, { exact: true })).not.toBeChecked();
  }
  await expect(dialog.getByLabel("New password")).toHaveAttribute(
    "required",
    ""
  );
  await dialog.getByLabel("New password").fill("test login password");
  await dialog.getByRole("button", { name: "Save" }).click();
  const row = page.getByRole("listitem").filter({ hasText: "trialops" });
  await expect(
    page.getByRole("heading", { name: "Users (Web & SSH)" })
  ).toBeVisible();
  await expect(row).not.toContainText("Web UI and SSH");
  await row.getByRole("button", { name: "Permissions" }).click();
  await dialog.getByLabel("Manage users").check();
  await dialog.getByLabel("Node Power").check();
  await dialog.getByLabel("Node Terminal").check();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row).not.toContainText(/Manage users|Node Power|Node Terminal/);
  await row.getByRole("button", { name: "Permissions" }).click();
  await expect(dialog.getByLabel("Manage users")).toBeChecked();
  await expect(dialog.getByLabel("Node Power")).toBeChecked();
  await expect(dialog.getByLabel("Node Terminal")).toBeChecked();
  await expect(dialog.getByLabel("Network", { exact: true })).not.toBeChecked();
  await expect(dialog.getByLabel("Node Firmware")).not.toBeChecked();
  await dialog.getByLabel("Node Terminal").uncheck();
  await dialog.getByLabel("Node Firmware").check();
  await dialog.getByLabel("Network", { exact: true }).check();
  await dialog.getByLabel("Manage users").uncheck();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row).not.toContainText(/Node Power|Node Firmware|Network/);
  await row.getByRole("button", { name: "Permissions" }).click();
  await expect(dialog.getByLabel("Manage users")).not.toBeChecked();
  await expect(dialog.getByLabel("Node Terminal")).not.toBeChecked();
  await expect(dialog.getByLabel("Node Power")).toBeChecked();
  await expect(dialog.getByLabel("Node Firmware")).toBeChecked();
  await expect(dialog.getByLabel("Network", { exact: true })).toBeChecked();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(row.getByText(/SSH public keys|Managed SSH keys/)).toHaveCount(
    0
  );
  await row.getByRole("button", { name: "Password", exact: true }).click();
  await expect(dialog.getByRole("checkbox")).toHaveCount(0);
  await dialog.getByLabel("New password").fill("another test password");
  const change = page.waitForRequest("**/users/trialops/password");
  await dialog.getByRole("button", { name: "Save" }).click();
  expect((await change).postDataJSON()).toEqual({
    mode: "password",
    password: "another test password",
  });
  await row.getByRole("button", { name: "Delete user" }).click();
  await dialog.getByRole("button", { name: "Delete user" }).click();
  await expect(row).toHaveCount(0);
});

test("delegated managers can add users but cannot delegate or edit protected accounts", async ({
  page,
}) => {
  await page.route("**/api/bmc/users", (route) =>
    route.fulfill({
      json: [
        {
          username: "turing",
          builtin: true,
          password_enabled: true,
          ssh_keys: null,
          manage_users: true,
          can_edit: false,
          can_delegate: false,
        },
        {
          username: "operator",
          builtin: false,
          password_enabled: true,
          ssh_keys: null,
          manage_users: true,
          can_edit: false,
          can_delegate: false,
        },
        {
          username: "ordinary",
          builtin: false,
          password_enabled: true,
          ssh_keys: null,
          manage_users: false,
          can_edit: true,
          can_delegate: false,
        },
      ],
    })
  );
  await page.goto("/settings/users");
  await expect(
    page.getByRole("button", { name: "Password", exact: true })
  ).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Permissions" })).toHaveCount(
    0
  );
  await page.getByRole("button", { name: "Add user" }).click();
  await expect(page.getByRole("dialog").getByRole("checkbox")).toHaveCount(0);
});

test("user settings create, edit and delete an SSH-only account", async ({
  page,
}) => {
  await page.goto("/settings/users");
  await page.getByRole("button", { name: "Add user" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Username").fill("bmcoperator");
  await dialog.getByRole("checkbox", { name: "SSH only" }).check();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Add at least one");

  const key =
    "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIIPvye3unJKfZYs38+9ocYGQwK8uGovZiBeOQNcVkZKz playwright";
  await dialog.getByRole("textbox", { name: "SSH public keys" }).fill(key);
  await dialog.getByRole("button", { name: "Save" }).click();
  const row = page.getByRole("listitem").filter({ hasText: "bmcoperator" });
  await expect(row).toContainText("SSH only");
  await expect(row).toContainText("Managed SSH keys (1)");

  await row.getByRole("button", { name: "Password", exact: true }).click();
  await dialog.getByRole("checkbox", { name: "SSH only" }).uncheck();
  await dialog.getByLabel("New password").fill("test login password");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(row).not.toContainText("SSH only");

  await row.getByRole("button", { name: "SSH public keys" }).click();
  await expect(
    dialog.getByRole("textbox", { name: "SSH public keys" })
  ).toHaveValue(key);
  await dialog.getByRole("textbox", { name: "SSH public keys" }).fill("");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(row).toContainText("Managed SSH keys (0)");

  await row.getByRole("button", { name: "Delete user" }).click();
  await expect(dialog).toContainText("home directory");
  await dialog.getByRole("button", { name: "Delete user" }).click();
  await expect(row).toHaveCount(0);
});

for (const width of [390, 1280]) {
  test(`a node row opens and tracks its flash operation at ${width}px`, async ({
    page,
  }) => {
    let flashDone = false;
    await page.route(/\/api\/bmc\?opt=get&type=flash$/, (route) =>
      route.fulfill({
        json: flashDone
          ? { Done: {} }
          : { Transferring: { bytes_written: 1024 } },
      })
    );
    await page.route(/\/api\/bmc\?opt=set&type=flash&/, (route) =>
      route.fulfill({ json: { handle: 8 } })
    );

    await page.setViewportSize({ width, height: 800 });
    await page.goto("/flash-node");
    await expect(page).toHaveURL(/\/nodes$/);
    await expect(
      page.getByRole("form", { name: "Manage connected nodes" })
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "Flash Node" })).toHaveCount(0);

    await page.getByRole("button", { name: "Edit" }).click();
    const nodeName = page.locator('input[name="node-3-name"]');
    await nodeName.fill("Unsaved name");
    const flashButton = page.getByRole("button", { name: "Flash Node 3" });

    await flashButton.click();
    const flashDialog = page.getByRole("dialog", { name: "Flash Node 3" });
    const imageUrl = "https://example.com/node.img";
    await flashDialog
      .getByRole("textbox", { name: /File \(remote or local\)/ })
      .fill(imageUrl);
    await flashDialog.getByRole("checkbox", { name: "Skip CRC" }).check();
    await flashDialog.getByRole("textbox", { name: /SHA-256/ }).press("Enter");

    const confirmation = page.getByRole("dialog", { name: "Install OS Image" });
    await expect(confirmation).toContainText("Node 3");
    await confirmation.getByRole("button", { name: "Cancel" }).click();
    await expect(confirmation).toBeHidden();
    await expect(flashDialog).toBeVisible();
    await flashDialog.getByRole("button", { name: "Install OS" }).click();
    const request = page.waitForRequest(/\/api\/bmc\?opt=set&type=flash&/);
    await confirmation.getByRole("button", { name: "Continue" }).click();
    const params = new URL((await request).url()).searchParams;
    expect(params.get("node")).toBe("2");
    expect(params.get("file")).toBe(imageUrl);
    expect(params.get("skip_crc")).toBe("true");
    await expect(flashDialog.getByRole("progressbar")).toBeVisible();
    await expect(flashDialog.getByRole("status")).toContainText("node 3");

    await flashDialog.getByRole("button", { name: "Close" }).click();
    await expect(flashButton).toBeFocused();
    await page.getByRole("button", { name: "Flash Node 2" }).click();
    const otherDialog = page.getByRole("dialog", { name: "Flash Node 2" });
    await expect(
      otherDialog.getByRole("button", { name: "Install OS" })
    ).toBeDisabled();
    await expect(otherDialog.getByRole("progressbar")).toHaveCount(0);
    await otherDialog.getByRole("button", { name: "Close" }).click();

    await flashButton.click();
    await expect(flashDialog.getByRole("progressbar")).toBeVisible();
    flashDone = true;
    await expect(flashDialog.getByRole("status")).toHaveText(
      "Image flashed successfully to the node"
    );
    await flashDialog.getByRole("button", { name: "Close" }).click();
    await expect(nodeName).toHaveValue("Unsaved name");
    await expect(nodeName).toBeEnabled();
  });
}

for (const width of [768, 800, 1024]) {
  test(`navigation tabs keep one line at ${width}px (BMC-Firmware #229)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/info");

    // Console and USB appear after the authenticated permissions query resolves.
    await expect(page.locator("main nav a")).toHaveCount(6);
    // Count rendered text lines per tab. Flex items stretch to the tallest tab,
    // so comparing box heights would not catch a wrapped label.
    const lineCounts = await page.locator("main nav a").evaluateAll((links) =>
      links.map((link) => {
        const range = document.createRange();
        range.selectNodeContents(link);
        const tops = new Set(
          Array.from(range.getClientRects()).map((rect) => Math.round(rect.top))
        );
        return tops.size;
      })
    );

    expect(lineCounts).toEqual([1, 1, 1, 1, 1, 1]);
  });
}

test("node switches follow live power and clear stale readings", async ({
  page,
}) => {
  const states = { node1: "1", node2: "0", node3: "Unknown", node4: "1" };
  let unavailable = false;
  const commands: string[] = [];
  await page.route(/\/api\/bmc\?opt=get&type=power$/, (route) =>
    unavailable
      ? route.fulfill({ status: 503 })
      : route.fulfill({ json: { response: [{ result: [states] }] } })
  );
  await page.route(/\/api\/bmc\?opt=set&type=(power|reset)&/, (route) => {
    commands.push(new URL(route.request().url()).search);
    return route.fulfill({ json: { response: [{ result: "ok" }] } });
  });
  await page.goto("/nodes");
  const one = page.getByLabel("Toggle node 1 power");
  const two = page.getByLabel("Toggle node 2 power");
  const restarts = page.getByRole("button", { name: "Restart" });
  await expect(one).toBeChecked();
  await expect(two).not.toBeChecked();
  await expect(restarts.nth(0)).toBeEnabled();
  await expect(restarts.nth(1)).toBeDisabled();
  await expect(page.getByText("Node 3 · Power unknown")).toBeVisible();
  await expect(restarts.nth(2)).toBeDisabled();
  await expect(page.getByLabel("Toggle node 4 power")).toBeChecked();

  await one.click();
  await expect(page.getByRole("dialog")).toContainText("Power off Node 1?");
  states.node1 = "0";
  await expect(one).not.toBeChecked({ timeout: 7000 });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(commands).toEqual([]);
  await two.click();
  await expect(page.getByRole("dialog")).toContainText("Power on Node 2?");
  // Acknowledging a command alone must not change the reported state.
  await page.getByRole("button", { name: "Continue" }).click();
  await expect.poll(() => commands).toEqual(["?opt=set&type=power&node2=1"]);
  await expect(two).toBeEnabled();
  await expect(two).not.toBeChecked();
  states.node2 = "1";
  await expect(two).toBeChecked({ timeout: 7000 });
  await expect(restarts.nth(1)).toBeEnabled();
  unavailable = true;
  await expect(page.getByText(/Power unknown/)).toHaveCount(4, {
    timeout: 7000,
  });
  await expect(restarts.nth(1)).toBeDisabled();
  unavailable = false;
  await expect(two).toBeChecked({ timeout: 7000 });
});

test("per-node permissions round-trip and restrict power and console access", async ({
  page,
}) => {
  await page.goto("/settings/users");
  await page.getByRole("button", { name: "Add user" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Username").fill("scoped");
  await dialog.getByLabel("New password").fill("scoped password");
  const labels = [
    "Node 1 · Power on/off",
    "Node 2 · Terminal (read/write)",
    "Node 3 · Network port",
  ];
  for (const label of labels) await dialog.getByLabel(label).check();
  const allNodes = dialog.getByText(/This account can see all four nodes/);
  await expect(allNodes).toHaveCount(0);
  await dialog.getByLabel("Node Firmware", { exact: true }).check();
  await expect(allNodes).toBeVisible();
  await dialog.getByLabel("Node Firmware", { exact: true }).uncheck();
  await expect(allNodes).toHaveCount(0);
  const created = page.waitForRequest(
    (req) => req.method() === "POST" && req.url().endsWith("/bmc/users")
  );
  await dialog.getByRole("button", { name: "Save" }).click();
  interface GrantRequest {
    permissions: {
      nodes: { power: boolean; terminal_read: boolean; network: boolean }[];
    };
  }
  const { permissions } = (await created).postDataJSON() as GrantRequest;
  expect(permissions.nodes[2]).toEqual({
    power: false,
    terminal_read: false,
    network: true,
  });
  const row = page.getByRole("listitem").filter({ hasText: "scoped" });
  await expect(row).toBeVisible();
  await expect(row).not.toContainText(
    /Power on\/off|Terminal \(read\/write\)|Network port/
  );
  await row.getByRole("button", { name: "Permissions" }).click();
  for (const label of labels)
    await expect(dialog.getByLabel(label)).toBeChecked();
  await dialog.getByLabel("Network", { exact: true }).check();
  await expect(dialog.getByLabel(labels[2])).toBeDisabled();
  await dialog.getByLabel("Network", { exact: true }).uncheck();
  await dialog.getByLabel("Node 4 · Power on/off").check();
  const updated = page.waitForRequest("**/users/scoped/permissions");
  await dialog.getByRole("button", { name: "Save" }).click();
  const update = (await updated).postDataJSON() as GrantRequest;
  expect(update.permissions.nodes[3].power).toBe(true);
  await expect(dialog).toHaveCount(0);
  await page.route("**/api/bmc/permissions", (route) =>
    route.fulfill({ json: { ...permissions, admin: false } })
  );
  await page.goto("/nodes");
  await expect(page.getByLabel("Toggle node 1 power")).toBeEnabled();
  await expect(page.getByLabel("Toggle node 2 power")).toBeDisabled();
  await page.goto("/console");
  await expect(
    page.getByRole("button", { name: "Node 2", exact: true })
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Node 1", exact: true })
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Enable input" })
  ).toBeDisabled();
});

test("scoped consoles read and write only on Nodes 3 and 4", async ({
  page,
}) => {
  const rights = {
    admin: false,
    node_power: false,
    node_firmware: false,
    node_terminal: false,
    network: false,
    nodes: [false, false, true, true].map((terminal_read) => ({
      power: false,
      terminal_read,
      network: false,
    })),
  };
  await page.route("**/api/bmc/permissions", (route) =>
    route.fulfill({ json: rights })
  );
  const sent = ["", "", "", ""];
  await page.routeWebSocket("**/api/bmc/serial/ws?*", (ws) => {
    const node = Number(new URL(ws.url()).searchParams.get("node"));
    ws.onMessage((data) => {
      sent[node] += data.toString();
    });
    ws.send(Buffer.from(`Ready on Node ${node + 1}\r\n`));
  });
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await page.goto("/console");
  await expect(button("Node 3")).toBeVisible();
  await expect(button("Node 1")).toHaveCount(0);
  await expect(button("Node 2")).toHaveCount(0);
  for (const id of [3, 4]) {
    await button(`Node ${id}`).click();
    await button("Connect").click();
    await expect(page.locator(".xterm-rows:visible")).toContainText(
      `Ready on Node ${id}`
    );
    await expect(button("Enter")).toBeDisabled();
    await button("Enable input").click();
    await page.keyboard.type(`test${id}`);
    await button("Enter").click();
  }
  await expect.poll(() => sent).toEqual(["", "", "test3\r", "test4\r"]);
});

test("admin edits retain the original node keys", async ({ page }) => {
  await page.route("**/api/bmc?opt=set&type=node_info", (route) =>
    route.fulfill({ status: 204 })
  );
  await page.goto("/nodes");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.locator("[name='node-3-name']").fill("Third");
  await page.locator("[name='node-4-module-name']").fill("Fourth module");
  const saved = page.waitForRequest("**/api/bmc?opt=set&type=node_info");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  expect((await saved).postDataJSON()).toEqual({
    Node3: { name: "Third" },
    Node4: { module_name: "Fourth module" },
  });
});

test("only slots 3 and 4 are visible and controls keep their hardware IDs", async ({
  page,
}) => {
  const rights = {
    admin: false,
    node_power: false,
    node_firmware: false,
    node_terminal: false,
    network: false,
    nodes: [false, false, true, true].map((power) => ({
      power,
      terminal_read: false,
      network: false,
    })),
  };
  await page.route("**/api/bmc/permissions", (route) =>
    route.fulfill({ json: rights })
  );
  // Even an older daemon sending all four slots must not expose the first two.
  await page.goto("/nodes");
  await expect(page.locator("input[name$='-module-name']")).toHaveCount(2);
  for (const id of [1, 2]) {
    await expect(page.locator(`[name^='node-${id}-']`)).toHaveCount(0);
  }
  await expect(page.getByRole("button", { name: /Flash Node/ })).toHaveCount(0);
  await page.route("**/api/bmc?opt=set&type=node_info", (route) =>
    route.fulfill({ status: 204 })
  );
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  for (const id of [3, 4]) {
    await expect(page.locator(`[name='node-${id}-name']`)).toBeEnabled();
    await expect(
      page.locator(`[name='node-${id}-module-name']`)
    ).toBeDisabled();
  }
  await page.locator("[name='node-4-name']").fill("Build server");
  const saved = page.waitForRequest("**/api/bmc?opt=set&type=node_info");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  expect((await saved).postDataJSON()).toEqual({
    Node4: { name: "Build server" },
  });
  await expect(
    page.getByRole("button", { name: "Restart" }).first()
  ).toBeDisabled();
  await page.route("**/api/bmc?opt=get&type=node_info", (route) =>
    route.fulfill({
      json: {
        response: [
          { result: [null, null, { name: "Third" }, { name: "Fourth" }] },
        ],
      },
    })
  );
  await page.route("**/api/bmc?opt=get&type=power", (route) =>
    route.fulfill({
      json: { response: [{ result: [{ node3: "1", node4: "0" }] }] },
    })
  );
  await page.reload();
  await expect(page.locator("[name='node-3-name']")).toHaveValue("Third");
  await expect(page.locator("[name='node-4-name']")).toHaveValue("Fourth");
  await expect(page.getByLabel("Toggle node 3 power")).toBeChecked();
  await page.getByLabel("Toggle node 4 power").click();
  const command = page.waitForRequest("**/api/bmc?opt=set&type=power&*");
  await page.getByRole("button", { name: "Continue" }).click();
  expect(new URL((await command).url()).search).toBe(
    "?opt=set&type=power&node4=1"
  );
  rights.nodes[2].power = false;
  await expect(page.locator("[name='node-3-name']")).toHaveCount(0, {
    timeout: 20000,
  });
  await expect(page.locator("[name='node-4-name']")).toHaveValue("Fourth");
});

test("node actions, USB, console and network reset respect the signed-in account", async ({
  page,
}) => {
  const rights = {
    admin: false,
    node_power: false,
    node_firmware: false,
    node_terminal: false,
    network: false,
  };
  await page.route("**/api/bmc/permissions", (route) =>
    route.fulfill({ json: rights })
  );
  let connections = 0;
  page.on("websocket", (ws) => {
    if (ws.url().includes("/serial/ws")) connections++;
  });
  await page.goto("/console");
  await expect(page).toHaveURL(/\/info$/);
  expect(connections).toBe(0);
  await expect(
    page.getByRole("button", { name: "Reset Network" })
  ).toBeDisabled();
  await page.goto("/usb");
  await expect(page).toHaveURL(/\/info$/);
  await expect(
    page.locator("nav a[href='/console'], nav a[href='/usb']")
  ).toHaveCount(0);
  await page.goto("/nodes");
  const power = page.getByLabel("Toggle node 1 power");
  const flash = page.getByRole("button", { name: "Flash Node 1" });
  await expect(page).toHaveURL(/\/info$/);
  await expect(page.locator("nav a[href='/nodes']")).toHaveCount(0);
  await expect(power).toHaveCount(0);
  await expect(flash).toHaveCount(0);
  rights.node_power = true;
  await page.goto("/nodes");
  await expect(power).toBeEnabled();
  await expect(flash).toHaveCount(0);
  rights.node_firmware = true;
  rights.node_power = false;
  await page.reload();
  await expect(flash).toBeVisible();
  await expect(power).toBeDisabled();
});
