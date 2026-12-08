# Software center artwork

These Retina `256×256` Liquid Glass WebP pairs (`<slug>.webp` + `<slug>-dark.webp`)
are bundled into the OPL Studio renderer and selected by the stable software
`packageId` or native `productId` in
`plugins/core/opl-studio-client/src/client/workbench/softwareArtworkRegistry.ts`.

- First-party OPL products and built-in/external Studio DSH extensions use
  dedicated Light and Dark Liquid Glass WebP artwork.
- The OPL Framework (`opl-framework`) uses its dedicated One Person Lab base
  mark, distinct from user-facing applications and generic extensions.
- A private source never needs to expose an icon URL: the bundled mapping is
  used before any network asset.
- Unknown external plugins and runtime dependencies use `software-generic.webp`
  (`software-generic-dark.webp` in dark appearance).

The registry intentionally has no initials, type SVG, or remote SVG fallback.
