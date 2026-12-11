import type { ScreenContextImage } from "../../types/electron";

/**
 * A request's screenshots in content-part order: each image is preceded by
 * its short label (for example "Screen when dictation started") as a text
 * part, so the model can tell the screenshots apart. Providers map these to
 * their own part shapes.
 */
export type ScreenPart =
  { kind: "text"; text: string } | { kind: "image"; mediaType: string; data: string };

export function screenParts(images: ScreenContextImage[] | undefined | null): ScreenPart[] {
  const parts: ScreenPart[] = [];
  for (const image of images ?? []) {
    if (!image?.data || !image.mediaType) continue;
    if (image.label) parts.push({ kind: "text", text: `[${image.label}]` });
    parts.push({ kind: "image", mediaType: image.mediaType, data: image.data });
  }
  return parts;
}

export function hasScreenImages(images: ScreenContextImage[] | undefined | null): boolean {
  return screenParts(images).some((part) => part.kind === "image");
}

export function imageDataUrl(part: { mediaType: string; data: string }): string {
  return `data:${part.mediaType};base64,${part.data}`;
}
