import React, { useState } from 'react';
import {
  X,
  Check,
  Copy,
  Sun,
  Moon,
  AlertCircle,
  KeyRound,
  Cpu,
  Plus,
  Trash2,
} from 'lucide-react';
import type {
  AuthUser,
  PinAssignmentRecord,
  ProjectRecord,
  SuggestedFix,
} from '../types/logiclab';

/* ---------- Auth Modal ---------- */
export const AuthModal: React.FC<{
  isOpen: boolean;
  onClose: () => void;
  user: AuthUser | null;
  projects: ProjectRecord[];
  activeProjectId: number;
  onAuthSuccess: (token: string, user: AuthUser) => void;
  onSelectProject: (projectId: number) => void;
  onCreateProject: (name: string) => Promise<void>;
}> = ({
  isOpen,
  onClose,
  user,
  projects,
  activeProjectId,
  onAuthSuccess,
  onSelectProject,
  onCreateProject,
}) => {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [newProjName, setNewProjName] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const endpoint = mode === 'login' ? '/api/auth/login' : '/api/auth/register';
      const body =
        mode === 'login' ? { email, password } : { email, name, password };
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Authentication failed');
      }
      onAuthSuccess(data.token, data.user);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication error');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
      <div className="w-full max-w-md rounded-xl border shadow-2xl bg-white border-slate-200 dark:bg-[#111720] dark:border-[#222d3b] overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-[#1e2734]">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-cyan-600 dark:text-[#22d3ee]" />
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              {user ? 'Engineer Account & Projects' : 'Sign in to LogicLab'}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {user ? (
          <div className="p-5 space-y-4">
            <div className="p-3 rounded-lg border bg-slate-50 border-slate-200 dark:bg-[#151d28] dark:border-[#242f3e]">
              <div className="text-xs text-slate-500 dark:text-slate-400">Signed in as</div>
              <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
                {user.name}
              </div>
              <div className="text-xs font-mono text-cyan-700 dark:text-[#22d3ee]">
                {user.email}
              </div>
            </div>

            <div className="space-y-2">
              <div className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Your PostgreSQL Workspaces
              </div>
              <div className="max-h-40 overflow-y-auto space-y-1.5">
                {(projects ?? []).map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      onSelectProject(p.id);
                      onClose();
                    }}
                    className={`w-full flex items-center justify-between px-3 py-2 rounded-lg border text-xs transition-colors ${
                      p.id === activeProjectId
                        ? 'bg-cyan-50 border-cyan-300 text-cyan-900 dark:bg-[#122630] dark:border-[#22d3ee] dark:text-slate-100'
                        : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50 dark:bg-[#131a24] dark:border-[#222d3b] dark:text-slate-300'
                    }`}
                  >
                    <span className="font-mono font-semibold">{p.name}</span>
                    <span className="text-[11px] text-slate-400">{p.boardTarget}</span>
                  </button>
                ))}
              </div>
            </div>

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!newProjName.trim()) return;
                setLoading(true);
                await onCreateProject(newProjName.trim());
                setNewProjName('');
                setLoading(false);
                onClose();
              }}
              className="flex gap-2 pt-2 border-t border-slate-200 dark:border-[#1e2734]"
            >
              <input
                type="text"
                value={newProjName}
                onChange={(e) => setNewProjName(e.target.value)}
                placeholder="New project name (e.g. SPI_DAC)"
                className="flex-1 px-3 py-2 rounded-lg border text-xs font-mono bg-slate-50 border-slate-200 text-slate-900 dark:bg-[#0d1219] dark:border-[#25303f] dark:text-slate-100"
              />
              <button
                type="submit"
                disabled={loading || !newProjName.trim()}
                className="px-3 py-2 rounded-lg text-xs font-medium bg-cyan-600 text-white hover:bg-cyan-500 disabled:opacity-50"
              >
                Create
              </button>
            </form>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="p-5 space-y-4">
            <div className="grid grid-cols-2 p-1 rounded-lg bg-slate-100 dark:bg-[#0c1016]">
              <button
                type="button"
                onClick={() => {
                  setMode('login');
                  setError(null);
                }}
                className={`py-1.5 text-xs font-medium rounded-md transition-colors ${
                  mode === 'login'
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-[#18212d] dark:text-white'
                    : 'text-slate-500'
                }`}
              >
                Sign In
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('register');
                  setError(null);
                }}
                className={`py-1.5 text-xs font-medium rounded-md transition-colors ${
                  mode === 'register'
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-[#18212d] dark:text-white'
                    : 'text-slate-500'
                }`}
              >
                Create Account
              </button>
            </div>

            {error && (
              <div className="p-2.5 rounded-lg border text-xs flex items-center gap-2 bg-rose-50 border-rose-200 text-rose-700 dark:bg-[#241317] dark:border-[#4b212a] dark:text-[#fca5a5]">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {mode === 'register' && (
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Engineer Name
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Ari Pratama"
                  className="w-full px-3 py-2 rounded-lg border text-xs bg-slate-50 border-slate-200 text-slate-900 dark:bg-[#0d1219] dark:border-[#25303f] dark:text-slate-100"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Email Address
              </label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="engineer@logiclab.dev"
                className="w-full px-3 py-2 rounded-lg border text-xs bg-slate-50 border-slate-200 text-slate-900 dark:bg-[#0d1219] dark:border-[#25303f] dark:text-slate-100"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Password (min. 8 characters)
              </label>
              <input
                type="password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full px-3 py-2 rounded-lg border text-xs bg-slate-50 border-slate-200 text-slate-900 dark:bg-[#0d1219] dark:border-[#25303f] dark:text-slate-100"
              />
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full py-2.5 rounded-lg text-xs font-semibold bg-cyan-600 hover:bg-cyan-500 text-white transition-colors disabled:opacity-50"
            >
              {loading
                ? 'Authenticating...'
                : mode === 'login'
                  ? 'Sign In to Workspace'
                  : 'Create Account & Provision FPGA Workspace'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
};

/* ---------- Suggested Fix Diff Modal ---------- */
export const SuggestedFixModal: React.FC<{
  fix: SuggestedFix | null;
  onClose: () => void;
  onApply: (fix: SuggestedFix) => Promise<void>;
}> = ({ fix, onClose, onApply }) => {
  const [applying, setApplying] = useState(false);
  if (!fix) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
      <div className="w-full max-w-xl rounded-xl border shadow-2xl bg-white border-slate-200 dark:bg-[#111720] dark:border-[#222d3b] overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-[#1e2734]">
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {fix.title}
              </h3>
              {fix.applied && (
                <span className="px-2 py-0.5 rounded text-[10.5px] font-semibold bg-emerald-100 text-emerald-700 dark:bg-[#102c22] dark:text-[#34d399]">
                  Applied &amp; Compiled
                </span>
              )}
            </div>
            <p className="text-xs font-mono text-cyan-600 dark:text-[#22d3ee] mt-0.5">
              {fix.filePath}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {fix.description && (
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              {fix.description}
            </p>
          )}

          <div className="rounded-lg border overflow-hidden font-mono text-xs border-slate-200 dark:border-[#222d3b] max-h-72 overflow-y-auto">
            {fix.originalSnippet && (
              <div className="p-3 bg-rose-50 text-rose-800 dark:bg-[#231217] dark:text-[#fca5a5] border-b border-slate-200 dark:border-[#222d3b] whitespace-pre-wrap">
                {fix.originalSnippet
                  .split('\n')
                  .map((l) => `- ${l}`)
                  .join('\n')}
              </div>
            )}
            <div className="p-3 bg-emerald-50 text-emerald-800 dark:bg-[#0e241c] dark:text-[#6ee7b7] whitespace-pre-wrap">
              {(fix.replacementSnippet || fix.updatedContent)
                .split('\n')
                .map((l) => `+ ${l}`)
                .join('\n')}
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-lg border text-xs font-medium border-slate-200 text-slate-600 hover:bg-slate-100 dark:border-[#25303f] dark:text-slate-300 dark:hover:bg-[#18212d]"
            >
              {fix.applied ? 'Close' : 'Cancel'}
            </button>
            <button
              type="button"
              disabled={applying}
              onClick={async () => {
                setApplying(true);
                await onApply(fix);
                setApplying(false);
                onClose();
              }}
              className="flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-cyan-600 hover:bg-cyan-500 text-white disabled:opacity-50"
            >
              <Check className="w-3.5 h-3.5" />
              <span>
                {applying
                  ? 'Applying & Compiling...'
                  : fix.applied
                    ? 'Re-apply & Recompile'
                    : 'Apply Fix & Recompile'}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

/* ---------- Pin Assignment Editor Modal ---------- */
export const PinAssignmentModal: React.FC<{
  isOpen: boolean;
  onClose: () => void;
  pins: PinAssignmentRecord[];
  onSavePins: (
    pins: Array<{
      signalName: string;
      pinCode: string;
      boardPort: string;
      direction: string;
      width: number;
    }>
  ) => Promise<void>;
}> = ({ isOpen, onClose, pins, onSavePins }) => {
  const [rows, setRows] = useState(() =>
    pins.map((p) => ({
      signalName: p.signalName,
      pinCode: p.pinCode,
      boardPort: p.boardPort,
      direction: p.direction,
      width: p.width,
    }))
  );
  const [saving, setSaving] = useState(false);

  React.useEffect(() => {
    setRows(
      pins.map((p) => ({
        signalName: p.signalName,
        pinCode: p.pinCode,
        boardPort: p.boardPort,
        direction: p.direction,
        width: p.width,
      }))
    );
  }, [pins, isOpen]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
      <div className="w-full max-w-lg rounded-xl border shadow-2xl bg-white border-slate-200 dark:bg-[#111720] dark:border-[#222d3b] overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-[#1e2734]">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Nexys 4 DDR Pin Assignment Editor
          </h3>
          <button type="button" onClick={onClose} className="text-slate-400">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-3">
          <div className="space-y-2 max-h-64 overflow-y-auto">
            {rows.map((row, idx) => (
              <div key={idx} className="grid grid-cols-[1fr_90px_80px_28px] gap-2 items-center">
                <input
                  value={row.signalName}
                  onChange={(e) => {
                    const copy = [...rows];
                    copy[idx].signalName = e.target.value;
                    setRows(copy);
                  }}
                  className="px-2.5 py-1.5 rounded border text-xs font-mono bg-slate-50 border-slate-200 dark:bg-[#0d1219] dark:border-[#25303f] dark:text-cyan-300"
                />
                <input
                  value={row.pinCode}
                  onChange={(e) => {
                    const copy = [...rows];
                    copy[idx].pinCode = e.target.value;
                    setRows(copy);
                  }}
                  className="px-2.5 py-1.5 rounded border text-xs font-mono bg-slate-50 border-slate-200 dark:bg-[#0d1219] dark:border-[#25303f] dark:text-slate-200"
                />
                <input
                  value={row.boardPort}
                  onChange={(e) => {
                    const copy = [...rows];
                    copy[idx].boardPort = e.target.value;
                    setRows(copy);
                  }}
                  className="px-2.5 py-1.5 rounded border text-xs font-mono bg-slate-50 border-slate-200 dark:bg-[#0d1219] dark:border-[#25303f] dark:text-slate-300"
                />
                <button
                  type="button"
                  onClick={() => setRows(rows.filter((_, i) => i !== idx))}
                  className="p-1.5 text-slate-400 hover:text-rose-500"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>

          <button
            type="button"
            onClick={() =>
              setRows([
                ...rows,
                { signalName: 'uart_rx', pinCode: 'C4', boardPort: 'UART', direction: 'input', width: 1 },
              ])
            }
            className="flex items-center gap-1.5 text-xs font-medium text-cyan-600 dark:text-[#22d3ee]"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Constraint Pin</span>
          </button>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200 dark:border-[#1e2734]">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded-lg border text-xs font-medium border-slate-200 dark:border-[#25303f]"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={async () => {
                setSaving(true);
                await onSavePins(rows.filter((r) => r.signalName.trim() && r.pinCode.trim()));
                setSaving(false);
                onClose();
              }}
              className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-cyan-600 text-white hover:bg-cyan-500"
            >
              {saving ? 'Saving...' : 'Save Constraints'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

/* ---------- Share Modal ---------- */
export const ShareModal: React.FC<{
  isOpen: boolean;
  onClose: () => void;
  shareSlug: string;
  projectName: string;
}> = ({ isOpen, onClose, shareSlug, projectName }) => {
  const [copied, setCopied] = useState(false);
  if (!isOpen) return null;

  const shareUrl = `${window.location.origin}/?share=${shareSlug}`;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
      <div className="w-full max-w-md rounded-xl border shadow-2xl bg-white border-slate-200 dark:bg-[#111720] dark:border-[#222d3b] p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Share Workspace · {projectName}
          </h3>
          <button type="button" onClick={onClose} className="text-slate-400">
            <X className="w-4 h-4" />
          </button>
        </div>
        <p className="text-xs text-slate-600 dark:text-slate-400">
          Anyone with this PostgreSQL workspace link can inspect your Nexys 4 DDR board state, SystemVerilog files, and live waveforms.
        </p>
        <div className="flex items-center gap-2">
          <input
            readOnly
            value={shareUrl}
            className="flex-1 px-3 py-2 rounded-lg border text-xs font-mono bg-slate-50 border-slate-200 text-slate-700 dark:bg-[#0d1219] dark:border-[#25303f] dark:text-slate-200"
          />
          <button
            type="button"
            onClick={() => {
              navigator.clipboard.writeText(shareUrl);
              setCopied(true);
              setTimeout(() => setCopied(false), 2000);
            }}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-cyan-600 text-white hover:bg-cyan-500"
          >
            {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};

/* ---------- Settings Modal ---------- */
export const SettingsModal: React.FC<{
  isOpen: boolean;
  onClose: () => void;
  theme: 'dark' | 'light';
  onSetTheme: (theme: 'dark' | 'light') => void;
  clockSourceLabel: string;
  onChangeClock: (label: string) => void;
}> = ({ isOpen, onClose, theme, onSetTheme, clockSourceLabel, onChangeClock }) => {
  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
      <div className="w-full max-w-md rounded-xl border shadow-2xl bg-white border-slate-200 dark:bg-[#111720] dark:border-[#222d3b] p-5 space-y-5">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            LogicLab Preferences
          </h3>
          <button type="button" onClick={onClose} className="text-slate-400">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-2">
          <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Appearance Theme
          </label>
          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => onSetTheme('dark')}
              className={`flex items-center justify-center gap-2 py-2.5 rounded-lg border text-xs font-medium ${
                theme === 'dark'
                  ? 'bg-[#122630] border-[#22d3ee] text-[#22d3ee]'
                  : 'border-slate-200 text-slate-600 dark:border-[#25303f] dark:text-slate-400'
              }`}
            >
              <Moon className="w-3.5 h-3.5" />
              <span>Dark Theme</span>
            </button>
            <button
              type="button"
              onClick={() => onSetTheme('light')}
              className={`flex items-center justify-center gap-2 py-2.5 rounded-lg border text-xs font-medium ${
                theme === 'light'
                  ? 'bg-cyan-50 border-cyan-500 text-cyan-800'
                  : 'border-slate-200 text-slate-600 dark:border-[#25303f] dark:text-slate-400'
              }`}
            >
              <Sun className="w-3.5 h-3.5" />
              <span>Light Theme</span>
            </button>
          </div>
        </div>

        <div className="space-y-2">
          <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            FPGA Master Clock Oscillator
          </label>
          <select
            value={clockSourceLabel}
            onChange={(e) => onChangeClock(e.target.value)}
            className="w-full px-3 py-2 rounded-lg border text-xs font-mono bg-slate-50 border-slate-200 text-slate-900 dark:bg-[#0d1219] dark:border-[#25303f] dark:text-slate-100"
          >
            <option value="100 MHz">100 MHz (E3 Crystal)</option>
            <option value="50 MHz">50 MHz (Divided)</option>
            <option value="25 MHz">25 MHz (VGA Pixel Clock)</option>
            <option value="10 MHz">10 MHz</option>
          </select>
        </div>
      </div>
    </div>
  );
};

/* ---------- New File Modal ---------- */
export const NewFileModal: React.FC<{
  isOpen: boolean;
  onClose: () => void;
  onCreateFile: (path: string, folder: string, language: string) => Promise<void>;
}> = ({ isOpen, onClose, onCreateFile }) => {
  const [name, setName] = useState('pwm_driver.sv');
  const [folder, setFolder] = useState<'src' | 'testbench' | 'constraints'>('src');
  const [creating, setCreating] = useState(false);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (!name.trim()) return;
          setCreating(true);
          const cleanName = name.trim().replace(/^\/+/, '');
          const fullPath = cleanName.includes('/') ? cleanName : `${folder}/${cleanName}`;
          const lang = fullPath.endsWith('.xdc') ? 'XDC' : 'SystemVerilog';
          await onCreateFile(fullPath, folder, lang);
          setCreating(false);
          onClose();
        }}
        className="w-full max-w-sm rounded-xl border shadow-2xl bg-white border-slate-200 dark:bg-[#111720] dark:border-[#222d3b] p-5 space-y-4"
      >
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Create New Source File
          </h3>
          <button type="button" onClick={onClose} className="text-slate-400">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-3">
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
              Folder
            </label>
            <select
              value={folder}
              onChange={(e) => setFolder(e.target.value as 'src' | 'testbench' | 'constraints')}
              className="w-full px-3 py-2 rounded-lg border text-xs bg-slate-50 border-slate-200 dark:bg-[#0d1219] dark:border-[#25303f] dark:text-slate-100"
            >
              <option value="src">src</option>
              <option value="testbench">testbench</option>
              <option value="constraints">constraints</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
              Filename
            </label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border text-xs font-mono bg-slate-50 border-slate-200 dark:bg-[#0d1219] dark:border-[#25303f] dark:text-slate-100"
            />
          </div>
        </div>

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-lg border text-xs border-slate-200 dark:border-[#25303f]"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={creating}
            className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-cyan-600 text-white hover:bg-cyan-500"
          >
            {creating ? 'Creating...' : 'Create File'}
          </button>
        </div>
      </form>
    </div>
  );
};

/* ---------- Help Modal ---------- */
export const HelpModal: React.FC<{ isOpen: boolean; onClose: () => void }> = ({
  isOpen,
  onClose,
}) => {
  if (!isOpen) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
      <div className="w-full max-w-md rounded-xl border shadow-2xl bg-white border-slate-200 dark:bg-[#111720] dark:border-[#222d3b] p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Cpu className="w-4 h-4 text-cyan-500" />
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              LogicLab Shortcuts &amp; Board Guide
            </h3>
          </div>
          <button type="button" onClick={onClose} className="text-slate-400">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="space-y-2 text-xs text-slate-600 dark:text-slate-300">
          <div className="flex justify-between py-1.5 border-b border-slate-100 dark:border-[#1e2734]">
            <span>Save &amp; Compile SystemVerilog</span>
            <span className="font-mono text-cyan-600 dark:text-[#22d3ee]">Ctrl+S / Cmd+S</span>
          </div>
          <div className="flex justify-between py-1.5 border-b border-slate-100 dark:border-[#1e2734]">
            <span>Board Switches SW[15:0]</span>
            <span className="font-mono">Click any toggle on PCB</span>
          </div>
          <div className="flex justify-between py-1.5 border-b border-slate-100 dark:border-[#1e2734]">
            <span>Active-Low Reset (rst_n)</span>
            <span className="font-mono">Click red CPU RESET (D9)</span>
          </div>
          <div className="flex justify-between py-1.5">
            <span>Waveform Time Cursor</span>
            <span className="font-mono">Click or drag anywhere</span>
          </div>
        </div>
      </div>
    </div>
  );
};
