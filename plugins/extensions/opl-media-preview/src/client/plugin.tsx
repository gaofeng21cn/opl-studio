import { useEffect, useState, type SyntheticEvent } from "react";
import type { Context } from "@deepseek-ai/cordis";

const id = "@gaofeng21cn/opl-media-preview";
export const extensions = ["mp4", "m4v", "mov", "webm", "mp3", "wav", "m4a", "ogg", "flac"];
const mime: Record<string, string> = {
  mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime", webm: "video/webm",
  mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", ogg: "audio/ogg", flac: "audio/flac"
};

function MediaBody({ resourceAddress, content, useTabInfo }: {
  resourceAddress: string;
  content: { kind: string; data?: Uint8Array<ArrayBuffer> };
  useTabInfo(): { tab: { navigation: { params?: { startSeconds?: number; endSeconds?: number } } } };
}) {
  const { startSeconds, endSeconds } = useTabInfo().tab.navigation.params ?? {};
  const extension = resourceAddress.split(".").at(-1)?.toLowerCase() ?? "";
  const type = mime[extension];
  const bytes = content.kind === "bytes" ? content.data : undefined;
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (!bytes || !type) return;
    const next = URL.createObjectURL(new Blob([bytes], { type }));
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [bytes, type]);
  function seek(event: SyntheticEvent<HTMLMediaElement>) {
    if (Number.isFinite(startSeconds) && startSeconds! >= 0) {
      event.currentTarget.currentTime = Math.min(startSeconds!, event.currentTarget.duration);
    }
  }
  function stop(event: SyntheticEvent<HTMLMediaElement>) {
    const player = event.currentTarget;
    if (Number.isFinite(endSeconds) && endSeconds! >= 0 && player.currentTime >= endSeconds!) {
      player.pause();
      if (player.currentTime !== endSeconds) player.currentTime = endSeconds!;
    }
  }
  if (!url || !type) return null;
  const props = { src: url, controls: true, preload: "metadata", onLoadedMetadata: seek, onTimeUpdate: stop };
  return type.startsWith("video/")
    ? <video {...props} playsInline width={640} height={360} style={{ width: "100%", height: "auto", maxHeight: "100%" }} />
    : <audio {...props} style={{ width: "100%" }} />;
}

export const inject = ["slots", "locale", "documentPreviews"];

export function apply(ctx: Context) {
  const name = "sidebar.right.tab.document";
  const locale = ctx.get("locale") as unknown as { register: (namespace: string, dictionaries: Record<string, Record<string, string>>) => () => void; bind: (namespace: string) => (key: string) => string };
  const previews = ctx.get("documentPreviews") as { register(value: object): () => void };
  const slots = ctx.get("slots") as { inject(name: string, callback: () => () => void): () => void; register(spec: object, body: typeof MediaBody): () => void };
  ctx.effect(() => locale.register("oplMediaPreview", { zh: { title: "音视频" }, en: { title: "Audio and video" } }));
  ctx.effect(() => previews.register({
    id, extensions, binaryExtensions: extensions, priority: "extension", loading: "bytes-complete",
    title: () => locale.bind("oplMediaPreview")("title"), wrap: false
  }));
  ctx.effect(() => slots.inject(name, () => slots.register({ name, key: id }, MediaBody)));
}
