// Cap encoded bytes before passing data to a native decoder. Restrict this
// built-in route to local raster images without links or external resources.
const MAX_INLINE_IMAGE = 8 * 1024 * 1024;
const INLINE_IMAGE = /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/i;

export function inlineImageUri(url: unknown): string | undefined {
  return typeof url === "string" && url.length <= MAX_INLINE_IMAGE && INLINE_IMAGE.test(url) ? url : undefined;
}

/** Reserve the same frame for the pending, decoded and failed states. */
export function mediaAspectRatio(width?: number, height?: number): number {
  if (!width || !height || !Number.isFinite(width) || !Number.isFinite(height) || width < 0 || height < 0) return 1.5;
  return Math.min(4, Math.max(2 / 3, width / height));
}
