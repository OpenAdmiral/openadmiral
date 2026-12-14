import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef } from "react";
import type { Project } from "./projects";
import { logoShape } from "./logo";
import { projectColor } from "./utils";

/** A CSS color (a variable too) as the browser resolves it, for drawing on a canvas. */
function resolve(color: string) {
  const el = document.createElement("span");
  el.style.color = color;
  document.body.appendChild(el);
  const out = getComputedStyle(el).color;
  el.remove();
  return out || "#6366f1";
}

/** `rgb(...)` mixed toward white (t > 0) or black (t < 0). */
function shade(rgb: string, t: number) {
  const [r, g, b] = (rgb.match(/[\d.]+/g) ?? ["99", "102", "241"]).map(Number);
  const to = t > 0 ? 255 : 0, k = Math.abs(t);
  const m = (v: number) => Math.round(v + (to - v) * k);
  return `rgb(${m(r)}, ${m(g)}, ${m(b)})`;
}

const load = (src: string) =>
  new Promise<HTMLImageElement>((ok, fail) => {
    const img = new Image();
    img.onload = () => ok(img);
    img.onerror = fail;
    img.src = src;
  });

function roundRect(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}

/**
 * A project's Dock icon, 512 px: OpenAdmiral's icon, cut on the diagonal. The top left half
 * is OpenAdmiral (its mark, centered in that half), the bottom right half the project: its
 * logo, full size on its own background, or its initials on its color.
 */
export async function drawDockIcon(p: Pick<Project, "name" | "color" | "icon">): Promise<Uint8Array> {
  const S = 512;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = S;
  const c = canvas.getContext("2d")!;
  const color = resolve(p.color ?? projectColor(p.name));
  // The macOS icon grid, as OpenAdmiral's own icon is drawn on it.
  const inset = 50, size = S - inset * 2, r = size * 0.225;
  const shape = () => roundRect(c, inset, inset, size, size, r);
  // Which side of the diagonal from the top right corner to the bottom left one.
  const half = (lower: boolean) => {
    c.beginPath();
    if (lower) {
      c.moveTo(S, 0);
      c.lineTo(S, S);
      c.lineTo(0, S);
    } else {
      c.moveTo(0, 0);
      c.lineTo(S, 0);
      c.lineTo(0, S);
    }
    c.closePath();
  };
  // The shape, with the soft shadow of a macOS icon, in OpenAdmiral's navy.
  c.save();
  c.shadowColor = "rgba(0,0,0,0.28)";
  c.shadowBlur = 18;
  c.shadowOffsetY = 8;
  shape();
  const navy = c.createLinearGradient(0, inset, 0, inset + size);
  navy.addColorStop(0, "#11204a");
  navy.addColorStop(1, "#070d22");
  c.fillStyle = navy;
  c.fill();
  c.restore();
  // OpenAdmiral's starburst (its small icon without the squircle), whole, in the top left half.
  try {
    const mark = await load("/dock-mark.svg");
    c.save();
    shape();
    c.clip();
    half(false);
    c.clip();
    // Its starburst (centered on the icon's 1024 grid, some 300 across from its middle),
    // on the middle of the circle that fits in the half.
    const k = 0.34, at = inset + size * (1 - Math.SQRT1_2) + 4;
    c.drawImage(mark, at - 512 * k, at - 512 * k, 1024 * k, 1024 * k);
    c.restore();
  } catch {
    /* the navy alone */
  }
  // The project's half.
  c.save();
  shape();
  c.clip();
  half(true);
  c.clip();
  const logo = p.icon ? await load(p.icon).catch(() => null) : null;
  const look = p.icon && logo ? await logoShape(p.icon) : null;
  if (logo && look) {
    c.fillStyle = look.kind === "tile" ? look.edge : "#ffffff";
    c.fillRect(0, 0, S, S);
    // In the middle of its half; a tile's own background runs on into the half's.
    const box = size * (look.kind === "tile" ? 0.62 : 0.4), cx = inset + size * Math.SQRT1_2 - 4;
    const f = look.kind === "tile" ? Math.max(box / logo.width, box / logo.height) : Math.min(box / logo.width, box / logo.height);
    const w = logo.width * f, h = logo.height * f;
    c.drawImage(logo, cx - w / 2, cx - h / 2, w, h);
  } else {
    const g = c.createLinearGradient(inset, inset, inset + size, inset + size);
    g.addColorStop(0.4, shade(color, 0.18));
    g.addColorStop(1, shade(color, -0.25));
    c.fillStyle = g;
    c.fillRect(0, 0, S, S);
    const words = p.name.trim().split(/[\s\-_]+/).filter(Boolean);
    const text = (words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? "·").slice(0, 2)).toUpperCase();
    c.fillStyle = "#ffffff";
    c.font = `700 ${text.length > 1 ? 104 : 124}px -apple-system, "SF Pro Display", system-ui, sans-serif`;
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.shadowColor = "rgba(0,0,0,0.2)";
    c.shadowBlur = 6;
    const cx = inset + size * Math.SQRT1_2 - 4;
    c.fillText(text, cx, cx + 4);
  }
  c.restore();
  // The cut: a thin light line, so the halves read as two.
  c.save();
  shape();
  c.clip();
  c.beginPath();
  c.moveTo(S, 0);
  c.lineTo(0, S);
  c.strokeStyle = "rgba(255,255,255,0.9)";
  c.lineWidth = 7;
  c.shadowColor = "rgba(0,0,0,0.3)";
  c.shadowBlur = 8;
  c.stroke();
  c.restore();
  const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, "image/png"));
  return new Uint8Array(blob ? await blob.arrayBuffer() : new ArrayBuffer(0));
}

/** Draws each project's Dock icon when its name, color or logo changes, and hands it to the backend (dock.rs). */
export function useDockIcons(projects: Project[]) {
  const done = useRef(new Map<string, string>());
  const key = projects.map((p) => `${p.id}\u0001${p.name}\u0001${p.color ?? ""}\u0001${p.icon?.length ?? 0}:${p.icon?.slice(-32) ?? ""}`).join("\u0002");
  useEffect(() => {
    let stop = false;
    void (async () => {
      for (const p of projects) {
        const k = `${p.name}\u0001${p.color ?? ""}\u0001${p.icon ?? ""}`;
        if (stop || done.current.get(p.id) === k) continue;
        try {
          const png = await drawDockIcon(p);
          if (stop || !png.length) continue;
          await invoke("dock_icon", { id: p.id, png: Array.from(png) });
          done.current.set(p.id, k);
        } catch {
          /* the next change tries again */
        }
      }
    })();
    return () => {
      stop = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
}
