"use client";

import { useRef, useState } from "react";
import {
  SIGNATURE_HEIGHT as HEIGHT,
  MIN_SIGNATURE_LENGTH,
  visibleStrokeLength,
  SIGNATURE_WIDTH as WIDTH,
} from "@/lib/jobs/signature";

const clamp = (v: number, max: number) => Math.min(max, Math.max(0, v));

/** Stidata (M/L) ud fra streger; afrundet så strengen holder sig lille. */
export function strokesToPath(strokes: Array<Array<[number, number]>>): string {
  return strokes
    .filter((s) => s.length > 0)
    .map((stroke) =>
      stroke
        .map(
          ([x, y], i) =>
            `${i === 0 ? "M" : "L"} ${Math.round(x)} ${Math.round(y)}`,
        )
        .join(" "),
    )
    .join(" ");
}

/**
 * Underskrift med fingeren eller musen. Returnerer SVG-stidata (kun M/L og
 * tal), som serveren validerer og gemmer (src/lib/jobs/signature.ts).
 */
export function SignaturePad({
  label,
  clearLabel,
  onChange,
}: {
  label: string;
  clearLabel: string;
  onChange: (path: string | null) => void;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [strokes, setStrokes] = useState<Array<Array<[number, number]>>>([]);
  const drawing = useRef(false);

  const point = (e: React.PointerEvent): [number, number] => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return [0, 0];
    // Fingeren kan glide ud over kanten (pointer capture): punktet holdes
    // inde i feltet, som serveren kræver (src/lib/jobs/signature.ts).
    return [
      clamp(((e.clientX - rect.left) / rect.width) * WIDTH, WIDTH),
      clamp(((e.clientY - rect.top) / rect.height) * HEIGHT, HEIGHT),
    ];
  };

  const update = (next: Array<Array<[number, number]>>) => {
    setStrokes(next);
    // Kun en synlig streg tæller: enkelttryk giver ingen underskrift
    const path = strokesToPath(next);
    onChange(visibleStrokeLength(path) >= MIN_SIGNATURE_LENGTH ? path : null);
  };

  return (
    <div>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="img"
        aria-label={label}
        className="h-40 w-full touch-none rounded-lg border border-dashed border-gray-300 bg-white sm:h-48 dark:border-gray-600"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          drawing.current = true;
          update([...strokes, [point(e)]]);
        }}
        onPointerMove={(e) => {
          if (!drawing.current) return;
          const next = strokes.slice();
          const last = next[next.length - 1] ?? [];
          next[next.length - 1] = [...last, point(e)];
          update(next);
        }}
        onPointerUp={() => {
          drawing.current = false;
        }}
        onPointerCancel={() => {
          drawing.current = false;
        }}
      >
        <line
          x1="30"
          y1="160"
          x2="570"
          y2="160"
          stroke="#d1d5db"
          strokeWidth="2"
        />
        <path
          d={strokesToPath(strokes) || "M 0 0"}
          fill="none"
          stroke="#111827"
          strokeWidth="3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <button
        type="button"
        onClick={() => update([])}
        className="mt-1 min-h-11 text-sm text-gray-600 hover:underline sm:min-h-8 dark:text-gray-400"
      >
        {clearLabel}
      </button>
    </div>
  );
}

/** Viser en gemt underskrift. */
export function SignatureImage({
  path,
  label,
}: {
  path: string;
  label: string;
}) {
  return (
    <svg
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      role="img"
      aria-label={label}
      className="h-20 w-60 rounded border border-gray-200 bg-white dark:border-gray-700"
    >
      <path
        d={path}
        fill="none"
        stroke="#111827"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
