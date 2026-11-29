import React, { useState, useRef, useMemo, useEffect } from 'react';
import {
  Plus,
  Search,
  Clock,
  X,
  ZoomIn,
  ZoomOut,
  Maximize2,
  ChevronRight,
  ChevronDown,
} from 'lucide-react';
import type { SignalSample, SimulationRunRecord, WaveformSignal } from '../types/logiclab';

interface WaveformViewProps {
  simulationRun: SimulationRunRecord;
  isRunning: boolean;
  onUpdateCursor: (cursorNs: number) => void;
  onUpdateNsPerDiv: (nsPerDiv: number) => void;
  onRerunDuration: (durationNs: number) => void;
}

function getSignalValueAtTime(signal: WaveformSignal, timeNs: number): string {
  if (!signal.samples || signal.samples.length === 0) return '0';
  let current = signal.samples[0].value;
  for (const sample of signal.samples) {
    if (sample.timeNs <= timeNs) {
      current = sample.value;
    } else {
      break;
    }
  }
  return current;
}

function buildBitSliceSignal(
  parent: WaveformSignal,
  baseName: string,
  bitOffset: number,
  displayBitIndex: number
): WaveformSignal {
  const bitSamples: SignalSample[] = [];
  let prevBit: string | null = null;
  for (const s of parent.samples) {
    const cleanHex = s.value.replace(/^0x/i, '').trim();
    let num = 0n;
    try {
      num = cleanHex ? BigInt('0x' + cleanHex) : 0n;
    } catch {
      num = 0n;
    }
    const bitStr = ((num >> BigInt(bitOffset)) & 1n).toString();
    if (bitSamples.length === 0 || bitStr !== prevBit) {
      bitSamples.push({ timeNs: s.timeNs, value: bitStr });
      prevBit = bitStr;
    }
  }
  return {
    id: `${parent.id}__bit_${bitOffset}`,
    name: `${baseName}[${displayBitIndex}]`,
    color: parent.color,
    width: 1,
    isBus: false,
    samples: bitSamples,
  };
}

function parseBusRange(signal: WaveformSignal): {
  baseName: string;
  msb: number;
  lsb: number;
} {
  const match = signal.name.match(/^(.+?)\[\s*(\d+)\s*:\s*(\d+)\s*\]$/);
  if (match) {
    return {
      baseName: match[1],
      msb: Number(match[2]),
      lsb: Number(match[3]),
    };
  }
  return {
    baseName: signal.name,
    msb: Math.max(0, signal.width - 1),
    lsb: 0,
  };
}

interface WaveformRowItem {
  signal: WaveformSignal;
  isExpandableBus: boolean;
  isExpanded: boolean;
  isChildBit: boolean;
  parentId?: string;
}

