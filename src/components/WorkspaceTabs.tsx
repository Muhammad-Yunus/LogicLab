import React, { useState, useRef, useEffect } from 'react';
import {
  Cpu,
  Activity,
  GitFork,
  Wrench,
  Code2,
  MoreHorizontal,
  RefreshCw,
  Download,
  PanelRight,
} from 'lucide-react';
import type { WorkspaceTab } from '../types/logiclab';

interface WorkspaceTabsProps {
  activeTab: WorkspaceTab;
  onSelectTab: (tab: WorkspaceTab) => void;
  moduleCount: number;
  cellCount: number;
  onRecompile: () => void;
  onExportVcd: () => void;
  onToggleCopilot: () => void;
}

export const WorkspaceTabs: React.FC<WorkspaceTabsProps> = ({
  activeTab,
  onSelectTab,
  moduleCount,
  cellCount,
  onRecompile,
  onExportVcd,
  onToggleCopilot,
}) => {
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) {
        setMoreOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const tabs: Array<{ id: WorkspaceTab; label: string; icon: React.ReactNode }> = [
    { id: 'hardware', label: 'Hardware', icon: <Cpu className="w-3.5 h-3.5" /> },
    { id: 'waveform', label: 'Waveform', icon: <Activity className="w-3.5 h-3.5" /> },
    { id: 'netlist', label: 'Netlist', icon: <GitFork className="w-3.5 h-3.5" /> },
    { id: 'testbench', label: 'Testbench', icon: <Wrench className="w-3.5 h-3.5" /> },
    { id: 'code', label: 'Code', icon: <Code2 className="w-3.5 h-3.5" /> },
  ];

  return (
    <div className="flex items-center justify-between h-11 px-3 border-b select-none shrink-0 bg-white border-slate-200 dark:bg-[#0d1218] dark:border-[#1b232e]">
      <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
        {tabs.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onSelectTab(tab.id)}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[12.5px] font-medium transition-colors whitespace-nowrap shrink-0 border ${
                active
                  ? 'bg-cyan-50 border-cyan-200 text-cyan-700 dark:bg-[#11242c] dark:border-[#1d4252] dark:text-[#e2f3f8]'
                  : 'border-transparent text-slate-600 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-200 dark:hover:bg-[#151d26]'
              }`}
            >
              <span className={active ? 'text-cyan-600 dark:text-[#22d3ee]' : ''}>
                {tab.icon}
              </span>
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      <div className="flex items-center gap-3 shrink-0 pl-2">
        <div className="hidden sm:flex items-center gap-1.5 text-[12px] font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
          <Activity className="w-3.5 h-3.5 text-emerald-500 dark:text-[#34d399]" />
          <span>
            {moduleCount} modules · {cellCount} cells
          </span>
        </div>

        <div className="relative" ref={moreRef}>
          <button
            type="button"
            onClick={() => setMoreOpen(!moreOpen)}
            className="flex items-center justify-center w-7 h-7 rounded-md border transition-colors bg-slate-50 border-slate-200 text-slate-500 hover:text-slate-900 dark:bg-[#141b23] dark:border-[#242e3b] dark:text-slate-400 dark:hover:text-slate-200"
            title="Workspace Actions"
            aria-label="Workspace Actions"
          >
            <MoreHorizontal className="w-4 h-4" />
          </button>

          {moreOpen && (
            <div className="absolute right-0 top-full mt-1.5 w-48 rounded-lg border shadow-xl py-1 z-50 bg-white border-slate-200 dark:bg-[#131922] dark:border-[#242e3b]">
              <button
                type="button"
                onClick={() => {
                  setMoreOpen(false);
                  onRecompile();
                }}
                className="w-full flex items-center gap-2 px-3 py-2 text-xs text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-[#1b2430]"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Recompile & Elaborate</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMoreOpen(false);
                  onExportVcd();
                }}
                className="w-full flex items-center gap-2 px-3 py-2 text-xs text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-[#1b2430]"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Export VCD Trace</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMoreOpen(false);
                  onToggleCopilot();
                }}
                className="w-full flex items-center gap-2 px-3 py-2 text-xs text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-[#1b2430]"
              >
                <PanelRight className="w-3.5 h-3.5" />
                <span>Toggle Logic Copilot</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
