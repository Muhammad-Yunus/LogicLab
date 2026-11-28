import React, { useState, useRef, useEffect } from 'react';
import {
  Cpu,
  Share2,
  Settings,
  Square,
  Play,
  Sun,
  Moon,
  User as UserIcon,
  LogOut,
  FilePlus,
  Save,
  Download,
  RotateCcw,
  Terminal,
  PanelLeft,
  PanelRight,
  Menu,
} from 'lucide-react';
import type { AuthUser, WorkspaceTab } from '../types/logiclab';

interface TopBarProps {
  isRunning: boolean;
  onToggleRun: () => void;
  cloudStatus: 'saved' | 'saving' | 'error';
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  user: AuthUser | null;
  onOpenAuth: () => void;
  onLogout: () => void;
  onOpenShare: () => void;
  onOpenSettings: () => void;
  onNewProject: () => void;
  onSaveActiveFile: () => void;
  onExportVcd: () => void;
  onResetBoard: () => void;
  onSwitchTab: (tab: WorkspaceTab) => void;
  onToggleLeftPanel: () => void;
  onToggleCopilot: () => void;
  onFormatCode: () => void;
  projectName: string;
}

export const TopBar: React.FC<TopBarProps> = ({
  isRunning,
  onToggleRun,
  cloudStatus,
  theme,
  onToggleTheme,
  user,
  onOpenAuth,
  onLogout,
  onOpenShare,
  onOpenSettings,
  onNewProject,
  onSaveActiveFile,
  onExportVcd,
  onResetBoard,
  onSwitchTab,
  onToggleLeftPanel,
  onToggleCopilot,
  onFormatCode,
}) => {
  const [openMenu, setOpenMenu] = useState<'File' | 'Edit' | 'View' | 'Simulation' | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const menus: Record<
    'File' | 'Edit' | 'View' | 'Simulation',
    Array<{ label: string; shortcut?: string; icon: React.ReactNode; action: () => void }>
  > = {
    File: [
      {
        label: 'New FPGA Project',
        shortcut: 'Ctrl+N',
        icon: <FilePlus className="w-3.5 h-3.5" />,
        action: onNewProject,
      },
      {
        label: 'Save & Compile Source',
        shortcut: 'Ctrl+S',
        icon: <Save className="w-3.5 h-3.5" />,
        action: onSaveActiveFile,
      },
      {
        label: 'Export Waveform (.vcd)',
        icon: <Download className="w-3.5 h-3.5" />,
        action: onExportVcd,
      },
    ],
    Edit: [
      {
        label: 'Format SystemVerilog',
        shortcut: 'Shift+Alt+F',
        icon: <Terminal className="w-3.5 h-3.5" />,
        action: onFormatCode,
      },
      {
        label: 'Open Source Editor',
        icon: <Save className="w-3.5 h-3.5" />,
        action: () => onSwitchTab('code'),
      },
    ],
    View: [
      {
        label: theme === 'dark' ? 'Switch to Light Theme' : 'Switch to Dark Theme',
        icon: theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />,
        action: onToggleTheme,
      },
      {
        label: 'Toggle Explorer Sidebar',
        icon: <PanelLeft className="w-3.5 h-3.5" />,
        action: onToggleLeftPanel,
      },
      {
        label: 'Toggle Logic Copilot',
        icon: <PanelRight className="w-3.5 h-3.5" />,
        action: onToggleCopilot,
      },
    ],
    Simulation: [
      {
        label: isRunning ? 'Stop Live Simulation' : 'Start Live Simulation',
        icon: isRunning ? <Square className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />,
        action: onToggleRun,
      },
      {
        label: 'Inspect Testbench Results',
        icon: <Terminal className="w-3.5 h-3.5" />,
        action: () => onSwitchTab('testbench'),
      },
      {
        label: 'Reset Nexys 4 DDR Board',
        icon: <RotateCcw className="w-3.5 h-3.5" />,
        action: onResetBoard,
      },
    ],
  };

  return (
    <header
      ref={menuRef}
      className="relative z-40 flex items-center justify-between h-12 px-3 sm:px-4 border-b select-none bg-white border-slate-200 text-slate-900 dark:bg-[#0e1319] dark:border-[#1b232e] dark:text-slate-100 shrink-0"
    >
      {/* Left: Brand + Desktop Menus */}
      <div className="flex items-center gap-4 sm:gap-6 min-w-0">
        <div className="flex items-center gap-2.5 shrink-0">
          <div className="flex items-center justify-center w-7 h-7 rounded-md bg-cyan-50 border border-cyan-200 text-cyan-600 dark:bg-[#10252e] dark:border-[#1c4252] dark:text-[#22d3ee]">
            <Cpu className="w-4 h-4" />
          </div>
          <span className="text-[15px] font-bold tracking-tight whitespace-nowrap">
            LogicLab
          </span>
          <span className="px-1.5 py-0.5 text-[10px] font-semibold tracking-wider rounded bg-cyan-50 text-cyan-700 border border-cyan-200 dark:bg-[#142029] dark:text-[#38bdf8] dark:border-[#1f3442] whitespace-nowrap">
            BETA
          </span>
        </div>

        {/* Menu Links */}
        <nav className="hidden md:flex items-center gap-1">
          {(['File', 'Edit', 'View', 'Simulation'] as const).map((menuName) => (
            <div key={menuName} className="relative">
              <button
                type="button"
                onClick={() => setOpenMenu(openMenu === menuName ? null : menuName)}
                className={`px-2.5 py-1.5 text-[13px] font-medium rounded-md transition-colors whitespace-nowrap ${
                  openMenu === menuName
                    ? 'bg-slate-100 text-slate-900 dark:bg-[#18212b] dark:text-white'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100/70 dark:text-slate-400 dark:hover:text-slate-100 dark:hover:bg-[#161d26]'
                }`}
              >
                {menuName}
              </button>

              {openMenu === menuName && (
                <div className="absolute left-0 top-full mt-1.5 w-60 rounded-lg border shadow-xl py-1.5 z-50 bg-white border-slate-200 dark:bg-[#131922] dark:border-[#242e3b]">
                  {menus[menuName].map((item) => (
                    <button
                      key={item.label}
                      type="button"
                      onClick={() => {
                        setOpenMenu(null);
                        item.action();
                      }}
                      className="w-full flex items-center justify-between px-3 py-2 text-[12.5px] text-left text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-[#1b2430] transition-colors"
                    >
                      <span className="flex items-center gap-2.5">
                        <span className="text-slate-400 dark:text-slate-500">{item.icon}</span>
                        <span>{item.label}</span>
                      </span>
                      {item.shortcut && (
                        <span className="text-[11px] font-mono text-slate-400 dark:text-slate-500">
                          {item.shortcut}
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}
        </nav>

        {/* Mobile menu trigger */}
        <button
          type="button"
          onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
          className="md:hidden p-1.5 rounded-md text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-[#171f29]"
          aria-label="Toggle Menu"
        >
          <Menu className="w-4 h-4" />
        </button>
      </div>

      {/* Right: Cloud status + Theme + Stop/Run + Share + Auth/Settings */}
      <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
        {/* Real PostgreSQL sync status */}
        <div
          className="hidden sm:flex items-center gap-1.5 px-2 py-1 text-[12px] font-medium whitespace-nowrap"
          title="PostgreSQL workspace synchronization status"
        >
          <span
            className={`w-1.5 h-1.5 rounded-full ${
              cloudStatus === 'saved'
                ? 'bg-emerald-500 dark:bg-[#22c55e]'
                : cloudStatus === 'saving'
                  ? 'bg-amber-400'
                  : 'bg-rose-500'
            }`}
          />
          <span
            className={
              cloudStatus === 'saved'
                ? 'text-emerald-600 dark:text-[#4ade80]'
                : cloudStatus === 'saving'
                  ? 'text-amber-600 dark:text-amber-400'
                  : 'text-rose-600 dark:text-rose-400'
            }
          >
            {cloudStatus === 'saved'
              ? 'Cloud saved'
              : cloudStatus === 'saving'
                ? 'Syncing DB...'
                : 'Sync issue'}
          </span>
        </div>

        {/* Light / Dark Theme Quick Toggle */}
        <button
          type="button"
          onClick={onToggleTheme}
          className="flex items-center justify-center w-8 h-8 rounded-md border transition-colors bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100 dark:bg-[#141b23] dark:border-[#242e3b] dark:text-slate-300 dark:hover:bg-[#1b2430]"
          title={theme === 'dark' ? 'Switch to Light Theme' : 'Switch to Dark Theme'}
          aria-label="Toggle Theme"
        >
          {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
        </button>

        {/* Stop / Run Simulation Button */}
        <button
          type="button"
          onClick={onToggleRun}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md border text-[12.5px] font-medium transition-colors whitespace-nowrap shrink-0 ${
            isRunning
              ? 'bg-rose-50 border-rose-200 text-rose-700 hover:bg-rose-100 dark:bg-[#281519] dark:border-[#5b232a] dark:text-[#f87171] dark:hover:bg-[#361b20]'
              : 'bg-emerald-50 border-emerald-200 text-emerald-700 hover:bg-emerald-100 dark:bg-[#0f2922] dark:border-[#1b5446] dark:text-[#34d399] dark:hover:bg-[#14372d]'
          }`}
        >
          {isRunning ? (
            <>
              <span className="flex items-center justify-center w-3.5 h-3.5 rounded-full border border-current">
                <Square className="w-1.5 h-1.5 fill-current" />
              </span>
              <span>Stop</span>
            </>
          ) : (
            <>
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>Run</span>
            </>
          )}
        </button>

        {/* Share Button */}
        <button
          type="button"
          onClick={onOpenShare}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-md border text-[12.5px] font-medium transition-colors whitespace-nowrap shrink-0 bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100 dark:bg-[#151c24] dark:border-[#242e3b] dark:text-slate-200 dark:hover:bg-[#1c2530]"
        >
          <Share2 className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Share</span>
        </button>

        {/* Auth Account Button */}
        {user ? (
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onOpenAuth}
              className="hidden lg:flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border text-[12px] font-medium transition-colors whitespace-nowrap bg-cyan-50 border-cyan-200 text-cyan-800 dark:bg-[#12242d] dark:border-[#1f3d4d] dark:text-cyan-300"
              title={`Signed in as ${user.email}`}
            >
              <UserIcon className="w-3.5 h-3.5" />
              <span className="max-w-[96px] truncate">{user.name}</span>
            </button>
            <button
              type="button"
              onClick={onLogout}
              className="hidden lg:flex items-center justify-center w-8 h-8 rounded-md border transition-colors bg-slate-50 border-slate-200 text-slate-500 hover:text-rose-600 dark:bg-[#141b23] dark:border-[#242e3b] dark:text-slate-400 dark:hover:text-rose-400"
              title="Sign out"
              aria-label="Sign out"
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={onOpenAuth}
            className="hidden sm:flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border text-[12px] font-medium transition-colors whitespace-nowrap bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100 dark:bg-[#151c24] dark:border-[#242e3b] dark:text-slate-200 dark:hover:bg-[#1c2530]"
          >
            <UserIcon className="w-3.5 h-3.5" />
            <span>Sign in</span>
          </button>
        )}

        {/* Settings Gear */}
        <button
          type="button"
          onClick={onOpenSettings}
          className="flex items-center justify-center w-8 h-8 rounded-md border transition-colors bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100 dark:bg-[#141b23] dark:border-[#242e3b] dark:text-slate-400 dark:hover:text-slate-200 dark:hover:bg-[#1b2430]"
          title="Workspace Settings"
          aria-label="Workspace Settings"
        >
          <Settings className="w-4 h-4" />
        </button>
      </div>

      {/* Mobile Dropdown Drawer */}
      {mobileMenuOpen && (
        <div className="md:hidden absolute left-0 right-0 top-12 border-b shadow-lg p-3 space-y-2 z-50 bg-white border-slate-200 dark:bg-[#111720] dark:border-[#1f2835]">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => {
                onNewProject();
                setMobileMenuOpen(false);
              }}
              className="px-3 py-1.5 text-xs rounded-md border border-slate-200 dark:border-[#26303d]"
            >
              New Project
            </button>
            <button
              type="button"
              onClick={() => {
                onSaveActiveFile();
                setMobileMenuOpen(false);
              }}
              className="px-3 py-1.5 text-xs rounded-md border border-slate-200 dark:border-[#26303d]"
            >
              Save & Compile
            </button>
            <button
              type="button"
              onClick={() => {
                onOpenAuth();
                setMobileMenuOpen(false);
              }}
              className="px-3 py-1.5 text-xs rounded-md border border-slate-200 dark:border-[#26303d]"
            >
              {user ? `Account (${user.name})` : 'Sign in'}
            </button>
            <button
              type="button"
              onClick={() => {
                onToggleCopilot();
                setMobileMenuOpen(false);
              }}
              className="px-3 py-1.5 text-xs rounded-md border border-slate-200 dark:border-[#26303d]"
            >
              Logic Copilot
            </button>
          </div>
        </div>
      )}
    </header>
  );
};
