// Mock of the legacy BMC HTTP API, shaped like bmcd's responses (bmcd/src/api/legacy.rs).
// Used by Playwright via webServer; the dev server proxies /api here (CLUSTER_URL).
//
// Test-only: POST /__reset clears the firmware-upload state between tests.
import { createServer } from "node:http";

const PORT = Number(process.env.MOCK_BMC_PORT ?? 18788);

const builtinUser = {
  username: "turing",
  builtin: true,
  manage_users: true,
  permissions: {
    node_firmware: true,
    node_power: true,
    node_terminal: true,
    network: true,
  },
  can_edit: true,
  can_delegate: true,
  password_enabled: true,
  ssh_keys: [],
};
const state = { uploadDone: false, users: [builtinUser], ntpServer: null };

const ABOUT = {
  boot_mode: "trial",
  trial_id: "test-boot-id",
  board_model: "TuringPi2",
  board_revision: "v2.5.2",
  hostname: "turingpi",
  api: "1.1",
  version: "2.3.4", // firmware (os-release VERSION)
  bmcd_version: "2.4.0", // daemon (Cargo version)
  buildtime: "2026-11-06 10:00:00-00:00",
  buildroot: "Buildroot 2026.08",
  kernel: "7.3.11",
  uboot: "2026.10",
};

const wrap = (result) => ({ response: [{ result }] });

function send(res, code, body) {
  const data = JSON.stringify(body);
  res.writeHead(code, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(data),
  });
  res.end(data);
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString()));
  });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  const body = await readBody(req);

  if (req.method === "POST" && url.pathname === "/__reset") {
    state.uploadDone = false;
    state.users = [builtinUser];
    state.ntpServer = null;
    return send(res, 200, { ok: true });
  }

  if (req.method === "POST" && url.pathname === "/api/bmc/authenticate") {
    return send(res, 200, { id: "mock-token", description: "", name: "root" });
  }

  if (url.pathname === "/api/bmc/permissions") {
    return send(res, 200, { ...builtinUser.permissions, admin: true });
  }
  if (req.method === "POST" && url.pathname === "/api/bmc/shutdown") {
    res.writeHead(202);
    return res.end();
  }
  if (url.pathname === "/api/bmc/time") {
    if (req.method === "PUT") {
      const { ntp_server } = JSON.parse(body);
      state.ntpServer = ntp_server || null;
    }
    return send(res, 200, {
      unix_time_ms: Date.now() - 3_600_000,
      ntp_server: state.ntpServer,
    });
  }
  if (url.pathname === "/api/bmc/users") {
    if (req.method === "GET") return send(res, 200, state.users);
    if (req.method === "POST") {
      const { username, password, ssh_keys, manage_users, permissions } =
        JSON.parse(body);
      state.users.push({
        username,
        builtin: false,
        manage_users: !!manage_users,
        permissions,
        can_edit: true,
        can_delegate: true,
        password_enabled: !!password,
        ssh_keys,
      });
      return send(res, 201, {});
    }
  }
  const userPath =
    /^\/api\/bmc\/users\/([^/]+)(?:\/(password|ssh-keys|permissions))?$/.exec(
      url.pathname
    );
  if (userPath) {
    const [, name, field] = userPath;
    const user = state.users.find(({ username }) => username === name);
    if (!user || user.builtin) return send(res, 404, {});
    if (req.method === "PUT" && field === "permissions") {
      user.manage_users = JSON.parse(body).manage_users;
      user.permissions = JSON.parse(body).permissions;
    } else if (req.method === "PUT" && field === "ssh-keys") {
      user.ssh_keys = JSON.parse(body).ssh_keys;
    } else if (req.method === "PUT" && field === "password") {
      user.password_enabled = JSON.parse(body).mode === "password";
    } else if (req.method === "DELETE" && !field) {
      state.users = state.users.filter(({ username }) => username !== name);
    } else {
      return send(res, 404, {});
    }
    return send(res, 204, {});
  }

  if (req.method === "POST" && url.pathname.startsWith("/api/bmc/upload/")) {
    state.uploadDone = true;
    return send(res, 200, {});
  }

  if (req.method !== "GET" || url.pathname !== "/api/bmc") {
    return send(res, 404, { error: "not found" });
  }

  const opt = url.searchParams.get("opt");
  const ty = url.searchParams.get("type");

  if (opt === "set" && ty === "firmware") {
    // URL and file upgrades both start the failing status immediately.
    state.uploadDone = true;
    return send(res, 200, { handle: 7 });
  }
  if (opt === "get" && ty === "firmware") {
    if (state.uploadDone) {
      // Device failure reported as HTTP 200 + Error body (BMC-UI #19).
      return send(res, 200, { Error: "failed os_update (exit status: 255)" });
    }
    return send(res, 200, {});
  }
  if (opt === "get" && ty === "flash") return send(res, 200, {});
  if (opt === "get" && ty === "about") return send(res, 200, wrap(ABOUT));
  if (opt === "get" && ty === "power") {
    return send(
      res,
      200,
      wrap([{ node1: "1", node2: "0", node3: "Unknown", node4: "0" }])
    );
  }
  if (opt === "get" && ty === "usb") {
    // bmcd today: NodeId::api_name -> "node3" (BMC-Firmware #164).
    return send(
      res,
      200,
      wrap([
        { mode: "Host", node: "node3", route: "Bmc", bus_type: "Single bus" },
      ])
    );
  }
  if (opt === "get" && ty === "usb_node1") return send(res, 200, wrap(false));
  if (opt === "get" && ty === "cooling") return send(res, 200, wrap([]));
  if (opt === "get" && ty === "resources") {
    const ticks = Math.floor(Date.now() / 100);
    return send(
      res,
      200,
      wrap({
        cpu_total_ticks: ticks * 4,
        cpu_idle_ticks: ticks * 3,
        ram_total_kib: 114688,
        ram_used_kib: 57344,
      })
    );
  }
  if (opt === "get" && ty === "temperature")
    return send(res, 200, wrap({ cpu_millicelsius: 48500 }));
  if (opt === "get" && ty === "info")
    return send(res, 200, wrap({ ip: [], storage: [] }));
  if (opt === "get" && ty === "node_info") {
    const empty = {
      module_name: null,
      name: null,
      power_on_time: null,
      uart_baud: null,
    };
    // Deliberately disagree with the live power values for nodes 1 and 2.
    return send(
      res,
      200,
      wrap([empty, { ...empty, power_on_time: 42 }, empty, empty])
    );
  }
  return send(res, 200, wrap({}));
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`mock BMC listening on ${PORT}`);
});
