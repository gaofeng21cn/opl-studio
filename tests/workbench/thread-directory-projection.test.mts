import { describe, expect, test } from "bun:test";
import { deriveThreadDirectory } from "../../plugins/core/opl-studio-client/src/client/workbench/workbenchModel";

describe("Codex thread directory projection", () => {
  test("keeps canonical projects while flattening temporary and managed scratch workspaces", () => {
    const groups = deriveThreadDirectory({
      data: [
        {
          id: "canonical",
          title: "Canonical project",
          workspace: "/Users/test/Documents/Codex/codex-temp-canonical",
          canonicalProjectId: "/Users/test/workspace/one-person-lab",
          isTemporaryWorkspace: true,
          updatedAt: 6
        },
        {
          id: "temporary",
          title: "Temporary conversation",
          workspace: "/Users/test/Documents/Codex/codex-temp-temporary",
          isTemporaryWorkspace: true,
          updatedAt: 5
        },
        {
          id: "managed-scratch",
          title: "Managed scratch conversation",
          workspace: "/Users/test/Library/Application Support/One Person Lab/opl-data/conversations/users/system/2026/08/09/codex-temp-managed",
          updatedAt: 4
        },
        {
          id: "codex-scratch",
          title: "Codex scratch conversation",
          workspace: "/Users/test/Documents/Codex/scratch",
          updatedAt: 3.5
        },
        {
          id: "projectless",
          title: "No workspace conversation",
          workspace: "",
          updatedAt: 3
        },
        {
          id: "normal-workspace",
          title: "Normal workspace",
          workspace: "/Users/test/workspace/opl-studio",
          updatedAt: 2
        }
      ]
    });

    expect(groups.map((group) => group.id)).toEqual([
      "project:/Users/test/workspace/one-person-lab",
      "workspace:/Users/test/workspace/opl-studio",
      "projectless"
    ]);
    expect(groups[0].label).toBe("one-person-lab");
    expect(groups[0].threads.map((thread) => thread.id)).toEqual(["canonical"]);
    expect(groups[1].label).toBe("opl-studio");
    expect(groups[2].workspace).toBeUndefined();
    expect(groups[2].threads.map((thread) => thread.id)).toEqual([
      "temporary",
      "managed-scratch",
      "codex-scratch",
      "projectless"
    ]);
  });

  test("rolls child subdirectories into project roots and filters scratch/container paths to projectless", () => {
    const groups = deriveThreadDirectory({
      data: [
        {
          id: "studio-pkg",
          title: "Edit host-kit",
          workspace: "/Users/test/workspace/opl-studio/packages/host-kit",
          updatedAt: 10
        },
        {
          id: "studio-root",
          title: "Build desktop",
          workspace: "/Users/test/workspace/opl-studio",
          canonicalProjectId: "/Users/test/workspace/opl-studio",
          updatedAt: 9
        },
        {
          id: "video-s3",
          title: "Season 3 ep 1",
          workspace: "/Users/test/科普视频/第03季/ep01",
          updatedAt: 8
        },
        {
          id: "video-s4",
          title: "Season 4 ep 2",
          workspace: "/Users/test/科普视频/第04季/ep02",
          updatedAt: 7
        },
        {
          id: "scratch-ws",
          title: "Scratch run",
          workspace: "/Users/test/workspace/scratch_workspace/sub",
          updatedAt: 6
        },
        {
          id: "codex-home",
          title: "Codex folder run",
          workspace: "/Users/test/Codex/task-1",
          updatedAt: 5
        },
        {
          id: "bare-home",
          title: "Home chat",
          workspace: "/Users/test",
          updatedAt: 4
        }
      ]
    });

    expect(groups.map((group) => ({
      id: group.id,
      label: group.label,
      workspace: group.workspace,
      threadIds: group.threads.map((thread) => thread.id)
    }))).toEqual([
      {
        id: "project:/Users/test/workspace/opl-studio",
        label: "opl-studio",
        workspace: "/Users/test/workspace/opl-studio",
        threadIds: ["studio-pkg", "studio-root"]
      },
      {
        id: "workspace:/Users/test/科普视频",
        label: "科普视频",
        workspace: "/Users/test/科普视频",
        threadIds: ["video-s3", "video-s4"]
      },
      {
        id: "projectless",
        label: "No project",
        workspace: undefined,
        threadIds: ["scratch-ws", "codex-home", "bare-home"]
      }
    ]);
  });

  test("persists saved workspaces with zero threads and applies user thread-project overrides", () => {
    const groups = deriveThreadDirectory(
      {
        data: [
          {
            id: "free-chat",
            title: "Free chat promoted to project",
            workspace: "/Users/test/Documents/Codex/codex-temp-1",
            isTemporaryWorkspace: true,
            updatedAt: 10
          },
          {
            id: "bound-chat",
            title: "Project chat detached to recent",
            workspace: "/Users/test/workspace/opl-netfleet",
            canonicalProjectId: "/Users/test/workspace/opl-netfleet",
            updatedAt: 9
          }
        ]
      },
      {
        savedWorkspaces: ["/Users/test/workspace/empty-lab", "/Users/test/workspace/opl-studio"],
        threadProjectOverrides: {
          "free-chat": "/Users/test/workspace/opl-studio",
          "bound-chat": "__projectless__"
        }
      }
    );

    expect(groups.map((group) => ({
      id: group.id,
      threads: group.threads.map((thread) => thread.id)
    }))).toEqual([
      { id: "workspace:/Users/test/workspace/opl-studio", threads: ["free-chat"] },
      { id: "workspace:/Users/test/workspace/empty-lab", threads: [] },
      { id: "projectless", threads: ["bound-chat"] }
    ]);
  });
});
