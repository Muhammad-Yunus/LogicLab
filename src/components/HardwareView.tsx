import React, { useState, useRef, useEffect } from 'react';
import { RotateCcw, ChevronDown, ZoomIn, ZoomOut, Maximize2 } from 'lucide-react';
import type {
  HardwareStateRecord,
  LedTelemetry,
  PinAssignmentRecord,
} from '../types/logiclab';

interface HardwareViewProps {
  hardwareState: HardwareStateRecord;
  pins: PinAssignmentRecord[];
  ledTelemetry?: LedTelemetry;
  onToggleSwitch: (bitIndex: number) => void;
  onToggleButton: (bitIndex: number) => void;
  onTogglePower: () => void;
  onChangeClockSource: (label: string) => void;
  onResetBoard: () => void;
  onEditPins: () => void;
}

const SW_PINS = [
  'V10', 'U11', 'U12', 'H6', 'T13', 'R16', 'U8', 'T8',
  'R13', 'U18', 'T18', 'R17', 'R15', 'M13', 'L16', 'J15',
];

const LED_PINS = [
  'V11', 'V12', 'V14', 'V15', 'T16', 'U14', 'T15', 'V16',
  'U16', 'U17', 'V17', 'R18', 'N14', 'J13', 'K15', 'H17',
];

// 7-segment bitmask: [a, b, c, d, e, f, g]
const SEG_MAP: Record<string, [boolean, boolean, boolean, boolean, boolean, boolean, boolean]> = {
  '0': [true, true, true, true, true, true, false],
  '1': [false, true, true, false, false, false, false],
  '2': [true, true, false, true, true, false, true],
  '3': [true, true, true, true, false, false, true],
  '4': [false, true, true, false, false, true, true],
  '5': [true, false, true, true, false, true, true],
  '6': [true, false, true, true, true, true, true],
  '7': [true, true, true, false, false, false, false],
  '8': [true, true, true, true, true, true, true],
  '9': [true, true, true, true, false, true, true],
  A: [true, true, true, false, true, true, true],
  B: [false, false, true, true, true, true, true],
  C: [true, false, false, true, true, true, false],
  D: [false, true, true, true, true, false, true],
  E: [true, false, false, true, true, true, true],
  F: [true, false, false, false, true, true, true],
  ' ': [false, false, false, false, false, false, false],
};

const SevenSegDigit: React.FC<{
  x: number;
  y: number;
  char: string;
  lit: boolean;
}> = ({ x, y, char, lit }) => {
  const segs = SEG_MAP[char.toUpperCase()] ?? SEG_MAP[' '];
  const onColor = '#ff3b3b';
  const offColor = '#2a2e33';

  return (
    <g transform={`translate(${x}, ${y})`}>
      {/* a (top) */}
      <polygon
        points="4,0 20,0 18,3.5 6,3.5"
        fill={lit && segs[0] ? onColor : offColor}
        filter={lit && segs[0] ? 'url(#segGlow)' : undefined}
      />
      {/* b (top-right) */}
      <polygon
        points="21,1 23,3 21.5,16 18.5,14 19.5,4"
        fill={lit && segs[1] ? onColor : offColor}
        filter={lit && segs[1] ? 'url(#segGlow)' : undefined}
      />
      {/* c (bottom-right) */}
      <polygon
        points="19.5,18 21.5,20 20,33 17,31 18,20"
        fill={lit && segs[2] ? onColor : offColor}
        filter={lit && segs[2] ? 'url(#segGlow)' : undefined}
      />
      {/* d (bottom) */}
      <polygon
        points="3,34 19,34 17,30.5 5,30.5"
        fill={lit && segs[3] ? onColor : offColor}
        filter={lit && segs[3] ? 'url(#segGlow)' : undefined}
      />
      {/* e (bottom-left) */}
      <polygon
        points="2,18 4.5,20 3.5,31 0.5,33 1.5,20"
        fill={lit && segs[4] ? onColor : offColor}
        filter={lit && segs[4] ? 'url(#segGlow)' : undefined}
      />
      {/* f (top-left) */}
      <polygon
        points="3.5,1 6,4 5,14 2,16 3,3"
        fill={lit && segs[5] ? onColor : offColor}
        filter={lit && segs[5] ? 'url(#segGlow)' : undefined}
      />
      {/* g (middle) */}
      <polygon
        points="5,15.5 18.5,15.5 19.5,17 18,18.5 5,18.5 3.5,17"
        fill={lit && segs[6] ? onColor : offColor}
        filter={lit && segs[6] ? 'url(#segGlow)' : undefined}
      />
      {/* decimal point */}
      <circle cx="24" cy="33" r="1.7" fill={offColor} />
    </g>
  );
};

