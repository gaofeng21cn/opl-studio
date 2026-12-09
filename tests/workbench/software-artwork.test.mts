import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  genericSoftwareDarkIconUrl,
  genericSoftwareIconUrl,
  localSoftwareIconUrl,
  softwareArtworkById,
  softwareArtworkCatalogIds,
  softwareDarkArtworkById
} from "../../plugins/core/opl-studio-client/src/client/workbench/softwareArtworkRegistry.ts";
import { publicSoftwareIconUrl, SoftwareArtwork } from "../../plugins/core/opl-studio-client/src/client/workbench/SoftwareArtwork.tsx";

test("every managed OPL catalog and built-in plugin identity has bundled Liquid Glass light + dark WebP artwork", () => {
  assert.ok(softwareArtworkCatalogIds.length >= 32);
  assert.equal(new Set(softwareArtworkCatalogIds).size, softwareArtworkCatalogIds.length);
  for (const id of softwareArtworkCatalogIds) {
    const lightIcon = localSoftwareIconUrl(id, false);
    const darkIcon = localSoftwareIconUrl(id, true);
    assert.ok(lightIcon, `${id} must resolve to bundled light artwork`);
    assert.ok(darkIcon, `${id} must resolve to bundled dark artwork`);
    assert.match(lightIcon, /\.(?:webp|png)$/i, `${id} must use raster WebP/PNG artwork`);
    assert.match(darkIcon, /-dark\.(?:webp|png)$/i, `${id} must have a dedicated dark variant`);
  }
  assert.equal(new Set(softwareArtworkCatalogIds.map(id => softwareArtworkById[id])).size, softwareArtworkCatalogIds.length, "catalog entries should remain visually distinct in light mode");
  assert.equal(new Set(softwareArtworkCatalogIds.map(id => softwareDarkArtworkById[id])).size, softwareArtworkCatalogIds.length, "catalog entries should remain visually distinct in dark mode");
  assert.equal(localSoftwareIconUrl("glkvm-native"), undefined, "retired glkvm-native must not remain in active registry");
  assert.equal(localSoftwareIconUrl("opl-fleet-agent"), undefined, "retired opl-fleet-agent must not remain in active registry");
  assert.equal(localSoftwareIconUrl("billion-context"), undefined, "retired billion-context must not remain in active registry");
  assert.match(genericSoftwareIconUrl, /\.(?:webp|png)$/i);
  assert.match(genericSoftwareDarkIconUrl, /-dark\.(?:webp|png)$/i);
});

test("remote artwork accepts immutable PNG/WebP only", () => {
  const png = `https://raw.githubusercontent.com/owner/app/${"a".repeat(40)}/plugins/app/assets/icon.png`;
  const webp = `https://raw.githubusercontent.com/owner/app/${"a".repeat(40)}/plugins/app/assets/icon.webp`;
  assert.equal(publicSoftwareIconUrl(png), png);
  assert.equal(publicSoftwareIconUrl(webp), webp);
  for (const value of [
    png.replace(/\.png$/, ".svg"),
    png.replace("raw.githubusercontent.com", "example.com"),
    `${png}?token=secret`,
    "file:///private/icon.png"
  ]) assert.equal(publicSoftwareIconUrl(value), undefined);
  assert.equal(publicSoftwareIconUrl(png, true), undefined);
});

test("artwork rendering never falls back to initials or type SVG", () => {
  const managed = renderToStaticMarkup(createElement(SoftwareArtwork, { identity: "mas", label: "Med Auto Science", kind: "agent" }));
  const plugin = renderToStaticMarkup(createElement(SoftwareArtwork, { identity: "opl-media-preview", label: "Media Preview", kind: "extension" }));
  const unknown = renderToStaticMarkup(createElement(SoftwareArtwork, { identity: "pdf", label: "PDF", kind: "skill", iconUrl: "https://example.com/icon.svg" }));
  assert.match(managed, /data-artwork-source="bundled"/);
  assert.match(plugin, /data-artwork-source="bundled"/);
  assert.match(unknown, /data-artwork-source="generic"/);
  assert.match(managed, /<img[^>]+\.(?:webp|png)/);
  assert.match(unknown, /<img[^>]+\.(?:webp|png)/);
  assert.doesNotMatch(`${managed}${plugin}${unknown}`, /opl-package-initials|opl-package-type-icon|<svg/);
});
