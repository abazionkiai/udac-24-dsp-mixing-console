"use client";
/**
 * FIXED FRAME — the console screen.
 *
 * The entire console is rendered on a fixed 1600×900 design canvas (the size
 * the panels, strips and racks were designed for) that is uniformly scaled to
 * fit whatever window it is shown in — the classic fixed-screen technique used
 * by mixing-console surfaces, kiosks and video walls:
 *
 *   · the screen NEVER scrolls (no up/down, no left/right);
 *   · every component keeps its designed size and position — the whole
 *     surface scales as one, exactly like a physical console display;
 *   · mismatched window aspects get neutral rack-panel letterboxing;
 *   · the canvas lives inside an iframe so every responsive breakpoint
 *     (sm/md/lg/xl/2xl) always resolves against the DESIGN width — the layout
 *     inside the frame is identical on every screen, big or small.
 *
 * The inner app (/?console=1) locks its own chrome (top bar / nav rail /
 * footer) and keeps the workspace pane within the canvas — no page scroll
 * there either. Deep engineering pages scroll only inside their own panel
 * zone, never the screen.
 */
import { useEffect, useRef, useState } from "react";

const DESIGN_W = 1600;
const DESIGN_H = 900;

export default function FixedFrame({
  onSurfaceReady,
  forwardedParams = "",
}: {
  onSurfaceReady?: () => void;
  /** machine deployment params (hub / lanip / webport) — carried into the iframe */
  forwardedParams?: string;
}) {
  const [scale, setScale] = useState<number | null>(null);
  const rafRef = useRef(0);

  useEffect(() => {
    const update = () => {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = requestAnimationFrame(() => {
        const s = Math.min(window.innerWidth / DESIGN_W, window.innerHeight / DESIGN_H);
        setScale(Math.max(0.2, s));
      });
    };
    update();
    window.addEventListener("resize", update);
    return () => {
      window.removeEventListener("resize", update);
      cancelAnimationFrame(rafRef.current);
    };
  }, []);

  return (
    <div className="fixed inset-0 overflow-hidden console-root flex items-center justify-center">
      {/* letterbox rails — neutral rack panels around the console screen */}
      <div
        aria-hidden="true"
        className="absolute inset-0"
        style={{
          background:
            "repeating-linear-gradient(90deg, rgba(255,255,255,0.012) 0px, rgba(255,255,255,0.012) 1px, transparent 1px, transparent 14px), #05070a",
        }}
      />
      <div
        style={{
          width: DESIGN_W,
          height: DESIGN_H,
          transform: scale != null ? `scale(${scale})` : "scale(1)",
          transformOrigin: "center center",
          opacity: scale != null ? 1 : 0,
          transition: "opacity 120ms ease-out",
        }}
        className="relative shrink-0 overflow-hidden rounded-md"
      >
        <iframe
          id="console-surface"
          src={`/?console=1${forwardedParams ? `&${forwardedParams}` : ""}`}
          title="UDAC console surface"
          width={DESIGN_W}
          height={DESIGN_H}
          allow="microphone; camera; autoplay; midi; encrypted-media; clipboard-read; clipboard-write; display-capture"
          className="block border-0 bg-[#0b0d11]"
          onLoad={() => onSurfaceReady?.()}
        />
      </div>
    </div>
  );
}