function interpolateLedColor(brightness: number): string {
  const b = Math.max(0, Math.min(1, brightness));
  if (b <= 0.01) return '#1e293b';
  // Perceptual gamma curve so low PWM duty (e.g. 15%) looks visibly dim green
  const g = Math.pow(b, 0.72);
  const r = Math.round(30 + (74 - 30) * g);
  const gr = Math.round(41 + (222 - 41) * g);
  const bl = Math.round(59 + (128 - 59) * g);
  return `rgb(${r}, ${gr}, ${bl})`;
}

export const HardwareView: React.FC<HardwareViewProps> = ({
  hardwareState,
  pins,
  ledTelemetry,
  onToggleSwitch,
  onToggleButton,
  onTogglePower,
  onChangeClockSource,
  onResetBoard,
  onEditPins,
}) => {
  const [frameIndex, setFrameIndex] = useState(0);

  const shouldAnimateFrames = Boolean(
    hardwareState.powerOn &&
      hardwareState.isRunning &&
      ledTelemetry &&
      !ledTelemetry.isPwmMode &&
      ledTelemetry.frames.length > 1
  );

  useEffect(() => {
    setFrameIndex(0);
  }, [ledTelemetry?.frames, hardwareState.switchesMask]);

  useEffect(() => {
    if (!shouldAnimateFrames || !ledTelemetry) return;
    const id = window.setInterval(() => {
      setFrameIndex((prev) => (prev + 1) % ledTelemetry.frames.length);
    }, 340);
    return () => window.clearInterval(id);
  }, [shouldAnimateFrames, ledTelemetry]);

  const activeMask = shouldAnimateFrames && ledTelemetry
    ? ledTelemetry.frames[frameIndex % ledTelemetry.frames.length]
    : hardwareState.ledsMask;

  const inputHex = hardwareState.switchesMask
    .toString(16)
    .toUpperCase()
    .padStart(4, '0');
  const outputHex = (hardwareState.powerOn ? activeMask : 0)
    .toString(16)
    .toUpperCase()
    .padStart(4, '0');
  const rtlSeg = hardwareState.sevenSegHex ?? '';
  const segChars = !hardwareState.powerOn
    ? '    '
    : shouldAnimateFrames
      ? outputHex
      : rtlSeg.startsWith(' ')
        ? rtlSeg.slice(-4).padStart(4, ' ')
        : outputHex;

  const buttons = [
    { id: 0, label: 'BTNU', pin: 'M18', x: 525, y: 315 },
    { id: 1, label: 'BTNL', pin: 'P17', x: 486, y: 353 },
    { id: 2, label: 'BTNC', pin: 'N17', x: 525, y: 353 },
    { id: 3, label: 'BTNR', pin: 'M17', x: 564, y: 353 },
    { id: 5, label: 'BTND', pin: 'P18', x: 525, y: 391 },
  ];

  const isCpuResetActive = (hardwareState.buttonsMask & (1 << 4)) !== 0;

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const panStart = useRef({ x: 0, y: 0, origX: 0, origY: 0 });

  const handleStageWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.1 : -0.1;
    setZoom((z) => Math.max(0.6, Math.min(2.4, Number((z + delta).toFixed(2)))));
  };

  const handleStageMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('[data-board-control="true"]')) return;
    setIsPanning(true);
    panStart.current = { x: e.clientX, y: e.clientY, origX: pan.x, origY: pan.y };
  };

  const handleStageMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isPanning) return;
    setPan({
      x: panStart.current.origX + (e.clientX - panStart.current.x),
      y: panStart.current.origY + (e.clientY - panStart.current.y),
    });
  };

  const handleStageMouseUp = () => setIsPanning(false);

  const resetView = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  return (
    <div className="flex flex-col lg:flex-row flex-1 min-h-0 overflow-hidden bg-slate-100 dark:bg-[#090d12]">
      {/* PCB Board Stage with Zoom & Pan */}
      <div
        onWheel={handleStageWheel}
        onMouseDown={handleStageMouseDown}
        onMouseMove={handleStageMouseMove}
        onMouseUp={handleStageMouseUp}
        onMouseLeave={handleStageMouseUp}
        className={`relative flex-1 min-h-[380px] flex items-center justify-center p-3 sm:p-6 overflow-hidden logic-grid-bg select-none ${
          isPanning ? 'cursor-grabbing' : 'cursor-grab'
        }`}
      >
        {/* Top-left floating callout matching Screenshot 3 */}
        <div className="pointer-events-none absolute top-3 left-3 sm:top-5 sm:left-5 z-10 px-3.5 py-2.5 rounded-lg border backdrop-blur-sm bg-white/90 border-slate-200 shadow-sm dark:bg-[#0f151d]/90 dark:border-[#1e2936]">
          <div className="text-[12.5px] font-semibold text-slate-900 dark:text-slate-100 leading-tight">
            Nexys 4 DDR · Live simulation
          </div>
          <div className="text-[11px] font-medium text-cyan-600 dark:text-[#22d3ee] mt-0.5">
            Click switches and push buttons · Scroll to zoom, drag to pan
          </div>
        </div>

        {/* Top-right Zoom & Pan Controls */}
        <div
          data-board-control="true"
          className="absolute top-3 right-3 sm:top-5 sm:right-5 z-10 flex items-center rounded-lg border backdrop-blur-sm shadow-sm overflow-hidden bg-white/90 border-slate-200 dark:bg-[#0f151d]/90 dark:border-[#1e2936]"
        >
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.6, Number((z - 0.15).toFixed(2))))}
            className="p-2 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-[#18222e] transition-colors"
            title="Zoom Out"
            aria-label="Zoom out board"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <span className="px-2 text-[11px] font-mono tabular-nums text-slate-700 dark:text-slate-300">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(2.4, Number((z + 0.15).toFixed(2))))}
            className="p-2 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-[#18222e] transition-colors"
            title="Zoom In"
            aria-label="Zoom in board"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={resetView}
            className="p-2 border-l border-slate-200 dark:border-[#1e2936] text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-[#18222e] transition-colors"
            title="Reset Zoom & Pan"
            aria-label="Reset board zoom and pan"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Realistic Digilent Nexys 4 DDR SVG Board */}
        <div
          style={{
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
            transformOrigin: 'center center',
          }}
          className="w-full max-w-[680px] flex items-center justify-center my-auto pt-12 sm:pt-4 transition-transform duration-75 ease-out"
        >
          <svg
            viewBox="0 0 680 620"
            className="w-full h-auto drop-shadow-[0_22px_45px_rgba(0,0,0,0.45)] select-none"
            role="img"
            aria-label="Interactive Digilent Nexys 4 DDR FPGA Board"
          >
            <defs>
              <linearGradient id="pcbGrad" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="#0e5a4f" />
                <stop offset="50%" stopColor="#0a4a40" />
                <stop offset="100%" stopColor="#073b33" />
              </linearGradient>
              <linearGradient id="metalPort" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#cbd5e1" />
                <stop offset="50%" stopColor="#94a3b8" />
                <stop offset="100%" stopColor="#64748b" />
              </linearGradient>
              <filter id="segGlow" x="-40%" y="-40%" width="180%" height="180%">
                <feGaussianBlur stdDeviation="2.2" result="blur" />
                <feMerge>
                  <feMergeNode in="blur" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
              <filter id="ledGreenGlow" x="-80%" y="-80%" width="260%" height="260%">
                <feGaussianBlur stdDeviation="3.5" result="blur" />
                <feMerge>
                  <feMergeNode in="blur" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
              <filter id="cyanOutline" x="-30%" y="-30%" width="160%" height="160%">
                <feGaussianBlur stdDeviation="2" result="blur" />
                <feMerge>
                  <feMergeNode in="blur" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
            </defs>

            {/* Main PCB Substrate */}
            <rect
              x="24"
              y="32"
              width="632"
              height="560"
              rx="10"
              fill="url(#pcbGrad)"
              stroke="#147a6a"
              strokeWidth="1.5"
            />

            {/* Subtle PCB Copper Traces */}
            <g stroke="#116b5d" strokeWidth="1.2" fill="none" opacity="0.65">
              <path d="M180,260 L265,260 L265,305" />
              <path d="M180,268 L255,268 L255,315" />
              <path d="M340,340 L340,460 L220,460" />
              <path d="M352,340 L352,455 L460,455" />
              <path d="M390,265 L485,265" />
              <path d="M390,275 L485,275" />
              <path d="M320,175 L320,210" />
              <path d="M332,175 L332,210" />
              <path d="M120,400 L185,400 L185,455" />
            </g>

            {/* Corner Mounting Holes */}
            {[
              [42, 50],
              [638, 50],
              [42, 574],
              [638, 574],
            ].map(([cx, cy], idx) => (
              <g key={idx}>
                <circle cx={cx} cy={cy} r="12" fill="#c79f4b" stroke="#8f6e27" strokeWidth="1.5" />
                <circle cx={cx} cy={cy} r="6.5" fill="#090d12" />
              </g>
            ))}

            {/* TOP CONNECTORS */}
            {/* Barrel Power Jack */}
            <rect x="78" y="20" width="44" height="54" rx="2" fill="#181c20" stroke="#334155" />
            <circle cx="100" cy="40" r="8" fill="#0f172a" stroke="#475569" />

            {/* Interactive POWER Switch */}
            <g
              data-board-control="true"
              onClick={onTogglePower}
              className="cursor-pointer"
              role="button"
              aria-label="Board Power Switch"
            >
              <rect x="134" y="34" width="24" height="38" rx="3" fill="#11161b" stroke="#475569" strokeWidth="1.2" />
              <text x="163" y="45" fill="#e2e8f0" fontSize="8" fontFamily="monospace" fontWeight="700">ON</text>
              <text x="163" y="68" fill="#94a3b8" fontSize="8" fontFamily="monospace">OFF</text>
              <rect
                x="138"
                y={hardwareState.powerOn ? 38 : 54}
                width="16"
                height="13"
                rx="1.5"
                fill={hardwareState.powerOn ? '#e2e8f0' : '#64748b'}
              />
              <text x="132" y="84" fill="#cbd5e1" fontSize="7.5" fontFamily="monospace" fontWeight="700">POWER</text>
              {/* Power LED */}
              <circle
                cx="145"
                cy="95"
                r="3.2"
                fill={hardwareState.powerOn ? '#4ade80' : '#1e293b'}
                filter={hardwareState.powerOn ? 'url(#ledGreenGlow)' : undefined}
              />
            </g>

            {/* USB HOST Port */}
            <rect x="178" y="18" width="54" height="62" rx="2" fill="url(#metalPort)" stroke="#475569" />
            <rect x="186" y="24" width="38" height="44" fill="#e2e8f0" opacity="0.35" />
            <text x="184" y="92" fill="#e2e8f0" fontSize="7.5" fontFamily="monospace" fontWeight="700">USB HOST</text>

            {/* ETHERNET RJ45 Jack */}
            <rect x="275" y="16" width="84" height="86" rx="2" fill="url(#metalPort)" stroke="#475569" />
            <rect x="285" y="28" width="64" height="60" fill="#94a3b8" opacity="0.4" />
            {/* QC OK 10 green sticker */}
            <circle cx="317" cy="48" r="14" fill="#84cc16" opacity="0.92" />
            <text x="317" y="46" textAnchor="middle" fill="#0f172a" fontSize="7" fontFamily="sans-serif" fontWeight="800">QC.OK</text>
            <text x="317" y="55" textAnchor="middle" fill="#0f172a" fontSize="7.5" fontFamily="sans-serif" fontWeight="800">10</text>
            <text x="294" y="112" fill="#e2e8f0" fontSize="8" fontFamily="monospace" fontWeight="700">ETHERNET</text>

            {/* VGA DB15 Port */}
            <rect x="380" y="16" width="112" height="58" rx="3" fill="#1e293b" stroke="#475569" />
            <rect x="394" y="20" width="84" height="32" rx="2" fill="#2563eb" opacity="0.85" />
            <circle cx="390" cy="48" r="5" fill="#94a3b8" />
            <circle cx="482" cy="48" r="5" fill="#94a3b8" />
            <text x="478" y="96" fill="#e2e8f0" fontSize="8" fontFamily="monospace" fontWeight="700">VGA</text>

            {/* MONO AUDIO OUT */}
            <rect x="530" y="24" width="40" height="48" rx="3" fill="#181c20" stroke="#475569" />
            <circle cx="550" cy="36" r="10" fill="#0f172a" stroke="#64748b" strokeWidth="2" />
            <text x="534" y="84" fill="#e2e8f0" fontSize="7.5" fontFamily="monospace" fontWeight="700">MONO</text>
            <text x="524" y="93" fill="#e2e8f0" fontSize="7.5" fontFamily="monospace" fontWeight="700">AUDIO OUT</text>

            {/* LEFT EDGE PORTS */}
            {/* Micro USB PROG/UART */}
            <rect x="16" y="152" width="26" height="38" rx="2" fill="url(#metalPort)" stroke="#475569" />
            <text x="46" y="166" fill="#e2e8f0" fontSize="7.5" fontFamily="monospace" fontWeight="700">PROG</text>
            <text x="46" y="175" fill="#e2e8f0" fontSize="7.5" fontFamily="monospace" fontWeight="700">UART</text>

            {/* MicroSD */}
            <rect x="16" y="202" width="44" height="44" rx="2" fill="url(#metalPort)" stroke="#475569" />
            <text x="26" y="198" fill="#e2e8f0" fontSize="7" fontFamily="monospace">SD MICRO</text>

            {/* PMOD JD & JC */}
            {[
              { label: 'JD', y: 274 },
              { label: 'JC', y: 392 },
            ].map((pmod) => (
              <g key={pmod.label}>
                <rect x="20" y={pmod.y} width="28" height="72" rx="2" fill="#11161b" stroke="#334155" />
                {[0, 1, 2, 3, 4, 5].map((i) => (
                  <g key={i}>
                    <rect x="26" y={pmod.y + 6 + i * 10} width="5" height="4" fill="#eab308" />
                    <rect x="37" y={pmod.y + 6 + i * 10} width="5" height="4" fill="#eab308" />
                  </g>
                ))}
                <text x="53" y={pmod.y + 40} fill="#e2e8f0" fontSize="9" fontFamily="monospace" fontWeight="700">
                  {pmod.label}
                </text>
              </g>
            ))}

            {/* RIGHT EDGE PMODS */}
            {[
              { label: 'JXADC', y: 120 },
              { label: 'JA', y: 215 },
              { label: 'JB', y: 335 },
            ].map((pmod) => (
              <g key={pmod.label}>
                <rect x="632" y={pmod.y} width="28" height="72" rx="2" fill="#11161b" stroke="#334155" />
                {[0, 1, 2, 3, 4, 5].map((i) => (
                  <g key={i}>
                    <rect x="638" y={pmod.y + 6 + i * 10} width="5" height="4" fill="#eab308" />
                    <rect x="649" y={pmod.y + 6 + i * 10} width="5" height="4" fill="#eab308" />
                  </g>
                ))}
                <text x="605" y={pmod.y + 40} fill="#e2e8f0" fontSize="8.5" fontFamily="monospace" fontWeight="700">
                  {pmod.label}
                </text>
              </g>
            ))}

            {/* Silkscreen Branding */}
            <text x="310" y="148" textAnchor="middle" fill="#f1f5f9" fontSize="18" fontFamily="sans-serif" fontWeight="800" letterSpacing="1.5">
              NEXYS 4
            </text>
            <text x="310" y="164" textAnchor="middle" fill="#cbd5e1" fontSize="11" fontFamily="sans-serif" fontWeight="700" letterSpacing="2">
              DDR
            </text>

            {/* Digilent Logo + Copyright */}
            <g transform="translate(458, 222)">
              <polygon points="0,12 7,0 14,12" fill="none" stroke="#e2e8f0" strokeWidth="1.5" />
              <text x="19" y="11" fill="#f1f5f9" fontSize="12" fontFamily="sans-serif" fontWeight="800" letterSpacing="0.8">
                DIGILENT
              </text>
              <text x="19" y="21" fill="#cbd5e1" fontSize="6.5" fontFamily="monospace">
                www.digilentinc.com
              </text>
            </g>

            {/* Analog Devices Chip */}
            <g transform="translate(96, 290)">
              <text x="20" y="-6" fill="#e2e8f0" fontSize="8.5" fontFamily="sans-serif" fontWeight="700">
                XILINX
              </text>
              <rect x="0" y="8" width="22" height="22" rx="2" fill="#181c20" stroke="#475569" />
              <text x="28" y="18" fill="#e2e8f0" fontSize="7.5" fontFamily="sans-serif" fontWeight="700">ANALOG</text>
              <text x="28" y="27" fill="#e2e8f0" fontSize="7.5" fontFamily="sans-serif" fontWeight="700">DEVICES</text>
            </g>

            {/* MAIN XILINX ARTIX-7 FPGA CHIP */}
            <g transform="translate(262, 206)">
              {/* BGA Solder Mask Frame */}
              <rect x="-8" y="-8" width="128" height="128" rx="4" fill="#0d3d35" stroke="#1b7d6c" strokeWidth="1" />
              {/* Silicon Package */}
              <rect x="4" y="4" width="104" height="104" rx="3" fill="#1a1f24" stroke="#475569" strokeWidth="1.5" />
              <circle cx="14" cy="14" r="2.5" fill="#94a3b8" />
              <text x="56" y="34" textAnchor="middle" fill="#cbd5e1" fontSize="9.5" fontFamily="sans-serif" fontWeight="700">
                ARTIX-7
              </text>
              <text x="56" y="48" textAnchor="middle" fill="#94a3b8" fontSize="7" fontFamily="monospace">
                XC7A100T
              </text>
              <text x="56" y="59" textAnchor="middle" fill="#64748b" fontSize="6" fontFamily="monospace">
                CSG324ACX1609
              </text>
              <text x="56" y="70" textAnchor="middle" fill="#64748b" fontSize="6" fontFamily="monospace">
                D4614848A
              </text>
              <text x="56" y="84" textAnchor="middle" fill="#94a3b8" fontSize="6.8" fontFamily="monospace">
                {!hardwareState.powerOn
                  ? 'POWER OFF'
                  : hardwareState.isRunning
                    ? `ACTIVE · ${hardwareState.clockSourceLabel.replace(/\s*\(Manual\)/i, '')}`
                    : 'HALTED'}
              </text>
            </g>

            {/* DDR2 Micron Chip */}
            <g transform="translate(292, 344)">
              <rect x="0" y="0" width="52" height="66" rx="2" fill="#161a1f" stroke="#475569" />
              <text x="26" y="26" textAnchor="middle" fill="#94a3b8" fontSize="7.5" fontFamily="monospace" fontWeight="700">MICRON</text>
              <text x="26" y="38" textAnchor="middle" fill="#64748b" fontSize="6.5" fontFamily="monospace">128MB</text>
              <text x="26" y="48" textAnchor="middle" fill="#64748b" fontSize="6.5" fontFamily="monospace">DDR2</text>
            </g>

            {/* DONE LED & CPU RESET & PROG */}
            <g transform="translate(405, 178)">
              <circle
                cx="6"
                cy="12"
                r="4"
                fill={hardwareState.powerOn ? '#4ade80' : '#1e293b'}
                filter={hardwareState.powerOn ? 'url(#ledGreenGlow)' : undefined}
              />
              <text x="0" y="3" fill="#e2e8f0" fontSize="7" fontFamily="monospace" fontWeight="700">DONE</text>

              {/* Red CPU RESET Button (BTN4 / D9 -> rst_n) */}
              <g
                data-board-control="true"
                transform="translate(42, 4)"
                onClick={() => onToggleButton(4)}
                className="cursor-pointer"
                role="button"
                aria-label="CPU Reset Button (rst_n)"
              >
                <rect
                  x="0"
                  y="0"
                  width="24"
                  height="24"
                  rx="3"
                  fill="#181c20"
                  stroke={isCpuResetActive ? '#22d3ee' : '#475569'}
                  strokeWidth={isCpuResetActive ? '2' : '1.2'}
                />
                <circle cx="12" cy="12" r="7" fill={isCpuResetActive ? '#f87171' : '#dc2626'} />
                <text x="12" y="34" textAnchor="middle" fill="#e2e8f0" fontSize="6.5" fontFamily="monospace" fontWeight="700">
                  CPU RESET
                </text>
              </g>

              {/* PROG button */}
              <g
                data-board-control="true"
                transform="translate(115, 6)"
                onClick={onResetBoard}
                className="cursor-pointer"
                role="button"
                aria-label="PROG Reconfigure Button"
              >
                <rect x="0" y="0" width="22" height="22" rx="3" fill="#181c20" stroke="#475569" />
                <circle cx="11" cy="11" r="6" fill="#0f172a" stroke="#64748b" />
                <text x="11" y="32" textAnchor="middle" fill="#e2e8f0" fontSize="6.5" fontFamily="monospace" fontWeight="700">
                  PROG
                </text>
              </g>
            </g>

            {/* 5 TACTILE D-PAD PUSH BUTTONS */}
            {buttons.map((btn) => {
              const pressed = (hardwareState.buttonsMask & (1 << btn.id)) !== 0;
              return (
                <g
                  key={btn.label}
                  data-board-control="true"
                  transform={`translate(${btn.x}, ${btn.y})`}
                  onClick={() => onToggleButton(btn.id)}
                  className="cursor-pointer"
                  role="button"
                  aria-label={`Push Button ${btn.label} (${btn.pin})`}
                >
                  <rect
                    x="-13"
                    y="-13"
                    width="26"
                    height="26"
                    rx="3"
                    fill="#161b20"
                    stroke={pressed ? '#22d3ee' : '#475569'}
                    strokeWidth={pressed ? '2' : '1.2'}
                    filter={pressed ? 'url(#cyanOutline)' : undefined}
                  />
                  <circle
                    cx="0"
                    cy="0"
                    r="6.5"
                    fill={pressed ? '#22d3ee' : '#334155'}
                    stroke="#0f172a"
                    strokeWidth="1.2"
                  />
                  <text
                    x="0"
                    y="21"
                    textAnchor="middle"
                    fill="#e2e8f0"
                    fontSize="6.5"
                    fontFamily="monospace"
                    fontWeight="700"
                  >
                    {btn.label}({btn.pin})
                  </text>
                </g>
              );
            })}

            {/* DUAL 4-DIGIT (8-DIGIT) 7-SEGMENT DISPLAY */}
            <g transform="translate(132, 424)">
              {/* Left 4-digit module */}
              <rect x="0" y="0" width="166" height="54" rx="2" fill="#16191d" stroke="#334155" strokeWidth="1.5" />
              <SevenSegDigit x={14} y={10} char=" " lit={false} />
              <SevenSegDigit x={54} y={10} char=" " lit={false} />
              <SevenSegDigit x={94} y={10} char=" " lit={false} />
              <SevenSegDigit x={134} y={10} char=" " lit={false} />

              {/* Right 4-digit module (live hex readout e.g. A 5 2 C) */}
              <rect x="172" y="0" width="166" height="54" rx="2" fill="#16191d" stroke="#334155" strokeWidth="1.5" />
              <SevenSegDigit x={186} y={10} char={segChars[0]} lit={hardwareState.powerOn} />
              <SevenSegDigit x={226} y={10} char={segChars[1]} lit={hardwareState.powerOn} />
              <SevenSegDigit x={266} y={10} char={segChars[2]} lit={hardwareState.powerOn} />
              <SevenSegDigit x={306} y={10} char={segChars[3]} lit={hardwareState.powerOn} />
            </g>

            {/* 16 LEDs + 16 INTERACTIVE SLIDE SWITCHES (SW15..SW0, LD15..LD0) */}
            {Array.from({ length: 16 }).map((_, idx) => {
              const bit = 15 - idx; // SW15 on left, SW0 on right
              const swOn = (hardwareState.switchesMask & (1 << bit)) !== 0;
              const staticOn =
                hardwareState.powerOn && (activeMask & (1 << bit)) !== 0;
              const ledBrightness = !hardwareState.powerOn
                ? 0
                : ledTelemetry?.isPwmMode
                  ? (ledTelemetry.brightness[bit] ?? (staticOn ? 1 : 0))
                  : staticOn
                    ? 1
                    : 0;
              const ledColor = interpolateLedColor(ledBrightness);
              const x = 66 + idx * 34;

              return (
                <g key={bit}>
                  {/* LED above switch with real PWM dimming brightness */}
                  <rect
                    x={x + 9}
                    y="498"
                    width="10"
                    height="6"
                    rx="1"
                    fill={ledColor}
                    stroke="#0f172a"
                    strokeWidth="0.8"
                    filter={ledBrightness >= 0.65 ? 'url(#ledGreenGlow)' : undefined}
                  >
                    <title>
                      {`LD${bit} (${LED_PINS[idx]}): ${Math.round(ledBrightness * 100)}%`}
                    </title>
                  </rect>
                  {ledBrightness > 0.02 && ledBrightness < 0.65 && (
                    <rect
                      x={x + 8}
                      y="497"
                      width="12"
                      height="8"
                      rx="1.5"
                      fill="#4ade80"
                      opacity={ledBrightness * 0.45}
                      pointerEvents="none"
                    />
                  )}
                  {/* LED Pin label */}
                  <text
                    x={x + 14}
                    y="513"
                    textAnchor="middle"
                    fill="#cbd5e1"
                    fontSize="5.5"
                    fontFamily="monospace"
                  >
                    {bit}({LED_PINS[idx]})
                  </text>

                  {/* Interactive Slide Switch */}
                  <g
                    data-board-control="true"
                    onClick={() => onToggleSwitch(bit)}
                    className="cursor-pointer"
                    role="switch"
                    aria-checked={swOn}
                    aria-label={`Switch SW${bit} (${SW_PINS[idx]})`}
                  >
                    {/* Cyan highlight border when active, matching Screenshot 3 */}
                    <rect
                      x={x + 1}
                      y="524"
                      width="26"
                      height="52"
                      rx="3"
                      fill="#12161b"
                      stroke={swOn ? '#22d3ee' : '#334155'}
                      strokeWidth={swOn ? '2' : '1'}
                      filter={swOn ? 'url(#cyanOutline)' : undefined}
                    />
                    {/* Switch slot */}
                    <rect x={x + 7} y="530" width="14" height="40" rx="1.5" fill="#090c10" />
                    {/* Toggle slider */}
                    <rect
                      x={x + 8.5}
                      y={swOn ? 532 : 552}
                      width="11"
                      height="16"
                      rx="1.5"
                      fill={swOn ? '#38bdf8' : '#64748b'}
                      stroke="#cbd5e1"
                      strokeWidth="0.6"
                    />
                    {/* Switch pin label */}
                    <text
                      x={x + 14}
                      y="521"
                      textAnchor="middle"
                      fill={swOn ? '#67e8f9' : '#94a3b8'}
                      fontSize="5.5"
                      fontFamily="monospace"
                    >
                      {SW_PINS[idx]}
                    </text>
                  </g>
                </g>
              );
            })}

            {/* TEMP SENSOR label */}
            <text x="615" y="544" fill="#cbd5e1" fontSize="6.5" fontFamily="monospace" fontWeight="700">TEMP</text>
            <text x="612" y="553" fill="#cbd5e1" fontSize="6.5" fontFamily="monospace" fontWeight="700">SENSOR</text>
          </svg>
        </div>
      </div>

      {/* Right Board Inspector Panel (matching Screenshot 3) */}
      <aside className="w-full lg:w-[256px] xl:w-[272px] shrink-0 border-t lg:border-t-0 lg:border-l flex flex-col justify-between p-4 overflow-y-auto bg-white border-slate-200 dark:bg-[#0e131a] dark:border-[#1b232e]">
        <div className="space-y-5">
          {/* Header */}
          <div>
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[13px] font-semibold text-slate-900 dark:text-slate-100">
                Board inspector
              </h2>
              <div className="flex items-center gap-1.5 text-[10.5px] font-mono font-semibold text-emerald-600 dark:text-[#34d399]">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 dark:bg-[#34d399]" />
                <span>CONNECTED</span>
              </div>
            </div>
            <p className="text-[11.5px] text-slate-500 dark:text-slate-400 mt-1">
              Digilent Nexys 4 DDR · Artix-7
            </p>
          </div>

          <div className="h-px bg-slate-200 dark:bg-[#1c2430]" />

          {/* Clock Source */}
          <div className="space-y-2">
            <label className="block text-[10.5px] font-semibold tracking-wider uppercase text-slate-500 dark:text-slate-400">
              CLOCK SOURCE
            </label>
            <div className="relative">
              <select
                value={hardwareState.clockSourceLabel}
                onChange={(e) => onChangeClockSource(e.target.value)}
                className="w-full appearance-none px-3 py-2 pr-8 rounded-md border text-[12.5px] font-mono focus:outline-none focus:ring-2 focus:ring-cyan-500/40 bg-slate-50 border-slate-200 text-slate-900 dark:bg-[#131922] dark:border-[#242e3b] dark:text-slate-100"
              >
                <option value="100 MHz">100 MHz</option>
                <option value="50 MHz">50 MHz</option>
                <option value="25 MHz">25 MHz</option>
                <option value="10 MHz">10 MHz</option>
                <option value="1 Hz">1 Hz (Manual)</option>
              </select>
              <ChevronDown className="w-3.5 h-3.5 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none text-slate-400" />
            </div>
          </div>

          <div className="h-px bg-slate-200 dark:bg-[#1c2430]" />

          {/* Pin Assignment */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-[10.5px] font-semibold tracking-wider uppercase text-slate-500 dark:text-slate-400">
                PIN ASSIGNMENT
              </span>
              <button
                type="button"
                onClick={onEditPins}
                className="text-[11.5px] font-medium text-cyan-600 hover:text-cyan-500 dark:text-[#22d3ee] dark:hover:text-cyan-300"
              >
                Edit
              </button>
            </div>

            <div className="space-y-1.5">
              {pins.map((pin) => (
                <div
                  key={pin.id}
                  className="grid grid-cols-[1fr_auto_auto] items-center gap-3 py-1 text-[11.5px] font-mono tabular-nums"
                >
                  <span className="text-cyan-700 dark:text-[#22d3ee] truncate">
                    {pin.signalName}
                  </span>
                  <span className="text-slate-600 dark:text-slate-300 text-right">
                    {pin.pinCode}
                  </span>
                  <span className="text-slate-400 dark:text-slate-500 text-right min-w-[44px]">
                    {pin.boardPort}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="h-px bg-slate-200 dark:bg-[#1c2430]" />

          {/* LIVE I/O */}
          <div className="space-y-2.5">
            <span className="block text-[10.5px] font-semibold tracking-wider uppercase text-slate-500 dark:text-slate-400">
              LIVE I/O
            </span>

            <div className="grid grid-cols-2 gap-2.5">
              <div className="p-2.5 rounded-md border bg-slate-50 border-slate-200 dark:bg-[#121821] dark:border-[#1f2936]">
                <div className="text-[10px] font-semibold tracking-wider uppercase text-slate-500 dark:text-slate-400">
                  INPUT
                </div>
                <div className="text-[12.5px] font-mono font-semibold text-cyan-700 dark:text-[#22d3ee] mt-1 tabular-nums">
                  16&apos;h{inputHex}
                </div>
              </div>

              <div className="p-2.5 rounded-md border bg-slate-50 border-slate-200 dark:bg-[#121821] dark:border-[#1f2936]">
                <div className="text-[10px] font-semibold tracking-wider uppercase text-slate-500 dark:text-slate-400">
                  OUTPUT
                </div>
                <div className="text-[12.5px] font-mono font-semibold text-violet-700 dark:text-[#a78bfa] mt-1 tabular-nums">
                  16&apos;h{outputHex}
                </div>
                {ledTelemetry && (ledTelemetry.isPwmMode || ledTelemetry.frames.length > 1) && (
                  <div className="text-[10px] font-mono text-emerald-600 dark:text-[#34d399] mt-0.5 tabular-nums">
                    {ledTelemetry.isPwmMode
                      ? `PWM · ${ledTelemetry.avgDutyPercent}% duty`
                      : ledTelemetry.behaviorLabel}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Reset Board State */}
        <button
          type="button"
          onClick={onResetBoard}
          className="mt-5 w-full flex items-center justify-center gap-2 px-3 py-2 rounded-md border text-[12px] font-medium transition-colors bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100 dark:bg-[#131922] dark:border-[#242e3b] dark:text-slate-300 dark:hover:bg-[#1b2430]"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span>Reset board state</span>
        </button>
      </aside>
    </div>
  );
};
