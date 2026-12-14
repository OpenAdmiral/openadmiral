import { useLogoShape } from "../lib/logo";

/**
 * A website's logo as a project's mark. One that fills its square (an app icon) fills the
 * tile to the edges, on its own background; a shape on transparency sits on white.
 */
export function LogoTile({ src, size, ring }: { src: string; size: number; ring: string }) {
  const shape = useLogoShape(src);
  const tile = shape?.kind === "tile";
  return (
    <span
      className="grid shrink-0 place-items-center overflow-hidden"
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.32),
        padding: tile ? 0 : Math.max(2, size * 0.14),
        background: tile ? shape.edge : "#ffffff",
        boxShadow: tile ? "0 1px 2px rgb(0 0 0 / 0.2)" : `0 0 0 1px color-mix(in srgb, ${ring} 45%, transparent), 0 1px 2px rgb(0 0 0 / 0.2)`,
      }}
    >
      {/* A tile's own rounded corners are a little tighter than ours: scaled up a touch, they fall outside. */}
      <img src={src} alt="" draggable={false} className="size-full object-cover" style={tile ? { transform: "scale(1.08)" } : undefined} />
    </span>
  );
}
