"use client";

import { formatPaise } from "@/lib/redesign/format";
import { cx } from "@/components/rider-v2/ui";

export function BarChart({
  data,
  height = 148,
  highlightLast = true,
}: {
  data: { label: string; value: number }[];
  height?: number;
  highlightLast?: boolean;
}) {
  const max = Math.max(1, ...data.map((point) => point.value));
  const sparse = data.length > 14;

  return (
    <div>
      <div className="flex items-end gap-[3px]" style={{ height }}>
        {data.map((point, index) => {
          const ratio = point.value / max;
          const barHeight = point.value > 0 ? Math.max(5, Math.round(ratio * 100)) : 2;
          const isLast = index === data.length - 1;
          const highlight = highlightLast && isLast;
          return (
            <div
              key={`${point.label}-${index}`}
              className="group flex h-full flex-1 items-end"
              title={`${point.label}: ${formatPaise(point.value)}`}
            >
              <div
                className={cx(
                  "w-full animate-grow rounded-t-[5px] transition-colors",
                  highlight ? "bg-brand" : point.value > 0 ? "bg-brand/30 group-hover:bg-brand/50" : "bg-line",
                )}
                style={{ height: `${barHeight}%`, transformOrigin: "bottom" }}
              />
            </div>
          );
        })}
      </div>
      <div className="mt-2 flex gap-[3px]" aria-hidden="true">
        {data.map((point, index) => (
          <span
            key={`${point.label}-label-${index}`}
            className={cx(
              "flex-1 text-center text-[9px] font-medium text-ink-muted",
              sparse && index % 5 !== 0 && index !== data.length - 1 ? "opacity-0" : "",
            )}
          >
            {point.label}
          </span>
        ))}
      </div>
    </div>
  );
}

export function MiniBars({
  data,
  className,
}: {
  data: { label: string; value: number }[];
  className?: string;
}) {
  const max = Math.max(1, ...data.map((point) => point.value));
  return (
    <div className={cx("flex h-12 items-end gap-1.5", className)} aria-hidden="true">
      {data.map((point, index) => {
        const isLast = index === data.length - 1;
        return (
          <span
            key={`${point.label}-${index}`}
            title={`${point.label}: ${formatPaise(point.value)}`}
            className={cx(
              "flex-1 animate-grow rounded-full",
              isLast ? "bg-white" : "bg-white/35",
            )}
            style={{
              height: `${point.value > 0 ? Math.max(12, Math.round((point.value / max) * 100)) : 6}%`,
              transformOrigin: "bottom",
            }}
          />
        );
      })}
    </div>
  );
}
