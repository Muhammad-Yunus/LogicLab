import React, { useState, useRef, useEffect } from 'react';
import {
  Sparkles,
  Plus,
  Bot,
  ChevronRight,
  Zap,
  Send,
  Loader2,
  AlertCircle,
  X,
  CheckCircle2,
  Play,
} from 'lucide-react';
import type { CopilotMessageRecord, SuggestedFix } from '../types/logiclab';

interface LogicCopilotSidebarProps {
  messages: CopilotMessageRecord[];
  activeFilePath: string;
  isSending: boolean;
  errorMessage: string | null;
  onSendPrompt: (prompt: string) => void;
  onResetThread: () => void;
  onViewSuggestedFix: (fix: SuggestedFix, messageId: number) => void;
  onApplyFixDirect: (fix: SuggestedFix, messageId: number) => Promise<void>;
  onCloseMobile?: () => void;
}

export const LogicCopilotSidebar: React.FC<LogicCopilotSidebarProps> = ({
  messages,
  activeFilePath,
  isSending,
  errorMessage,
  onSendPrompt,
  onResetThread,
  onViewSuggestedFix,
  onApplyFixDirect,
  onCloseMobile,
}) => {
  const [input, setInput] = useState('');
  const [attachContext, setAttachContext] = useState(false);
  const [applyingMsgId, setApplyingMsgId] = useState<number | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, isSending]);

  const handleSubmit = (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || isSending) return;
    const finalPrompt = attachContext
      ? `[Context: ${activeFilePath}] ${trimmed}`
      : trimmed;
    setInput('');
    setAttachContext(false);
    onSendPrompt(finalPrompt);
  };

  const renderHighlightedBody = (text: string) => {
    const parts = text.split(/(1 Hz|100 MHz|rst_n|slow_clk|always_ff)/g);
    return parts.map((part, idx) =>
      ['1 Hz', '100 MHz', 'rst_n', 'slow_clk', 'always_ff'].includes(part) ? (
        <span key={idx} className="text-cyan-600 dark:text-[#22d3ee] font-medium">
          {part}
        </span>
      ) : (
        <React.Fragment key={idx}>{part}</React.Fragment>
      )
    );
  };

  const lastAssistantWithActivity = [...messages]
    .reverse()
    .find((m) => m.role === 'assistant' && m.agentActivity && m.agentActivity.length > 0);

  return (
    <aside className="w-full sm:w-80 xl:w-[320px] shrink-0 border-l flex flex-col h-full bg-white border-slate-200 dark:bg-[#0d1218] dark:border-[#1b232e]">
      {/* Header matching Screenshot 1, 2, 3 */}
      <div className="flex items-center justify-between h-11 px-4 border-b shrink-0 border-slate-200 dark:border-[#1b232e]">
        <div className="flex items-center gap-2">
          <div className="relative flex items-center justify-center">
            <Sparkles className="w-4 h-4 text-cyan-600 dark:text-[#22d3ee]" />
          </div>
          <span className="text-[13.5px] font-semibold text-slate-900 dark:text-slate-100">
            Logic Copilot
          </span>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onResetThread}
            title="Start new copilot session"
            aria-label="New copilot thread"
            className="p-1 rounded text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-100 dark:hover:bg-[#17202b] transition-colors"
          >
            <Plus className="w-4 h-4" />
          </button>
          {onCloseMobile && (
            <button
              type="button"
              onClick={onCloseMobile}
              className="lg:hidden p-1 rounded text-slate-500 hover:text-slate-900 dark:text-slate-400"
              aria-label="Close Copilot"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Scrollable Thread */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto p-3.5 space-y-4">
        {messages.map((msg) => {
          if (msg.role === 'user') {
            return (
              <div key={msg.id} className="flex justify-end">
                <div className="max-w-[88%] px-3 py-2 rounded-lg text-[12.5px] bg-cyan-50 text-cyan-950 border border-cyan-200 dark:bg-[#122630] dark:text-slate-100 dark:border-[#1f4252]">
                  {msg.content}
                </div>
              </div>
            );
          }

          return (
            <div key={msg.id} className="flex items-start gap-2.5">
              <div className="w-7 h-7 rounded-md border flex items-center justify-center shrink-0 mt-0.5 bg-cyan-50 border-cyan-200 text-cyan-600 dark:bg-[#10242d] dark:border-[#1d3f4f] dark:text-[#22d3ee]">
                <Bot className="w-3.5 h-3.5" />
              </div>

              <div className="flex-1 min-w-0 p-3.5 rounded-xl border bg-slate-50 border-slate-200 dark:bg-[#121821] dark:border-[#1e2835] space-y-2.5">
                {msg.title && (
                  <div className="text-[13px] font-semibold text-slate-900 dark:text-slate-100 leading-snug">
                    {msg.title}
                  </div>
                )}
                <p className="text-[12.5px] leading-relaxed text-slate-600 dark:text-slate-300">
                  {renderHighlightedBody(msg.content)}
                </p>

                {msg.suggestedFix && (
                  <div className="space-y-1.5">
                    {msg.suggestedFix.applied ? (
                      <button
                        type="button"
                        onClick={() => onViewSuggestedFix(msg.suggestedFix!, msg.id)}
                        className="w-full flex items-center justify-between px-3 py-2 rounded-lg border text-[12px] font-medium transition-colors bg-emerald-50 border-emerald-200 text-emerald-800 hover:border-emerald-400 dark:bg-[#0e221b] dark:border-[#1d4b3a] dark:text-[#6ee7b7]"
                      >
                        <span className="flex items-center gap-1.5 truncate">
                          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                          <span className="truncate">
                            Applied to {msg.suggestedFix.filePath}
                          </span>
                        </span>
                        <ChevronRight className="w-3.5 h-3.5 shrink-0 opacity-70" />
                      </button>
                    ) : (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onViewSuggestedFix(msg.suggestedFix!, msg.id)}
                          className="flex-1 min-w-0 flex items-center justify-between px-3 py-2 rounded-lg border text-[12px] font-medium transition-colors bg-white border-slate-200 text-slate-800 hover:border-cyan-400 dark:bg-[#0d131a] dark:border-[#232f3e] dark:text-slate-200 dark:hover:border-[#22d3ee]/60"
                        >
                          <span className="truncate">View suggested fix</span>
                          <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        </button>
                        <button
                          type="button"
                          disabled={applyingMsgId === msg.id}
                          onClick={async () => {
                            setApplyingMsgId(msg.id);
                            await onApplyFixDirect(msg.suggestedFix!, msg.id);
                            setApplyingMsgId(null);
                          }}
                          title={`Apply fix to ${msg.suggestedFix.filePath} & recompile`}
                          className="flex items-center gap-1 px-2.5 py-2 rounded-lg text-[11.5px] font-semibold bg-cyan-600 hover:bg-cyan-500 text-white disabled:opacity-50 shrink-0 transition-colors"
                        >
                          {applyingMsgId === msg.id ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Play className="w-3 h-3 fill-current" />
                          )}
                          <span>Apply</span>
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          );
        })}

        {/* AGENT ACTIVITY section matching screenshots */}
        {lastAssistantWithActivity?.agentActivity && (
          <div className="flex items-start gap-2.5 pt-1">
            <div className="w-7 h-7 rounded-md border flex items-center justify-center shrink-0 bg-violet-50 border-violet-200 text-violet-600 dark:bg-[#1b162d] dark:border-[#322754] dark:text-[#a78bfa]">
              <Zap className="w-3.5 h-3.5" />
            </div>

            <div className="flex-1 min-w-0 pt-0.5 space-y-2">
              <div className="text-[10.5px] font-semibold tracking-wider uppercase text-slate-500 dark:text-slate-400">
                AGENT ACTIVITY
              </div>
              <ul className="space-y-1.5">
                {lastAssistantWithActivity.agentActivity.map((item, idx) => (
                  <li
                    key={idx}
                    className="flex items-center gap-2 text-[12px] text-slate-600 dark:text-slate-400"
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        idx === 0
                          ? 'bg-emerald-500 dark:bg-[#34d399]'
                          : idx === 1
                            ? 'bg-emerald-400 dark:bg-[#22c55e]'
                            : 'bg-cyan-500 dark:bg-[#22d3ee]'
                      }`}
                    />
                    <span className="truncate">{item}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}

        {isSending && (
          <div className="flex items-center gap-2 text-xs text-cyan-600 dark:text-[#22d3ee] px-1">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            <span>Analyzing SystemVerilog RTL...</span>
          </div>
        )}

        {errorMessage && (
          <div className="p-2.5 rounded-lg border text-xs flex items-start gap-2 bg-rose-50 border-rose-200 text-rose-700 dark:bg-[#241317] dark:border-[#4b212a] dark:text-[#fca5a5]">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{errorMessage}</span>
          </div>
        )}
      </div>

      {/* Bottom Prompt Area */}
      <div className="p-3 border-t border-slate-200 dark:border-[#1b232e] shrink-0 space-y-2.5">
        {/* Quick Prompts matching screenshots */}
        <div className="flex items-center gap-3 px-1">
          {[
            { label: 'Explain', prompt: `Explain how ${activeFilePath} works and its clock behavior.` },
            { label: 'Fix timing', prompt: 'Inspect reset and timing behavior and suggest a SystemVerilog fix.' },
            { label: 'Add UART', prompt: 'Show how to wire uart_rx into top_module to display received bytes on led.' },
          ].map((quick) => (
            <button
              key={quick.label}
              type="button"
              disabled={isSending}
              onClick={() => onSendPrompt(quick.prompt)}
              className="text-[11.5px] font-medium text-slate-500 hover:text-cyan-600 dark:text-slate-400 dark:hover:text-[#22d3ee] transition-colors disabled:opacity-50"
            >
              {quick.label}
            </button>
          ))}
        </div>

        {/* Input Box */}
        <form
          onSubmit={handleSubmit}
          className="rounded-xl border p-2.5 bg-slate-50 border-slate-200 dark:bg-[#111720] dark:border-[#1e2835] focus-within:border-cyan-500/60 transition-colors"
        >
          {attachContext && (
            <div className="mb-1.5 flex items-center justify-between px-2 py-0.5 rounded text-[10.5px] font-mono bg-cyan-50 text-cyan-700 dark:bg-[#132833] dark:text-[#22d3ee]">
              <span className="truncate">Context: {activeFilePath}</span>
              <button
                type="button"
                onClick={() => setAttachContext(false)}
                className="ml-1 hover:opacity-75"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          )}

          <textarea
            rows={2}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSubmit();
              }
            }}
            placeholder="Ask about your design..."
            className="w-full bg-transparent resize-none text-[12.5px] text-slate-900 placeholder:text-slate-400 dark:text-slate-100 dark:placeholder:text-slate-500 focus:outline-none"
          />

          <div className="flex items-center justify-between pt-1">
            <button
              type="button"
              onClick={() => setAttachContext(!attachContext)}
              title={`Attach ${activeFilePath} context`}
              className={`p-1 rounded transition-colors ${
                attachContext
                  ? 'text-cyan-600 bg-cyan-100 dark:text-[#22d3ee] dark:bg-[#132933]'
                  : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
              }`}
            >
              <Plus className="w-4 h-4" />
            </button>

            <button
              type="submit"
              disabled={isSending || !input.trim()}
              aria-label="Send message"
              className="flex items-center justify-center w-7 h-7 rounded-md bg-cyan-500 hover:bg-cyan-400 text-white dark:bg-[#06b6d4] dark:hover:bg-[#22d3ee] dark:text-[#041318] disabled:opacity-40 transition-colors"
            >
              <Send className="w-3.5 h-3.5" />
            </button>
          </div>
        </form>
      </div>
    </aside>
  );
};
