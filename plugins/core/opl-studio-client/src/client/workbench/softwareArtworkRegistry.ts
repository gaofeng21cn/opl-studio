// Product artwork is generated from the OPL Liquid Glass Retina WebP asset set (light + dark).
export {
  softwareArtworkById,
  softwareDarkArtworkById,
  softwareArtworkCatalogIds,
  genericSoftwareIconUrl,
  genericSoftwareDarkIconUrl
} from "../generated/softwareArtwork.generated";
import { softwareArtworkById, softwareDarkArtworkById } from "../generated/softwareArtwork.generated";

export function localSoftwareIconUrl(identity: string, dark = false): string | undefined {
  const key = identity.trim();
  return dark ? (softwareDarkArtworkById[key] ?? softwareArtworkById[key]) : softwareArtworkById[key];
}
