"use client";

import "@xyflow/react/dist/style.css";

import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
} from "@xyflow/react";
import { useEffect, useMemo, useRef } from "react";

import { FlowEdge } from "./flow-edge";
import { RoamingFlowNode } from "./roaming-node";
import { SiteFlowNode } from "./site-node";
import { EDGE_STATUS_COLORS, type TopologyFlowEdge, type TopologyFlowNode } from "./types";

const NODE_TYPES = { siteNode: SiteFlowNode, roamingNode: RoamingFlowNode };
const EDGE_TYPES = { flowEdge: FlowEdge };

type TopologyCanvasProps = {
  nodes: TopologyFlowNode[];
  edges: TopologyFlowEdge[];
  onNodeClick: (nodeId: string) => void;
  onEdgeClick: (edgeId: string) => void;
  onPaneClick: () => void;
};

function TopologyCanvasInner({
  nodes,
  edges,
  onNodeClick,
  onEdgeClick,
  onPaneClick,
}: TopologyCanvasProps) {
  const { fitView } = useReactFlow();
  const fitKey = useMemo(() => nodes.map((n) => n.id).join("|"), [nodes]);
  const lastFitKey = useRef(fitKey);

  // 仅在可见节点集合变化（视图过滤/搜索）时自适应画布；聚焦高亮不重置缩放
  useEffect(() => {
    if (lastFitKey.current === fitKey) return;
    lastFitKey.current = fitKey;
    const raf = window.requestAnimationFrame(() => {
      void fitView({ padding: 0.2, duration: 180 });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [fitKey, fitView]);

  return (
    <>
      <svg aria-hidden="true" className="pointer-events-none absolute size-0">
        <defs>
          {(Object.entries(EDGE_STATUS_COLORS) as Array<[string, string]>).map(
            ([status, color]) => (
              <marker
                key={status}
                id={`topo-arrow-${status}`}
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 0 0 L 10 5 L 0 10 z" fill={color} />
              </marker>
            ),
          )}
        </defs>
      </svg>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={NODE_TYPES}
        edgeTypes={EDGE_TYPES}
        fitView
        fitViewOptions={{ padding: 0.2 }}
        proOptions={{ hideAttribution: true }}
        nodesConnectable={false}
        nodesDraggable={false}
        elementsSelectable={false}
        minZoom={0.25}
        maxZoom={2}
        onNodeClick={(_event, node) => onNodeClick(node.id)}
        onEdgeClick={(_event, edge) => onEdgeClick(edge.id)}
        onPaneClick={onPaneClick}
      >
        <Background variant={BackgroundVariant.Dots} gap={18} size={1.1} />
        <Controls showInteractive={false} />
        <MiniMap pannable zoomable />
      </ReactFlow>
    </>
  );
}

export function TopologyCanvas(props: TopologyCanvasProps) {
  return (
    <div className="h-full w-full">
      <ReactFlowProvider>
        <TopologyCanvasInner {...props} />
      </ReactFlowProvider>
    </div>
  );
}
