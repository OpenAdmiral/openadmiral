import { useEffect, useState } from "react";

/**
 * How a project's logo (a website's icon) is shaped: a "tile" fills its square to the edges
 * (an app icon such as an apple-touch-icon, maybe with rounded corners), so it is shown
 * full size and its own background is the background; a "glyph" is a shape on
 * transparency, shown on white with a margin. `edge` is the tile's color at its edges.
 */
export type LogoShape = { kind: "tile" | "glyph"; edge: string };

const cache = new Map<string, Promise<LogoShape>>();

const load = (src: string) =>
  new Promise<HTMLImageElement>((ok, fail) => {
    const img = new Image();
    img.onload = () => ok(img);
    img.onerror = fail;
    img.src = src;
  });

/** Reads the logo's edges: opaque at the middle of all four sides means a tile. */
export function logoShape(src: string): Promise<LogoShape> {
  let p = cache.get(src);
  if (!p) {
    p = load(src)
      .then((img) => {
        const n = 64;
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = n;
        const c = canvas.getContext("2d", { willReadFrequently: true })!;
        c.drawImage(img, 0, 0, n, n);
        const d = c.getImageData(0, 0, n, n).data;
        const at = (x: number, y: number) => d.slice((y * n + x) * 4, (y * n + x) * 4 + 4);
        const k = 2;
        const sides = [at(n >> 1, k), at(n >> 1, n - 1 - k), at(k, n >> 1), at(n - 1 - k, n >> 1)];
        const tile = sides.every((s) => s[3] > 200);
        const [r, g, b] = [0, 1, 2].map((i) => Math.round(sides.reduce((sum, s) => sum + s[i], 0) / sides.length));
        return { kind: tile ? "tile" : "glyph", edge: `rgb(${r}, ${g}, ${b})` } as LogoShape;
      })
      .catch(() => ({ kind: "glyph", edge: "rgb(255, 255, 255)" }) as LogoShape);
    cache.set(src, p);
  }
  return p;
}

/** The logo's shape once read (undefined meanwhile, or without a logo). */
export function useLogoShape(src: string | null | undefined): LogoShape | undefined {
  const [shape, setShape] = useState<{ src: string; shape: LogoShape }>();
  useEffect(() => {
    if (!src) return;
    let live = true;
    void logoShape(src).then((s) => live && setShape({ src, shape: s }));
    return () => {
      live = false;
    };
  }, [src]);
  return src && shape?.src === src ? shape.shape : undefined;
}
