import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import {
  nativeAccessibilityInvocation,
  qualifyNativeAccessibility,
  validateNativeAccessibilityReceipt
} from "../../desktop/native-accessibility-qualification.mjs";

function passingReceipt(platform, processIds) {
  return {
    schema: platform === "win32"
      ? "opl_desktop_windows_uia_qualification.v1"
      : "opl_desktop_linux_atspi_qualification.v1",
    status: "passed",
    platform,
    targetProcessIds: processIds,
    matchedProcessId: processIds.at(-1),
    windowName: "One Person Lab",
    nodeCount: 12,
    interactiveNodeCount: 4,
    unnamedInteractiveCount: 0,
    roles: { Button: 4 }
  };
}

test("native accessibility invocation binds UIA and AT-SPI probes to product process identities", () => {
  const windows = nativeAccessibilityInvocation({ platform: "win32", processIds: [101, 101] });
  assert.equal(windows.command, "pwsh");
  assert.ok(windows.args.some((value) => value.endsWith(path.join("native-accessibility", "windows-uia.ps1"))));
  assert.deepEqual(windows.args.slice(-4), ["-TargetProcessId", "101", "-ExpectedWindowName", "One Person Lab"]);

  const linux = nativeAccessibilityInvocation({ platform: "linux", processIds: [202, 303, 202] });
  assert.equal(linux.command, "/usr/bin/python3");
  assert.ok(linux.args[0].endsWith(path.join("native-accessibility", "linux-atspi.py")));
  assert.deepEqual(linux.args.slice(-4), ["--process-ids", "202,303", "--expected-window-name", "One Person Lab"]);
});

test("native accessibility qualification accepts a process-bound named interactive tree", () => {
  const receipt = passingReceipt("linux", [202, 303]);
  const observed = qualifyNativeAccessibility({
    platform: "linux",
    processIds: [202, 303],
    run: () => ({ status: 0, signal: null, stderr: "", stdout: JSON.stringify(receipt) })
  });
  assert.deepEqual(observed, receipt);
});

test("native accessibility qualification rejects wrong identities and unnamed controls", () => {
  const wrongIdentity = passingReceipt("win32", [999]);
  assert.throws(
    () => validateNativeAccessibilityReceipt(wrongIdentity, "win32", [101]),
    /wrong process identity/
  );

  const unnamed = { ...passingReceipt("linux", [202]), unnamedInteractiveCount: 1 };
  assert.throws(
    () => validateNativeAccessibilityReceipt(unnamed, "linux", [202]),
    /unnamed interactive controls/
  );
});

test("native accessibility qualification fails closed on invalid inputs and probe errors", () => {
  assert.throws(
    () => nativeAccessibilityInvocation({ platform: "linux", processIds: [] }),
    /requires a process identity/
  );
  assert.throws(
    () => nativeAccessibilityInvocation({ platform: "darwin", processIds: [101] }),
    /unsupported on darwin/
  );
  assert.throws(
    () => qualifyNativeAccessibility({
      platform: "win32",
      processIds: [101],
      run: () => ({ status: 1, signal: null, stderr: "UIAutomation unavailable", stdout: "" })
    }),
    /UIAutomation unavailable/
  );
});
