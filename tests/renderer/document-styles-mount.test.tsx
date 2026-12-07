import { act } from "react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { Context } from "@deepseek-ai/cordis";
import { Window } from "happy-dom";
import { createClientRuntimePolicy } from "../../scripts/client-runtime-policy.mjs";

const runtimePolicy = createClientRuntimePolicy();

let browser: Window;
let container: HTMLElement;

const keys = [
  "window",
  "document",
  "navigator",
  "DOMParser",
  "localStorage",
  "matchMedia",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "MutationObserver",
  "getComputedStyle",
  "fetch",
  "HTMLElement",
  "HTMLInputElement",
  "Element",
  "Node",
  "Event",
  "ResizeObserver",
  "IS_REACT_ACT_ENVIRONMENT",
  "__OPL_CODEX_MODEL_POLICY__",
  "__OPL_SIDEBAR_DEFAULT_PINS__",
  "__OPL_CLIENT_COMPOSITION_POLICY__",
  "__OPL_DEEP_LINK_POLICY__"
] as const;
let originals: Map<string, PropertyDescriptor | undefined>;

beforeEach(() => {
  browser = new Window({ url: "http://127.0.0.1/" });
  Object.defineProperty(browser, "devicePixelRatio", { configurable: true, value: 2 });
  Object.defineProperty(browser, "ResizeObserver", {
    configurable: true,
    value: class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  });
  browser.document.write("<!doctype html><html><head></head><body></body></html>");
  Object.defineProperty(browser.document, "fonts", {
    configurable: true,
    value: {
      addEventListener() {},
      removeEventListener() {}
    }
  });
  originals = new Map(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of keys) {
    const value = key === "IS_REACT_ACT_ENVIRONMENT"
      ? true
      : key === "window"
        ? browser
        : key === "fetch"
          ? async () => new Response(JSON.stringify({
            app_state: { system_initialize: { setup_flow: { ready_to_launch: true } } },
            readback: {},
            data: []
          }), { status: 200, headers: { "content-type": "application/json" } })
          : Object.hasOwn(runtimePolicy, key)
            ? (runtimePolicy as Record<string, unknown>)[key]
            : (browser as any)[key];
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  container = document.createElement("div");
  document.body.append(container);
});

afterEach(async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 25));
  });
  await browser.happyDOM.abort();
  browser.close();
  for (const [key, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

function createContext(withModules: boolean) {
  const ctx = new Context();
  ctx.provide("oplMcpAppsClient", {
    subscribe: () => () => {},
    getSnapshot: () => ({ hosts: [], activeHostId: null }),
    ensureLoaded: async () => {}
  });
  if (withModules) {
    const listeners = new Set<() => void>();
    const records = [{
      id: "@deepseek-ai/dsh-client-ui-primitives",
      ownerId: "@deepseek-ai/dsh-client-ui-primitives",
      edges: [],
      isolation: { script: false, style: false },
      meta: () => ({
        stylesheets: {
          "Menu.module.css": {
            text: () => ".dsh-menu-marker { display: flex; }"
          }
        }
      })
    }];
    ctx.provide("modules", {
      subscribeModules: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      activeRecords: () => records,
      resolveAsset: (ref: string) => ref
    });
  }
  return ctx;
}

test("oplStudioClientPlugin mounts and disposes DocumentStyles and hairline width", async () => {
  const { oplStudioClientPlugin } = await import("../../plugins/core/opl-studio-client/src/client/composition/oplStudioClientPlugin");
  const ctx = createContext(true);
  const fiber = await ctx.plugin(oplStudioClientPlugin);
  const renderer = ctx.get("uiRenderer") as { mount(target: HTMLElement): () => void };

  let disposeMount: (() => void) | undefined;
  await act(async () => {
    disposeMount = renderer.mount(container);
  });

  const injected = document.head.querySelector('style[data-plugin="@deepseek-ai/dsh-client-ui-primitives"][data-path="Menu.module.css"]');
  expect(injected?.textContent).toContain(".dsh-menu-marker");
  expect(document.documentElement.style.getPropertyValue("--dsh-hairline-width")).toBe("0.5px");

  await act(async () => {
    disposeMount?.();
  });

  expect(document.head.querySelector('style[data-plugin="@deepseek-ai/dsh-client-ui-primitives"]')).toBeNull();
  await fiber.dispose();
  expect(document.documentElement.style.getPropertyValue("--dsh-hairline-width")).toBe("");
}, 20_000);

test("oplStudioClientPlugin mounts cleanly when modules service is absent", async () => {
  const { oplStudioClientPlugin } = await import("../../plugins/core/opl-studio-client/src/client/composition/oplStudioClientPlugin");
  const ctx = createContext(false);
  const fiber = await ctx.plugin(oplStudioClientPlugin);
  const renderer = ctx.get("uiRenderer") as { mount(target: HTMLElement): () => void };

  let disposeMount: (() => void) | undefined;
  await act(async () => {
    disposeMount = renderer.mount(container);
  });

  expect(document.head.querySelector('style[data-plugin]')).toBeNull();
  await act(async () => {
    disposeMount?.();
  });
  await fiber.dispose();
});

test("oplStudioClientPlugin cancels startup state retries on unmount without touching global window after DOM teardown", async () => {
  const { oplStudioClientPlugin } = await import("../../plugins/core/opl-studio-client/src/client/composition/oplStudioClientPlugin");
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    writable: true,
    value: async () => new Response("Service Unavailable", { status: 503 })
  });
  const ctx = createContext(false);
  const fiber = await ctx.plugin(oplStudioClientPlugin);
  const renderer = ctx.get("uiRenderer") as { mount(target: HTMLElement): () => void };

  let disposeMount: (() => void) | undefined;
  await act(async () => {
    disposeMount = renderer.mount(container);
  });
  await act(async () => {
    disposeMount?.();
  });
  await fiber.dispose();

  await browser.happyDOM.abort();
  browser.close();
  Reflect.deleteProperty(globalThis, "window");
  await new Promise((resolve) => setTimeout(resolve, 350));
  expect("window" in globalThis).toBe(false);
});
