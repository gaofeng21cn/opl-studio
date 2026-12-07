import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { access, mkdir, mkdtemp, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { bootOplStudioHost } from "./dsh/host.mjs";
import { createThreadWorkspaceService } from "../../plugins/core/opl-host-core/src/thread-workspace-service.mjs";
import { createWorkspacePreviewService } from "../../plugins/core/opl-host-core/src/workspace-preview-service.mjs";

const scope = "thread:preview";
const previewPlugin = "@deepseek-ai/dsh-client-ui-sidebar-documentpreview";
const enginePackage = "@deepseek-ai/libreoffice-kit-darwin-arm64";
const engineManifest = new URL(`../../node_modules/${enginePackage}/package.json`, import.meta.url);
const engineExists = await access(engineManifest).then(() => true, () => false);

async function temporary(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "opl-preview-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

function workspace(root) {
  return createThreadWorkspaceService({ threads: { readThread: async () => ({ workspace: root }) } });
}

async function boot(t, root, officePreviewFetch) {
  const transport = {
    on() {}, off() {}, createChannelCallbackAdapter: () => null,
    async listModels() { return { data: [] }; }, async start() {}, async stop() {}
  };
  const env = { ...process.env, OPL_MIRROR_BASE_URL: "https://dl.medopl.com" };
  const host = await bootOplStudioHost({
    dshHome: path.join(root, "home"), workspaceRoot: root, threadWorkspace: workspace(root),
    transport, officePreviewFetch, env,
    opl: Object.fromEntries(["readState", "readInitialize", "readFullDrilldown", "readDomainDetailView", "readContribution", "executeAction"]
      .map(name => [name, async () => ({})]))
  });
  t.after(() => host.core.close());
  return host.core;
}

test("DSH client graph serves the official lazy bundles and the OPL media extension", async t => {
  const root = await temporary(t);
  const core = await boot(t, root);
  const graph = core.readClientModuleGraph();
  const entry = graph.entries.find(row => row.id === previewPlugin);
  assert.ok(entry);
  assert.ok(graph.entries.some(row => row.id === "@gaofeng21cn/opl-media-preview"));
  for (const name of ["excel", "pdf", "frontmatter-fields"]) {
    const url = `/plugins/${previewPlugin}/client.${name}.js?rev=${entry.rev}`;
    const bundle = await core.readClientModuleBundle({ url, method: "GET" });
    assert.equal(bundle.status, 200, url);
    const bytes = Buffer.from(bundle.body, "base64");
    assert.ok(bytes.length > 100_000);
    assert.ok(bytes.includes(Buffer.from("__ModuleLoader__")));
  }
});

test("workspace preview pages text and authorizes bytes, base-file paths and regular files", async t => {
  const root = await temporary(t);
  await mkdir(path.join(root, "pages"));
  await writeFile(path.join(root, "pages/index.html"), "one\r\n二\nthree");
  await writeFile(path.join(root, "pages/style.css"), ".body {}");
  await writeFile(path.join(root, "book.xlsx"), Buffer.from([80, 75, 0, 1]));
  await writeFile(path.join(root, "invalid.txt"), Buffer.from([0xff]));
  await symlink("book.xlsx", path.join(root, "link.xlsx"));
  const service = createWorkspacePreviewService({ threadWorkspace: workspace(root) });
  const file = { sessionId: scope, path: "pages/index.html" };
  const page = await service.readTextPage({ ...file, range: { offset: 2, limit: 1 } });
  assert.deepEqual([page.text, page.lines, page.offset, page.eof], ["二", 1, 2, false]);
  assert.equal((await service.readTextPage({ ...file, range: { offset: 3 } })).eof, true);
  assert.equal((await service.stat(file)).version, page.version);
  const resource = await service.readBytes({ sessionId: scope, path: "style.css", baseFile: "pages/index.html" });
  assert.equal(Buffer.from(resource.data, "base64").toString(), ".body {}");
  assert.equal((await service.readBytes({ sessionId: scope, path: "book.xlsx" })).bytes, 4);
  await assert.rejects(service.readBytes({ sessionId: scope, path: "book.xlsx", range: { offset: 5 } }), { code: "workspace-file/outside-workspace" });
  for (const [path, code] of [
    ["../../outside", "workspace-file/outside-workspace"], ["link.xlsx", "workspace-file/not-regular-file"],
    ["pages", "workspace-file/not-regular-file"], ["missing", "workspace-file/not-found"]
  ]) {
    await assert.rejects(service.stat({ sessionId: scope, path }), { code });
  }
  await assert.rejects(service.readTextPage({ sessionId: scope, path: "invalid.txt" }), { code: "workspace-file/not-text" });
});

test("macOS arm64 Office engine installs from a verified local mirror and hot-converts a real DOCX", {
  skip: !engineExists || process.platform !== "darwin" || process.arch !== "arm64", timeout: 180_000
}, async t => {
  const root = await temporary(t);
  const docx = path.join(root, "sample.docx");
  const target = path.dirname(engineManifest.pathname);
  const tarball = path.join(root, "office.tgz");
  const staging = path.join(root, "pack");
  await mkdir(staging);
  await symlink(target, path.join(staging, "package"));
  execFileSync("tar", ["-chzf", tarball, "-C", staging, "package"]);
  const hash = createHash("sha512");
  for await (const chunk of createReadStream(tarball)) hash.update(chunk);
  const integrity = `sha512-${hash.digest("base64")}`;
  const fixtures = {
    "[Content_Types].xml": '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    "_rels/.rels": '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    "word/document.xml": '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>OPL Office preview</w:t></w:r></w:p><w:sectPr/></w:body></w:document>'
  };
  for (const [name, text] of Object.entries(fixtures)) {
    const file = path.join(staging, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, text);
  }
  execFileSync("zip", ["-q", docx, ...Object.keys(fixtures)], { cwd: staging });
  const urls = [];
  const core = await boot(t, root, async (url) => {
    urls.push(url);
    if (url === `https://registry.npmjs.org/${enginePackage}/0.2.4`) {
      return Response.json({ dist: { integrity, tarball: "https://registry.npmjs.org/engine.tgz" } });
    }
    if (url.startsWith("https://dl.medopl.com/npm-tarballs/")) {
      return new Response(Readable.toWeb(createReadStream(tarball)));
    }
    throw new Error(`Unexpected network call: ${url}`);
  });
  const request = { sessionId: scope, path: "sample.docx" };
  const status = () => core.invoke("readOfficePreviewEngineStatus", {});
  const render = () => core.invoke("renderWorkspaceOfficePreview", request);
  const manage = operation => core.invoke("manageDshPlugin", { pluginId: "libreoffice-kit", operation });
  const before = await status();
  assert.equal(before.engineState, "not_installed");
  const catalog = await core.invoke("readDshPluginCatalog", {});
  const entry = catalog.entries.find(row => row.pluginId === "libreoffice-kit");
  assert.equal(entry.installed, false);
  assert.equal(entry.requiresRestartOnMutate, false);
  assert.equal((await render()).error.details.engineState, "not_installed");
  await manage("install");
  assert.equal(urls.length, 2);
  const installed = await status();
  assert.equal(installed.engineState, "enabled");
  assert.notEqual(installed.generation, before.generation);
  const result = await render();
  assert.equal(result.ok, true, JSON.stringify(result));
  const pdf = Buffer.from(result.value.data, "base64");
  assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
  assert.equal(result.value.generation, installed.generation);
  await manage("disable");
  assert.equal((await render()).error.details.engineState, "disabled");
  await manage("enable");
  assert.equal((await render()).ok, true);
  await manage("remove");
  assert.equal((await status()).engineState, "not_installed");
  assert.notEqual((await status()).generation, installed.generation);
  await assert.rejects(access(path.join(root, "home/extensions/libreoffice-kit")), { code: "ENOENT" });
  t.diagnostic(`Verified mirror tarball: ${(await stat(tarball)).size} bytes. Rendered PDF: ${pdf.length} bytes.`);
});
