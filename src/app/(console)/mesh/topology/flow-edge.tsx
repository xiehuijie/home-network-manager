"use client";

import { BaseEdge, EdgeLabelRenderer, getBezierPath, type EdgeProps } from "@xyflow/react";
import { useState } from "react";

import { EDGE_STATUS_COLORS, EDGE_STATUS_PILL_CLASS, type TopologyFlowEdge } from "./types";

export function FlowEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
}: EdgeProps<TopologyFlowEdge>) {
  const [hovered, setHovered] = useState(false);
  const edge = data?.edge;
  if (!edge) return null;

  const [edgePath, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
    curvature: 0.24,
  });

  const dimmed = Boolean(data?.dimmed);
  const highlighted = Boolean(data?.highlighted);
  const selected = Boolean(data?.selected);
  const isSite = edge.kind === "site-link";
  const color = EDGE_STATUS_COLORS[edge.status];
  const strokeWidth = highlighted || selected ? (isSite ? 2.2 : 3) : isSite ? 1.4 : 2.2;
  const baseDash =
    edge.status === "idle" || edge.status === "error" ? "5 5" : isSite ? "2 6" : undefined;
  const animated = (edge.status === "ok" || edge.status === "testing") && !dimmed;
  const showLabel = !dimmed && (highlighted || selected || hovered);

  return (
    <g onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}>
      <BaseEdge
        id={id}
        path={edgePath}
        interactionWidth={20}
        style={{
          stroke: color,
          strokeWidth,
          strokeDasharray: baseDash,
          opacity: dimmed ? 0.14 : isSite ? 0.55 : 0.92,
          transition: "opacity 180ms ease, stroke-width 180ms ease",
        }}
        markerEnd={dimmed ? undefined : `url(#topo-arrow-${edge.status})`}
      />
      {animated ? (
        <path
          d={edgePath}
          fill="none"
          className="topology-edge-flow"
          style={{
            stroke: color,
            strokeWidth: highlighted || selected ? 3.2 : 2.4,
            strokeDasharray: "0.5 9.5",
            strokeLinecap: "round",
            opacity: 0.95,
            pointerEvents: "none",
            animationDuration: edge.status === "testing" ? "0.6s" : "1.1s",
          }}
        />
      ) : null}
      {showLabel && edge.primaryLabel ? (
        <EdgeLabelRenderer>
          <div
            style={{
              position: "absolute",
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
              pointerEvents: "none",
              zIndex: selected || highlighted ? 20 : 10,
            }}
            className={`nodrag nopan rounded-full border px-2.5 py-0.5 text-center font-mono text-[10px] leading-tight shadow-sm backdrop-blur-md transition-transform ${EDGE_STATUS_PILL_CLASS[edge.status]} ${selected ? "scale-105 shadow-md" : ""}`}
          >
            <div className="font-semibold whitespace-nowrap">{edge.primaryLabel}</div>
            {edge.secondaryLabel ? (
              <div className="mt-0.5 text-[9px] whitespace-nowrap opacity-80">
                {edge.secondaryLabel}
              </div>
            ) : null}
          </div>
        </EdgeLabelRenderer>
      ) : null}
    </g>
  );
}
