import React from 'react';
import {
  FileCode2,
  Search,
  GitBranch,
  PencilRuler,
  LayoutGrid,
  HelpCircle,
  Settings,
} from 'lucide-react';
import type { ActivityPanel } from '../types/logiclab';

interface ActivityRailProps {
  activePanel: ActivityPanel | null;
  onSelectPanel: (panel: ActivityPanel) => void;
  onOpenHelp: () => void;
  onOpenSettings: () => void;
}

export const ActivityRail: React.FC<ActivityRailProps> = ({
  activePanel,
  onSelectPanel,
  onOpenHelp,
  onOpenSettings,
}) => {
  const topItems: Array<{ id: ActivityPanel; label: string; icon: React.ReactNode }> = [
    { id: 'explorer', label: 'Project Explorer', icon: <FileCode2 className="w-[18px] h-[18px]" /> },
    { id: 'search', label: 'Search Project', icon: <Search className="w-[18px] h-[18px]" /> },
    { id: 'revisions', label: 'Revision Timeline', icon: <GitBranch className="w-[18px] h-[18px]" /> },
    { id: 'constraints', label: 'Pin Constraints', icon: <PencilRuler className="w-[18px] h-[18px]" /> },
    { id: 'ip_catalog', label: 'IP Module Catalog', icon: <LayoutGrid className="w-[18px] h-[18px]" /> },
  ];

  return (
    <aside className="flex flex-col items-center justify-between w-12 py-3 border-r select-none shrink-0 bg-slate-50 border-slate-200 dark:bg-[#0c1016] dark:border-[#1b232e]">
      <div className="flex flex-col items-center gap-2">
        {topItems.map((item) => {
          const isActive = activePanel === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectPanel(item.id)}
              title={item.label}
              aria-label={item.label}
              className={`flex items-center justify-center w-9 h-9 rounded-lg border transition-colors ${
                isActive
                  ? 'bg-cyan-50 border-cyan-200 text-cyan-600 dark:bg-[#11262e] dark:border-[#1f4959] dark:text-[#22d3ee]'
                  : 'border-transparent text-slate-500 hover:text-slate-900 hover:bg-slate-200/60 dark:text-slate-500 dark:hover:text-slate-200 dark:hover:bg-[#161e28]'
              }`}
            >
              {item.icon}
            </button>
          );
        })}
      </div>

      <div className="flex flex-col items-center gap-2">
        <button
          type="button"
          onClick={onOpenHelp}
          title="Shortcuts & FPGA Reference"
          aria-label="Help"
          className="flex items-center justify-center w-9 h-9 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-200/60 dark:text-slate-500 dark:hover:text-slate-200 dark:hover:bg-[#161e28] transition-colors"
        >
          <HelpCircle className="w-[18px] h-[18px]" />
        </button>
        <button
          type="button"
          onClick={onOpenSettings}
          title="Settings & Theme"
          aria-label="Settings"
          className="flex items-center justify-center w-9 h-9 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-200/60 dark:text-slate-500 dark:hover:text-slate-200 dark:hover:bg-[#161e28] transition-colors"
        >
          <Settings className="w-[18px] h-[18px]" />
        </button>
      </div>
    </aside>
  );
};
