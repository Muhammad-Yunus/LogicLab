import React, { useState, useEffect, useCallback } from 'react';
import { Sparkles, AlertTriangle, RefreshCw } from 'lucide-react';
import { TopBar } from './components/TopBar';
import { ActivityRail } from './components/ActivityRail';
import { WorkspaceTabs } from './components/WorkspaceTabs';
import { LeftSidebarPanel } from './components/LeftSidebarPanel';
import { HardwareView } from './components/HardwareView';
import { WaveformView } from './components/WaveformView';
import { NetlistView } from './components/NetlistView';
import { TestbenchView } from './components/TestbenchView';
import { CodeView } from './components/CodeView';
import { LogicCopilotSidebar } from './components/LogicCopilotSidebar';
import {
  AuthModal,
  HelpModal,
  NewFileModal,
  PinAssignmentModal,
  SettingsModal,
  ShareModal,
  SuggestedFixModal,
} from './components/Modals';
import type {
  ActivityPanel,
  AuthUser,
  SuggestedFix,
  WorkspacePayload,
  WorkspaceTab,
} from './types/logiclab';

export default function App() {
  const [theme, setTheme] = useState<'dark' | 'light'>('light');
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('hardware');
  const [activePanel, setActivePanel] = useState<ActivityPanel | null>(null);
  const [showCopilotDesktop, setShowCopilotDesktop] = useState(true);
  const [showCopilotMobile, setShowCopilotMobile] = useState(false);

  // In-memory auth session (never persisted in browser storage)
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);

  // Workspace state from PostgreSQL
  const [workspace, setWorkspace] = useState<WorkspacePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [cloudStatus, setCloudStatus] = useState<'saved' | 'saving' | 'error'>('saved');

  // Active file & editor draft state
  const [activeFileId, setActiveFileId] = useState<number | null>(null);
  const [draftContent, setDraftContent] = useState<string>('');
  const [isSavingFile, setIsSavingFile] = useState(false);

  // Copilot state
  const [copilotSending, setCopilotSending] = useState(false);
  const [copilotError, setCopilotError] = useState<string | null>(null);

  // Modals
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [shareModalOpen, setShareModalOpen] = useState(false);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [pinModalOpen, setPinModalOpen] = useState(false);
  const [newFileModalOpen, setNewFileModalOpen] = useState(false);
  const [helpModalOpen, setHelpModalOpen] = useState(false);
  const [activeFix, setActiveFix] = useState<SuggestedFix | null>(null);
  const [activeFixMessageId, setActiveFixMessageId] = useState<number | null>(null);

  // Sync Tailwind v4 .dark class on <html>
  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [theme]);

  const apiFetch = useCallback(
    async (url: string, options: RequestInit = {}) => {
      const headers = new Headers(options.headers);
      if (!headers.has('Content-Type') && options.body) {
        headers.set('Content-Type', 'application/json');
      }
      if (authToken) {
        headers.set('Authorization', `Bearer ${authToken}`);
      }
      return fetch(url, { ...options, headers });
    },
    [authToken]
  );

  const loadWorkspace = useCallback(
    async (opts?: { projectId?: number; tokenOverride?: string }) => {
      setLoading(true);
      setLoadError(null);
      try {
        const params = new URLSearchParams(window.location.search);
        const shareSlug = params.get('share');
        const query = new URLSearchParams();
        if (shareSlug) query.set('share', shareSlug);
        if (opts?.projectId) query.set('projectId', String(opts.projectId));

        const headers: Record<string, string> = {};
        const effectiveToken = opts?.tokenOverride ?? authToken;
        if (effectiveToken) {
          headers.Authorization = `Bearer ${effectiveToken}`;
        }

        const res = await fetch(
          `/api/workspace${query.toString() ? `?${query.toString()}` : ''}`,
          { headers }
        );
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || 'Failed to load workspace from PostgreSQL');
        }
        setWorkspace(data);
        const defaultFile =
          data.files.find((f: { path: string }) => f.path.endsWith('top_module.sv')) ??
          data.files[0] ??
          null;
        if (defaultFile) {
          setActiveFileId(defaultFile.id);
          setDraftContent(defaultFile.content);
        }
        setCloudStatus('saved');
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : 'Unable to connect to backend');
        setCloudStatus('error');
      } finally {
        setLoading(false);
      }
    },
    [authToken]
  );

  useEffect(() => {
    loadWorkspace();
  }, [loadWorkspace]);

  // Select tab & automatically open Explorer when switching to Code (matching Screenshot 2)
  const handleSelectTab = (tab: WorkspaceTab) => {
    setActiveTab(tab);
    if (tab === 'code' && !activePanel) {
      setActivePanel('explorer');
    } else if ((tab === 'hardware' || tab === 'waveform') && activePanel === 'explorer') {
      setActivePanel(null);
    }
  };

  const handleSelectPanel = (panel: ActivityPanel) => {
    setActivePanel((prev) => (prev === panel ? null : panel));
  };

  const activeFile =
    workspace?.files.find((f) => f.id === activeFileId) ?? workspace?.files[0] ?? null;

  const isDirty = Boolean(activeFile && draftContent !== activeFile.content);

  const handleSelectFile = (fileId: number) => {
    if (!workspace) return;
    const found = workspace.files.find((f) => f.id === fileId);
    if (found) {
      setActiveFileId(found.id);
      setDraftContent(found.content);
      setActiveTab('code');
    }
  };

  const handleSaveFile = useCallback(
    async (
      customSummary?: string,
      overrideFileId?: number,
      overrideContent?: string,
      appliedMessageId?: number | null
    ) => {
      if (!workspace) return;
      const targetId = overrideFileId ?? activeFile?.id;
      const targetContent = overrideContent ?? draftContent;
      if (!targetId) return;

      setIsSavingFile(true);
      setCloudStatus('saving');
      try {
        const res = await apiFetch(
          `/api/projects/${workspace.project.id}/files/${targetId}`,
          {
            method: 'PUT',
            body: JSON.stringify({
              content: targetContent,
              summary: customSummary ?? `Updated ${activeFile?.path ?? 'RTL'}`,
              ...(appliedMessageId ? { appliedMessageId } : {}),
            }),
          }
        );
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to save file');
        setWorkspace((prev) => ({
          ...data,
          projects: data.projects ?? prev?.projects ?? (data.project ? [data.project] : []),
        }));
        if (targetId === activeFileId || overrideFileId === targetId) {
          setDraftContent(targetContent);
        }
        setCloudStatus('saved');
      } catch (err) {
        setCloudStatus('error');
        setCopilotError(err instanceof Error ? err.message : 'Save failed');
      } finally {
        setIsSavingFile(false);
      }
    },
    [workspace, activeFile, draftContent, activeFileId, apiFetch]
  );

  const updateHardware = async (payload: Record<string, unknown>) => {
    if (!workspace) return;
    setCloudStatus('saving');
    try {
      const res = await apiFetch(
        `/api/projects/${workspace.project.id}/hardware`,
        {
          method: 'PUT',
          body: JSON.stringify(payload),
        }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Hardware update failed');
      setWorkspace((prev) =>
        prev
          ? {
              ...prev,
              hardwareState: data.hardwareState,
              simulationRun: data.simulationRun ?? prev.simulationRun,
              compileErrors: data.compileErrors ?? prev.compileErrors,
              ledTelemetry: data.ledTelemetry ?? prev.ledTelemetry,
            }
          : prev
      );
      setCloudStatus('saved');
    } catch {
      setCloudStatus('error');
    }
  };

  const handleToggleSwitch = (bitIndex: number) => {
    if (!workspace) return;
    const nextMask = workspace.hardwareState.switchesMask ^ (1 << bitIndex);
    updateHardware({ switchesMask: nextMask });
  };

  const handleToggleButton = (bitIndex: number) => {
    if (!workspace) return;
    const nextMask = workspace.hardwareState.buttonsMask ^ (1 << bitIndex);
    updateHardware({ buttonsMask: nextMask });
  };

  const handleTogglePower = () => {
    if (!workspace) return;
    updateHardware({ powerOn: !workspace.hardwareState.powerOn });
  };

  const handleChangeClockSource = (label: string) => {
    updateHardware({ clockSourceLabel: label });
  };

  const handleResetBoard = () => {
    updateHardware({ reset: true });
  };

  const handleToggleRun = () => {
    if (!workspace) return;
    updateHardware({ isRunning: !workspace.hardwareState.isRunning });
  };

  const updateSimulation = async (payload: Record<string, unknown>) => {
    if (!workspace) return;
    setCloudStatus('saving');
    try {
      const res = await apiFetch(
        `/api/projects/${workspace.project.id}/simulation`,
        {
          method: 'PUT',
          body: JSON.stringify(payload),
        }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Simulation update failed');
      setWorkspace((prev) =>
        prev ? { ...prev, simulationRun: data.simulationRun } : prev
      );
      setCloudStatus('saved');
    } catch {
      setCloudStatus('error');
    }
  };

  const handleSendCopilot = async (prompt: string) => {
    if (!workspace) return;
    setCopilotSending(true);
    setCopilotError(null);
    setCloudStatus('saving');
    try {
      const res = await apiFetch(
        `/api/projects/${workspace.project.id}/copilot`,
        {
          method: 'POST',
          body: JSON.stringify({
            prompt,
            activeFilePath: activeFile?.path ?? 'src/top_module.sv',
            activeFileContent: draftContent,
          }),
        }
      );
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Logic Copilot request failed');
      }
      if (data.workspace) {
        setWorkspace((prev) => ({
          ...data.workspace,
          projects:
            data.workspace.projects ??
            prev?.projects ??
            (data.workspace.project ? [data.workspace.project] : []),
        }));
        if (data.appliedFilePath) {
          const updatedTarget = data.workspace.files.find(
            (f: { path: string }) => f.path === data.appliedFilePath
          );
          if (updatedTarget) {
            setActiveFileId(updatedTarget.id);
            setDraftContent(updatedTarget.content);
          }
        }
      } else {
        setWorkspace((prev) =>
          prev ? { ...prev, copilotMessages: data.copilotMessages } : prev
        );
      }
      setCloudStatus('saved');
    } catch (err) {
      setCopilotError(err instanceof Error ? err.message : 'Copilot error');
      setCloudStatus('error');
    } finally {
      setCopilotSending(false);
    }
  };

  const handleResetCopilot = async () => {
    if (!workspace) return;
    setCopilotError(null);
    const res = await apiFetch(`/api/projects/${workspace.project.id}/copilot`, {
      method: 'DELETE',
    });
    const data = await res.json();
    if (res.ok) {
      setWorkspace((prev) =>
        prev ? { ...prev, copilotMessages: data.copilotMessages } : prev
      );
    }
  };

  const handleApplyFix = async (fix: SuggestedFix, messageId?: number | null) => {
    if (!workspace) return;
    const cleanPath = fix.filePath.trim().replace(/^\.\//, '').replace(/^\/+/, '');
    const fixBase = cleanPath.split('/').pop() ?? cleanPath;
    const targetFile =
      workspace.files.find((f) => f.path === cleanPath) ??
      workspace.files.find((f) => f.path.split('/').pop() === fixBase) ??
      activeFile;
    if (!targetFile) return;

    setActiveFileId(targetFile.id);
    setDraftContent(fix.updatedContent);
    await handleSaveFile(
      `Applied Copilot fix: ${fix.title}`,
      targetFile.id,
      fix.updatedContent,
      messageId ?? activeFixMessageId
    );
    setActiveTab('code');
    setActivePanel('explorer');
  };

  const handleExportVcd = () => {
    if (!workspace?.simulationRun) return;
    const sigs = workspace.simulationRun.waveformData;
    const syms = ['!', '@', '#', '$', '%', '^', '&', '*'];
    let vcd = `$date\n  ${new Date().toISOString()}\n$end\n$version LogicLab FPGA Simulator $end\n$timescale 1ns $end\n$scope module top_module_tb $end\n`;
    sigs.forEach((s, i) => {
      vcd += `$var wire ${s.width} ${syms[i % syms.length]} ${s.name} $end\n`;
    });
    vcd += `$upscope $end\n$enddefinitions $end\n`;

    const timeSet = new Set<number>();
    sigs.forEach((s) => s.samples.forEach((p) => timeSet.add(p.timeNs)));
    const times = Array.from(timeSet).sort((a, b) => a - b);

    times.forEach((t) => {
      vcd += `#${t}\n`;
      sigs.forEach((s, i) => {
        const hit = s.samples.find((p) => p.timeNs === t);
        if (hit) {
          if (s.width === 1) {
            vcd += `${hit.value}${syms[i % syms.length]}\n`;
          } else {
            const bin = parseInt(hit.value, 16)
              .toString(2)
              .padStart(s.width, '0');
            vcd += `b${bin} ${syms[i % syms.length]}\n`;
          }
        }
      });
    });

    const blob = new Blob([vcd], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${workspace.project.name.toLowerCase()}_sim.vcd`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleFormatCode = () => {
    if (!draftContent) return;
    const formatted = draftContent
      .split('\n')
      .map((line) => line.replace(/\s+$/, ''))
      .join('\n');
    setDraftContent(formatted);
  };

  const handleRestoreRevision = async (revId: number) => {
    if (!workspace) return;
    setCloudStatus('saving');
    const res = await apiFetch(
      `/api/projects/${workspace.project.id}/revisions/${revId}/restore`,
      { method: 'POST' }
    );
    const data = await res.json();
    if (res.ok) {
      setWorkspace((prev) => ({
        ...data,
        projects: data.projects ?? prev?.projects ?? (data.project ? [data.project] : []),
      }));
      const match = data.files.find((f: { id: number }) => f.id === activeFileId) ?? data.files[0];
      if (match) {
        setActiveFileId(match.id);
        setDraftContent(match.content);
      }
      setCloudStatus('saved');
    } else {
      setCloudStatus('error');
    }
  };

  const handleSavePins = async (
    pins: Array<{
      signalName: string;
      pinCode: string;
      boardPort: string;
      direction: string;
      width: number;
    }>
  ) => {
    if (!workspace) return;
    setCloudStatus('saving');
    const res = await apiFetch(`/api/projects/${workspace.project.id}/pins`, {
      method: 'PUT',
      body: JSON.stringify({ pins }),
    });
    const data = await res.json();
    if (res.ok) {
      setWorkspace((prev) => (prev ? { ...prev, pins: data.pins } : prev));
      setCloudStatus('saved');
    } else {
      setCloudStatus('error');
    }
  };

  const handleCreateFile = async (path: string, folder: string, language: string) => {
    if (!workspace) return;
    const modName = path.split('/').pop()?.replace(/\.(sv|v|xdc)$/, '') || 'new_module';
    const template =
      language === 'XDC'
        ? `## Constraints: ${path}\n`
        : `module ${modName} (\n  input  logic clk,\n  input  logic rst_n\n);\n\nendmodule\n`;

    const res = await apiFetch(`/api/projects/${workspace.project.id}/files`, {
      method: 'POST',
      body: JSON.stringify({ path, folder, language, content: template }),
    });
    const data = await res.json();
    if (res.ok) {
      setWorkspace((prev) => ({
        ...data,
        projects: data.projects ?? prev?.projects ?? (data.project ? [data.project] : []),
      }));
      const created = data.files.find((f: { path: string }) => f.path === path);
      if (created) {
        setActiveFileId(created.id);
        setDraftContent(created.content);
        setActiveTab('code');
      }
    }
  };

  const handleCreateProject = async (name: string) => {
    const res = await apiFetch('/api/projects', {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
    const data = await res.json();
    if (res.ok) {
      setWorkspace((prev) => ({
        ...data,
        projects: data.projects ?? prev?.projects ?? (data.project ? [data.project] : []),
      }));
      const first = data.files[0];
      if (first) {
        setActiveFileId(first.id);
        setDraftContent(first.content);
      }
    }
  };

  // Loading & DB Error States
  if (loading && !workspace) {
    return (
      <div className="h-screen w-screen flex flex-col items-center justify-center bg-slate-50 text-slate-900 dark:bg-[#090d12] dark:text-slate-200 gap-3">
        <div className="w-8 h-8 rounded-lg border-2 border-cyan-500 border-t-transparent animate-spin" />
        <p className="text-xs font-mono text-slate-500 dark:text-slate-400">
          Connecting to PostgreSQL &amp; initializing LogicLab FPGA workspace...
        </p>
      </div>
    );
  }

  if (loadError || !workspace) {
    return (
      <div className="h-screen w-screen flex items-center justify-center p-6 bg-slate-50 dark:bg-[#090d12] text-slate-900 dark:text-slate-100">
        <div className="max-w-md w-full p-6 rounded-xl border bg-white border-slate-200 dark:bg-[#111720] dark:border-[#222d3b] space-y-4">
          <div className="flex items-center gap-2.5 text-amber-600 dark:text-amber-400">
            <AlertTriangle className="w-5 h-5 shrink-0" />
            <h1 className="text-base font-semibold">PostgreSQL Connection Required</h1>
          </div>
          <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
            {loadError || 'Unable to connect to PostgreSQL database.'}
          </p>
          <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
            Add{' '}
            <code className="font-mono text-cyan-600 dark:text-[#22d3ee]">DATABASE_HOST</code>,{' '}
            <code className="font-mono text-cyan-600 dark:text-[#22d3ee]">DATABASE_PORT</code>,{' '}
            <code className="font-mono text-cyan-600 dark:text-[#22d3ee]">DATABASE_NAME</code>,{' '}
            <code className="font-mono text-cyan-600 dark:text-[#22d3ee]">DATABASE_USER</code>, and{' '}
            <code className="font-mono text-cyan-600 dark:text-[#22d3ee]">DATABASE_PASSWORD</code> in{' '}
            <strong>Settings &gt; Secrets</strong> so Drizzle ORM can persist your FPGA projects, hardware states, and simulation traces.
          </p>
          <button
            type="button"
            onClick={() => loadWorkspace()}
            className="flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold bg-cyan-600 text-white hover:bg-cyan-500"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Retry Connection</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-screen w-screen overflow-hidden bg-slate-50 text-slate-900 dark:bg-[#090d12] dark:text-slate-100">
      {/* Top Application Header */}
      <TopBar
        isRunning={workspace.hardwareState.isRunning}
        onToggleRun={handleToggleRun}
        cloudStatus={cloudStatus}
        theme={theme}
        onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        user={authUser}
        onOpenAuth={() => setAuthModalOpen(true)}
        onLogout={() => {
          setAuthToken(null);
          setAuthUser(null);
          loadWorkspace({ tokenOverride: '' });
        }}
        onOpenShare={() => setShareModalOpen(true)}
        onOpenSettings={() => setSettingsModalOpen(true)}
        onNewProject={() => setAuthModalOpen(true)}
        onSaveActiveFile={() => handleSaveFile()}
        onExportVcd={handleExportVcd}
        onResetBoard={handleResetBoard}
        onSwitchTab={handleSelectTab}
        onToggleLeftPanel={() =>
          setActivePanel((p) => (p ? null : 'explorer'))
        }
        onToggleCopilot={() => {
          if (window.innerWidth < 1024) {
            setShowCopilotMobile((v) => !v);
          } else {
            setShowCopilotDesktop((v) => !v);
          }
        }}
        onFormatCode={handleFormatCode}
        projectName={workspace.project.name}
      />

      {/* Main Workbench Area */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        {/* Far-Left Activity Icon Rail */}
        <ActivityRail
          activePanel={activePanel}
          onSelectPanel={handleSelectPanel}
          onOpenHelp={() => setHelpModalOpen(true)}
          onOpenSettings={() => setSettingsModalOpen(true)}
        />

        {/* Center + Sub-Tabs + Optional Left Sidebar */}
        <div className="flex flex-col flex-1 min-w-0 min-h-0 overflow-hidden">
          <WorkspaceTabs
            activeTab={activeTab}
            onSelectTab={handleSelectTab}
            moduleCount={workspace.simulationRun.moduleCount}
            cellCount={workspace.simulationRun.cellCount}
            onRecompile={() => handleSaveFile('Manual RTL recompile')}
            onExportVcd={handleExportVcd}
            onToggleCopilot={() => {
              if (window.innerWidth < 1024) {
                setShowCopilotMobile((v) => !v);
              } else {
                setShowCopilotDesktop((v) => !v);
              }
            }}
          />

          <div className="flex flex-1 min-h-0 overflow-hidden relative">
            {/* Collapsible Explorer / Search / Revisions / Constraints / IP Catalog */}
            {activePanel && (
              <LeftSidebarPanel
                activePanel={activePanel}
                projectName={workspace.project.name}
                files={workspace.files}
                activeFileId={activeFile?.id ?? null}
                onSelectFile={handleSelectFile}
                onNewFile={() => setNewFileModalOpen(true)}
                parsedModules={workspace.parsedModules}
                revisions={workspace.revisions}
                onRestoreRevision={handleRestoreRevision}
                pins={workspace.pins}
                onOpenEditPins={() => setPinModalOpen(true)}
                onInsertSnippet={(snippet, label) => {
                  if (!activeFile) return;
                  const updated = draftContent.replace(
                    /\nendmodule\s*$/,
                    `${snippet}\nendmodule`
                  );
                  setDraftContent(updated);
                  handleSaveFile(label, activeFile.id, updated);
                  setActiveTab('code');
                }}
              />
            )}

            {/* Primary Viewport Tab Content */}
            {activeTab === 'hardware' && (
              <HardwareView
                hardwareState={workspace.hardwareState}
                pins={workspace.pins}
                ledTelemetry={workspace.ledTelemetry}
                onToggleSwitch={handleToggleSwitch}
                onToggleButton={handleToggleButton}
                onTogglePower={handleTogglePower}
                onChangeClockSource={handleChangeClockSource}
                onResetBoard={handleResetBoard}
                onEditPins={() => setPinModalOpen(true)}
              />
            )}

            {activeTab === 'waveform' && (
              <WaveformView
                simulationRun={workspace.simulationRun}
                isRunning={workspace.hardwareState.isRunning}
                onUpdateCursor={(cursorNs) => updateSimulation({ cursorNs })}
                onUpdateNsPerDiv={(nsPerDiv) => updateSimulation({ nsPerDiv })}
                onRerunDuration={(durationNs) =>
                  updateSimulation({ durationNs, rerun: true })
                }
              />
            )}

            {activeTab === 'netlist' && (
              <NetlistView
                simulationRun={workspace.simulationRun}
                onJumpToCode={(line) => {
                  const topFile =
                    workspace.files.find((f) => f.path.endsWith('top_module.sv')) ??
                    workspace.files[0];
                  if (topFile) {
                    setActiveFileId(topFile.id);
                    setDraftContent(topFile.content);
                  }
                  void line;
                  setActiveTab('code');
                  setActivePanel('explorer');
                }}
              />
            )}

            {activeTab === 'testbench' && (
              <TestbenchView
                simulationRun={workspace.simulationRun}
                hardwareState={workspace.hardwareState}
                ledTelemetry={workspace.ledTelemetry}
                onRerunTestbench={() => updateSimulation({ rerun: true })}
                onToggleSwitch={handleToggleSwitch}
                onOpenWaveform={() => handleSelectTab('waveform')}
              />
            )}

            {activeTab === 'code' && (
              <CodeView
                file={activeFile}
                draftContent={draftContent}
                onChangeContent={setDraftContent}
                onSaveFile={() => handleSaveFile()}
                isSaving={isSavingFile}
                isDirty={isDirty}
                compileErrors={workspace.compileErrors}
              />
            )}

            {/* Mobile Floating Copilot Toggle Button */}
            <button
              type="button"
              onClick={() => setShowCopilotMobile(true)}
              className="lg:hidden fixed bottom-4 right-4 z-30 flex items-center gap-1.5 px-3.5 py-2 rounded-full shadow-lg border text-xs font-semibold bg-cyan-600 border-cyan-500 text-white"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>Copilot</span>
            </button>
          </div>
        </div>

        {/* Desktop Right Logic Copilot Sidebar */}
        {showCopilotDesktop && (
          <div className="hidden lg:flex h-full shrink-0">
            <LogicCopilotSidebar
              messages={workspace.copilotMessages}
              activeFilePath={activeFile?.path ?? 'src/top_module.sv'}
              isSending={copilotSending}
              errorMessage={copilotError}
              onSendPrompt={handleSendCopilot}
              onResetThread={handleResetCopilot}
              onViewSuggestedFix={(fix, msgId) => {
                setActiveFix(fix);
                setActiveFixMessageId(msgId);
              }}
              onApplyFixDirect={(fix, msgId) => handleApplyFix(fix, msgId)}
            />
          </div>
        )}

        {/* Mobile/Tablet Slide-over Copilot Drawer */}
        {showCopilotMobile && (
          <div className="lg:hidden fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-xs">
            <div className="h-full w-full max-w-sm">
              <LogicCopilotSidebar
                messages={workspace.copilotMessages}
                activeFilePath={activeFile?.path ?? 'src/top_module.sv'}
                isSending={copilotSending}
                errorMessage={copilotError}
                onSendPrompt={handleSendCopilot}
                onResetThread={handleResetCopilot}
                onViewSuggestedFix={(fix, msgId) => {
                  setShowCopilotMobile(false);
                  setActiveFix(fix);
                  setActiveFixMessageId(msgId);
                }}
                onApplyFixDirect={async (fix, msgId) => {
                  await handleApplyFix(fix, msgId);
                  setShowCopilotMobile(false);
                }}
                onCloseMobile={() => setShowCopilotMobile(false)}
              />
            </div>
          </div>
        )}
      </div>

      {/* Modals */}
      <AuthModal
        isOpen={authModalOpen}
        onClose={() => setAuthModalOpen(false)}
        user={authUser}
        projects={workspace.projects}
        activeProjectId={workspace.project.id}
        onAuthSuccess={(token, user) => {
          setAuthToken(token);
          setAuthUser(user);
          loadWorkspace({ tokenOverride: token });
        }}
        onSelectProject={(projectId) => loadWorkspace({ projectId })}
        onCreateProject={handleCreateProject}
      />

      <SuggestedFixModal
        fix={activeFix}
        onClose={() => {
          setActiveFix(null);
          setActiveFixMessageId(null);
        }}
        onApply={(fix) => handleApplyFix(fix, activeFixMessageId)}
      />

      <PinAssignmentModal
        isOpen={pinModalOpen}
        onClose={() => setPinModalOpen(false)}
        pins={workspace.pins}
        onSavePins={handleSavePins}
      />

      <ShareModal
        isOpen={shareModalOpen}
        onClose={() => setShareModalOpen(false)}
        shareSlug={workspace.project.shareSlug}
        projectName={workspace.project.name}
      />

      <SettingsModal
        isOpen={settingsModalOpen}
        onClose={() => setSettingsModalOpen(false)}
        theme={theme}
        onSetTheme={setTheme}
        clockSourceLabel={workspace.hardwareState.clockSourceLabel}
        onChangeClock={handleChangeClockSource}
      />

      <NewFileModal
        isOpen={newFileModalOpen}
        onClose={() => setNewFileModalOpen(false)}
        onCreateFile={handleCreateFile}
      />

      <HelpModal
        isOpen={helpModalOpen}
        onClose={() => setHelpModalOpen(false)}
      />
    </div>
  );
}
