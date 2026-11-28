import React from 'react';
import { CheckCircle2, XCircle, Play, RefreshCw } from 'lucide-react';
import type {
  HardwareStateRecord,
  LedTelemetry,
  SimulationRunRecord,
} from '../types/logiclab';

interface TestbenchViewProps {
  simulationRun: SimulationRunRecord;
  hardwareState: HardwareStateRecord;
  ledTelemetry?: LedTelemetry;
  onRerunTestbench: () => void;
  onToggleSwitch: (bitIndex: number) => void;
  onOpenWaveform: () => void;
}

export const TestbenchView: React.FC<TestbenchViewProps> = ({
  simulationRun,
  hardwareState,
  ledTelemetry,
  onRerunTestbench,
  onToggleSwitch,
  onOpenWaveform,
}) => {
  const assertions = simulationRun.testbenchResults || [];
  const passedCount = assertions.filter((a) => a.passed).length;

  const swBin = hardwareState.switchesMask.toString(2).padStart(16, '0');
  const ledBin = hardwareState.ledsMask.toString(2).padStart(16, '0');
  const swHex = hardwareState.switchesMask.toString(16).toUpperCase().padStart(4, '0');
  const ledHex = hardwareState.ledsMask.toString(16).toUpperCase().padStart(4, '0');

  return (
    <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-6 space-y-6 bg-slate-50 dark:bg-[#090d12]">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Testbench &amp; Digital Representation View
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Live verification of <span className="font-mono">top_module_tb.sv</span> ·{' '}
            <span className="font-mono tabular-nums">
              {passedCount}/{assertions.length} assertions passing
            </span>
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onOpenWaveform}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-md border text-xs font-medium bg-white border-slate-200 text-slate-700 hover:bg-slate-100 dark:bg-[#131922] dark:border-[#242e3b] dark:text-slate-200 dark:hover:bg-[#1b2430]"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>View Waveform</span>
          </button>
          <button
            type="button"
            onClick={onRerunTestbench}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium bg-cyan-600 text-white hover:bg-cyan-500 transition-colors"
          >
            <Play className="w-3.5 h-3.5 fill-current" />
            <span>Run Testbench</span>
          </button>
        </div>
      </div>

      {/* Digital Representation Matrix */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="p-4 rounded-xl border bg-white border-slate-200 dark:bg-[#0e131a] dark:border-[#1b232e] space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Input Stimulus Vector (sw[15:0])
            </span>
            <span className="text-xs font-mono font-semibold text-cyan-700 dark:text-[#22d3ee] tabular-nums">
              16&apos;h{swHex} · {hardwareState.switchesMask}
            </span>
          </div>

          <div className="grid grid-cols-8 sm:grid-cols-16 gap-1">
            {swBin.split('').map((bitChar, idx) => {
              const bitIndex = 15 - idx;
              const isHigh = bitChar === '1';
              return (
                <button
                  key={bitIndex}
                  type="button"
                  onClick={() => onToggleSwitch(bitIndex)}
                  className={`flex flex-col items-center py-1.5 rounded border text-[11px] font-mono transition-colors ${
                    isHigh
                      ? 'bg-cyan-50 border-cyan-300 text-cyan-700 dark:bg-[#112933] dark:border-[#22d3ee] dark:text-[#22d3ee]'
                      : 'bg-slate-50 border-slate-200 text-slate-500 dark:bg-[#121821] dark:border-[#1e2734] dark:text-slate-500'
                  }`}
                  title={`Toggle sw[${bitIndex}]`}
                >
                  <span className="font-bold">{bitChar}</span>
                  <span className="text-[9px] opacity-70">{bitIndex}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="p-4 rounded-xl border bg-white border-slate-200 dark:bg-[#0e131a] dark:border-[#1b232e] space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Evaluated Output Register (led[15:0])
            </span>
            <span className="text-xs font-mono font-semibold text-violet-700 dark:text-[#a78bfa] tabular-nums">
              {ledTelemetry?.isPwmMode
                ? `PWM ${ledTelemetry.avgDutyPercent}% · 16'h${ledHex}`
                : `16'h${ledHex} · 7-Seg: ${hardwareState.sevenSegHex}`}
            </span>
          </div>

          <div className="grid grid-cols-8 sm:grid-cols-16 gap-1">
            {ledBin.split('').map((bitChar, idx) => {
              const bitIndex = 15 - idx;
              const isHigh = hardwareState.powerOn && bitChar === '1';
              const duty = hardwareState.powerOn
                ? (ledTelemetry?.brightness?.[bitIndex] ?? (isHigh ? 1 : 0))
                : 0;
              const dutyPct = Math.round(duty * 100);
              return (
                <div
                  key={bitIndex}
                  title={`led[${bitIndex}]: ${dutyPct}%`}
                  className={`flex flex-col items-center py-1.5 rounded border text-[11px] font-mono ${
                    isHigh || duty > 0.01
                      ? 'bg-emerald-50 border-emerald-300 text-emerald-700 dark:bg-[#102920] dark:border-[#34d399] dark:text-[#4ade80]'
                      : 'bg-slate-50 border-slate-200 text-slate-400 dark:bg-[#121821] dark:border-[#1e2734] dark:text-slate-600'
                  }`}
                >
                  <span className="font-bold">
                    {ledTelemetry?.isPwmMode && duty > 0.01 && duty < 0.99
                      ? `${dutyPct}%`
                      : isHigh
                        ? '1'
                        : '0'}
                  </span>
                  <span className="text-[9px] opacity-70">{bitIndex}</span>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Assertions Table */}
      <div className="rounded-xl border overflow-hidden bg-white border-slate-200 dark:bg-[#0e131a] dark:border-[#1b232e]">
        <div className="px-4 py-3 border-b border-slate-200 dark:border-[#1b232e] flex items-center justify-between">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Simulation Assertions Log
          </span>
          <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
            Duration: {simulationRun.durationNs} ns @ {hardwareState.clockSourceLabel}
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-[#1b232e] text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-[#111720]">
                <th className="py-2.5 px-4 font-semibold">Status</th>
                <th className="py-2.5 px-4 font-semibold">Assertion</th>
                <th className="py-2.5 px-4 font-semibold">Time</th>
                <th className="py-2.5 px-4 font-semibold">Expected</th>
                <th className="py-2.5 px-4 font-semibold">Actual</th>
                <th className="py-2.5 px-4 font-semibold">Detail</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-[#18202b]">
              {assertions.map((a) => (
                <tr
                  key={a.id}
                  className="hover:bg-slate-50 dark:hover:bg-[#131a24] transition-colors"
                >
                  <td className="py-2.5 px-4 whitespace-nowrap">
                    {a.passed ? (
                      <span className="inline-flex items-center gap-1.5 font-mono text-emerald-600 dark:text-[#34d399]">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>PASS</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 font-mono text-amber-600 dark:text-amber-400">
                        <XCircle className="w-3.5 h-3.5" />
                        <span>WARN</span>
                      </span>
                    )}
                  </td>
                  <td className="py-2.5 px-4 font-medium text-slate-900 dark:text-slate-100">
                    {a.name}
                  </td>
                  <td className="py-2.5 px-4 font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                    {a.timeNs} ns
                  </td>
                  <td className="py-2.5 px-4 font-mono text-slate-600 dark:text-slate-300">
                    {a.expected}
                  </td>
                  <td className="py-2.5 px-4 font-mono text-cyan-700 dark:text-[#22d3ee]">
                    {a.actual}
                  </td>
                  <td className="py-2.5 px-4 text-slate-600 dark:text-slate-400">
                    {a.message}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
