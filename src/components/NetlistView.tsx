import React, { useState, useMemo, useRef } from 'react';
import {
  ZoomIn,
  ZoomOut,
  Maximize2,
  Cpu,
  ArrowRight,
  Code2,
  Tag,
} from 'lucide-react';
import type {
  NetlistEdge,
  NetlistNode,
  NetlistPin,
  SimulationRunRecord,
} from '../types/logiclab';

interface NetlistViewProps {
  simulationRun: SimulationRunRecord;
  onJumpToCode?: (line?: number) => void;
}

function getPinCoords(node: NetlistNode, pinId: string): { x: number; y: number } {
  const pin: NetlistPin | undefined =
    node.pins?.find((p) => p.id === pinId) ?? node.pins?.[0];
  if (!pin) {
    return { x: node.x + node.width / 2, y: node.y + node.height / 2 };
  }
  switch (pin.side) {
    case 'left':
      return { x: node.x, y: node.y + node.height * pin.offsetRatio };
    case 'right':
      return { x: node.x + node.width, y: node.y + node.height * pin.offsetRatio };
    case 'top':
      return { x: node.x + node.width * pin.offsetRatio, y: node.y };
    case 'bottom':
      return { x: node.x + node.width * pin.offsetRatio, y: node.y + node.height };
  }
}

/**
 * Generates clean Vivado-style Manhattan orthogonal routing paths
 */
function buildOrthogonalPath(
  edge: NetlistEdge,
  fromPt: { x: number; y: number },
  toPt: { x: number; y: number }
): { d: string; labelX: number; labelY: number } {
  // Feedback loop routes cleanly below/around registers
  if (edge.id === 'e-cnt-add' || edge.id === 'e-cnt-cmp') {
    const outX = fromPt.x + 28;
    const loopY = 212;
    const inX = toPt.x - 24;
    return {
      d: `M ${fromPt.x} ${fromPt.y} L ${outX} ${fromPt.y} L ${outX} ${loopY} L ${inX} ${loopY} L ${inX} ${toPt.y} L ${toPt.x} ${toPt.y}`,
      labelX: (outX + inX) / 2,
      labelY: loopY - 6,
    };
  }

  if (edge.id === 'e-slow-fb') {
    const outX = fromPt.x + 22;
    const loopY = 365;
    const inX = toPt.x - 22;
    return {
      d: `M ${fromPt.x} ${fromPt.y} L ${outX} ${fromPt.y} L ${outX} ${loopY} L ${inX} ${loopY} L ${inX} ${toPt.y} L ${toPt.x} ${toPt.y}`,
      labelX: (outX + inX) / 2,
      labelY: loopY - 6,
    };
  }

  if (edge.id === 'e-cmp-mux' || edge.id === 'e-cmp-muxs') {
    const midX = edge.id === 'e-cmp-mux' ? toPt.x : fromPt.x + 38;
    const dropY = toPt.y + 18;
    return {
      d: `M ${fromPt.x} ${fromPt.y} L ${midX} ${fromPt.y} L ${midX} ${dropY} L ${toPt.x} ${dropY} L ${toPt.x} ${toPt.y}`,
      labelX: (fromPt.x + toPt.x) / 2,
      labelY: fromPt.y - 6,
    };
  }

  if (edge.id === 'e-slow-ledclk') {
    const outX = fromPt.x + 22;
    const busY = 382;
    const inX = toPt.x - 26;
    return {
      d: `M ${fromPt.x} ${fromPt.y} L ${outX} ${fromPt.y} L ${outX} ${busY} L ${inX} ${busY} L ${inX} ${toPt.y} L ${toPt.x} ${toPt.y}`,
      labelX: outX - 75,
      labelY: busY - 6,
    };
  }

  // Generic right-to-left feedback loop fallback for arbitrary dynamic RTL registers
  if (fromPt.x >= toPt.x - 10) {
    const outX = fromPt.x + 22;
    const inX = toPt.x - 22;
    const loopY = Math.min(fromPt.y, toPt.y) - 42;
    return {
      d: `M ${fromPt.x} ${fromPt.y} L ${outX} ${fromPt.y} L ${outX} ${loopY} L ${inX} ${loopY} L ${inX} ${toPt.y} L ${toPt.x} ${toPt.y}`,
      labelX: (outX + inX) / 2,
      labelY: loopY - 6,
    };
  }

  // Standard left-to-right orthogonal dogleg
  const dx = toPt.x - fromPt.x;
  const offset =
    edge.kind === 'clock'
      ? -18
      : edge.kind === 'reset'
        ? 18
        : 0;
  const midX = fromPt.x + dx * 0.5 + offset;

  if (Math.abs(fromPt.y - toPt.y) < 1.5) {
    return {
      d: `M ${fromPt.x} ${fromPt.y} L ${toPt.x} ${toPt.y}`,
      labelX: (fromPt.x + toPt.x) / 2,
      labelY: fromPt.y - 6,
    };
  }

  return {
    d: `M ${fromPt.x} ${fromPt.y} L ${midX} ${fromPt.y} L ${midX} ${toPt.y} L ${toPt.x} ${toPt.y}`,
    labelX: midX,
    labelY: (fromPt.y + toPt.y) / 2 - 6,
  };
}

