import React, { useRef, useState, useEffect } from 'react';
import { FileCode2, Save, CheckCircle2, AlertTriangle } from 'lucide-react';
import type { CompileErrorItem, ProjectFileRecord } from '../types/logiclab';

interface CodeViewProps {
  file: ProjectFileRecord | null;
  draftContent: string;
  onChangeContent: (content: string) => void;
  onSaveFile: () => void;
  isSaving: boolean;
  isDirty: boolean;
  compileErrors: CompileErrorItem[];
}

const SV_KEYWORDS = new Set([
  'module',
  'endmodule',
  'input',
  'output',
  'inout',
  'logic',
  'reg',
  'wire',
  'parameter',
  'localparam',
  'int',
  'typedef',
  'enum',
  'always_ff',
  'always_comb',
  'always',
  'initial',
  'begin',
  'end',
  'if',
  'else',
  'case',
  'endcase',
  'default',
  'assign',
  'posedge',
  'negedge',
  'or',
  'and',
]);

function highlightLine(line: string, isXdc: boolean): React.ReactNode {
  if (!line) return ' ';

  // Comment line
  const commentIdx = isXdc ? line.indexOf('#') : line.indexOf('//');
  const codePart = commentIdx >= 0 ? line.slice(0, commentIdx) : line;
  const commentPart = commentIdx >= 0 ? line.slice(commentIdx) : '';

  // Tokenize codePart preserving whitespace
  const tokens = codePart.split(/(\s+|\d+'[bdhoBDHO][0-9a-fA-FxXzZ_]+|`[a-zA-Z_]+|\$[a-zA-Z_]+|[(){}[\];,.:<=+~!&|]+)/g);

  return (
    <>
      {tokens.map((tok, i) => {
        if (!tok) return null;
        if (/^\d+'[bdhoBDHO][0-9a-fA-FxXzZ_]+$/.test(tok)) {
          return (
            <span key={i} className="text-amber-600 dark:text-[#fbbf24]">
              {tok}
            </span>
          );
        }
        if (SV_KEYWORDS.has(tok) || (isXdc && (tok === 'set_property' || tok === 'create_clock' || tok === 'get_ports'))) {
          const isDirectionOrEdge =
            tok === 'posedge' ||
            tok === 'negedge' ||
            tok === 'or' ||
            tok === 'and' ||
            tok === 'set_property' ||
            tok === 'create_clock';
          return (
            <span
              key={i}
              className={
                isDirectionOrEdge
                  ? 'text-sky-600 dark:text-[#38bdf8]'
                  : 'text-violet-600 dark:text-[#c084fc]'
              }
            >
              {tok}
            </span>
          );
        }
        if (/^(`timescale|\$finish|\$display)/.test(tok)) {
          return (
            <span key={i} className="text-cyan-600 dark:text-[#22d3ee]">
              {tok}
            </span>
          );
        }
        return (
          <span key={i} className="text-slate-800 dark:text-[#dbe4ee]">
            {tok}
          </span>
        );
      })}
      {commentPart && (
        <span className="text-slate-400 dark:text-[#5c6f84] italic">{commentPart}</span>
      )}
    </>
  );
}

export const CodeView: React.FC<CodeViewProps> = ({
  file,
  draftContent,
  onChangeContent,
  onSaveFile,
  isSaving,
  isDirty,
  compileErrors,
}) => {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const preRef = useRef<HTMLPreElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);
  const [cursorLine, setCursorLine] = useState(1);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        onSaveFile();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onSaveFile]);

  if (!file) {
    return (
      <div className="flex-1 flex items-center justify-center text-sm text-slate-500">
        Select a file from Explorer to edit.
      </div>
    );
  }

  const fileName = file.path.split('/').pop() ?? file.path;
  const moduleMatch = draftContent.match(/module\s+([a-zA-Z_][a-zA-Z0-9_]*)/);
  const breadcrumbSymbol = moduleMatch?.[1] ?? (file.folder === 'constraints' ? 'pinout' : fileName);
  const lines = draftContent.split('\n');
  const isXdc = file.path.endsWith('.xdc');

  const syncScroll = () => {
    if (!textareaRef.current) return;
    const { scrollTop, scrollLeft } = textareaRef.current;
    if (preRef.current) {
      preRef.current.scrollTop = scrollTop;
      preRef.current.scrollLeft = scrollLeft;
    }
    if (gutterRef.current) {
      gutterRef.current.scrollTop = scrollTop;
    }
  };

  const updateCursorLine = () => {
    if (!textareaRef.current) return;
    const pos = textareaRef.current.selectionStart ?? 0;
    const lineNum = draftContent.slice(0, pos).split('\n').length;
    setCursorLine(lineNum);
  };

  return (
    <div className="flex flex-col flex-1 min-w-0 min-h-0 overflow-hidden bg-white dark:bg-[#090d12]">
      {/* Breadcrumb Bar matching Screenshot 2 */}
      <div className="flex items-center justify-between h-9 px-4 border-b select-none shrink-0 bg-slate-50 border-slate-200 dark:bg-[#0b1016] dark:border-[#19212c]">
        <div className="flex items-center gap-2 text-[12px] text-slate-600 dark:text-slate-400 min-w-0">
          <FileCode2 className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          <span className="truncate font-mono">
            {fileName} <span className="mx-1 text-slate-400">&gt;</span>{' '}
            <span className="text-slate-800 dark:text-slate-200">{breadcrumbSymbol}</span>
          </span>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          {isDirty ? (
            <button
              type="button"
              onClick={onSaveFile}
              disabled={isSaving}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded text-[11.5px] font-medium bg-cyan-600 text-white hover:bg-cyan-500 transition-colors"
            >
              <Save className="w-3 h-3" />
              <span>{isSaving ? 'Compiling...' : 'Save & Compile'}</span>
            </button>
          ) : (
            <span className="hidden sm:flex items-center gap-1 text-[11px] font-mono text-emerald-600 dark:text-[#34d399]">
              <CheckCircle2 className="w-3 h-3" />
              <span>Elaborated</span>
            </span>
          )}
          <span className="text-[11.5px] font-mono text-slate-400 dark:text-slate-500">
            {file.language}
          </span>
        </div>
      </div>

      {/* Syntax Highlighted Code Editor */}
      <div className="relative flex flex-1 min-h-0 overflow-hidden font-mono text-[13px] leading-[1.65]">
        {/* Line Numbers Gutter */}
        <div
          ref={gutterRef}
          className="w-12 sm:w-14 py-4 pr-3 text-right select-none overflow-hidden shrink-0 tabular-nums text-slate-400 dark:text-[#475569] bg-white dark:bg-[#090d12]"
        >
          {lines.map((_, idx) => (
            <div
              key={idx}
              className={
                cursorLine === idx + 1
                  ? 'text-slate-700 dark:text-slate-300 font-medium'
                  : ''
              }
            >
              {idx + 1}
            </div>
          ))}
        </div>

        {/* Overlapping Highlight Layer + Interactive Textarea */}
        <div className="relative flex-1 min-w-0 h-full overflow-hidden">
          <pre
            ref={preRef}
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 m-0 py-4 px-3 overflow-hidden whitespace-pre font-mono text-[13px] leading-[1.65]"
          >
            {lines.map((line, i) => (
              <div key={i}>{highlightLine(line, isXdc)}</div>
            ))}
          </pre>

          <textarea
            ref={textareaRef}
            value={draftContent}
            onChange={(e) => {
              onChangeContent(e.target.value);
              updateCursorLine();
            }}
            onScroll={syncScroll}
            onClick={updateCursorLine}
            onKeyUp={updateCursorLine}
            spellCheck={false}
            autoCapitalize="off"
            autoComplete="off"
            autoCorrect="off"
            className="relative z-10 w-full h-full m-0 py-4 px-3 bg-transparent text-transparent caret-cyan-500 dark:caret-[#22d3ee] resize-none focus:outline-none overflow-auto whitespace-pre font-mono text-[13px] leading-[1.65] selection:bg-cyan-500/25"
          />
        </div>
      </div>

      {/* Compile Errors Bar (only rendered if real RTL syntax error detected) */}
      {compileErrors.length > 0 && (
        <div className="px-4 py-2 border-t flex items-center gap-2 text-xs font-mono bg-rose-50 border-rose-200 text-rose-700 dark:bg-[#231217] dark:border-[#4b2029] dark:text-[#fca5a5]">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>
            {compileErrors[0].file}:{compileErrors[0].line} — {compileErrors[0].message}
          </span>
        </div>
      )}
    </div>
  );
};
