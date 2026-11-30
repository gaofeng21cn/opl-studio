export function requireLinuxArm64Image(imageInfos) {
  const imageInfo = Array.isArray(imageInfos) && imageInfos.length === 1 ? imageInfos[0] : undefined;
  if (imageInfo?.Os !== "linux" || imageInfo?.Architecture !== "arm64") {
    throw new Error("The Android runtime image must be linux/arm64.");
  }
  return imageInfo;
}
