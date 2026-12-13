import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef } from "react";
import type { Project } from "./projects";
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
 * A project's Dock icon, 512 px: its logo (on white) or its initial (on its color), in the
 * shape of a macOS icon, with OpenAdmiral's icon in the bottom right corner so it reads as
 * part of OpenAdmiral.
 */
export async function drawDockIcon(p: Pick<Project, "name" | "color" | "icon">): Promise<Uint8Array> {
  const S = 512;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = S;
  const c = canvas.getContext("2d")!;
  const color = resolve(p.color ?? projectColor(p.name));
  // The macOS icon grid: an 824/1024 square with rounded corners, a soft shadow.
  const inset = 50, size = S - inset * 2, r = size * 0.225;
  c.save();
  c.shadowColor = "rgba(0,0,0,0.28)";
  c.shadowBlur = 18;
  c.shadowOffsetY = 8;
  roundRect(c, inset, inset, size, size, r);
  if (p.icon) {
    c.fillStyle = "#ffffff";
  } else {
    const g = c.createLinearGradient(inset, inset, inset + size, inset + size);
    g.addColorStop(0, shade(color, 0.22));
    g.addColorStop(1, shade(color, -0.22));
    c.fillStyle = g;
  }
  c.fill();
  c.restore();
  if (!p.icon) {
    // A light sheen over the color, as macOS icons have.
    c.save();
    roundRect(c, inset, inset, size, size, r);
    c.clip();
    const sheen = c.createLinearGradient(0, inset, 0, inset + size);
    sheen.addColorStop(0, "rgba(255,255,255,0.22)");
    sheen.addColorStop(0.5, "rgba(255,255,255,0)");
    sheen.addColorStop(1, "rgba(0,0,0,0.18)");
    c.fillStyle = sheen;
    c.fillRect(inset, inset, size, size);
    c.restore();
  }
  if (p.icon) {
    try {
      const img = await load(p.icon);
      const box = size * 0.62;
      const k = Math.min(box / img.width, box / img.height);
      const w = img.width * k, h = img.height * k;
      c.drawImage(img, S / 2 - w / 2, S / 2 - h / 2 - 8, w, h);
    } catch {
      /* the initial below would be on white: leave it blank rather than unreadable */
    }
  } else {
    const letters = p.name.trim().split(/[\s\-_]+/).filter(Boolean);
    const text = (letters.length > 1 ? letters[0][0] + letters[1][0] : (letters[0] ?? "·").slice(0, 2)).toUpperCase();
    c.fillStyle = "#ffffff";
    c.font = `700 ${text.length > 1 ? 172 : 210}px -apple-system, "SF Pro Display", system-ui, sans-serif`;
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.shadowColor = "rgba(0,0,0,0.18)";
    c.shadowBlur = 6;
    c.fillText(text, S / 2, S / 2 - 6);
    c.shadowBlur = 0;
  }
  // OpenAdmiral's mark: its icon, small, at the bottom right.
  try {
    const mark = await load("/icon.png");
    const m = 176, x = S - inset - m + 34, y = S - inset - m + 34;
    c.save();
    c.shadowColor = "rgba(0,0,0,0.35)";
    c.shadowBlur = 14;
    c.shadowOffsetY = 4;
    c.drawImage(mark, x, y, m, m);
    c.restore();
  } catch {
    /* without the mark */
  }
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
