import React, { useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  FileCode2,
  FileCog,
  MoreHorizontal,
  Plus,
  RotateCcw,
  Search as SearchIcon,
  Cpu,
} from 'lucide-react';
import type {
  ActivityPanel,
  ParsedModuleInfo,
  PinAssignmentRecord,
  ProjectFileRecord,
  ProjectRevisionRecord,
} from '../types/logiclab';

interface LeftSidebarPanelProps {
  activePanel: ActivityPanel;
  projectName: string;
  files: ProjectFileRecord[];
  activeFileId: number | null;
  onSelectFile: (fileId: number) => void;
  onNewFile: () => void;
  parsedModules: ParsedModuleInfo[];
  revisions: ProjectRevisionRecord[];
  onRestoreRevision: (revId: number) => void;
  pins: PinAssignmentRecord[];
  onOpenEditPins: () => void;
  onInsertSnippet: (snippet: string, label: string) => void;
}

const IP_SNIPPETS = [
  {
    name: '7-Segment Hex Decoder',
    desc: 'Combinational 4-bit hex to 7-seg cathode lookup',
    code: `\n// 7-Segment Hex Decoder Instance\nlogic [6:0] seg_n;\nalways_comb begin\n  case (sw[3:0])\n    4'h0: seg_n = 7'b1000000;\n    4'h1: seg_n = 7'b1111001;\n    4'hA: seg_n = 7'b0001000;\n    default: seg_n = 7'b0100100;\n  endcase\nend\n`,
  },
  {
    name: 'Button Debouncer (20ms)',
    desc: 'Synchronizer + saturating counter filter for BTN inputs',
    code: `\n// 2-Stage Button Synchronizer\nlogic [1:0] btn_sync;\nalways_ff @(posedge clk or negedge rst_n) begin\n  if (!rst_n) btn_sync <= 2'b00;\n  else btn_sync <= {btn_sync[0], sw[0]};\nend\n`,
  },
  {
    name: 'PWM LED Dimmer (8-bit)',
    desc: 'Free-running 8-bit duty cycle comparator',
    code: `\n// 8-bit PWM Modulator\nlogic [7:0] pwm_cnt;\nalways_ff @(posedge clk or negedge rst_n) begin\n  if (!rst_n) pwm_cnt <= 8'd0;\n  else pwm_cnt <= pwm_cnt + 1'b1;\nend\n`,
  },
];