export const WaveformView: React.FC<WaveformViewProps> = ({
  simulationRun,
  isRunning,
  onUpdateCursor,
  onUpdateNsPerDiv,
  onRerunDuration,
}) => {
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [hiddenSignals, setHiddenSignals] = useState<string[]>([]);
  const [expandedBuses, setExpandedBuses] = useState<Record<string, boolean>>({});
  const [showSignalPicker, setShowSignalPicker] = useState(false);
  const [localCursorNs, setLocalCursorNs] = useState<number>(simulationRun.cursorNs);
  const [isDragging, setIsDragging] = useState(false);
  const [zoomScale, setZoomScale] = useState<number>(1);
  const [containerWidth, setContainerWidth] = useState<number>(900);

  const canvasRef = useRef<HTMLDivElement>(null);
  const signalListRef = useRef<HTMLDivElement>(null);

  // Measure viewport width so horizontal scroll activates smoothly when zoomed > 1x
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const updateWidth = () => {
      setContainerWidth(Math.max(320, el.clientWidth));
    };
    updateWidth();
    const observer = new ResizeObserver(updateWidth);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Keep localCursorNs synced when prop changes externally
  useEffect(() => {
    if (!isDragging) {
      setLocalCursorNs(simulationRun.cursorNs);
    }
  }, [simulationRun.cursorNs, isDragging]);

  const durationNs = simulationRun.durationNs || 100;
  const nsPerDiv = simulationRun.nsPerDiv || 10;
  const timelineWidth = Math.max(containerWidth, Math.round(containerWidth * zoomScale));

  const effectiveNsPerDiv = useMemo(() => {
    if (zoomScale >= 4) return Math.max(1, Math.round(nsPerDiv / 4));
    if (zoomScale >= 2) return Math.max(2, Math.round(nsPerDiv / 2));
    return nsPerDiv;
  }, [nsPerDiv, zoomScale]);

  const toggleBusExpand = (signalId: string) => {
    setExpandedBuses((prev) => ({
      ...prev,
      [signalId]: !prev[signalId],
    }));
  };

  const visibleRows = useMemo<WaveformRowItem[]>(() => {
    const query = searchQuery.trim().toLowerCase();
    const rows: WaveformRowItem[] = [];

    for (const sig of simulationRun.waveformData) {
      if (hiddenSignals.includes(sig.id)) continue;

      const isExpandableBus = Boolean(sig.isBus && sig.width > 1);
      const isExpanded = Boolean(isExpandableBus && expandedBuses[sig.id]);
      const parentMatches = !query || sig.name.toLowerCase().includes(query);

      let childRows: WaveformRowItem[] = [];
      if (isExpandableBus && (isExpanded || query.includes('['))) {
        const { baseName, msb, lsb } = parseBusRange(sig);
        const step = msb >= lsb ? -1 : 1;
        const bitCount = Math.min(sig.width, Math.abs(msb - lsb) + 1);
        for (let i = 0; i < bitCount; i++) {
          const displayBit = msb + i * step;
          const bitOffset = Math.max(0, displayBit - Math.min(msb, lsb));
          const childSig = buildBitSliceSignal(sig, baseName, bitOffset, displayBit);
          if (!query || parentMatches || childSig.name.toLowerCase().includes(query)) {
            childRows.push({
              signal: childSig,
              isExpandableBus: false,
              isExpanded: false,
              isChildBit: true,
              parentId: sig.id,
            });
          }
        }
      }

      if (parentMatches || childRows.length > 0) {
        rows.push({
          signal: sig,
          isExpandableBus,
          isExpanded: isExpanded || (!parentMatches && childRows.length > 0),
          isChildBit: false,
        });
        if (isExpanded || (!parentMatches && childRows.length > 0)) {
          rows.push(...childRows);
        }
      }
    }

    return rows;
  }, [simulationRun.waveformData, hiddenSignals, searchQuery, expandedBuses]);

  const computeTimeFromPointer = (clientX: number) => {
    if (!canvasRef.current) return localCursorNs;
    const rect = canvasRef.current.getBoundingClientRect();
    const offsetX = canvasRef.current.scrollLeft + (clientX - rect.left);
    const ratio = Math.max(0, Math.min(1, offsetX / Math.max(timelineWidth, 1)));
    return Math.round(ratio * durationNs);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    // Allow dragging horizontal/vertical native scrollbars without hijacking cursor
    if (canvasRef.current) {
      const rect = canvasRef.current.getBoundingClientRect();
      if (e.clientY > rect.bottom - 14 || e.clientX > rect.right - 14) {
        return;
      }
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    setIsDragging(true);
    const nextNs = computeTimeFromPointer(e.clientX);
    setLocalCursorNs(nextNs);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDragging) return;
    const nextNs = computeTimeFromPointer(e.clientX);
    setLocalCursorNs(nextNs);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDragging) return;
    setIsDragging(false);
    const finalNs = computeTimeFromPointer(e.clientX);
    setLocalCursorNs(finalNs);
    onUpdateCursor(finalNs);
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.25 : -0.25;
      setZoomScale((z) => Math.max(1, Math.min(6, Number((z + delta).toFixed(2)))));
    } else if (e.shiftKey && canvasRef.current) {
      e.preventDefault();
      canvasRef.current.scrollLeft += e.deltaY;
    }
  };

  const handleCanvasScroll = () => {
    if (canvasRef.current && signalListRef.current) {
      signalListRef.current.scrollTop = canvasRef.current.scrollTop;
    }
  };

  const handleSignalListScroll = () => {
    if (canvasRef.current && signalListRef.current) {
      canvasRef.current.scrollTop = signalListRef.current.scrollTop;
    }
  };

  const majorTicks = useMemo(() => {
    const step = effectiveNsPerDiv * 2;
    const ticks: number[] = [];
    for (let t = 0; t <= durationNs; t += step) {
      ticks.push(t);
    }
    return ticks;
  }, [durationNs, effectiveNsPerDiv]);

  const minorGridLines = useMemo(() => {
    const step = Math.max(1, effectiveNsPerDiv / 5);
    const lines: number[] = [];
    for (let t = 0; t <= durationNs; t += step) {
      lines.push(Number(t.toFixed(2)));
    }
    return lines;
  }, [durationNs, effectiveNsPerDiv]);

  const cursorPercent = Math.max(0, Math.min(100, (localCursorNs / durationNs) * 100));
  const svgCoordWidth = Math.max(1000, timelineWidth);

  const renderSingleBitPath = (
    signal: WaveformSignal,
    widthPx: number,
    rowHeight = 44
  ) => {
    const samples = signal.samples;
    if (!samples.length) return '';
    const yHigh = Math.round(rowHeight * 0.27);
    const yLow = Math.round(rowHeight * 0.73);
    let d = '';

    for (let i = 0; i < samples.length; i++) {
      const curr = samples[i];
      const x = (curr.timeNs / durationNs) * widthPx;
      const y = curr.value === '1' ? yHigh : yLow;

      if (i === 0) {
        d += `M 0 ${y}`;
      } else {
        const prevY = samples[i - 1].value === '1' ? yHigh : yLow;
        d += ` L ${x.toFixed(1)} ${prevY} L ${x.toFixed(1)} ${y}`;
      }
      if (i === samples.length - 1) {
        d += ` L ${widthPx} ${y}`;
      }
    }
    return d;
  };

  const renderBusSegments = (signal: WaveformSignal, widthPx: number) => {
    const samples = signal.samples;
    if (!samples.length) return null;
    const yTop = 14;
    const yMid = 22;
    const yBot = 30;
    const slant = 4;

    return samples.map((sample, idx) => {
      const startX = (sample.timeNs / durationNs) * widthPx;
      const nextTime = idx < samples.length - 1 ? samples[idx + 1].timeNs : durationNs;
      const endX = (nextTime / durationNs) * widthPx;
      const segW = endX - startX;
      if (segW <= 0.5) return null;

      const x1 = idx === 0 ? startX : startX + slant;
      const x2 = idx === samples.length - 1 ? endX : Math.max(x1, endX - slant);

      const points = `${startX.toFixed(1)},${yMid} ${x1.toFixed(1)},${yTop} ${x2.toFixed(1)},${yTop} ${endX.toFixed(1)},${yMid} ${x2.toFixed(1)},${yBot} ${x1.toFixed(1)},${yBot}`;

      return (
        <g key={`${signal.id}-${idx}`}>
          <polygon
            points={points}
            fill="transparent"
            stroke={signal.color}
            strokeWidth="1.6"
            strokeLinejoin="round"
          />
          {segW > 50 && (
            <text
              x={(startX + endX) / 2}
              y={yMid + 3}
              textAnchor="middle"
              fill={signal.color}
              fontSize="9.5"
              fontFamily="JetBrains Mono, monospace"
              opacity="0.9"
            >
              0x{sample.value}
            </text>
          )}
        </g>
      );
    });
  };

  return (
    <div className="flex flex-col flex-1 min-h-0 overflow-hidden bg-slate-50 dark:bg-[#090d12]">
      {/* Waveform Toolbar matching Screenshot 1 + Horizontal Zoom Controls */}
      <div className="flex items-center justify-between h-10 px-3 sm:px-4 border-b select-none shrink-0 bg-white border-slate-200 dark:bg-[#0c1117] dark:border-[#1b232e]">
        <div className="flex items-center gap-1.5 sm:gap-2.5 overflow-x-auto no-scrollbar">
          {/* Add/Toggle Signal Picker */}
          <div className="relative shrink-0">
            <button
              type="button"
              onClick={() => setShowSignalPicker(!showSignalPicker)}
              className="flex items-center justify-center w-6 h-6 rounded hover:bg-slate-100 text-slate-600 dark:text-slate-400 dark:hover:bg-[#17202b] dark:hover:text-slate-200 transition-colors"
              title="Manage visible signals & capture window"
            >
              <Plus className="w-4 h-4" />
            </button>
            {showSignalPicker && (
              <div className="absolute left-0 top-full mt-1.5 w-52 rounded-lg border shadow-xl p-2 z-30 bg-white border-slate-200 dark:bg-[#131922] dark:border-[#242e3b]">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 px-1.5 pb-1.5">
                  Signal Channels
                </div>
                {simulationRun.waveformData.map((sig) => {
                  const visible = !hiddenSignals.includes(sig.id);
                  return (
                    <label
                      key={sig.id}
                      className="flex items-center justify-between px-2 py-1.5 rounded hover:bg-slate-100 dark:hover:bg-[#1b2430] cursor-pointer text-xs"
                    >
                      <span className="flex items-center gap-2 font-mono text-slate-700 dark:text-slate-200">
                        <span
                          className="w-2 h-2 rounded-full"
                          style={{ backgroundColor: sig.color }}
                        />
                        {sig.name}
                      </span>
                      <input
                        type="checkbox"
                        checked={visible}
                        onChange={() =>
                          setHiddenSignals((prev) =>
                            prev.includes(sig.id)
                              ? prev.filter((id) => id !== sig.id)
                              : [...prev, sig.id]
                          )
                        }
                        className="accent-cyan-500"
                      />
                    </label>
                  );
                })}
                <div className="border-t border-slate-200 dark:border-[#242e3b] mt-1.5 pt-1.5 flex items-center justify-between px-1.5 text-[11px] text-slate-500">
                  <span>Window</span>
                  <select
                    value={durationNs}
                    onChange={(e) => onRerunDuration(Number(e.target.value))}
                    className="bg-transparent font-mono text-slate-700 dark:text-slate-200 focus:outline-none"
                  >
                    <option value={100}>100 ns</option>
                    <option value={200}>200 ns</option>
                    <option value={400}>400 ns</option>
                  </select>
                </div>
              </div>
            )}
          </div>

          {/* Search Toggle */}
          {searchOpen ? (
            <div className="flex items-center gap-1 px-2 py-0.5 rounded border bg-slate-50 border-slate-200 dark:bg-[#131a23] dark:border-[#242e3b] shrink-0">
              <Search className="w-3.5 h-3.5 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter signal..."
                autoFocus
                className="w-24 sm:w-28 bg-transparent text-xs font-mono focus:outline-none text-slate-800 dark:text-slate-200"
              />
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setSearchOpen(false);
                }}
                className="text-slate-400 hover:text-slate-600"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              className="flex items-center justify-center w-6 h-6 rounded hover:bg-slate-100 text-slate-600 dark:text-slate-400 dark:hover:bg-[#17202b] dark:hover:text-slate-200 transition-colors shrink-0"
              title="Search signals"
            >
              <Search className="w-3.5 h-3.5" />
            </button>
          )}

          {/* Time Division Selector */}
          <button
            type="button"
            onClick={() => {
              const next = nsPerDiv === 10 ? 5 : nsPerDiv === 5 ? 20 : 10;
              onUpdateNsPerDiv(next);
            }}
            className="flex items-center gap-1.5 px-2 py-1 rounded text-[12px] font-mono text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-[#17202b] dark:hover:text-slate-200 transition-colors whitespace-nowrap shrink-0"
            title="Click to cycle ns/div scale"
          >
            <Clock className="w-3.5 h-3.5" />
            <span>{effectiveNsPerDiv} ns/div</span>
          </button>

          {/* Horizontal Timeline Zoom Controls */}
          <div className="flex items-center rounded border border-slate-200 dark:border-[#222c38] overflow-hidden shrink-0">
            <button
              type="button"
              onClick={() =>
                setZoomScale((z) => Math.max(1, Number((z - 0.5).toFixed(2))))
              }
              disabled={zoomScale <= 1}
              className="p-1 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-[#17202b] disabled:opacity-35 transition-colors"
              title="Zoom Out Waveform"
              aria-label="Zoom out waveform"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <span className="px-1.5 text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
              {zoomScale.toFixed(1)}x
            </span>
            <button
              type="button"
              onClick={() =>
                setZoomScale((z) => Math.min(6, Number((z + 0.5).toFixed(2))))
              }
              disabled={zoomScale >= 6}
              className="p-1 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-[#17202b] disabled:opacity-35 transition-colors"
              title="Zoom In Waveform (enables horizontal scroll)"
              aria-label="Zoom in waveform"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setZoomScale(1)}
              className="p-1 border-l border-slate-200 dark:border-[#222c38] text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-[#17202b] transition-colors"
              title="Fit Waveform to Viewport"
              aria-label="Fit waveform"
            >
              <Maximize2 className="w-3 h-3" />
            </button>
          </div>
        </div>

        {/* Right Status: LIVE */}
        <div className="flex items-center gap-3 text-[11.5px] font-mono font-semibold shrink-0 pl-2">
          <span className="text-slate-500 dark:text-slate-400 hidden sm:inline tabular-nums">
            Cursor: {localCursorNs} ns
          </span>
          <span
            className={`flex items-center gap-1.5 ${
              isRunning
                ? 'text-emerald-600 dark:text-[#22c55e]'
                : 'text-amber-600 dark:text-amber-400'
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                isRunning ? 'bg-emerald-500 dark:bg-[#22c55e]' : 'bg-amber-500'
              }`}
            />
            <span>{isRunning ? 'LIVE' : 'PAUSED'}</span>
          </span>
        </div>
      </div>

      {/* Main Split Waveform Area */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        {/* Left Signal Name List (synced vertical scroll) */}
        <div
          ref={signalListRef}
          onScroll={handleSignalListScroll}
          className="w-36 sm:w-48 shrink-0 border-r select-none bg-white border-slate-200 dark:bg-[#0b1016] dark:border-[#1b232e] overflow-y-auto overflow-x-hidden"
        >
          {/* Sticky Header spacer matching time axis */}
          <div className="sticky top-0 z-10 h-7 border-b bg-white border-slate-200 dark:bg-[#0b1016] dark:border-[#19212c]" />

          {visibleRows.map((row) => {
            const { signal: sig, isExpandableBus, isExpanded, isChildBit } = row;
            const valAtCursor = getSignalValueAtTime(sig, localCursorNs);

            if (isChildBit) {
              return (
                <div
                  key={sig.id}
                  className="flex items-center justify-between h-9 pl-7 pr-3 sm:pl-9 sm:pr-4 border-b border-slate-100 dark:border-[#151c26]/50 bg-slate-50/70 dark:bg-[#0d131b]/70 hover:bg-slate-100/80 dark:hover:bg-[#131b26] transition-colors"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="w-1.5 h-1.5 rounded-full shrink-0 opacity-80"
                      style={{ backgroundColor: sig.color }}
                    />
                    <span className="text-[11px] font-mono text-slate-600 dark:text-slate-400 truncate">
                      {sig.name}
                    </span>
                  </div>
                  <span
                    className={`hidden sm:inline text-[10.5px] font-mono tabular-nums ml-1 ${
                      valAtCursor === '1'
                        ? 'text-slate-700 dark:text-slate-200 font-semibold'
                        : 'text-slate-400 dark:text-slate-500'
                    }`}
                  >
                    {valAtCursor}
                  </span>
                </div>
              );
            }

            return (
              <div
                key={sig.id}
                onClick={isExpandableBus ? () => toggleBusExpand(sig.id) : undefined}
                role={isExpandableBus ? 'button' : undefined}
                aria-expanded={isExpandableBus ? isExpanded : undefined}
                title={
                  isExpandableBus
                    ? isExpanded
                      ? `Collapse ${sig.name} bits`
                      : `Expand ${sig.name} bit-by-bit`
                    : undefined
                }
                className={`flex items-center justify-between h-11 px-2.5 sm:px-3 border-b border-slate-100 dark:border-[#151c26]/60 hover:bg-slate-50 dark:hover:bg-[#111822] transition-colors ${
                  isExpandableBus ? 'cursor-pointer' : ''
                }`}
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  {isExpandableBus ? (
                    <span className="flex items-center justify-center w-4 h-4 rounded text-slate-400 dark:text-slate-500 shrink-0">
                      {isExpanded ? (
                        <ChevronDown className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5" />
                      )}
                    </span>
                  ) : (
                    <span className="w-4 shrink-0" />
                  )}
                  <span
                    className="w-2 h-2 rounded-full shrink-0"
                    style={{ backgroundColor: sig.color }}
                  />
                  <span className="text-[12px] font-mono text-slate-700 dark:text-slate-300 truncate">
                    {sig.name}
                  </span>
                </div>
                <span className="hidden sm:inline text-[11px] font-mono tabular-nums text-slate-400 dark:text-slate-500 ml-1">
                  {sig.isBus ? `0x${valAtCursor}` : valAtCursor}
                </span>
              </div>
            );
          })}
        </div>

        {/* Right Interactive Waveform Grid & Traces (Horizontal + Vertical Scroll + Zoom) */}
        <div
          ref={canvasRef}
          onScroll={handleCanvasScroll}
          onWheel={handleWheel}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          className="relative flex-1 min-w-0 overflow-y-auto overflow-x-auto cursor-crosshair select-none bg-slate-50 dark:bg-[#090d12]"
        >
          {/* Scalable Timeline Container */}
          <div
            style={{ width: `${timelineWidth}px` }}
            className="relative min-h-full"
          >
            {/* Background Vertical Grid */}
            <div className="pointer-events-none absolute inset-0">
              {minorGridLines.map((t) => {
                const leftPct = (t / durationNs) * 100;
                const isMajor = Math.abs(t % (effectiveNsPerDiv * 2)) < 0.01;
                return (
                  <div
                    key={t}
                    style={{ left: `${leftPct}%` }}
                    className={`absolute top-0 bottom-0 w-px ${
                      isMajor
                        ? 'bg-slate-200 dark:bg-[#19222d]'
                        : 'bg-slate-200/50 dark:bg-[#121922]'
                    }`}
                  />
                );
              })}
            </div>

            {/* Sticky Time Axis Header */}
            <div className="sticky top-0 z-20 h-7 border-b bg-slate-50/95 border-slate-200 dark:bg-[#090d12]/95 dark:border-[#19212c] backdrop-blur-xs">
              {majorTicks.map((t, idx) => {
                const leftPct = (t / durationNs) * 100;
                const isLast = idx === majorTicks.length - 1;
                return (
                  <span
                    key={t}
                    style={{
                      left: `${leftPct}%`,
                      transform: isLast ? 'translateX(-100%)' : 'translateX(4px)',
                    }}
                    className="absolute top-1.5 text-[10.5px] font-mono tabular-nums text-slate-400 dark:text-slate-500 whitespace-nowrap"
                  >
                    {t} ns
                  </span>
                );
              })}
            </div>

            {/* Signal Waveform Rows */}
            <div className="relative z-10">
              {visibleRows.map((row) => {
                const { signal: sig, isChildBit } = row;
                const rowHeight = isChildBit ? 36 : 44;
                return (
                  <div
                    key={sig.id}
                    className={`${
                      isChildBit
                        ? 'h-9 border-b border-slate-200/50 dark:border-[#151c26]/50 bg-slate-100/35 dark:bg-[#0c1118]/50'
                        : 'h-11 border-b border-slate-200/70 dark:border-[#151c26]/70'
                    }`}
                  >
                    <svg
                      viewBox={`0 0 ${svgCoordWidth} ${rowHeight}`}
                      preserveAspectRatio="none"
                      className="w-full h-full block"
                    >
                      {sig.isBus ? (
                        renderBusSegments(sig, svgCoordWidth)
                      ) : (
                        <path
                          d={renderSingleBitPath(sig, svgCoordWidth, rowHeight)}
                          fill="none"
                          stroke={sig.color}
                          strokeWidth={isChildBit ? '1.4' : '1.8'}
                          strokeOpacity={isChildBit ? 0.9 : 1}
                          vectorEffect="non-scaling-stroke"
                        />
                      )}
                    </svg>
                  </div>
                );
              })}

              {/* Remaining empty grid rows to match oscilloscope look */}
              {Array.from({ length: 10 }).map((_, idx) => (
                <div
                  key={`empty-${idx}`}
                  className="h-11 border-b border-slate-200/40 dark:border-[#121821]/60"
                />
              ))}
            </div>

            {/* Interactive Cyan Cursor Line + 62ns Badge */}
            <div
              style={{ left: `${cursorPercent}%` }}
              className="pointer-events-none absolute top-0 bottom-0 z-30 w-[1.5px] bg-cyan-500 dark:bg-[#22d3ee]"
            >
              <div className="sticky top-1 -translate-x-1/2 inline-block px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-cyan-500 text-white dark:bg-[#22d3ee] dark:text-[#061218] shadow-sm whitespace-nowrap">
                {localCursorNs}ns
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
