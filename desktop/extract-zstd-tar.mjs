import { spawn } from "node:child_process";
import fs from "node:fs";
import { pipeline } from "node:stream/promises";
import { createZstdDecompress } from "node:zlib";

export async function extractZstdTar(archivePath, targetDir, { tarCommand = "tar" } = {}) {
  await fs.promises.mkdir(targetDir, { recursive: true });
  const tarChild = spawn(tarCommand, ["-xf", "-", "-C", targetDir], { stdio: ["pipe", "ignore", "pipe"] });
  let stderr = "";
  tarChild.stderr.setEncoding("utf8");
  tarChild.stderr.on("data", (chunk) => { stderr += chunk; });
  const exitPromise = new Promise((resolve, reject) => {
    tarChild.once("error", reject);
    tarChild.once("close", (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`Zstandard tar extraction failed (${signal ?? `exit ${code}`}): ${stderr.trim() || "corrupt archive"}`));
    });
  });
  const ignoreStdinError = () => {};
  tarChild.stdin.on("error", ignoreStdinError);
  const decode = new AbortController();
  const extraction = pipeline(fs.createReadStream(archivePath), createZstdDecompress(), async (chunks) => {
    // Tar can finish at its end marker before all padded blocks have been
    // decoded. Drain the full input so a corrupt compressed frame still fails.
    let tarReading = true;
    for await (const chunk of chunks) {
      if (!tarReading) continue;
      try {
        await new Promise((resolve, reject) => {
          tarChild.stdin.write(chunk, (error) => {
            if (error) reject(error);
            else resolve();
          });
        });
      } catch (error) {
        if (error.code !== "EPIPE" && error.code !== "ERR_STREAM_DESTROYED") throw error;
        tarReading = false;
      }
    }
    if (tarReading) tarChild.stdin.end();
  }, { signal: decode.signal });
  try {
    await Promise.all([exitPromise, extraction]);
  } catch (error) {
    decode.abort();
    if (tarChild.exitCode === null && tarChild.signalCode === null) {
      tarChild.kill("SIGKILL");
    }
    await Promise.allSettled([exitPromise, extraction]);
    throw error;
  } finally {
    tarChild.stdin.off("error", ignoreStdinError);
  }
}