export const LeftSidebarPanel: React.FC<LeftSidebarPanelProps> = ({
  activePanel,
  projectName,
  files,
  activeFileId,
  onSelectFile,
  onNewFile,
  parsedModules,
  revisions,
  onRestoreRevision,
  pins,
  onOpenEditPins,
  onInsertSnippet,
}) => {
  const [rootOpen, setRootOpen] = useState(true);
  const [openFolders, setOpenFolders] = useState<Record<string, boolean>>({
    src: true,
    testbench: true,
    constraints: true,
  });
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [timelineOpen, setTimelineOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');

  const grouped = {
    src: files.filter((f) => f.folder === 'src'),
    testbench: files.filter((f) => f.folder === 'testbench'),
    constraints: files.filter((f) => f.folder === 'constraints'),
  };

  const renderFileIcon = (file: ProjectFileRecord, isActive: boolean) => {
    if (file.folder === 'constraints') {
      return <FileCog className="w-3.5 h-3.5 text-amber-500 shrink-0" />;
    }
    return (
      <FileCode2
        className={`w-3.5 h-3.5 shrink-0 ${
          isActive
            ? 'text-cyan-600 dark:text-[#22d3ee]'
            : 'text-sky-500/80 dark:text-[#38bdf8]/80'
        }`}
      />
    );
  };

  const getFileName = (filePath: string) => filePath.split('/').pop() ?? filePath;

  if (activePanel === 'search') {
    const term = searchTerm.trim().toLowerCase();
    const matches = term
      ? files
          .map((f) => {
            const lines = f.content.split('\n');
            const hitIdx = lines.findIndex((l) => l.toLowerCase().includes(term));
            return hitIdx >= 0
              ? { file: f, lineNum: hitIdx + 1, lineText: lines[hitIdx].trim() }
              : null;
          })
          .filter(Boolean)
      : [];

    return (
      <aside className="w-56 xl:w-60 shrink-0 border-r flex flex-col select-none bg-white border-slate-200 dark:bg-[#0b1016] dark:border-[#1b232e]">
        <div className="flex items-center justify-between h-9 px-3 border-b border-slate-200 dark:border-[#19212c]">
          <span className="text-[11px] font-semibold tracking-wider uppercase text-slate-500 dark:text-slate-400">
            SEARCH
          </span>
        </div>
        <div className="p-2.5">
          <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border bg-slate-50 border-slate-200 dark:bg-[#121821] dark:border-[#242e3b]">
            <SearchIcon className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Search HDL symbols..."
              className="w-full bg-transparent text-xs font-mono focus:outline-none text-slate-800 dark:text-slate-200"
            />
          </div>
        </div>
        <div className="flex-1 overflow-y-auto px-2 space-y-1">
          {!term && (
            <p className="px-2 py-2 text-[11.5px] text-slate-500 dark:text-slate-400">
              Type a signal, module, or pin name (e.g. slow_clk, always_ff, E3).
            </p>
          )}
          {term && matches.length === 0 && (
            <p className="px-2 py-2 text-[11.5px] text-slate-500 dark:text-slate-400">
              No matches found.
            </p>
          )}
          {matches.map((hit) =>
            hit ? (
              <button
                key={`${hit.file.id}-${hit.lineNum}`}
                type="button"
                onClick={() => onSelectFile(hit.file.id)}
                className="w-full text-left p-2 rounded-md hover:bg-slate-100 dark:hover:bg-[#141c26] transition-colors"
              >
                <div className="flex items-center justify-between text-[11.5px] font-medium text-cyan-700 dark:text-[#22d3ee]">
                  <span>{getFileName(hit.file.path)}</span>
                  <span className="font-mono text-[10px] text-slate-400">:{hit.lineNum}</span>
                </div>
                <div className="text-[11px] font-mono text-slate-600 dark:text-slate-400 truncate mt-0.5">
                  {hit.lineText}
                </div>
              </button>
            ) : null
          )}
        </div>
      </aside>
    );
  }

  if (activePanel === 'revisions') {
    return (
      <aside className="w-56 xl:w-60 shrink-0 border-r flex flex-col select-none bg-white border-slate-200 dark:bg-[#0b1016] dark:border-[#1b232e]">
        <div className="flex items-center justify-between h-9 px-3 border-b border-slate-200 dark:border-[#19212c]">
          <span className="text-[11px] font-semibold tracking-wider uppercase text-slate-500 dark:text-slate-400">
            DB REVISIONS
          </span>
        </div>
        <div className="flex-1 overflow-y-auto p-2.5 space-y-2">
          {revisions.map((rev) => (
            <div
              key={rev.id}
              className="p-2.5 rounded-md border bg-slate-50 border-slate-200 dark:bg-[#111720] dark:border-[#1e2734]"
            >
              <div className="text-[12px] font-medium text-slate-800 dark:text-slate-200 leading-snug">
                {rev.summary}
              </div>
              <div className="flex items-center justify-between mt-2">
                <span className="text-[10.5px] font-mono text-slate-500 dark:text-slate-400">
                  {new Date(rev.createdAt).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
                <button
                  type="button"
                  onClick={() => onRestoreRevision(rev.id)}
                  className="flex items-center gap-1 text-[11px] font-medium text-cyan-600 hover:text-cyan-500 dark:text-[#22d3ee]"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Restore</span>
                </button>
              </div>
            </div>
          ))}
        </div>
      </aside>
    );
  }

  if (activePanel === 'constraints') {
    return (
      <aside className="w-56 xl:w-60 shrink-0 border-r flex flex-col select-none bg-white border-slate-200 dark:bg-[#0b1016] dark:border-[#1b232e]">
        <div className="flex items-center justify-between h-9 px-3 border-b border-slate-200 dark:border-[#19212c]">
          <span className="text-[11px] font-semibold tracking-wider uppercase text-slate-500 dark:text-slate-400">
            PIN CONSTRAINTS
          </span>
          <button
            type="button"
            onClick={onOpenEditPins}
            className="text-[11px] font-medium text-cyan-600 dark:text-[#22d3ee]"
          >
            Edit
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-3 space-y-2">
          {pins.map((pin) => (
            <div
              key={pin.id}
              className="flex items-center justify-between px-2.5 py-2 rounded-md border text-xs font-mono bg-slate-50 border-slate-200 dark:bg-[#111720] dark:border-[#1e2734]"
            >
              <span className="text-cyan-700 dark:text-[#22d3ee]">{pin.signalName}</span>
              <span className="text-slate-500 dark:text-slate-400">
                {pin.pinCode} · {pin.boardPort}
              </span>
            </div>
          ))}
        </div>
      </aside>
    );
  }

  if (activePanel === 'ip_catalog') {
    return (
      <aside className="w-56 xl:w-60 shrink-0 border-r flex flex-col select-none bg-white border-slate-200 dark:bg-[#0b1016] dark:border-[#1b232e]">
        <div className="flex items-center justify-between h-9 px-3 border-b border-slate-200 dark:border-[#19212c]">
          <span className="text-[11px] font-semibold tracking-wider uppercase text-slate-500 dark:text-slate-400">
            IP CATALOG
          </span>
        </div>
        <div className="flex-1 overflow-y-auto p-2.5 space-y-2">
          {IP_SNIPPETS.map((ip) => (
            <div
              key={ip.name}
              className="p-2.5 rounded-md border bg-slate-50 border-slate-200 dark:bg-[#111720] dark:border-[#1e2734]"
            >
              <div className="flex items-center gap-1.5 text-[12px] font-semibold text-slate-800 dark:text-slate-200">
                <Cpu className="w-3.5 h-3.5 text-cyan-500" />
                <span>{ip.name}</span>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                {ip.desc}
              </p>
              <button
                type="button"
                onClick={() => onInsertSnippet(ip.code, `Inserted ${ip.name}`)}
                className="mt-2 w-full py-1 px-2 rounded text-[11px] font-medium bg-cyan-50 text-cyan-700 hover:bg-cyan-100 dark:bg-[#122731] dark:text-[#22d3ee] dark:hover:bg-[#173340] transition-colors"
              >
                + Insert into active file
              </button>
            </div>
          ))}
        </div>
      </aside>
    );
  }

  // Default: EXPLORER matching Screenshot 2
  return (
    <aside className="w-56 xl:w-60 shrink-0 border-r flex flex-col select-none bg-white border-slate-200 dark:bg-[#0b1016] dark:border-[#1b232e] overflow-y-auto">
      {/* EXPLORER Header */}
      <div className="flex items-center justify-between h-9 px-3.5 shrink-0">
        <span className="text-[11px] font-semibold tracking-wider uppercase text-slate-500 dark:text-slate-400">
          EXPLORER
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onNewFile}
            title="New SystemVerilog File"
            className="p-1 rounded text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:hover:text-slate-200 dark:hover:bg-[#161e28]"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onNewFile}
            title="Explorer Options"
            className="p-1 rounded text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:hover:text-slate-200 dark:hover:bg-[#161e28]"
          >
            <MoreHorizontal className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Root Project Folder */}
      <div className="flex-1 overflow-y-auto pb-2">
        <button
          type="button"
          onClick={() => setRootOpen(!rootOpen)}
          className="w-full flex items-center gap-1.5 px-2.5 py-1.5 text-[11.5px] font-semibold tracking-wide uppercase text-slate-800 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-[#131a23]"
        >
          {rootOpen ? (
            <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
          )}
          <span>{projectName}</span>
        </button>

        {rootOpen && (
          <div className="mt-0.5 space-y-0.5">
            {(['src', 'testbench', 'constraints'] as const).map((folder) => {
              const folderFiles = grouped[folder];
              const isOpen = openFolders[folder];
              return (
                <div key={folder}>
                  <button
                    type="button"
                    onClick={() =>
                      setOpenFolders((prev) => ({ ...prev, [folder]: !prev[folder] }))
                    }
                    className="w-full flex items-center gap-1.5 pl-4 pr-3 py-1 text-[12.5px] text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-[#131a23]"
                  >
                    {isOpen ? (
                      <ChevronDown className="w-3.5 h-3.5 text-slate-500" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5 text-slate-500" />
                    )}
                    {isOpen ? (
                      <FolderOpen className="w-3.5 h-3.5 text-sky-600 dark:text-[#38bdf8]" />
                    ) : (
                      <Folder className="w-3.5 h-3.5 text-sky-600 dark:text-[#38bdf8]" />
                    )}
                    <span>{folder}</span>
                  </button>

                  {isOpen && (
                    <div className="space-y-0.5 mt-0.5">
                      {folderFiles.map((file) => {
                        const isActive = file.id === activeFileId;
                        return (
                          <button
                            key={file.id}
                            type="button"
                            onClick={() => onSelectFile(file.id)}
                            className={`w-full flex items-center gap-2 pl-9 pr-3 py-1.5 text-[12.5px] font-mono transition-colors ${
                              isActive
                                ? 'bg-cyan-50 text-cyan-800 border-l-2 border-cyan-500 dark:bg-[#11242c] dark:text-[#e2f3f8] dark:border-[#22d3ee]'
                                : 'text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-[#131a23] dark:hover:text-slate-200'
                            }`}
                          >
                            {renderFileIcon(file, isActive)}
                            <span className="truncate">{getFileName(file.path)}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Collapsible OUTLINE & TIMELINE accordions at bottom matching Screenshot 2 */}
      <div className="border-t border-slate-200 dark:border-[#19212c] shrink-0">
        <button
          type="button"
          onClick={() => setOutlineOpen(!outlineOpen)}
          className="w-full flex items-center gap-1.5 px-3 py-2 text-[11px] font-semibold tracking-wider uppercase text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-[#131a23]"
        >
          {outlineOpen ? (
            <ChevronDown className="w-3.5 h-3.5" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5" />
          )}
          <span>OUTLINE</span>
        </button>

        {outlineOpen && (
          <div className="px-4 pb-2.5 max-h-40 overflow-y-auto space-y-1">
            {parsedModules.map((mod) => (
              <div key={mod.name} className="space-y-0.5">
                <div className="text-[11.5px] font-mono font-semibold text-cyan-700 dark:text-[#22d3ee]">
                  {mod.name}
                </div>
                {mod.outlineItems.slice(1, 8).map((item, idx) => (
                  <div
                    key={idx}
                    className="pl-3 text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate"
                  >
                    {item.kind === 'port' ? '• ' : item.kind === 'always' ? '⚡ ' : '◦ '}
                    {item.label}
                  </div>
                ))}
              </div>
            ))}
          </div>
        )}

        <div className="border-t border-slate-200 dark:border-[#19212c]">
          <button
            type="button"
            onClick={() => setTimelineOpen(!timelineOpen)}
            className="w-full flex items-center gap-1.5 px-3 py-2 text-[11px] font-semibold tracking-wider uppercase text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-[#131a23]"
          >
            {timelineOpen ? (
              <ChevronDown className="w-3.5 h-3.5" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5" />
            )}
            <span>TIMELINE</span>
          </button>

          {timelineOpen && (
            <div className="px-3 pb-2.5 max-h-40 overflow-y-auto space-y-1.5">
              {revisions.slice(0, 6).map((rev) => (
                <div
                  key={rev.id}
                  className="flex items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-400"
                >
                  <span className="truncate">{rev.summary}</span>
                  <button
                    type="button"
                    onClick={() => onRestoreRevision(rev.id)}
                    className="text-cyan-600 dark:text-[#22d3ee] shrink-0 hover:underline"
                  >
                    Restore
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </aside>
  );
};
