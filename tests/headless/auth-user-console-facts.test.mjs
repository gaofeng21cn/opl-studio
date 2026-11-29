import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";

import { registerOplHttpRoutes } from "../../plugins/core/opl-web-routes/src/service.mjs";

function createTestRouter({ authenticated = true } = {}) {
  const routes = new Map();
  const hostCore = Object.assign(new EventEmitter(), {
    capabilities: () => ({ appServerAvailable: true, appServerError: null })
  });
  const webServer = {
    register(entry) {
      routes.set(`${entry.kind}:${entry.path}`, entry);
      return () => routes.delete(`${entry.kind}:${entry.path}`);
    }
  };
  const webAuth = {
    enabled: true,
    requireSession() {
      if (!authenticated) {
        return { ok: false, status: 401, code: "unauthenticated", message: "Authentication required" };
      }
      return { ok: true, session: { username: "alice@example.com", csrfToken: "csrf-123" } };
    }
  };
  const dispose = registerOplHttpRoutes(webServer, hostCore, {
    webAuth,
    stagedInputs: { prune: () => {} },
    webRoot: "/tmp/opl-studio-unused-web-root"
  });
  return { routes, dispose };
}

function invokeRoute(entry, { method = "GET", headers = {} } = {}) {
  let statusCode = 0;
  let responseHeaders = {};
  let bodyText = "";
  const req = { method, headers };
  const res = {
    headersSent: false,
    writeHead(status, hdrs) {
      statusCode = status;
      responseHeaders = hdrs || {};
      res.headersSent = true;
    },
    end(chunk = "") {
      bodyText = String(chunk);
    }
  };
  entry.handler(req, res);
  return {
    statusCode,
    headers: responseHeaders,
    json: bodyText ? JSON.parse(bodyText) : null
  };
}

test("GET /api/auth/user publishes validated X-Opl-Console-Url and X-Opl-Console-Workspace-Id headers", () => {
  const { routes, dispose } = createTestRouter({ authenticated: true });
  try {
    const entry = routes.get("exact:/api/auth/user");
    assert.ok(entry);

    const valid = invokeRoute(entry, {
      headers: {
        "x-opl-console-url": "  https://console.example.com:8443/  ",
        "x-opl-console-workspace-id": " ws-alpha_01 "
      }
    });
    assert.equal(valid.statusCode, 200);
    assert.deepEqual(valid.json, {
      authenticated: true,
      username: "alice@example.com",
      csrfToken: "csrf-123",
      consoleUrl: "https://console.example.com:8443",
      workspaceId: "ws-alpha_01"
    });

    const withSubpath = invokeRoute(entry, {
      headers: {
        "x-opl-console-url": "http://127.0.0.1:8080/cloud/",
        "x-opl-console-workspace-id": "ws-2"
      }
    });
    assert.equal(withSubpath.statusCode, 200);
    assert.equal(withSubpath.json.consoleUrl, "http://127.0.0.1:8080/cloud");
    assert.equal(withSubpath.json.workspaceId, "ws-2");
  } finally {
    dispose();
  }
});

test("GET /api/auth/user omits absent or malformed consoleUrl and workspaceId headers", () => {
  const { routes, dispose } = createTestRouter({ authenticated: true });
  try {
    const entry = routes.get("exact:/api/auth/user");
    assert.ok(entry);

    const absent = invokeRoute(entry);
    assert.equal(absent.statusCode, 200);
    assert.deepEqual(absent.json, {
      authenticated: true,
      username: "alice@example.com",
      csrfToken: "csrf-123"
    });
    assert.equal("consoleUrl" in absent.json, false);
    assert.equal("workspaceId" in absent.json, false);

    for (const invalidUrl of [
      "/console",
      "//console.example.com",
      "javascript:alert(1)",
      "ftp://console.example.com",
      "https://user:pass@console.example.com",
      "https://user@console.example.com",
      "https://@console.example.com",
      "https://console.example.com?next=/admin",
      "https://console.example.com?",
      "https://console.example.com#frag",
      "https://console.example.com#",
      "https://",
      ["https://a.example", "https://b.example"]
    ]) {
      const result = invokeRoute(entry, {
        headers: {
          "x-opl-console-url": invalidUrl,
          "x-opl-console-workspace-id": "   "
        }
      });
      assert.equal(result.statusCode, 200);
      assert.equal("consoleUrl" in result.json, false, `rejected consoleUrl: ${String(invalidUrl)}`);
      assert.equal("workspaceId" in result.json, false);
    }

    for (const invalidWs of ["", "  ", "ws 1", "ws/1", "ws?a=1", "ws#frag", ["ws-1", "ws-2"]]) {
      const result = invokeRoute(entry, {
        headers: {
          "x-opl-console-url": "https://console.example.com",
          "x-opl-console-workspace-id": invalidWs
        }
      });
      assert.equal(result.statusCode, 200);
      assert.equal(result.json.consoleUrl, "https://console.example.com");
      assert.equal("workspaceId" in result.json, false, `rejected workspaceId: ${String(invalidWs)}`);
    }
  } finally {
    dispose();
  }
});

test("GET /api/auth/user rejects unauthenticated sessions without leaking console facts", () => {
  const { routes, dispose } = createTestRouter({ authenticated: false });
  try {
    const entry = routes.get("exact:/api/auth/user");
    assert.ok(entry);
    const result = invokeRoute(entry, {
      headers: {
        "x-opl-console-url": "https://console.example.com",
        "x-opl-console-workspace-id": "ws-1"
      }
    });
    assert.equal(result.statusCode, 401);
    assert.equal("consoleUrl" in result.json, false);
    assert.equal("workspaceId" in result.json, false);
  } finally {
    dispose();
  }
});