export const NetlistView: React.FC<NetlistViewProps> = ({
  simulationRun,
  onJumpToCode,
}) => {
  const nodes = simulationRun.netlistNodes || [];
  const edges = simulationRun.netlistEdges || [];
  const topModuleLabel = nodes[0]?.moduleName || 'top_module';

  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(
    nodes.find((n) => n.id === 'ff-led')?.id ?? nodes[0]?.id ?? null
  );
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [showNetNames, setShowNetNames] = useState(true);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const panStart = useRef({ x: 0, y: 0, origX: 0, origY: 0 });

  const nodeMap = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const selectedNode = useMemo(() => {
    if (selectedNodeId && nodeMap.has(selectedNodeId)) {
      return nodeMap.get(selectedNodeId) ?? null;
    }
    if (selectedEdgeId) return null;
    return (
      nodes.find((n) => n.id === 'ff-led') ??
      nodes.find((n) => n.type !== 'port_in' && n.type !== 'port_out') ??
      nodes[0] ??
      null
    );
  }, [selectedNodeId, selectedEdgeId, nodeMap, nodes]);
  const activeSelectedNodeId = selectedNode?.id ?? null;
  const selectedEdge = selectedEdgeId
    ? edges.find((e) => e.id === selectedEdgeId) ?? null
    : null;
  const svgHeight = useMemo(
    () => Math.max(550, ...nodes.map((n) => n.y + n.height + 55)),
    [nodes]
  );

  const getEdgeColor = (edge: NetlistEdge, isHighlighted: boolean) => {
    if (isHighlighted) return '#22d3ee';
    switch (edge.kind) {
      case 'clock':
        return '#f59e0b';
      case 'reset':
        return '#f87171';
      case 'control':
        return '#34d399';
      default:
        return '#38bdf8';
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.metaKey || Math.abs(e.deltaY) > 0) {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.08 : -0.08;
      setZoom((z) => Math.max(0.55, Math.min(1.9, Number((z + delta).toFixed(2)))));
    }
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('[data-schematic-item="true"]')) return;
    setIsPanning(true);
    panStart.current = { x: e.clientX, y: e.clientY, origX: pan.x, origY: pan.y };
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isPanning) return;
    setPan({
      x: panStart.current.origX + (e.clientX - panStart.current.x),
      y: panStart.current.origY + (e.clientY - panStart.current.y),
    });
  };

  const handleMouseUp = () => setIsPanning(false);

  const renderGateSymbol = (node: NetlistNode, isSelected: boolean) => {
    const stroke = isSelected ? '#22d3ee' : 'currentColor';
    const w = node.width;
    const h = node.height;

    if (node.type === 'port_in') {
      return (
        <g>
          <polygon
            points={`0,4 ${w - 14},4 ${w},${h / 2} ${w - 14},${h - 4} 0,${h - 4}`}
            className="fill-cyan-50 stroke-cyan-500 dark:fill-[#10252e] dark:stroke-[#22d3ee]"
            strokeWidth={isSelected ? 2.2 : 1.5}
          />
          <text
            x={(w - 10) / 2}
            y={h / 2 + 4}
            textAnchor="middle"
            className="fill-cyan-900 dark:fill-[#cffafe] text-[11px] font-mono font-semibold"
          >
            {node.label}
          </text>
        </g>
      );
    }

    if (node.type === 'port_out') {
      return (
        <g>
          <polygon
            points={`14,4 ${w},4 ${w},${h - 4} 14,${h - 4} 0,${h / 2}`}
            className="fill-violet-50 stroke-violet-500 dark:fill-[#1c1630] dark:stroke-[#a78bfa]"
            strokeWidth={isSelected ? 2.2 : 1.5}
          />
          <text
            x={(w + 10) / 2}
            y={h / 2 + 4}
            textAnchor="middle"
            className="fill-violet-900 dark:fill-[#ede9fe] text-[11px] font-mono font-semibold"
          >
            {node.label}
          </text>
        </g>
      );
    }

    if (node.type === 'gate_not') {
      const tipX = w - 11;
      return (
        <g>
          <polygon
            points={`2,4 ${tipX},${h / 2} 2,${h - 4}`}
            className="fill-amber-50/90 stroke-amber-600 dark:fill-[#1b222c] dark:stroke-[#fbbf24]"
            strokeWidth={isSelected ? 2.2 : 1.6}
            strokeLinejoin="round"
          />
          <circle
            cx={w - 5}
            cy={h / 2}
            r="4.5"
            className="fill-white stroke-amber-600 dark:fill-[#0c1118] dark:stroke-[#fbbf24]"
            strokeWidth={1.6}
          />
          <text
            x={w / 2 - 4}
            y={-5}
            textAnchor="middle"
            className="fill-slate-600 dark:fill-slate-400 text-[9.5px] font-mono"
          >
            {node.label}
          </text>
        </g>
      );
    }

    if (node.type === 'gate_and') {
      const mid = w * 0.5;
      return (
        <g>
          <path
            d={`M 2,4 L ${mid},4 A ${w - mid - 2},${(h - 8) / 2} 0 0 1 ${mid},${h - 4} L 2,${h - 4} Z`}
            className="fill-emerald-50/90 stroke-emerald-600 dark:fill-[#142322] dark:stroke-[#34d399]"
            strokeWidth={isSelected ? 2.2 : 1.6}
          />
          <text
            x={w * 0.44}
            y={h / 2 + 4}
            textAnchor="middle"
            className="fill-emerald-800 dark:fill-[#6ee7b7] text-[12px] font-mono font-bold"
          >
            &amp;
          </text>
          <text
            x={w / 2}
            y={-5}
            textAnchor="middle"
            className="fill-slate-600 dark:fill-slate-400 text-[9.5px] font-mono"
          >
            {node.label}
          </text>
        </g>
      );
    }

    if (node.type === 'gate_or' || node.type === 'gate_xor') {
      const isXor = node.type === 'gate_xor';
      const startX = isXor ? 10 : 2;
      return (
        <g>
          {isXor && (
            <path
              d={`M 2,4 Q 12,${h / 2} 2,${h - 4}`}
              fill="none"
              className="stroke-emerald-600 dark:stroke-[#34d399]"
              strokeWidth={1.6}
            />
          )}
          <path
            d={`M ${startX},4 Q ${w * 0.55},4 ${w - 2},${h / 2} Q ${w * 0.55},${h - 4} ${startX},${h - 4} Q ${startX + 12},${h / 2} ${startX},4 Z`}
            className="fill-emerald-50/90 stroke-emerald-600 dark:fill-[#142322] dark:stroke-[#34d399]"
            strokeWidth={isSelected ? 2.2 : 1.6}
          />
          <text
            x={w * 0.52}
            y={h / 2 + 4}
            textAnchor="middle"
            className="fill-emerald-800 dark:fill-[#6ee7b7] text-[10.5px] font-mono font-bold"
          >
            {node.primitive === 'RTL_XNOR' ? 'XNOR' : isXor ? 'XOR' : 'OR'}
          </text>
          <text
            x={w / 2}
            y={-5}
            textAnchor="middle"
            className="fill-slate-600 dark:fill-slate-400 text-[9.5px] font-mono"
          >
            {node.label}
          </text>
        </g>
      );
    }

    if (node.type === 'mux') {
      return (
        <g>
          {/* Classic Vivado Trapezoid MUX */}
          <polygon
            points={`2,2 ${w - 2},14 ${w - 2},${h - 14} 2,${h - 2}`}
            className="fill-sky-50/90 stroke-sky-600 dark:fill-[#13202e] dark:stroke-[#38bdf8]"
            strokeWidth={isSelected ? 2.2 : 1.6}
            strokeLinejoin="round"
          />
          <text
            x={w / 2}
            y={-5}
            textAnchor="middle"
            className="fill-slate-700 dark:fill-slate-300 text-[9.5px] font-mono font-semibold"
          >
            {node.label}
          </text>
          <text
            x={w / 2}
            y={h / 2 + 3}
            textAnchor="middle"
            className="fill-sky-800 dark:fill-[#7dd3fc] text-[9px] font-mono font-bold"
          >
            MUX
          </text>
          {node.pins.map((p) => {
            const pt = getPinCoords({ ...node, x: 0, y: 0 }, p.id);
            const tx = p.side === 'left' ? pt.x + 8 : p.side === 'right' ? pt.x - 9 : pt.x;
            const ty = p.side === 'bottom' ? pt.y - 10 : pt.y + 3;
            return (
              <text
                key={p.id}
                x={tx}
                y={ty}
                textAnchor="middle"
                className="fill-slate-600 dark:fill-slate-400 text-[8.5px] font-mono"
              >
                {p.label}
              </text>
            );
          })}
        </g>
      );
    }

    if (node.type === 'adder' || node.type === 'cmp' || node.type === 'shift') {
      const symbol =
        node.type === 'adder'
          ? node.primitive === 'RTL_SUB'
            ? '-'
            : '+'
          : node.type === 'cmp'
            ? node.primitive === 'RTL_LT'
              ? '<'
              : node.primitive === 'RTL_LE'
                ? '<='
                : node.primitive === 'RTL_GT'
                  ? '>'
                  : node.primitive === 'RTL_GE'
                    ? '>='
                    : node.primitive === 'RTL_NEQ'
                      ? '!='
                      : '=='
            : node.primitive === 'RTL_SHR'
              ? '>>'
              : '<<';
      return (
        <g>
          <rect
            x="0"
            y="0"
            width={w}
            height={h}
            rx="4"
            className="fill-amber-50/90 stroke-amber-600 dark:fill-[#1b1a14] dark:stroke-[#fbbf24]"
            strokeWidth={isSelected ? 2.2 : 1.6}
          />
          <text
            x={w / 2}
            y={-5}
            textAnchor="middle"
            className="fill-slate-700 dark:fill-slate-300 text-[9.5px] font-mono font-semibold"
          >
            {node.label}
          </text>
          <text
            x={w / 2 + 4}
            y={h / 2 + 5}
            textAnchor="middle"
            className="fill-amber-700 dark:fill-[#fcd34d] text-[14px] font-mono font-bold"
          >
            {symbol}
          </text>
          <text
            x={w / 2 + 4}
            y={h - 6}
            textAnchor="middle"
            className="fill-slate-500 dark:fill-slate-500 text-[8px] font-mono"
          >
            {node.primitive}
          </text>
          {node.pins.map((p) => {
            const pt = getPinCoords({ ...node, x: 0, y: 0 }, p.id);
            return (
              <text
                key={p.id}
                x={p.side === 'left' ? 6 : w - 6}
                y={pt.y + 3}
                textAnchor={p.side === 'left' ? 'start' : 'end'}
                className="fill-slate-600 dark:fill-slate-400 text-[8px] font-mono"
              >
                {p.label}
              </text>
            );
          })}
        </g>
      );
    }

    // Default: Vivado Flip-Flop / RTL Register Block ('ff' or 'submodule')
    return (
      <g>
        <text
          x={w / 2}
          y={-6}
          textAnchor="middle"
          className="fill-slate-800 dark:fill-slate-200 text-[10px] font-mono font-semibold"
        >
          {node.label}
        </text>
        <rect
          x="0"
          y="0"
          width={w}
          height={h}
          rx="3"
          className="fill-white stroke-slate-400 dark:fill-[#131b24] dark:stroke-[#475569]"
          stroke={isSelected ? stroke : undefined}
          strokeWidth={isSelected ? 2.2 : 1.6}
        />
        {/* Vivado yellow/cyan header band inside FF */}
        <rect
          x="1"
          y="1"
          width={w - 2}
          height="20"
          rx="2"
          className="fill-amber-100/80 dark:fill-[#1d2a38]"
        />
        <text
          x={w / 2}
          y="14"
          textAnchor="middle"
          className="fill-slate-700 dark:fill-[#7dd3fc] text-[9px] font-mono font-semibold"
        >
          {node.primitive}
        </text>

        {/* Pins with Vivado clock triangle and active-low CLR bubble */}
        {node.pins.map((p) => {
          const pt = getPinCoords({ ...node, x: 0, y: 0 }, p.id);
          return (
            <g key={p.id}>
              {p.isClock && (
                <polygon
                  points={`0,${pt.y - 5} 8,${pt.y} 0,${pt.y + 5}`}
                  className="fill-amber-500/30 stroke-amber-500 dark:stroke-[#f59e0b]"
                  strokeWidth="1.2"
                />
              )}
              {p.inverted && p.side === 'left' && (
                <circle
                  cx="-3.5"
                  cy={pt.y}
                  r="3.2"
                  className="fill-white stroke-rose-500 dark:fill-[#0c1118] dark:stroke-[#f87171]"
                  strokeWidth="1.4"
                />
              )}
              <text
                x={p.side === 'left' ? (p.isClock ? 11 : 7) : w - 7}
                y={pt.y + 3.5}
                textAnchor={p.side === 'left' ? 'start' : 'end'}
                className="fill-slate-700 dark:fill-slate-300 text-[9.5px] font-mono font-medium"
              >
                {p.label}
              </text>
            </g>
          );
        })}
      </g>
    );
  };

  return (
    <div className="flex flex-col lg:flex-row flex-1 min-h-0 overflow-hidden bg-slate-50 dark:bg-[#090d12]">
      {/* Main Vivado Elaborated Schematic Viewport */}
      <div className="flex flex-col flex-1 min-w-0 min-h-[380px] overflow-hidden">
        {/* Vivado Schematic Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 h-10 px-3 sm:px-4 border-b select-none shrink-0 bg-white border-slate-200 dark:bg-[#0c1117] dark:border-[#1b232e]">
          <div className="flex items-center gap-2 text-xs font-mono">
            <span className="font-semibold text-slate-800 dark:text-slate-200">
              RTL Elaborated Schematic
            </span>
            <span className="text-slate-400">·</span>
            <span className="text-cyan-600 dark:text-[#22d3ee]">{topModuleLabel}</span>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2">
            {/* Net Legend */}
            <div className="hidden xl:flex items-center gap-3 mr-3 text-[11px] font-mono text-slate-500 dark:text-slate-400">
              <span className="flex items-center gap-1">
                <span className="w-2.5 h-0.5 bg-[#38bdf8]" /> Data
              </span>
              <span className="flex items-center gap-1">
                <span className="w-2.5 h-0.5 bg-[#f59e0b]" /> Clock
              </span>
              <span className="flex items-center gap-1">
                <span className="w-2.5 h-0.5 bg-[#f87171]" /> Reset
              </span>
              <span className="flex items-center gap-1">
                <span className="w-2.5 h-0.5 bg-[#34d399]" /> Control
              </span>
            </div>

            <button
              type="button"
              onClick={() => setShowNetNames((v) => !v)}
              className={`flex items-center gap-1 px-2 py-1 rounded border text-[11px] font-mono transition-colors ${
                showNetNames
                  ? 'bg-cyan-50 border-cyan-200 text-cyan-700 dark:bg-[#11242c] dark:border-[#1f4252] dark:text-[#22d3ee]'
                  : 'border-slate-200 text-slate-500 dark:border-[#242e3b] dark:text-slate-400'
              }`}
              title="Toggle net labels"
            >
              <Tag className="w-3 h-3" />
              <span className="hidden sm:inline">Nets</span>
            </button>

            <div className="flex items-center rounded border border-slate-200 dark:border-[#242e3b] overflow-hidden">
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(0.55, Number((z - 0.1).toFixed(2))))}
                className="p-1.5 hover:bg-slate-100 dark:hover:bg-[#17202b] text-slate-600 dark:text-slate-300"
                title="Zoom Out"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <span className="px-2 text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(1.9, Number((z + 0.1).toFixed(2))))}
                className="p-1.5 hover:bg-slate-100 dark:hover:bg-[#17202b] text-slate-600 dark:text-slate-300"
                title="Zoom In"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setZoom(1);
                  setPan({ x: 0, y: 0 });
                }}
                className="p-1.5 border-l border-slate-200 dark:border-[#242e3b] hover:bg-slate-100 dark:hover:bg-[#17202b] text-slate-600 dark:text-slate-300"
                title="Fit View"
              >
                <Maximize2 className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>

        {/* Pan & Zoom SVG Schematic Canvas */}
        <div
          onWheel={handleWheel}
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={handleMouseUp}
          onMouseLeave={handleMouseUp}
          className={`relative flex-1 overflow-hidden logic-grid-bg select-none ${
            isPanning ? 'cursor-grabbing' : 'cursor-grab'
          }`}
        >
          <svg
            viewBox={`0 0 1070 ${svgHeight}`}
            className="w-full h-full"
            preserveAspectRatio="xMidYMid meet"
          >
            <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
              {/* Outer Vivado Module Boundary Box */}
              <rect
                x="156"
                y="26"
                width="752"
                height={svgHeight - 46}
                rx="6"
                fill="none"
                strokeDasharray="6 4"
                className="stroke-slate-300 dark:stroke-[#263242]"
                strokeWidth="1.4"
              />
              <text
                x="170"
                y="45"
                className="fill-slate-500 dark:fill-slate-400 text-[11px] font-mono font-semibold"
              >
                {topModuleLabel} (RTL_ELABORATED)
              </text>

              {/* Orthogonal Manhattan Net Routing */}
              {edges.map((edge) => {
                const fromNode = nodeMap.get(edge.from);
                const toNode = nodeMap.get(edge.to);
                if (!fromNode || !toNode) return null;

                const fromPt = getPinCoords(fromNode, edge.fromPin);
                const toPt = getPinCoords(toNode, edge.toPin);
                const { d, labelX, labelY } = buildOrthogonalPath(edge, fromPt, toPt);

                const isHighlighted =
                  selectedEdgeId === edge.id ||
                  (activeSelectedNodeId !== null &&
                    (edge.from === activeSelectedNodeId || edge.to === activeSelectedNodeId));

                const color = getEdgeColor(edge, isHighlighted);
                const isBus = edge.width > 1;

                return (
                  <g
                    key={edge.id}
                    data-schematic-item="true"
                    onClick={() => {
                      setSelectedEdgeId(edge.id);
                      setSelectedNodeId(null);
                    }}
                    className="cursor-pointer"
                  >
                    {/* Invisible wider hit target */}
                    <path d={d} fill="none" stroke="transparent" strokeWidth="10" />
                    <path
                      d={d}
                      fill="none"
                      stroke={color}
                      strokeWidth={isBus ? (isHighlighted ? 3.2 : 2.4) : isHighlighted ? 2.2 : 1.5}
                      strokeOpacity={isHighlighted ? 1 : 0.78}
                      strokeLinejoin="round"
                    />
                    {/* Start junction solder dot */}
                    <circle cx={fromPt.x} cy={fromPt.y} r="2.6" fill={color} />
                    {/* End pin arrowhead */}
                    <polygon
                      points={`${toPt.x - 6},${toPt.y - 3} ${toPt.x},${toPt.y} ${toPt.x - 6},${toPt.y + 3}`}
                      fill={color}
                    />
                    {/* Bus width slash tick */}
                    {isBus && (
                      <g>
                        <line
                          x1={fromPt.x + 12}
                          y1={fromPt.y + 4}
                          x2={fromPt.x + 18}
                          y2={fromPt.y - 4}
                          stroke={color}
                          strokeWidth="1.5"
                        />
                        <text
                          x={fromPt.x + 15}
                          y={fromPt.y - 7}
                          textAnchor="middle"
                          fill={color}
                          fontSize="8.5"
                          fontFamily="JetBrains Mono, monospace"
                        >
                          {edge.width}
                        </text>
                      </g>
                    )}
                    {showNetNames && (
                      <text
                        x={labelX}
                        y={labelY}
                        textAnchor="middle"
                        fill={color}
                        fontSize="9.5"
                        fontFamily="JetBrains Mono, monospace"
                        opacity={isHighlighted ? 1 : 0.85}
                      >
                        {edge.signal}
                      </text>
                    )}
                  </g>
                );
              })}

              {/* Logic Gates, Flip-Flops, Muxes & Ports */}
              {nodes.map((node) => {
                const isSelected = activeSelectedNodeId === node.id;
                return (
                  <g
                    key={node.id}
                    data-schematic-item="true"
                    transform={`translate(${node.x}, ${node.y})`}
                    onClick={() => {
                      setSelectedNodeId(node.id);
                      setSelectedEdgeId(null);
                    }}
                    className="cursor-pointer"
                  >
                    {renderGateSymbol(node, isSelected)}
                  </g>
                );
              })}
            </g>
          </svg>
        </div>
      </div>

      {/* Right Schematic Cell & Net Properties Inspector */}
      <aside className="w-full lg:w-72 shrink-0 border-t lg:border-t-0 lg:border-l p-4 bg-white border-slate-200 dark:bg-[#0e131a] dark:border-[#1b232e] overflow-y-auto space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-[13px] font-semibold text-slate-900 dark:text-slate-100">
            <Cpu className="w-4 h-4 text-cyan-500" />
            <span>Cell &amp; Net Properties</span>
          </div>
          {onJumpToCode && (
            <button
              type="button"
              onClick={() => onJumpToCode(selectedNode?.sourceLine)}
              className="flex items-center gap-1 text-[11px] font-medium text-cyan-600 hover:text-cyan-500 dark:text-[#22d3ee]"
            >
              <Code2 className="w-3.5 h-3.5" />
              <span>Source</span>
            </button>
          )}
        </div>

        {selectedNode ? (
          <div className="space-y-4">
            <div className="p-3 rounded-lg border bg-slate-50 border-slate-200 dark:bg-[#121821] dark:border-[#1e2835] space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-cyan-100 text-cyan-800 dark:bg-[#122833] dark:text-[#22d3ee]">
                  {selectedNode.primitive}
                </span>
                {selectedNode.sourceLine && (
                  <span className="text-[10.5px] font-mono text-slate-400">
                    top_module.sv:{selectedNode.sourceLine}
                  </span>
                )}
              </div>
              <div className="text-[13px] font-mono font-semibold text-slate-900 dark:text-slate-100 pt-1">
                {selectedNode.label}
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                {selectedNode.details}
              </p>
            </div>

            {selectedNode.equation && (
              <div className="space-y-1.5">
                <div className="text-[10.5px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  RTL Logic Expression
                </div>
                <pre className="p-2.5 rounded-md border text-[11.5px] font-mono overflow-x-auto bg-slate-50 border-slate-200 text-violet-700 dark:bg-[#111720] dark:border-[#1e2734] dark:text-[#c084fc]">
                  {selectedNode.equation}
                </pre>
              </div>
            )}

            <div className="space-y-1.5">
              <div className="text-[10.5px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Connected Nets
              </div>
              <div className="space-y-1.5">
                {edges
                  .filter((e) => e.from === selectedNode.id || e.to === selectedNode.id)
                  .map((edge) => {
                    const isOut = edge.from === selectedNode.id;
                    const peer = nodeMap.get(isOut ? edge.to : edge.from);
                    return (
                      <button
                        key={edge.id}
                        type="button"
                        onClick={() => {
                          if (peer) setSelectedNodeId(peer.id);
                        }}
                        className="w-full flex items-center justify-between px-2.5 py-2 rounded border text-xs font-mono bg-slate-50 border-slate-200 hover:border-cyan-400 dark:bg-[#121821] dark:border-[#1e2835] dark:hover:border-[#22d3ee]/50 transition-colors"
                      >
                        <span className="text-cyan-700 dark:text-[#22d3ee] truncate">
                          {edge.signal}
                        </span>
                        <span className="flex items-center gap-1 text-slate-500 dark:text-slate-400 truncate max-w-[125px]">
                          <ArrowRight className="w-3 h-3 shrink-0" />
                          {peer?.label}
                        </span>
                      </button>
                    );
                  })}
              </div>
            </div>
          </div>
        ) : selectedEdge ? (
          <div className="p-3 rounded-lg border bg-slate-50 border-slate-200 dark:bg-[#121821] dark:border-[#1e2835] space-y-2">
            <div className="text-[10.5px] font-mono uppercase text-slate-400">
              Selected Net Wire
            </div>
            <div className="text-sm font-mono font-semibold text-cyan-700 dark:text-[#22d3ee]">
              {selectedEdge.signal}
            </div>
            <div className="text-xs font-mono text-slate-600 dark:text-slate-300">
              Bus Width: {selectedEdge.width} bit{selectedEdge.width > 1 ? 's' : ''}
            </div>
            <div className="text-xs font-mono text-slate-500 dark:text-slate-400">
              {nodeMap.get(selectedEdge.from)?.label}.{selectedEdge.fromPin} →{' '}
              {nodeMap.get(selectedEdge.to)?.label}.{selectedEdge.toPin}
            </div>
          </div>
        ) : (
          <p className="text-xs text-slate-500">
            Click any logic gate, flip-flop, or wire in the schematic.
          </p>
        )}
      </aside>
    </div>
  );
};
