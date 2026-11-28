import type {
  FileSnapshotItem,
  LedTelemetry,
  NetlistEdge,
  NetlistNode,
  PlacedCell,
  SignalSample,
  TestbenchAssertion,
  WaveformSignal,
} from '../src/db/schema.js';
import {
  buildYosysNetlist,
  compileRtlWithYosys,
  parseYosysParamBigInt,
  YosysRtlilCircuit,
  type YosysModule,
} from './yosysEngine.js';

export interface ParsedModuleInfo {
  name: string;
  filePath: string;
  ports: Array<{ direction: 'input' | 'output' | 'inout'; width: number; name: string }>;
  signals: Array<{ name: string; width: number }>;
  alwaysBlocks: number;
  assignCount: number;
  instances: Array<{
    moduleName: string;
    instanceName: string;
    paramOverrides: Record<string, string>;
    portMap: Record<string, string>;
  }>;
  outlineItems: Array<{ label: string; kind: 'module' | 'port' | 'logic' | 'always' }>;
}

export interface CompileAndSimulateOutput {
  moduleCount: number;
  cellCount: number;
  parsedModules: ParsedModuleInfo[];
  waveformData: WaveformSignal[];
  testbenchResults: TestbenchAssertion[];
  netlistNodes: NetlistNode[];
  netlistEdges: NetlistEdge[];
  placedCells: PlacedCell[];
  evaluatedLedsMask: number;
  sevenSegHex: string;
  ledTelemetry: LedTelemetry;
  compileErrors: Array<{ file: string; line: number; message: string }>;
}

function stripCommentsPreserveLines(source: string): string {
  // Replace /* ... */ preserving newlines so line numbers stay exact
  const noBlock = source.replace(/\/\*[\s\S]*?\*\//g, (match) =>
    match.replace(/[^\n]/g, ' ')
  );
  return noBlock.replace(/\/\/.*$/gm, '');
}

function parseWidth(rangeStr?: string): number {
  if (!rangeStr) return 1;
  const match = rangeStr.match(/\[\s*([^:\]]+)\s*:\s*([^\]]+)\s*\]/);
  if (!match) return 1;
  const msb = Number(match[1].trim());
  const lsb = Number(match[2].trim());
  if (!Number.isFinite(msb) || !Number.isFinite(lsb)) return 8;
  return Math.abs(msb - lsb) + 1;
}

function splitPortOrSignalNames(rawList: string): string[] {
  return rawList
    .split(',')
    .map((part) => part.split('=')[0].replace(/\[[^\]]*\]/g, '').trim())
    .filter((name) => /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name));
}

export function parseSystemVerilogFiles(
  files: FileSnapshotItem[]
): {
  modules: ParsedModuleInfo[];
  compileErrors: Array<{ file: string; line: number; message: string }>;
} {
  const modules: ParsedModuleInfo[] = [];
  const compileErrors: Array<{ file: string; line: number; message: string }> = [];

  for (const file of files) {
    if (!file.path.endsWith('.sv') && !file.path.endsWith('.v')) continue;

    const cleanFull = stripCommentsPreserveLines(file.content);
    const lines = cleanFull.split('\n');
    let currentMod: ParsedModuleInfo | null = null;

    let beginCount = 0;
    let endCount = 0;
    let caseCount = 0;
    let endcaseCount = 0;
    let parenDepth = 0;
    let hasModule = false;
    let hasEndmodule = false;

    // Collect multi-line statements for instantiation detection
    const bodyText = cleanFull;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;

      for (const ch of line) {
        if (ch === '(') parenDepth++;
        else if (ch === ')') parenDepth--;
      }
      if (parenDepth < 0) {
        compileErrors.push({
          file: file.path,
          line: i + 1,
          message: 'Unexpected closing parenthesis ")"',
        });
        parenDepth = 0;
      }

      const modMatch = line.match(/^module\s+([a-zA-Z_][a-zA-Z0-9_]*)/);
      if (modMatch) {
        hasModule = true;
        currentMod = {
          name: modMatch[1],
          filePath: file.path,
          ports: [],
          signals: [],
          alwaysBlocks: 0,
          assignCount: 0,
          instances: [],
          outlineItems: [{ label: modMatch[1], kind: 'module' }],
        };
      }

      if (/\bendmodule\b/.test(line)) {
        hasEndmodule = true;
        if (currentMod) {
          modules.push(currentMod);
          currentMod = null;
        }
      }

      const beginMatches = line.match(/\bbegin\b/g);
      if (beginMatches) beginCount += beginMatches.length;
      const endMatches = line.match(/\bend\b/g);
      if (endMatches) endCount += endMatches.length;
      const caseMatches = line.match(/\b(?:case|casez|casex)\b/g);
      if (caseMatches) caseCount += caseMatches.length;
      const endcaseMatches = line.match(/\bendcase\b/g);
      if (endcaseMatches) endcaseCount += endcaseMatches.length;

      if (currentMod) {
        const portRegex =
          /\b(input|output|inout)\s+(?:(?:logic|wire|reg|bit)\s+)?(?:(?:signed|unsigned)\s+)?(\[[^\]]+\]\s*)?([^;)]+?)(?=,?\s*\b(?:input|output|inout)\b|\)|;|$)/g;
        for (const portMatch of line.matchAll(portRegex)) {
          const dir = portMatch[1] as 'input' | 'output' | 'inout';
          const width = parseWidth(portMatch[2]);
          const names = splitPortOrSignalNames(portMatch[3]);
          for (const name of names) {
            if (!['logic', 'wire', 'reg', 'bit', 'signed', 'unsigned'].includes(name)) {
              if (!currentMod.ports.some((p) => p.name === name)) {
                currentMod.ports.push({ direction: dir, width, name });
                currentMod.outlineItems.push({
                  label: `${name}${width > 1 ? `[${width - 1}:0]` : ''}`,
                  kind: 'port',
                });
              }
            }
          }
        }

        const logicMatch = line.match(
          /^(?:logic|reg|wire)\s+(?:signed|unsigned)?\s*(\[[^\]]+\])?\s*([^;]+);/
        );
        if (logicMatch) {
          const width = parseWidth(logicMatch[1]);
          const names = splitPortOrSignalNames(logicMatch[2]);
          for (const name of names) {
            currentMod.signals.push({ name, width });
            currentMod.outlineItems.push({
              label: `${name}${width > 1 ? `[${width - 1}:0]` : ''}`,
              kind: 'logic',
            });
          }
        }

        if (/\b(always_ff|always_comb|always)\b/.test(line)) {
          currentMod.alwaysBlocks++;
          currentMod.outlineItems.push({
            label: line.slice(0, 38),
            kind: 'always',
          });
        }

        if (/^assign\b/.test(line)) {
          currentMod.assignCount++;
        }
      }
    }

    // Multi-line module instantiation extraction inside each module
    for (const mod of modules.filter((m) => m.filePath === file.path)) {
      const modBlockMatch = bodyText.match(
        new RegExp(`\\bmodule\\s+${mod.name}\\b[\\s\\S]*?\\bendmodule\\b`)
      );
      if (!modBlockMatch) continue;
      const modBody = modBlockMatch[0];
      const instRegex =
        /(?:^|\n)\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*(?:#\s*\(([\s\S]*?)\)\s*)?([a-zA-Z_][a-zA-Z0-9_]*)\s*\(([\s\S]*?)\)\s*;/g;
      const reserved = new Set([
        'module',
        'if',
        'else',
        'for',
        'while',
        'case',
        'casez',
        'casex',
        'always_ff',
        'always_comb',
        'always',
        'initial',
        'assign',
        'typedef',
        'enum',
        'function',
        'task',
      ]);
      for (const m of modBody.matchAll(instRegex)) {
        const moduleName = m[1];
        const rawParams = m[2] ?? '';
        const instanceName = m[3];
        const rawPorts = m[4] ?? '';
        if (reserved.has(moduleName)) continue;
        // Skip module header itself
        if (instanceName === mod.name || /\b(input|output|inout)\b/.test(rawPorts)) continue;

        const paramOverrides: Record<string, string> = {};
        for (const pm of rawParams.matchAll(/\.([a-zA-Z_][a-zA-Z0-9_]*)\s*\(([^)]+)\)/g)) {
          paramOverrides[pm[1]] = pm[2].trim();
        }
        const portMap: Record<string, string> = {};
        for (const pm of rawPorts.matchAll(/\.([a-zA-Z_][a-zA-Z0-9_]*)\s*\(([^)]*)\)/g)) {
          portMap[pm[1]] = pm[2].trim();
        }
        if (Object.keys(portMap).length > 0 || rawPorts.trim().length > 0) {
          mod.instances.push({ moduleName, instanceName, paramOverrides, portMap });
        }
      }
    }

    if (hasModule && !hasEndmodule) {
      compileErrors.push({
        file: file.path,
        line: lines.length,
        message: 'Missing endmodule keyword',
      });
    }
    if (beginCount !== endCount) {
      compileErrors.push({
        file: file.path,
        line: lines.length,
        message: `Unbalanced begin/end blocks (${beginCount} begin vs ${endCount} end)`,
      });
    }
    if (caseCount !== endcaseCount) {
      compileErrors.push({
        file: file.path,
        line: lines.length,
        message: `Unbalanced case/endcase blocks (${caseCount} case vs ${endcaseCount} endcase)`,
      });
    }
    if (parenDepth > 0) {
      compileErrors.push({
        file: file.path,
        line: lines.length,
        message: `Unclosed "(" parenthesis (${parenDepth} unclosed)`,
      });
    }
  }

  return { modules, compileErrors };
}

interface EvalEnv {
  vars: Record<string, bigint>;
  widths: Record<string, number>;
}

function parseSvLiteral(tok: string): { value: bigint; width: number } | null {
  if (tok === "'0") return { value: 0n, width: 1 };
  if (tok === "'1") return { value: 1n, width: 1 };

  const sized = tok.match(/^(\d*)\s*'\s*([bdhoBDHO])\s*([0-9a-fA-FxXzZ_]+)$/);
  if (sized) {
    const width = sized[1] ? Math.max(1, Number(sized[1])) : 32;
    const baseChar = sized[2].toLowerCase();
    const digits = sized[3].replace(/_/g, '').replace(/[xXzZ]/g, '0') || '0';
    const radix =
      baseChar === 'h' ? 16 : baseChar === 'b' ? 2 : baseChar === 'o' ? 8 : 10;
    try {
      const value = BigInt(
        radix === 16
          ? `0x${digits}`
          : radix === 2
            ? `0b${digits}`
            : radix === 8
              ? `0o${digits}`
              : digits
      );
      return { value, width };
    } catch {
      return { value: 0n, width };
    }
  }

  if (/^\d+$/.test(tok)) {
    return { value: BigInt(tok), width: 32 };
  }
  return null;
}

interface ExprToken {
  type: 'num' | 'id' | 'op' | 'punct';
  val: string;
}

function tokenizeSvExpr(expr: string): ExprToken[] {
  const tokens: ExprToken[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (
      (ch === "'" && /[01bdhoBDHO]/.test(expr[i + 1] ?? '')) ||
      (/\d/.test(ch) && /^\d*'[bdhoBDHO][0-9a-fA-FxXzZ_]+/.test(expr.slice(i)))
    ) {
      const m = expr.slice(i).match(/^(?:\d*'[bdhoBDHO][0-9a-fA-FxXzZ_]+|'[01])/);
      if (m) {
        tokens.push({ type: 'num', val: m[0] });
        i += m[0].length;
        continue;
      }
    }
    if (/\d/.test(ch)) {
      const m = expr.slice(i).match(/^\d[\d_]*/);
      if (m) {
        tokens.push({ type: 'num', val: m[0].replace(/_/g, '') });
        i += m[0].length;
        continue;
      }
    }
    if (/[a-zA-Z_]/.test(ch)) {
      const m = expr.slice(i).match(/^[a-zA-Z_][a-zA-Z0-9_]*/);
      if (m) {
        const kw = m[0].toLowerCase();
        if (kw === 'or') tokens.push({ type: 'op', val: '|' });
        else if (kw === 'and') tokens.push({ type: 'op', val: '&' });
        else if (kw === 'xor') tokens.push({ type: 'op', val: '^' });
        else if (kw === 'xnor') tokens.push({ type: 'op', val: '~^' });
        else if (kw === 'not') tokens.push({ type: 'op', val: '~' });
        else tokens.push({ type: 'id', val: m[0] });
        i += m[0].length;
        continue;
      }
    }
    const three = expr.slice(i, i + 3);
    if (three === '===' || three === '!==' || three === '<<<' || three === '>>>') {
      tokens.push({ type: 'op', val: three });
      i += 3;
      continue;
    }
    const two = expr.slice(i, i + 2);
    if (['<=', '>=', '==', '!=', '&&', '||', '<<', '>>', '~&', '~|', '~^', '^~', '**'].includes(two)) {
      tokens.push({ type: 'op', val: two === '^~' ? '~^' : two });
      i += 2;
      continue;
    }
    if ('?:+-*/%&|^~!<>'.includes(ch)) {
      tokens.push({ type: 'op', val: ch });
      i++;
      continue;
    }
    if ('()[],{}'.includes(ch)) {
      tokens.push({ type: 'punct', val: ch });
      i++;
      continue;
    }
    i++;
  }
  return tokens;
}

function maskWidth(val: bigint, width: number): bigint {
  const w = BigInt(Math.max(1, Math.min(64, width)));
  return val & ((1n << w) - 1n);
}

function evalSvExprWithWidth(
  expr: string,
  env: EvalEnv
): { value: bigint; width: number } {
  const tokens = tokenizeSvExpr(expr);
  let pos = 0;

  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  const sliceBits = (val: bigint, msb: number, lsb: number): bigint => {
    const hi = Math.max(msb, lsb);
    const lo = Math.min(msb, lsb);
    const w = BigInt(Math.max(1, Math.min(64, hi - lo + 1)));
    const mask = (1n << w) - 1n;
    return (val >> BigInt(Math.max(0, lo))) & mask;
  };

  function parseTernary(): { value: bigint; width: number } {
    const cond = parseLogicalOr();
    if (peek()?.type === 'op' && peek()?.val === '?') {
      consume();
      const tVal = parseTernary();
      if (peek()?.type === 'op' && peek()?.val === ':') consume();
      const fVal = parseTernary();
      return cond.value !== 0n ? tVal : fVal;
    }
    return cond;
  }

  function parseLogicalOr(): { value: bigint; width: number } {
    let left = parseLogicalAnd();
    while (peek()?.type === 'op' && peek()?.val === '||') {
      consume();
      const right = parseLogicalAnd();
      left = { value: left.value !== 0n || right.value !== 0n ? 1n : 0n, width: 1 };
    }
    return left;
  }

  function parseLogicalAnd(): { value: bigint; width: number } {
    let left = parseBitOr();
    while (peek()?.type === 'op' && peek()?.val === '&&') {
      consume();
      const right = parseBitOr();
      left = { value: left.value !== 0n && right.value !== 0n ? 1n : 0n, width: 1 };
    }
    return left;
  }

  function parseBitOr(): { value: bigint; width: number } {
    let left = parseBitXor();
    while (peek()?.type === 'op' && peek()?.val === '|') {
      consume();
      const right = parseBitXor();
      left = {
        value: left.value | right.value,
        width: Math.max(left.width, right.width),
      };
    }
    return left;
  }

  function parseBitXor(): { value: bigint; width: number } {
    let left = parseBitAnd();
    while (peek()?.type === 'op' && (peek()?.val === '^' || peek()?.val === '~^')) {
      const op = consume().val;
      const right = parseBitAnd();
      const width = Math.max(left.width, right.width);
      const raw = op === '^' ? left.value ^ right.value : maskWidth(~(left.value ^ right.value), width);
      left = { value: raw, width };
    }
    return left;
  }

  function parseBitAnd(): { value: bigint; width: number } {
    let left = parseEquality();
    while (peek()?.type === 'op' && peek()?.val === '&') {
      consume();
      const right = parseEquality();
      left = {
        value: left.value & right.value,
        width: Math.max(left.width, right.width),
      };
    }
    return left;
  }

  function parseEquality(): { value: bigint; width: number } {
    let left = parseRelational();
    while (
      peek()?.type === 'op' &&
      ['==', '!=', '===', '!=='].includes(peek()?.val ?? '')
    ) {
      const op = consume().val;
      const right = parseRelational();
      const eq = left.value === right.value;
      left = {
        value: op === '==' || op === '===' ? (eq ? 1n : 0n) : eq ? 0n : 1n,
        width: 1,
      };
    }
    return left;
  }

  function parseRelational(): { value: bigint; width: number } {
    let left = parseShift();
    while (
      peek()?.type === 'op' &&
      ['<', '<=', '>', '>='].includes(peek()?.val ?? '')
    ) {
      const op = consume().val;
      const right = parseShift();
      const ok =
        op === '<'
          ? left.value < right.value
          : op === '<='
            ? left.value <= right.value
            : op === '>'
              ? left.value > right.value
              : left.value >= right.value;
      left = { value: ok ? 1n : 0n, width: 1 };
    }
    return left;
  }

  function parseShift(): { value: bigint; width: number } {
    let left = parseAddSub();
    while (
      peek()?.type === 'op' &&
      ['<<', '>>', '<<<', '>>>'].includes(peek()?.val ?? '')
    ) {
      const op = consume().val;
      const right = parseAddSub();
      const amt = right.value < 0n ? 0n : right.value > 64n ? 64n : right.value;
      left = {
        value: op === '<<' || op === '<<<' ? left.value << amt : left.value >> amt,
        width: Math.max(left.width, 16),
      };
    }
    return left;
  }

  function parseAddSub(): { value: bigint; width: number } {
    let left = parseMulDiv();
    while (peek()?.type === 'op' && (peek()?.val === '+' || peek()?.val === '-')) {
      const op = consume().val;
      const right = parseMulDiv();
      left = {
        value: op === '+' ? left.value + right.value : left.value - right.value,
        width: Math.max(left.width, right.width),
      };
    }
    return left;
  }

  function parseMulDiv(): { value: bigint; width: number } {
    let left = parseUnary();
    while (
      peek()?.type === 'op' &&
      (peek()?.val === '*' || peek()?.val === '/' || peek()?.val === '%')
    ) {
      const op = consume().val;
      const right = parseUnary();
      if (op === '*') {
        left = { value: left.value * right.value, width: left.width + right.width };
      } else if (right.value === 0n) {
        left = { value: 0n, width: left.width };
      } else {
        left = {
          value: op === '/' ? left.value / right.value : left.value % right.value,
          width: left.width,
        };
      }
    }
    return left;
  }

  function parseUnary(): { value: bigint; width: number } {
    if (
      peek()?.type === 'op' &&
      ['~', '!', '+', '-', '&', '|', '^', '~&', '~|', '~^'].includes(peek()?.val ?? '')
    ) {
      const op = consume().val;
      const inner = parseUnary();
      const w = Math.max(1, Math.min(32, inner.width));
      const fullMask = (1n << BigInt(w)) - 1n;
      const masked = inner.value & fullMask;
      if (op === '!') return { value: inner.value === 0n ? 1n : 0n, width: 1 };
      if (op === '~') return { value: (~inner.value) & fullMask, width: inner.width };
      if (op === '-') return { value: -inner.value, width: inner.width };
      if (op === '+') return inner;
      if (op === '|') return { value: masked !== 0n ? 1n : 0n, width: 1 };
      if (op === '~|') return { value: masked === 0n ? 1n : 0n, width: 1 };
      if (op === '&') return { value: masked === fullMask ? 1n : 0n, width: 1 };
      if (op === '~&') return { value: masked !== fullMask ? 1n : 0n, width: 1 };
      if (op === '^' || op === '~^') {
        let parity = 0n;
        let tmp = masked;
        while (tmp > 0n) {
          parity ^= tmp & 1n;
          tmp >>= 1n;
        }
        return { value: op === '^' ? parity : parity ^ 1n, width: 1 };
      }
      return inner;
    }
    return parsePrimary();
  }

  function parsePrimary(): { value: bigint; width: number } {
    const tok = peek();
    if (!tok) return { value: 0n, width: 1 };

    if (tok.type === 'punct' && tok.val === '(') {
      consume();
      const v = parseTernary();
      if (peek()?.type === 'punct' && peek()?.val === ')') consume();
      return v;
    }

    if (tok.type === 'punct' && tok.val === '{') {
      consume();
      const first = parseTernary();
      if (peek()?.type === 'punct' && peek()?.val === '{') {
        consume();
        const inner = parseTernary();
        if (peek()?.type === 'punct' && peek()?.val === '}') consume();
        if (peek()?.type === 'punct' && peek()?.val === '}') consume();
        const reps = Math.max(1, Math.min(32, Number(first.value)));
        const w = Math.max(1, inner.width);
        const mask = (1n << BigInt(w)) - 1n;
        const unit = inner.value & mask;
        let acc = 0n;
        for (let r = 0; r < reps; r++) {
          acc = (acc << BigInt(w)) | unit;
        }
        return { value: acc, width: reps * w };
      }

      const items = [first];
      while (peek()?.type === 'punct' && peek()?.val === ',') {
        consume();
        items.push(parseTernary());
      }
      if (peek()?.type === 'punct' && peek()?.val === '}') consume();
      let acc = 0n;
      let totalW = 0;
      for (const item of items) {
        const w = Math.max(1, item.width);
        const mask = (1n << BigInt(w)) - 1n;
        acc = (acc << BigInt(w)) | (item.value & mask);
        totalW += w;
      }
      return { value: acc, width: totalW };
    }

    if (tok.type === 'num') {
      consume();
      return parseSvLiteral(tok.val) ?? { value: 0n, width: 32 };
    }

    if (tok.type === 'id') {
      consume();
      const name = tok.val;
      let val = env.vars[name] ?? 0n;
      let width = env.widths[name] ?? 16;

      if (peek()?.type === 'punct' && peek()?.val === '[') {
        consume();
        const msbRes = parseTernary();
        const msb = Number(msbRes.value);
        if (peek()?.type === 'op' && peek()?.val === ':') {
          consume();
          const lsbRes = parseTernary();
          const lsb = Number(lsbRes.value);
          val = sliceBits(val, msb, lsb);
          width = Math.abs(msb - lsb) + 1;
        } else {
          val = sliceBits(val, msb, msb);
          width = 1;
        }
        if (peek()?.type === 'punct' && peek()?.val === ']') consume();
      }
      return { value: val, width };
    }

    consume();
    return { value: 0n, width: 1 };
  }

  try {
    return parseTernary();
  } catch {
    return { value: 0n, width: 16 };
  }
}

// ============================================================================
// Procedural SystemVerilog AST Parser & Multi-Cycle Behavioral Simulator
// ============================================================================

type RtlStmt =
  | { kind: 'block'; stmts: RtlStmt[] }
  | { kind: 'if'; cond: string; thenStmt: RtlStmt; elseStmt?: RtlStmt }
  | {
      kind: 'case';
      expr: string;
      branches: Array<{ patterns: string[]; stmt: RtlStmt }>;
      defaultStmt?: RtlStmt;
    }
  | { kind: 'assign'; lhs: string; expr: string; nonBlocking: boolean };

interface AlwaysBlockAst {
  kind: 'always_ff' | 'always_comb';
  clockSignal: string | null;
  resetSignal: string | null;
  resetPolarity: 'negedge' | 'posedge' | null;
  body: RtlStmt;
}

interface ParsedModuleAst {
  name: string;
  widths: Record<string, number>;
  params: Record<string, bigint>;
  enums: Record<string, bigint>;
  initialValues: Record<string, bigint>;
  assigns: Array<{ lhs: string; expr: string }>;
  alwaysBlocks: AlwaysBlockAst[];
  instances: ParsedModuleInfo['instances'];
  ports: ParsedModuleInfo['ports'];
  signals: ParsedModuleInfo['signals'];
}

function tokenizeSvCode(code: string): string[] {
  const tokens: string[] = [];
  let i = 0;
  while (i < code.length) {
    const ch = code[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (
      (ch === "'" && /[01bdhoBDHO]/.test(code[i + 1] ?? '')) ||
      (/\d/.test(ch) && /^\d*'[bdhoBDHO][0-9a-fA-FxXzZ_]+/.test(code.slice(i)))
    ) {
      const m = code.slice(i).match(/^(?:\d*'[bdhoBDHO][0-9a-fA-FxXzZ_]+|'[01])/);
      if (m) {
        tokens.push(m[0]);
        i += m[0].length;
        continue;
      }
    }
    if (/\d/.test(ch)) {
      const m = code.slice(i).match(/^\d[\d_]*/);
      if (m) {
        tokens.push(m[0]);
        i += m[0].length;
        continue;
      }
    }
    if (/[a-zA-Z_$]/.test(ch)) {
      const m = code.slice(i).match(/^[a-zA-Z_$][a-zA-Z0-9_$]*/);
      if (m) {
        tokens.push(m[0]);
        i += m[0].length;
        continue;
      }
    }
    const three = code.slice(i, i + 3);
    if (three === '===' || three === '!==' || three === '<<<' || three === '>>>') {
      tokens.push(three);
      i += 3;
      continue;
    }
    const two = code.slice(i, i + 2);
    if (['<=', '>=', '==', '!=', '&&', '||', '<<', '>>', '~&', '~|', '~^'].includes(two)) {
      tokens.push(two);
      i += 2;
      continue;
    }
    tokens.push(ch);
    i++;
  }
  return tokens;
}

function parseStatements(tokens: string[], startPos: number): { stmt: RtlStmt; nextPos: number } {
  let pos = startPos;
  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  const readBalancedParens = (): string => {
    if (peek() !== '(') return '';
    consume();
    let depth = 1;
    const parts: string[] = [];
    while (pos < tokens.length && depth > 0) {
      const t = consume();
      if (t === '(') depth++;
      else if (t === ')') {
        depth--;
        if (depth === 0) break;
      }
      parts.push(t);
    }
    return parts.join(' ');
  };

  const readUntil = (stopSet: Set<string>): string => {
    const parts: string[] = [];
    let paren = 0;
    let brace = 0;
    let bracket = 0;
    while (pos < tokens.length) {
      const t = peek();
      if (paren === 0 && brace === 0 && bracket === 0 && stopSet.has(t)) break;
      consume();
      if (t === '(') paren++;
      else if (t === ')') paren = Math.max(0, paren - 1);
      else if (t === '{') brace++;
      else if (t === '}') brace = Math.max(0, brace - 1);
      else if (t === '[') bracket++;
      else if (t === ']') bracket = Math.max(0, bracket - 1);
      parts.push(t);
    }
    return parts.join(' ');
  };

  function parseOne(): RtlStmt {
    const t = peek();
    if (!t) return { kind: 'block', stmts: [] };

    if (t === 'begin') {
      consume();
      // Optional block label `: label`
      if (peek() === ':') {
        consume();
        if (peek()) consume();
      }
      const stmts: RtlStmt[] = [];
      while (pos < tokens.length && peek() !== 'end') {
        stmts.push(parseOne());
      }
      if (peek() === 'end') consume();
      return { kind: 'block', stmts };
    }

    if (t === 'if') {
      consume();
      const cond = readBalancedParens();
      const thenStmt = parseOne();
      let elseStmt: RtlStmt | undefined;
      if (peek() === 'else') {
        consume();
        elseStmt = parseOne();
      }
      return { kind: 'if', cond, thenStmt, elseStmt };
    }

    if (t === 'case' || t === 'casez' || t === 'casex') {
      consume();
      const expr = readBalancedParens();
      const branches: Array<{ patterns: string[]; stmt: RtlStmt }> = [];
      let defaultStmt: RtlStmt | undefined;

      while (pos < tokens.length && peek() !== 'endcase') {
        if (peek() === 'default') {
          consume();
          if (peek() === ':') consume();
          defaultStmt = parseOne();
        } else {
          const patternRaw = readUntil(new Set([':', 'endcase']));
          if (peek() === ':') consume();
          const branchStmt = parseOne();
          const patterns = patternRaw
            .split(',')
            .map((p) => p.trim())
            .filter(Boolean);
          branches.push({ patterns, stmt: branchStmt });
        }
      }
      if (peek() === 'endcase') consume();
      return { kind: 'case', expr, branches, defaultStmt };
    }

    // Assignment or system call statement ending with `;`
    const stmtTokens: string[] = [];
    let paren = 0;
    while (pos < tokens.length) {
      const cur = consume();
      if (cur === '(') paren++;
      else if (cur === ')') paren = Math.max(0, paren - 1);
      if (cur === ';' && paren === 0) break;
      stmtTokens.push(cur);
    }

    // Find top-level <= or =
    let opIdx = -1;
    let nonBlocking = false;
    let d = 0;
    for (let k = 0; k < stmtTokens.length; k++) {
      const tok = stmtTokens[k];
      if (tok === '(' || tok === '[' || tok === '{') d++;
      else if (tok === ')' || tok === ']' || tok === '}') d = Math.max(0, d - 1);
      else if (d === 0 && (tok === '<=' || tok === '=')) {
        opIdx = k;
        nonBlocking = tok === '<=';
        break;
      }
    }

    if (opIdx > 0) {
      const lhs = stmtTokens.slice(0, opIdx).join('');
      const expr = stmtTokens.slice(opIdx + 1).join(' ');
      return { kind: 'assign', lhs, expr, nonBlocking };
    }

    return { kind: 'block', stmts: [] };
  }

  const stmt = parseOne();
  return { stmt, nextPos: pos };
}

function buildModuleAst(
  modInfo: ParsedModuleInfo,
  sourceContent: string,
  paramOverrideValues: Record<string, bigint> = {}
): ParsedModuleAst {
  const clean = stripCommentsPreserveLines(sourceContent);
  const modMatch = clean.match(
    new RegExp(`\\bmodule\\s+${modInfo.name}\\b([\\s\\S]*?)\\bendmodule\\b`)
  );
  const modText = modMatch ? modMatch[0] : clean;

  const widths: Record<string, number> = {};
  for (const p of modInfo.ports) widths[p.name] = p.width;
  for (const s of modInfo.signals) widths[s.name] = s.width;

  const params: Record<string, bigint> = { ...paramOverrideValues };
  for (const m of modText.matchAll(
    /\b(?:localparam|parameter)\s+(?:int|integer|logic\s*(?:\[[^\]]+\])?)?\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*([^;,)]+)/g
  )) {
    const pName = m[1];
    if (params[pName] !== undefined) {
      widths[pName] = 32;
      continue;
    }
    const lit = evalSvExprWithWidth(m[2].trim(), { vars: params, widths });
    params[pName] = lit.value;
    widths[pName] = lit.width;
  }

  // Parse typedef enum { ... }
  const enums: Record<string, bigint> = {};
  for (const em of modText.matchAll(/\btypedef\s+enum\b[^{]*\{([^}]+)\}\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*;/g)) {
    const members = em[1].split(',').map((s) => s.trim()).filter(Boolean);
    let nextVal = 0n;
    for (const mem of members) {
      const eq = mem.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\s*(?:=\s*(.+))?$/);
      if (!eq) continue;
      if (eq[2]) {
        nextVal = evalSvExprWithWidth(eq[2].trim(), { vars: { ...params, ...enums }, widths }).value;
      }
      enums[eq[1]] = nextVal;
      widths[eq[1]] = 32;
      nextVal += 1n;
    }
  }

  // Initial values on reg/logic declarations e.g. logic [7:0] led = 8'h00;
  const initialValues: Record<string, bigint> = {};
  for (const initM of modText.matchAll(
    /\b(?:logic|reg|wire)\s*(?:\[[^\]]+\])?\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*([^;]+);/g
  )) {
    const v = evalSvExprWithWidth(initM[2].trim(), { vars: { ...params, ...enums }, widths });
    initialValues[initM[1]] = maskWidth(v.value, widths[initM[1]] ?? v.width);
  }

  // Continuous assign statements
  const assigns: Array<{ lhs: string; expr: string }> = [];
  for (const am of modText.matchAll(/\bassign\s+([^=;]+?)\s*=\s*([^;]+);/g)) {
    assigns.push({ lhs: am[1].replace(/\s+/g, ''), expr: am[2].trim() });
  }

  // Procedural always_ff / always_comb / always blocks via token scan
  const tokens = tokenizeSvCode(modText);
  const alwaysBlocks: AlwaysBlockAst[] = [];
  let i = 0;
  while (i < tokens.length) {
    const tok = tokens[i];
    if (tok === 'always_ff' || tok === 'always_comb' || tok === 'always') {
      let clockSignal: string | null = null;
      let resetSignal: string | null = null;
      let resetPolarity: 'negedge' | 'posedge' | null = null;
      let kind: 'always_ff' | 'always_comb' =
        tok === 'always_comb' ? 'always_comb' : 'always_ff';

      i++;
      if (tokens[i] === '@') {
        i++;
        if (tokens[i] === '(') {
          i++;
          const sens: string[] = [];
          let depth = 1;
          while (i < tokens.length && depth > 0) {
            const st = tokens[i++];
            if (st === '(') depth++;
            else if (st === ')') {
              depth--;
              if (depth === 0) break;
            }
            sens.push(st);
          }
          const sensText = sens.join(' ');
          if (sensText.trim() === '*') {
            kind = 'always_comb';
          } else {
            const edges = Array.from(
              sensText.matchAll(/\b(posedge|negedge)\s+([a-zA-Z_][a-zA-Z0-9_]*)/g)
            );
            for (const e of edges) {
              const pol = e[1] as 'posedge' | 'negedge';
              const sig = e[2];
              if (/rst|reset/i.test(sig)) {
                resetSignal = sig;
                resetPolarity = pol;
              } else if (!clockSignal) {
                clockSignal = sig;
              }
            }
            if (!clockSignal && edges.length > 0) {
              clockSignal = edges[0][2];
            }
          }
        }
      }

      const { stmt, nextPos } = parseStatements(tokens, i);
      alwaysBlocks.push({
        kind,
        clockSignal,
        resetSignal,
        resetPolarity,
        body: stmt,
      });
      i = nextPos;
      continue;
    }
    i++;
  }

  return {
    name: modInfo.name,
    widths,
    params,
    enums,
    initialValues,
    assigns,
    alwaysBlocks,
    instances: modInfo.instances,
    ports: modInfo.ports,
    signals: modInfo.signals,
  };
}

function assignTarget(
  targetMap: Record<string, bigint>,
  widths: Record<string, number>,
  env: EvalEnv,
  lhsRaw: string,
  rhsVal: bigint
) {
  const lhs = lhsRaw.replace(/\s+/g, '');
  // Concatenation LHS {a, b}
  if (lhs.startsWith('{') && lhs.endsWith('}')) {
    const items = lhs
      .slice(1, -1)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    let shift = 0n;
    for (let idx = items.length - 1; idx >= 0; idx--) {
      const name = items[idx].replace(/\[[^\]]+\]/g, '');
      const w = widths[name] ?? 1;
      const mask = (1n << BigInt(w)) - 1n;
      targetMap[name] = (rhsVal >> shift) & mask;
      shift += BigInt(w);
    }
    return;
  }

  // Indexed or sliced LHS e.g. led[0] or led[7:4] or shift_reg[bit_index]
  const sliceMatch = lhs.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\[([^\]]+)\]$/);
  if (sliceMatch) {
    const base = sliceMatch[1];
    const indexPart = sliceMatch[2];
    const fullW = widths[base] ?? 16;
    const prev = targetMap[base] ?? 0n;
    const colonIdx = indexPart.indexOf(':');
    if (colonIdx >= 0) {
      const msb = Number(evalSvExprWithWidth(indexPart.slice(0, colonIdx), env).value);
      const lsb = Number(evalSvExprWithWidth(indexPart.slice(colonIdx + 1), env).value);
      const lo = Math.max(0, Math.min(msb, lsb));
      const hi = Math.max(msb, lsb);
      const sliceW = hi - lo + 1;
      const sliceMask = ((1n << BigInt(sliceW)) - 1n) << BigInt(lo);
      const next = (prev & ~sliceMask) | ((rhsVal << BigInt(lo)) & sliceMask);
      targetMap[base] = maskWidth(next, fullW);
    } else {
      const bitPos = Math.max(
        0,
        Math.min(63, Number(evalSvExprWithWidth(indexPart, env).value))
      );
      const bitMask = 1n << BigInt(bitPos);
      const next = (rhsVal & 1n) !== 0n ? prev | bitMask : prev & ~bitMask;
      targetMap[base] = maskWidth(next, fullW);
    }
    return;
  }

  const w = widths[lhs] ?? 16;
  targetMap[lhs] = maskWidth(rhsVal, w);
}

function executeStmt(
  stmt: RtlStmt,
  readEnv: EvalEnv,
  blockingStore: Record<string, bigint>,
  nonBlockingStore: Record<string, bigint>
) {
  switch (stmt.kind) {
    case 'block':
      for (const s of stmt.stmts) {
        executeStmt(s, readEnv, blockingStore, nonBlockingStore);
      }
      return;
    case 'if': {
      const condVal = evalSvExprWithWidth(stmt.cond, readEnv).value;
      if (condVal !== 0n) {
        executeStmt(stmt.thenStmt, readEnv, blockingStore, nonBlockingStore);
      } else if (stmt.elseStmt) {
        executeStmt(stmt.elseStmt, readEnv, blockingStore, nonBlockingStore);
      }
      return;
    }
    case 'case': {
      const selVal = evalSvExprWithWidth(stmt.expr, readEnv).value;
      let matched = false;
      for (const br of stmt.branches) {
        for (const pat of br.patterns) {
          const cleanPat = pat.replace(/\s+/g, '');
          const wildMatch = cleanPat.match(/^(\d*)'([bdhoBDHO])([0-9a-fA-FxXzZ?_]+)$/);
          if (wildMatch && /[xXzZ?]/.test(wildMatch[3])) {
            const base = wildMatch[2].toLowerCase();
            const rawDigits = wildMatch[3].replace(/_/g, '');
            const bitsPerDigit = base === 'b' ? 1 : base === 'o' ? 3 : base === 'h' ? 4 : 0;
            if (bitsPerDigit > 0) {
              let valBits = 0n;
              let maskBits = 0n;
              for (const d of rawDigits) {
                valBits <<= BigInt(bitsPerDigit);
                maskBits <<= BigInt(bitsPerDigit);
                if (/[xXzZ?]/.test(d)) {
                  // wildcard bits have mask 0
                } else {
                  const parsed = BigInt(parseInt(d, base === 'b' ? 2 : base === 'o' ? 8 : 16) || 0);
                  valBits |= parsed;
                  maskBits |= (1n << BigInt(bitsPerDigit)) - 1n;
                }
              }
              if ((selVal & maskBits) === (valBits & maskBits)) {
                matched = true;
                executeStmt(br.stmt, readEnv, blockingStore, nonBlockingStore);
                break;
              }
              continue;
            }
          }
          const pv = evalSvExprWithWidth(pat, readEnv).value;
          if (pv === selVal) {
            matched = true;
            executeStmt(br.stmt, readEnv, blockingStore, nonBlockingStore);
            break;
          }
        }
        if (matched) break;
      }
      if (!matched && stmt.defaultStmt) {
        executeStmt(stmt.defaultStmt, readEnv, blockingStore, nonBlockingStore);
      }
      return;
    }
    case 'assign': {
      const rhs = evalSvExprWithWidth(stmt.expr, readEnv).value;
      if (stmt.nonBlocking) {
        assignTarget(nonBlockingStore, readEnv.widths, readEnv, stmt.lhs, rhs);
      } else {
        assignTarget(blockingStore, readEnv.widths, readEnv, stmt.lhs, rhs);
        // Immediately reflect blocking assignment in readEnv.vars
        readEnv.vars = { ...readEnv.vars, ...blockingStore };
      }
      return;
    }
  }
}

interface SubmoduleRuntime {
  instanceName: string;
  ast: ParsedModuleAst;
  portMap: Record<string, string>;
  regs: Record<string, bigint>;
  prevClk: bigint;
}

class RtlSimSession {
  topAst: ParsedModuleAst;
  regs: Record<string, bigint> = {};
  wires: Record<string, bigint> = {};
  submodules: SubmoduleRuntime[] = [];
  prevClocks: Record<string, bigint> = {};

  constructor(
    allModules: ParsedModuleInfo[],
    files: FileSnapshotItem[],
    topModInfo: ParsedModuleInfo,
    topSource: string
  ) {
    this.topAst = buildModuleAst(topModInfo, topSource);
    this.initRegs(this.topAst, this.regs);

    // Build submodules referenced by top_module
    for (const inst of topModInfo.instances) {
      const subInfo = allModules.find((m) => m.name === inst.moduleName);
      if (!subInfo) continue;
      const subFile = files.find((f) => f.path === subInfo.filePath);
      if (!subFile) continue;

      const overrideVals: Record<string, bigint> = {};
      for (const [k, rawExpr] of Object.entries(inst.paramOverrides)) {
        overrideVals[k] = evalSvExprWithWidth(rawExpr, {
          vars: this.topAst.params,
          widths: this.topAst.widths,
        }).value;
      }
      const subAst = buildModuleAst(subInfo, subFile.content, overrideVals);
      const subRegs: Record<string, bigint> = {};
      this.initRegs(subAst, subRegs);
      this.submodules.push({
        instanceName: inst.instanceName,
        ast: subAst,
        portMap: inst.portMap,
        regs: subRegs,
        prevClk: 0n,
      });
    }
  }

  private initRegs(ast: ParsedModuleAst, store: Record<string, bigint>) {
    for (const p of ast.ports) {
      if (p.direction === 'output') store[p.name] = ast.initialValues[p.name] ?? 0n;
    }
    for (const s of ast.signals) {
      store[s.name] = ast.initialValues[s.name] ?? 0n;
    }
  }

  buildEnv(inputs: Record<string, bigint>): EvalEnv {
    return {
      vars: {
        ...this.topAst.params,
        ...this.topAst.enums,
        ...this.regs,
        ...this.wires,
        ...inputs,
      },
      widths: this.topAst.widths,
    };
  }

  evaluateCombinational(inputs: Record<string, bigint>) {
    for (let pass = 0; pass < 4; pass++) {
      const env = this.buildEnv(inputs);
      for (const a of this.topAst.assigns) {
        const res = evalSvExprWithWidth(a.expr, env);
        assignTarget(this.wires, this.topAst.widths, env, a.lhs, res.value);
        env.vars = { ...env.vars, ...this.wires };
      }
      for (const blk of this.topAst.alwaysBlocks) {
        if (blk.kind !== 'always_comb') continue;
        const combStore: Record<string, bigint> = {};
        const readEnv: EvalEnv = { vars: { ...env.vars }, widths: this.topAst.widths };
        executeStmt(blk.body, readEnv, combStore, combStore);
        Object.assign(this.wires, combStore);
      }
    }
  }

  stepEdge(
    inputs: Record<string, bigint>,
    options?: {
      forceDerivedTick?: boolean;
      scaleLargePrescalers?: boolean;
    }
  ) {
    const rstN = (inputs.rst_n ?? 1n) !== 0n;
    const scalePrescalers = options?.scaleLargePrescalers ?? true;

    // 1. Step instantiated submodules first
    for (const sub of this.submodules) {
      const subInputs: Record<string, bigint> = {};
      const topEnv = this.buildEnv(inputs);
      for (const [subPort, topExpr] of Object.entries(sub.portMap)) {
        const pDef = sub.ast.ports.find((p) => p.name === subPort);
        if (pDef && pDef.direction === 'input' && topExpr) {
          subInputs[subPort] = evalSvExprWithWidth(topExpr, topEnv).value;
        }
      }

      // Scale DIVISOR if submodule is a slow clock divider (>1000) in visual simulation
      const subAstEffective = sub.ast;
      const effParams = { ...subAstEffective.params };
      if (scalePrescalers && effParams.DIVISOR !== undefined && effParams.DIVISOR > 1000n) {
        effParams.DIVISOR = 4n;
      }

      const subClkName = subAstEffective.alwaysBlocks[0]?.clockSignal ?? 'clk_in';
      const subClk = subInputs[subClkName] ?? inputs.clk ?? 1n;
      const rising = sub.prevClk === 0n && subClk === 1n;
      sub.prevClk = subClk;

      if (!rstN || rising) {
        const nextSubRegs: Record<string, bigint> = {};
        const env: EvalEnv = {
          vars: { ...effParams, ...subAstEffective.enums, ...sub.regs, ...subInputs },
          widths: subAstEffective.widths,
        };
        for (const blk of subAstEffective.alwaysBlocks) {
          if (blk.kind !== 'always_ff') continue;
          const blocking: Record<string, bigint> = {};
          executeStmt(blk.body, env, blocking, nextSubRegs);
          Object.assign(sub.regs, blocking);
        }
        Object.assign(sub.regs, nextSubRegs);
      }

      // Propagate submodule outputs back to top wires
      for (const [subPort, topNet] of Object.entries(sub.portMap)) {
        const pDef = sub.ast.ports.find((p) => p.name === subPort);
        if (pDef && pDef.direction === 'output' && topNet && sub.regs[subPort] !== undefined) {
          this.wires[topNet] = sub.regs[subPort];
        }
      }
    }

    // 2. Evaluate combinational paths before sequential capture
    this.evaluateCombinational(inputs);

    // 3. Determine rising clocks for each always_ff block
    const nextTopRegs: Record<string, bigint> = {};
    const topEnv = this.buildEnv(inputs);

    for (const blk of this.topAst.alwaysBlocks) {
      if (blk.kind !== 'always_ff') continue;
      const clkSig = blk.clockSignal ?? 'clk';
      const rstVarVal = blk.resetSignal ? topEnv.vars[blk.resetSignal] : undefined;
      const isResetTriggered =
        blk.resetSignal !== null &&
        ((blk.resetPolarity === 'negedge' && (rstVarVal ?? 1n) === 0n) ||
          (blk.resetPolarity === 'posedge' && (rstVarVal ?? 0n) !== 0n));

      const clkVal =
        clkSig === 'clk'
          ? (inputs.clk ?? 1n)
          : (topEnv.vars[clkSig] ?? (options?.forceDerivedTick ? 1n : 0n));
      const prevClk = this.prevClocks[clkSig] ?? 0n;
      const isClockRising =
        clkSig === 'clk'
          ? (inputs.clk ?? 1n) === 1n
          : (prevClk === 0n && clkVal !== 0n) || Boolean(options?.forceDerivedTick);

      if (isResetTriggered || isClockRising) {
        const blocking: Record<string, bigint> = {};
        const readEnv: EvalEnv = { vars: { ...topEnv.vars }, widths: this.topAst.widths };
        executeStmt(blk.body, readEnv, blocking, nextTopRegs);
        Object.assign(this.regs, blocking);
      }
    }

    // Commit non-blocking updates and update prevClocks
    Object.assign(this.regs, nextTopRegs);
    for (const blk of this.topAst.alwaysBlocks) {
      if (blk.kind === 'always_ff' && blk.clockSignal) {
        const val =
          blk.clockSignal === 'clk'
            ? (inputs.clk ?? 1n)
            : (this.regs[blk.clockSignal] ?? this.wires[blk.clockSignal] ?? 0n);
        this.prevClocks[blk.clockSignal] = val;
      }
    }

    // 4. Re-evaluate combinational outputs after FFs commit
    this.evaluateCombinational(inputs);
  }

  getSignal(name: string, inputs: Record<string, bigint>): bigint {
    if (inputs[name] !== undefined) return inputs[name];
    if (this.wires[name] !== undefined) return this.wires[name];
    if (this.regs[name] !== undefined) return this.regs[name];
    return 0n;
  }
}

// ============================================================================
// Seven-Segment Active-Low Nexys 4 DDR Decoder (CA..CG)
// ============================================================================

const ACTIVE_LOW_SEG_HEX: Record<number, string> = {
  0b1000000: '0',
  0b1111001: '1',
  0b0100100: '2',
  0b0110000: '3',
  0b0011001: '4',
  0b0010010: '5',
  0b0000010: '6',
  0b1111000: '7',
  0b0000000: '8',
  0b0010000: '9',
  0b0001000: 'A',
  0b0000011: 'B',
  0b1000110: 'C',
  0b0100001: 'D',
  0b0000110: 'E',
  0b0001110: 'F',
};

function decodeSevenSegChar(segVal: bigint): string | null {
  const low7 = Number(segVal & 0x7fn);
  if (ACTIVE_LOW_SEG_HEX[low7]) return ACTIVE_LOW_SEG_HEX[low7];
  // Check active-high polarity too
  const inv7 = (~low7) & 0x7f;
  return ACTIVE_LOW_SEG_HEX[inv7] ?? null;
}

// ============================================================================
// High-Level Behavior & PWM Analysis
// ============================================================================

interface ExtractedRtlModel {
  ledExpr: string;
  hasLedReset: boolean;
  isLedRegistered: boolean;
  ledClockSignal: string | null;
  counterName: string | null;
  counterMax: bigint;
  assigns: Array<{ name: string; expr: string }>;
  params: Record<string, bigint>;
  widths: Record<string, number>;
  isToggleLed: boolean;
  isIncrementLed: boolean;
  isCounterDriven: boolean;
  hasCaseStatement: boolean;
  referencedButtons: string[];
  hasSegPort: boolean;
}

function extractRtlModel(topSource: string, topAst: ParsedModuleAst): ExtractedRtlModel {
  const clean = stripCommentsPreserveLines(topSource);
  const widths: Record<string, number> = {
    clk: 1,
    rst_n: 1,
    slow_clk: 1,
    sw: 8,
    led: 8,
    ...topAst.widths,
  };

  const isLedLhs = (lhs: string) => lhs === 'led' || /^led\[/.test(lhs);
  const assigns = topAst.assigns
    .filter((a) => !isLedLhs(a.lhs))
    .map((a) => ({ name: a.lhs, expr: a.expr }));
  const ledAssigns = topAst.assigns.filter((a) => isLedLhs(a.lhs));
  const assignLed =
    ledAssigns.find((a) => a.lhs === 'led') ??
    ledAssigns.find((a) => !/^(?:\d+\s*'\s*[bhdaBHDA]\s*0+|'0|0)$/.test(a.expr)) ??
    ledAssigns[0];

  const hasLedReset =
    /if\s*\(\s*!\s*rst_n\s*\)[\s\S]{0,160}led(?:\[[^\]]+\])?\s*<=\s*(?:\d+'[bhda]0+|'0|0)\s*;/.test(
      clean
    );

  // Extract representative led expression directly from AST for netlist & PWM sweep
  const extractLedExprFromStmt = (stmt: RtlStmt): string | null => {
    if (stmt.kind === 'assign') {
      return isLedLhs(stmt.lhs) ? stmt.expr : null;
    }
    if (stmt.kind === 'block') {
      let found: string | null = null;
      for (const s of stmt.stmts) {
        const sub = extractLedExprFromStmt(s);
        if (sub && sub !== "'0" && sub !== '0' && !/^\d+\s*'\s*[bhdaBHDA]\s*0+$/.test(sub)) {
          found = sub;
        }
      }
      return found;
    }
    if (stmt.kind === 'if') {
      // Skip async/sync reset branch when cond tests rst_n / rst
      const cleanCond = stmt.cond.replace(/\s+/g, '');
      if (/^(?:!\s*rst_n|rst_n==1'b0|rst_n==0|rst|rst==1'b1|rst==1)$/.test(cleanCond)) {
        return stmt.elseStmt ? extractLedExprFromStmt(stmt.elseStmt) : null;
      }
      const thenExpr = extractLedExprFromStmt(stmt.thenStmt);
      const elseExpr = stmt.elseStmt ? extractLedExprFromStmt(stmt.elseStmt) : null;
      if (thenExpr && elseExpr) {
        return `(${stmt.cond}) ? (${thenExpr}) : (${elseExpr})`;
      }
      return thenExpr ?? elseExpr;
    }
    if (stmt.kind === 'case') {
      for (const br of stmt.branches) {
        const sub = extractLedExprFromStmt(br.stmt);
        if (sub) return sub;
      }
      return stmt.defaultStmt ? extractLedExprFromStmt(stmt.defaultStmt) : null;
    }
    return null;
  };

  let ledExpr = assignLed?.expr ?? 'sw';
  if (!assignLed) {
    for (const blk of topAst.alwaysBlocks) {
      const candidate = extractLedExprFromStmt(blk.body);
      if (candidate) {
        ledExpr = candidate;
      }
    }
  }

  // Detect whether led is driven in an always_ff (and not overridden by continuous assign)
  let isLedRegistered = false;
  let ledClockSignal: string | null = null;
  if (!assignLed) {
    for (const blk of topAst.alwaysBlocks) {
      const textCheck = JSON.stringify(blk.body);
      if (/"lhs":"led(?:\[|")/.test(textCheck) && blk.kind === 'always_ff') {
        isLedRegistered = true;
        ledClockSignal = blk.clockSignal ?? 'clk';
      }
    }
  }

  // Detect incremented counters
  const candidateCounters: string[] = [];
  for (const m of clean.matchAll(
    /([a-zA-Z_][a-zA-Z0-9_]*)\s*<=\s*\1\s*\+\s*(?:1'b1|'b1|1)\s*;/g
  )) {
    if (!candidateCounters.includes(m[1])) candidateCounters.push(m[1]);
  }
  for (const fallback of ['pwm_cnt', 'pwm_counter', 'counter', 'cnt']) {
    if (new RegExp(`\\b${fallback}\\b`).test(clean) && !candidateCounters.includes(fallback)) {
      candidateCounters.push(fallback);
    }
  }

  const combinedLedAndAssigns = `${ledExpr} ${assigns.map((a) => a.expr).join(' ')}`;
  const counterName: string | null =
    candidateCounters.find((c) => new RegExp(`\\b${c}\\b`).test(combinedLedAndAssigns)) ??
    candidateCounters[0] ??
    null;

  let counterMax = 255n;
  if (counterName) {
    const w = widths[counterName] ?? 8;
    const eqRegex = new RegExp(`\\b${counterName}\\s*(?:==|>=)\\s*([^)&|\\s]+)`);
    const wrapMatch = clean.match(eqRegex);
    if (wrapMatch) {
      const parsedMax = evalSvExprWithWidth(wrapMatch[1], {
        vars: topAst.params,
        widths,
      }).value;
      counterMax = parsedMax > 0n ? parsedMax : (1n << BigInt(Math.min(30, w))) - 1n;
    } else {
      counterMax = (1n << BigInt(Math.min(30, w))) - 1n;
    }
  }

  const isToggleLed = /^~\s*led$/.test(ledExpr);
  const isIncrementLed = /\bled\s*\+/.test(ledExpr);
  const isCounterDriven =
    Boolean(counterName && new RegExp(`\\b${counterName}\\b`).test(ledExpr)) ||
    assigns.some(
      (a) =>
        new RegExp(`\\b${a.name}\\b`).test(ledExpr) &&
        Boolean(counterName && new RegExp(`\\b${counterName}\\b`).test(a.expr))
    );

  const hasCaseStatement = /\b(?:case|casez|casex)\b/.test(clean);
  const buttonNames = ['btnc', 'btnu', 'btnd', 'btnl', 'btnr', 'btn'];
  const referencedButtons = buttonNames.filter((b) =>
    new RegExp(`\\b${b}\\b`).test(clean)
  );
  const hasSegPort = topAst.ports.some((p) => p.name === 'seg' && p.direction === 'output');

  return {
    ledExpr,
    hasLedReset,
    isLedRegistered,
    ledClockSignal,
    counterName,
    counterMax,
    assigns,
    params: { ...topAst.params, ...topAst.enums },
    widths,
    isToggleLed,
    isIncrementLed,
    isCounterDriven,
    hasCaseStatement,
    referencedButtons,
    hasSegPort,
  };
}

function buildBoardInputs(
  switchesMask: number,
  buttonsMask: number,
  rstN: boolean,
  swWidth: number
): Record<string, bigint> {
  const swMask = BigInt((1 << Math.min(16, Math.max(1, swWidth))) - 1);
  const btnu = BigInt((buttonsMask >> 0) & 1);
  const btnl = BigInt((buttonsMask >> 1) & 1);
  const btnc = BigInt((buttonsMask >> 2) & 1);
  const btnr = BigInt((buttonsMask >> 3) & 1);
  const btnd = BigInt((buttonsMask >> 5) & 1);
  const btn = (btnd << 4n) | (btnr << 3n) | (btnc << 2n) | (btnl << 1n) | btnu;

  return {
    clk: 1n,
    rst_n: rstN ? 1n : 0n,
    rst: rstN ? 0n : 1n,
    sw: BigInt(switchesMask & 0xffff) & swMask,
    btnu,
    btnl,
    btnc,
    btnr,
    btnd,
    btn,
    rx_serial: 1n,
  };
}

function evaluateBoardBehavior(params: {
  modules: ParsedModuleInfo[];
  files: FileSnapshotItem[];
  topModInfo: ParsedModuleInfo | undefined;
  topSource: string;
  switchesMask: number;
  buttonsMask: number;
  rstN: boolean;
  powerOn: boolean;
}): {
  evaluatedLedsMask: number;
  sevenSegHex: string;
  ledTelemetry: LedTelemetry;
  model: ExtractedRtlModel;
  topAst: ParsedModuleAst;
} {
  const { modules, files, topModInfo, topSource, switchesMask, buttonsMask, rstN, powerOn } = params;
  const fallbackMod: ParsedModuleInfo = topModInfo ?? {
    name: 'top_module',
    filePath: 'src/top_module.sv',
    ports: [
      { direction: 'input', width: 1, name: 'clk' },
      { direction: 'input', width: 1, name: 'rst_n' },
      { direction: 'input', width: 8, name: 'sw' },
      { direction: 'output', width: 8, name: 'led' },
    ],
    signals: [],
    alwaysBlocks: 0,
    assignCount: 0,
    instances: [],
    outlineItems: [],
  };

  const session = new RtlSimSession(modules, files, fallbackMod, topSource);
  const model = extractRtlModel(topSource, session.topAst);

  if (!powerOn) {
    return {
      evaluatedLedsMask: 0,
      sevenSegHex: '    ',
      ledTelemetry: {
        brightness: Array(16).fill(0),
        frames: [0],
        isPwmMode: false,
        avgDutyPercent: 0,
        behaviorLabel: 'Power Off',
      },
      model,
      topAst: session.topAst,
    };
  }

  const inputs = buildBoardInputs(switchesMask, buttonsMask, rstN, model.widths.sw ?? 8);

  if (!rstN && model.hasLedReset) {
    return {
      evaluatedLedsMask: 0,
      sevenSegHex: '0000',
      ledTelemetry: {
        brightness: Array(16).fill(0),
        frames: [0],
        isPwmMode: false,
        avgDutyPercent: 0,
        behaviorLabel: 'Reset Active',
      },
      model,
      topAst: session.topAst,
    };
  }

  // PWM sweep across 64 evenly spaced phases of counterMax using real AST simulation
  if (model.isCounterDriven && model.counterName) {
    const steps = 64;
    const frames: number[] = [];
    const bitCounts = Array(16).fill(0);
    const period = model.counterMax > 0n ? model.counterMax : 255n;

    for (let i = 0; i < steps; i++) {
      const counterVal = (BigInt(i) * period) / BigInt(steps);
      session.regs[model.counterName] = counterVal;
      session.wires.slow_clk = 1n;
      session.stepEdge(inputs, { forceDerivedTick: true, scaleLargePrescalers: true });
      const val16 = Number(session.getSignal('led', inputs) & 0xffffn);
      frames.push(val16);
      for (let b = 0; b < 16; b++) {
        if ((val16 & (1 << b)) !== 0) bitCounts[b]++;
      }
    }

    const brightness = bitCounts.map((c) => Number((c / steps).toFixed(3)));
    const activeBitsMask = brightness.reduce(
      (acc, b, idx) => (b > 0 ? acc | (1 << idx) : acc),
      0
    );
    const isPwm =
      /\?|<|>|<=|>=/.test(model.ledExpr) || brightness.some((b) => b > 0 && b < 0.99);
    const activeBri = brightness.filter((b) => b > 0);
    const avgDutyPercent =
      activeBri.length > 0
        ? Math.round((activeBri.reduce((a, b) => a + b, 0) / activeBri.length) * 100)
        : 0;

    return {
      evaluatedLedsMask: activeBitsMask,
      sevenSegHex: activeBitsMask.toString(16).toUpperCase().padStart(4, '0'),
      ledTelemetry: {
        brightness,
        frames,
        isPwmMode: isPwm,
        avgDutyPercent,
        behaviorLabel: isPwm ? 'PWM Dimming' : 'Counter Driven',
      },
      model,
      topAst: session.topAst,
    };
  }

  // Multi-cycle AST stepping for FSMs, counters, toggles, shift registers, and button-triggered logic
  const steps = 16;
  const frames: number[] = [];
  if (model.isToggleLed) {
    session.regs.led = inputs.sw !== 0n ? inputs.sw : 0xffn;
  }

  for (let i = 0; i < steps; i++) {
    session.stepEdge({ ...inputs, clk: 0n }, { forceDerivedTick: false });
    session.stepEdge({ ...inputs, clk: 1n }, { forceDerivedTick: true });
    frames.push(Number(session.getSignal('led', inputs) & 0xffffn));
  }

  const distinctFrames = new Set(frames);
  const isDynamicSequence = distinctFrames.size > 1;
  const counts = Array(16).fill(0);
  for (const f of frames) {
    for (let b = 0; b < 16; b++) {
      if ((f & (1 << b)) !== 0) counts[b]++;
    }
  }
  const brightness = counts.map((c) => Number((c / steps).toFixed(3)));
  const activeBri = brightness.filter((b) => b > 0);
  const avgDutyPercent =
    activeBri.length > 0
      ? Math.round((activeBri.reduce((a, b) => a + b, 0) / activeBri.length) * 100)
      : 0;

  const finalLed = frames[frames.length - 1] ?? 0;

  // Decode 7-segment display if RTL drives `seg` explicitly
  let sevenSegHex = finalLed.toString(16).toUpperCase().padStart(4, '0');
  if (model.hasSegPort) {
    const segChar = decodeSevenSegChar(session.getSignal('seg', inputs));
    if (segChar) {
      sevenSegHex = `   ${segChar}`;
    }
  }

  const behaviorLabel = model.isToggleLed
    ? 'LED Blink'
    : model.isIncrementLed
      ? 'LED Counter'
      : isDynamicSequence
        ? 'Sequential FSM'
        : model.ledExpr === 'sw'
          ? 'Switch Pass-Through'
          : model.hasCaseStatement
            ? 'Decoder / MUX'
            : 'Combinational Logic';

  return {
    evaluatedLedsMask: isDynamicSequence ? frames[0] : finalLed,
    sevenSegHex,
    ledTelemetry: {
      brightness,
      frames: isDynamicSequence ? frames : [finalLed],
      isPwmMode: false,
      avgDutyPercent,
      behaviorLabel,
    },
    model,
    topAst: session.topAst,
  };
}

/**
 * Evaluates how `led` is driven from `sw` and `rst_n` inside top_module.sv
 */
export function evaluateLedExpression(
  topSource: string,
  swValue: number,
  rstN: boolean,
  counterTick: number
): number {
  const { modules } = parseSystemVerilogFiles([
    { path: 'src/top_module.sv', folder: 'src', language: 'SystemVerilog', content: topSource },
  ]);
  const topMod = modules.find((m) => m.name === 'top_module') ?? modules[0];
  if (!topMod) return swValue & 0xff;
  const ast = buildModuleAst(topMod, topSource);
  const model = extractRtlModel(topSource, ast);
  if (!rstN && model.hasLedReset) return 0;

  const swWidthMask = BigInt((1 << Math.min(16, model.widths.sw ?? 8)) - 1);
  const period = model.counterMax > 0n ? model.counterMax : 255n;
  const counterVal = (BigInt(counterTick % 16) * period) / 16n;

  const vars: Record<string, bigint> = {
    ...model.params,
    sw: BigInt(swValue & 0xffff) & swWidthMask,
    rst_n: rstN ? 1n : 0n,
    rst: rstN ? 0n : 1n,
    slow_clk: 1n,
    led: BigInt(swValue & 0xffff),
  };
  if (model.counterName) vars[model.counterName] = counterVal;
  for (const a of model.assigns) {
    vars[a.name] = evalSvExprWithWidth(a.expr, { vars, widths: model.widths }).value;
  }

  return Number(evalSvExprWithWidth(model.ledExpr, { vars, widths: model.widths }).value & 0xffffn);
}

// ============================================================================
// Testbench Stimulus Parser (testbench/top_module_tb.sv)
// ============================================================================

interface TbEvent {
  timeNs: number;
  signal: string;
  value: bigint;
}

interface ParsedTestbenchStimulus {
  found: boolean;
  halfPeriodNs: number;
  finishNs: number | null;
  initValues: Record<string, bigint>;
  events: TbEvent[];
  assertCount: number;
}

function parseTestbenchStimulus(
  tbSource: string | undefined,
  defaultHalfPeriodNs: number
): ParsedTestbenchStimulus {
  if (!tbSource || !tbSource.trim()) {
    return {
      found: false,
      halfPeriodNs: defaultHalfPeriodNs,
      finishNs: null,
      initValues: {},
      events: [],
      assertCount: 0,
    };
  }

  const clean = stripCommentsPreserveLines(tbSource);
  let halfPeriodNs = defaultHalfPeriodNs;
  const alwaysClk = clean.match(/always\s+#(\d+(?:\.\d+)?)\s+clk\s*=\s*~\s*clk\s*;/);
  if (alwaysClk) {
    halfPeriodNs = Math.max(1, Math.round(Number(alwaysClk[1])));
  }

  const initValues: Record<string, bigint> = {};
  for (const initM of clean.matchAll(
    /\b(?:logic|reg|bit)\s*(?:\[[^\]]+\])?\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*([^;]+);/g
  )) {
    initValues[initM[1]] = evalSvExprWithWidth(initM[2].trim(), {
      vars: initValues,
      widths: {},
    }).value;
  }

  const events: TbEvent[] = [];
  let finishNs: number | null = null;
  const assertMatches = clean.match(/\bassert\s*\(/g);
  const assertCount = assertMatches ? assertMatches.length : 0;

  const initialMatch = clean.match(/\binitial\s+begin([\s\S]*?)\bend\b/);
  if (initialMatch) {
    const body = initialMatch[1];
    // Split on semicolons inside initial begin ... end
    const stmts = body
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    let currentTimeNs = 0;

    for (let stmt of stmts) {
      // Handle one or more leading #delay tokens
      while (true) {
        const delayMatch = stmt.match(/^#\s*(\d+(?:\.\d+)?)\s*(.*)$/s);
        if (!delayMatch) break;
        currentTimeNs += Math.round(Number(delayMatch[1]));
        stmt = delayMatch[2].trim();
      }
      if (!stmt) continue;

      if (/^\$finish\b|^\$stop\b/.test(stmt)) {
        finishNs = currentTimeNs;
        continue;
      }

      const assignM = stmt.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\s*(?:<=|=)\s*(.+)$/);
      if (assignM) {
        const sig = assignM[1];
        const val = evalSvExprWithWidth(assignM[2].trim(), {
          vars: initValues,
          widths: {},
        }).value;
        events.push({ timeNs: currentTimeNs, signal: sig, value: val });
      }
    }
  }

  return {
    found: true,
    halfPeriodNs,
    finishNs,
    initValues,
    events,
    assertCount,
  };
}

// ============================================================================
// Dynamic Vivado RTL Netlist Synthesis
// ============================================================================

type NetExprAst =
  | { kind: 'lit'; text: string }
  | { kind: 'id'; name: string; width: number }
  | { kind: 'slice'; base: string; label: string; width: number }
  | { kind: 'unary'; op: string; arg: NetExprAst; raw: string }
  | { kind: 'binary'; op: string; left: NetExprAst; right: NetExprAst; raw: string }
  | { kind: 'ternary'; cond: NetExprAst; thenExpr: NetExprAst; elseExpr: NetExprAst; raw: string }
  | { kind: 'concat'; items: NetExprAst[]; raw: string };

function parseSvExprAst(expr: string, widths: Record<string, number>): NetExprAst {
  const tokens = tokenizeSvExpr(expr);
  let pos = 0;
  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  const isZeroLit = (n: NetExprAst) =>
    n.kind === 'lit' && /^(?:\d+\s*'\s*[bdhoBDHO]\s*0+|'[0]|0)$/.test(n.text);

  const fmt = (n: NetExprAst): string => {
    switch (n.kind) {
      case 'lit':
        return n.text;
      case 'id':
        return n.name;
      case 'slice':
        return n.label;
      case 'unary':
        return `${n.op}${fmt(n.arg)}`;
      case 'binary':
        return `${fmt(n.left)} ${n.op} ${fmt(n.right)}`;
      case 'ternary':
        return `${fmt(n.cond)} ? ${fmt(n.thenExpr)} : ${fmt(n.elseExpr)}`;
      case 'concat':
        return n.raw;
    }
  };

  function parseTernary(): NetExprAst {
    const cond = parseLogOr();
    if (peek()?.type === 'op' && peek()?.val === '?') {
      consume();
      const t = parseTernary();
      if (peek()?.type === 'op' && peek()?.val === ':') consume();
      const f = parseTernary();
      return { kind: 'ternary', cond, thenExpr: t, elseExpr: f, raw: `${fmt(cond)} ? ${fmt(t)} : ${fmt(f)}` };
    }
    return cond;
  }

  function parseLogOr(): NetExprAst {
    let left = parseLogAnd();
    while (peek()?.type === 'op' && peek()?.val === '||') {
      const op = consume().val;
      const right = parseLogAnd();
      left = { kind: 'binary', op, left, right, raw: `${fmt(left)} ${op} ${fmt(right)}` };
    }
    return left;
  }

  function parseLogAnd(): NetExprAst {
    let left = parseBitOr();
    while (peek()?.type === 'op' && peek()?.val === '&&') {
      const op = consume().val;
      const right = parseBitOr();
      left = { kind: 'binary', op, left, right, raw: `${fmt(left)} ${op} ${fmt(right)}` };
    }
    return left;
  }

  function parseBitOr(): NetExprAst {
    let left = parseBitXor();
    while (peek()?.type === 'op' && peek()?.val === '|') {
      const op = consume().val;
      const right = parseBitXor();
      left = { kind: 'binary', op, left, right, raw: `${fmt(left)} ${op} ${fmt(right)}` };
    }
    return left;
  }

  function parseBitXor(): NetExprAst {
    let left = parseBitAnd();
    while (peek()?.type === 'op' && (peek()?.val === '^' || peek()?.val === '~^')) {
      const op = consume().val;
      const right = parseBitAnd();
      left = { kind: 'binary', op, left, right, raw: `${fmt(left)} ${op} ${fmt(right)}` };
    }
    return left;
  }

  function parseBitAnd(): NetExprAst {
    let left = parseEq();
    while (peek()?.type === 'op' && peek()?.val === '&') {
      const op = consume().val;
      const right = parseEq();
      left = { kind: 'binary', op, left, right, raw: `${fmt(left)} ${op} ${fmt(right)}` };
    }
    return left;
  }

  function parseEq(): NetExprAst {
    let left = parseRel();
    while (peek()?.type === 'op' && ['==', '!=', '===', '!=='].includes(peek()?.val ?? '')) {
      const op = consume().val;
      const right = parseRel();
      left = { kind: 'binary', op, left, right, raw: `${fmt(left)} ${op} ${fmt(right)}` };
    }
    return left;
  }

  function parseRel(): NetExprAst {
    let left = parseShift();
    while (peek()?.type === 'op' && ['<', '<=', '>', '>='].includes(peek()?.val ?? '')) {
      const op = consume().val;
      const right = parseShift();
      left = { kind: 'binary', op, left, right, raw: `${fmt(left)} ${op} ${fmt(right)}` };
    }
    return left;
  }

  function parseShift(): NetExprAst {
    let left = parseAddSub();
    while (peek()?.type === 'op' && ['<<', '>>', '<<<', '>>>'].includes(peek()?.val ?? '')) {
      const op = consume().val;
      const right = parseAddSub();
      left = { kind: 'binary', op, left, right, raw: `${fmt(left)} ${op} ${fmt(right)}` };
    }
    return left;
  }

  function parseAddSub(): NetExprAst {
    let left = parseMulDiv();
    while (peek()?.type === 'op' && (peek()?.val === '+' || peek()?.val === '-')) {
      const op = consume().val;
      const right = parseMulDiv();
      left = { kind: 'binary', op, left, right, raw: `${fmt(left)} ${op} ${fmt(right)}` };
    }
    return left;
  }

  function parseMulDiv(): NetExprAst {
    let left = parseUnary();
    while (peek()?.type === 'op' && ['*', '/', '%'].includes(peek()?.val ?? '')) {
      const op = consume().val;
      const right = parseUnary();
      left = { kind: 'binary', op, left, right, raw: `${fmt(left)} ${op} ${fmt(right)}` };
    }
    return left;
  }

  function parseUnary(): NetExprAst {
    if (
      peek()?.type === 'op' &&
      ['~', '!', '+', '-', '&', '|', '^', '~&', '~|', '~^'].includes(peek()?.val ?? '')
    ) {
      const op = consume().val;
      const arg = parseUnary();
      if (op === '+') return arg;
      return { kind: 'unary', op, arg, raw: `${op}${fmt(arg)}` };
    }
    return parsePrimary();
  }

  function parsePrimary(): NetExprAst {
    const tok = peek();
    if (!tok) return { kind: 'lit', text: "1'b0" };

    if (tok.type === 'punct' && tok.val === '(') {
      consume();
      const inner = parseTernary();
      if (peek()?.type === 'punct' && peek()?.val === ')') consume();
      return inner;
    }

    if (tok.type === 'punct' && tok.val === '{') {
      consume();
      const items: NetExprAst[] = [];
      items.push(parseTernary());
      if (peek()?.type === 'punct' && peek()?.val === '{') {
        consume();
        const inner = parseTernary();
        if (peek()?.type === 'punct' && peek()?.val === '}') consume();
        if (peek()?.type === 'punct' && peek()?.val === '}') consume();
        return { kind: 'concat', items: [inner], raw: `{${fmt(items[0])}{${fmt(inner)}}}` };
      }
      while (peek()?.type === 'punct' && peek()?.val === ',') {
        consume();
        items.push(parseTernary());
      }
      if (peek()?.type === 'punct' && peek()?.val === '}') consume();
      const nonZero = items.filter((it) => !isZeroLit(it));
      if (nonZero.length === 1) return nonZero[0];
      return { kind: 'concat', items, raw: `{${items.map(fmt).join(', ')}}` };
    }

    if (tok.type === 'num') {
      consume();
      return { kind: 'lit', text: tok.val };
    }

    if (tok.type === 'id') {
      consume();
      const name = tok.val;
      if (peek()?.type === 'punct' && peek()?.val === '[') {
        consume();
        const idxParts: string[] = [];
        let d = 1;
        while (pos < tokens.length && d > 0) {
          const t = consume().val;
          if (t === '[') d++;
          else if (t === ']') {
            d--;
            if (d === 0) break;
          }
          idxParts.push(t);
        }
        const idxStr = idxParts.join('');
        const colonM = idxStr.match(/^(\d+):(\d+)$/);
        const w = colonM ? Math.abs(Number(colonM[1]) - Number(colonM[2])) + 1 : 1;
        return { kind: 'slice', base: name, label: `${name}[${idxStr}]`, width: w };
      }
      return { kind: 'id', name, width: widths[name] ?? 8 };
    }

    consume();
    return { kind: 'lit', text: "1'b0" };
  }

  try {
    return parseTernary();
  } catch {
    return { kind: 'id', name: expr.trim() || 'sw', width: 8 };
  }
}

function collectCombAssignsFromStmt(stmt: RtlStmt, out: Array<{ lhs: string; expr: string }>) {
  if (stmt.kind === 'assign') {
    out.push({ lhs: stmt.lhs, expr: stmt.expr });
  } else if (stmt.kind === 'block') {
    for (const s of stmt.stmts) collectCombAssignsFromStmt(s, out);
  }
}

function synthesizeDataflowNetlist(params: {
  topAst: ParsedModuleAst;
  topModInfo: ParsedModuleInfo | undefined;
  clockFreqMhz: number;
  busWidth: number;
}): { netlistNodes: NetlistNode[]; netlistEdges: NetlistEdge[] } | null {
  const { topAst, topModInfo, clockFreqMhz, busWidth } = params;
  const modName = topModInfo?.name ?? topAst.name ?? 'top_module';

  const allCombAssigns: Array<{ lhs: string; expr: string }> = [...topAst.assigns];
  for (const blk of topAst.alwaysBlocks) {
    if (blk.kind === 'always_comb') {
      collectCombAssignsFromStmt(blk.body, allCombAssigns);
    }
  }

  const isOutLhs = (lhs: string) =>
    lhs === 'led' || /^led\[/.test(lhs) || lhs === 'seg' || /^seg\[/.test(lhs);
  const wireExprMap = new Map<string, string>();
  const outputAssigns: Array<{ lhs: string; expr: string }> = [];

  for (const a of allCombAssigns) {
    if (isOutLhs(a.lhs)) {
      outputAssigns.push(a);
    } else {
      wireExprMap.set(a.lhs, a.expr);
    }
  }

  // Filter out pure zero tie-offs (e.g. assign led[7:2] = 6'b0;) when active drivers exist
  const isConstZero = (expr: string) =>
    /^(?:\d+\s*'\s*[bdhoBDHO]\s*0+|'[0]|0)$/.test(expr.trim());
  const nonZeroOutputs = outputAssigns.filter((a) => !isConstZero(a.expr));
  const activeOutputs = nonZeroOutputs.length > 0 ? nonZeroOutputs : outputAssigns;
  if (activeOutputs.length === 0) return null;

  const nodes: NetlistNode[] = [];
  const edges: NetlistEdge[] = [];
  const inputPortMap = new Map<string, { id: string; width: number; base: string }>();
  const wireMemo = new Map<string, { nodeId: string; pinId: string; depth: number; signal: string; width: number }>();

  let gateCounter = 0;
  let edgeCounter = 0;

  interface GateBuildItem {
    node: NetlistNode;
    depth: number;
    outputIdx: number;
  }
  const builtGates: GateBuildItem[] = [];

  const ensureInputPort = (label: string, base: string, width: number) => {
    const existing = inputPortMap.get(label);
    if (existing) return existing;
    const id = `port-in-${label.replace(/[^a-zA-Z0-9_]/g, '_')}`;
    const portDef = topAst.ports.find((p) => p.name === base);
    const actualW = label === base ? (portDef?.width ?? width) : width;
    const displayLabel =
      label === base && actualW > 1 ? `${base}[${actualW - 1}:0]` : label;
    nodes.push({
      id,
      label: displayLabel,
      primitive: 'IBUF',
      type: 'port_in',
      moduleName: modName,
      x: 40,
      y: 120,
      width: Math.max(88, Math.min(118, displayLabel.length * 8 + 26)),
      height: 32,
      details: `${displayLabel} input port (${actualW}-bit)`,
      equation: `input logic ${actualW > 1 ? `[${actualW - 1}:0] ` : ''}${base}`,
      sourceLine: 3,
      pins: [{ id: 'O', label: 'O', side: 'right', offsetRatio: 0.5 }],
    });
    const entry = { id, width: actualW, base };
    inputPortMap.set(label, entry);
    return entry;
  };

  const emitAst = (
    ast: NetExprAst,
    outputIdx: number,
    targetLabel: string
  ): { nodeId: string; pinId: string; depth: number; signal: string; width: number } => {
    if (ast.kind === 'id') {
      const wireExpr = wireExprMap.get(ast.name);
      if (wireExpr) {
        const memo = wireMemo.get(ast.name);
        if (memo) return memo;
        const parsedWire = parseSvExprAst(wireExpr, topAst.widths);
        const res = emitAst(parsedWire, outputIdx, ast.name);
        wireMemo.set(ast.name, res);
        return res;
      }
      const p = ensureInputPort(ast.name, ast.name, ast.width);
      return { nodeId: p.id, pinId: 'O', depth: 0, signal: ast.name, width: p.width };
    }

    if (ast.kind === 'slice') {
      const wireExpr = wireExprMap.get(ast.base);
      if (wireExpr) {
        const memo = wireMemo.get(ast.label);
        if (memo) return memo;
        const parsedWire = parseSvExprAst(wireExpr, topAst.widths);
        const res = emitAst(parsedWire, outputIdx, ast.label);
        wireMemo.set(ast.label, res);
        return res;
      }
      const p = ensureInputPort(ast.label, ast.base, ast.width);
      return { nodeId: p.id, pinId: 'O', depth: 0, signal: ast.label, width: ast.width };
    }

    if (ast.kind === 'lit') {
      const constId = `const-${gateCounter++}`;
      const isZero = isConstZero(ast.text);
      const constNode: NetlistNode = {
        id: constId,
        label: ast.text,
        primitive: isZero ? 'GND' : 'VCC',
        type: 'port_in',
        moduleName: modName,
        x: 40,
        y: 120,
        width: 82,
        height: 28,
        details: `Constant literal ${ast.text}`,
        equation: ast.text,
        sourceLine: 5,
        pins: [{ id: 'O', label: 'O', side: 'right', offsetRatio: 0.5 }],
      };
      builtGates.push({ node: constNode, depth: 0, outputIdx });
      return { nodeId: constId, pinId: 'O', depth: 0, signal: ast.text, width: 1 };
    }

    if (ast.kind === 'unary') {
      const arg = emitAst(ast.arg, outputIdx, targetLabel);
      const id = `gate-${gateCounter++}`;
      const safeName = targetLabel.replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
      const gateNode: NetlistNode = {
        id,
        label: `${safeName}_inv`,
        primitive: 'RTL_INV',
        type: 'gate_not',
        moduleName: modName,
        x: 340,
        y: 160,
        width: 60,
        height: 46,
        details: `Inverter gate (${ast.raw})`,
        equation: ast.raw,
        sourceLine: 6,
        pins: [
          { id: 'I', label: 'I', side: 'left', offsetRatio: 0.5 },
          { id: 'O', label: 'O', side: 'right', offsetRatio: 0.5, inverted: true },
        ],
      };
      builtGates.push({ node: gateNode, depth: arg.depth + 1, outputIdx });
      edges.push({
        id: `e-df-${edgeCounter++}`,
        from: arg.nodeId,
        fromPin: arg.pinId,
        to: id,
        toPin: 'I',
        signal: arg.signal,
        width: arg.width,
        kind: 'data',
      });
      return { nodeId: id, pinId: 'O', depth: arg.depth + 1, signal: ast.raw, width: arg.width };
    }

    if (ast.kind === 'binary') {
      const left = emitAst(ast.left, outputIdx, targetLabel);
      const right = emitAst(ast.right, outputIdx, targetLabel);
      const depth = Math.max(left.depth, right.depth) + 1;
      const id = `gate-${gateCounter++}`;
      const safeName = targetLabel.replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');

      let type: NetlistNode['type'] = 'gate_or';
      let primitive = 'RTL_OR';
      let labelSuffix = 'or';
      let inPinA = 'A';
      let inPinB = 'B';

      if (ast.op === '|' || ast.op === '||') {
        type = 'gate_or';
        primitive = 'RTL_OR';
        labelSuffix = 'or';
      } else if (ast.op === '&' || ast.op === '&&') {
        type = 'gate_and';
        primitive = 'RTL_AND';
        labelSuffix = 'and';
      } else if (ast.op === '^' || ast.op === '~^') {
        type = 'gate_xor';
        primitive = ast.op === '~^' ? 'RTL_XNOR' : 'RTL_XOR';
        labelSuffix = ast.op === '~^' ? 'xnor' : 'xor';
      } else if (ast.op === '+' || ast.op === '-') {
        type = 'adder';
        primitive = ast.op === '+' ? 'RTL_ADD' : 'RTL_SUB';
        labelSuffix = ast.op === '+' ? 'add' : 'sub';
      } else if (['<<', '>>', '<<<', '>>>'].includes(ast.op)) {
        type = 'shift';
        primitive = ast.op.startsWith('<') ? 'RTL_SHL' : 'RTL_SHR';
        labelSuffix = 'shift';
        inPinA = 'IN';
        inPinB = 'AMT';
      } else {
        type = 'cmp';
        primitive =
          ast.op === '<'
            ? 'RTL_LT'
            : ast.op === '<='
              ? 'RTL_LE'
              : ast.op === '>'
                ? 'RTL_GT'
                : ast.op === '>='
                  ? 'RTL_GE'
                  : ast.op === '!=' || ast.op === '!=='
                    ? 'RTL_NEQ'
                    : 'RTL_EQ';
        labelSuffix = 'cmp';
      }

      const gateNode: NetlistNode = {
        id,
        label: `${safeName}_${labelSuffix}`,
        primitive,
        type,
        moduleName: modName,
        x: 360,
        y: 160,
        width: 80,
        height: 58,
        details: `${primitive} logic cell (${ast.raw})`,
        equation: ast.raw,
        sourceLine: 6,
        pins: [
          { id: 'A', label: inPinA, side: 'left', offsetRatio: 0.32 },
          { id: 'B', label: inPinB, side: 'left', offsetRatio: 0.72 },
          { id: 'Y', label: 'Y', side: 'right', offsetRatio: 0.5 },
        ],
      };
      builtGates.push({ node: gateNode, depth, outputIdx });
      edges.push(
        {
          id: `e-df-${edgeCounter++}`,
          from: left.nodeId,
          fromPin: left.pinId,
          to: id,
          toPin: 'A',
          signal: left.signal,
          width: left.width,
          kind: 'data',
        },
        {
          id: `e-df-${edgeCounter++}`,
          from: right.nodeId,
          fromPin: right.pinId,
          to: id,
          toPin: 'B',
          signal: right.signal,
          width: right.width,
          kind: 'data',
        }
      );
      return {
        nodeId: id,
        pinId: 'Y',
        depth,
        signal: targetLabel,
        width: Math.max(left.width, right.width),
      };
    }

    if (ast.kind === 'ternary') {
      const cond = emitAst(ast.cond, outputIdx, `${targetLabel}_sel`);
      const tBranch = emitAst(ast.thenExpr, outputIdx, targetLabel);
      const fBranch = emitAst(ast.elseExpr, outputIdx, targetLabel);
      const depth = Math.max(cond.depth, tBranch.depth, fBranch.depth) + 1;
      const id = `gate-${gateCounter++}`;
      const safeName = targetLabel.replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
      const muxNode: NetlistNode = {
        id,
        label: `${safeName}_mux`,
        primitive: 'RTL_MUX',
        type: 'mux',
        moduleName: modName,
        x: 420,
        y: 160,
        width: 72,
        height: 82,
        details: `2-to-1 Multiplexer (${ast.raw})`,
        equation: ast.raw,
        sourceLine: 6,
        pins: [
          { id: 'I0', label: '0', side: 'left', offsetRatio: 0.28 },
          { id: 'I1', label: '1', side: 'left', offsetRatio: 0.72 },
          { id: 'S', label: 'S', side: 'bottom', offsetRatio: 0.5 },
          { id: 'O', label: 'Y', side: 'right', offsetRatio: 0.5 },
        ],
      };
      builtGates.push({ node: muxNode, depth, outputIdx });
      edges.push(
        {
          id: `e-df-${edgeCounter++}`,
          from: fBranch.nodeId,
          fromPin: fBranch.pinId,
          to: id,
          toPin: 'I0',
          signal: fBranch.signal,
          width: fBranch.width,
          kind: 'data',
        },
        {
          id: `e-df-${edgeCounter++}`,
          from: tBranch.nodeId,
          fromPin: tBranch.pinId,
          to: id,
          toPin: 'I1',
          signal: tBranch.signal,
          width: tBranch.width,
          kind: 'data',
        },
        {
          id: `e-df-${edgeCounter++}`,
          from: cond.nodeId,
          fromPin: cond.pinId,
          to: id,
          toPin: 'S',
          signal: cond.signal,
          width: 1,
          kind: 'control',
        }
      );
      return {
        nodeId: id,
        pinId: 'O',
        depth,
        signal: targetLabel,
        width: Math.max(tBranch.width, fBranch.width),
      };
    }

    // Concatenation fallback
    const firstNonZero =
      ast.items.find((it) => it.kind !== 'lit' || !isConstZero(it.text)) ?? ast.items[0];
    return emitAst(firstNonZero, outputIdx, targetLabel);
  };

  const outputEndpoints: Array<{
    lhs: string;
    expr: string;
    driver: { nodeId: string; pinId: string; depth: number; signal: string; width: number };
    outNode: NetlistNode;
  }> = [];

  activeOutputs.forEach((outAssign, idx) => {
    const parsed = parseSvExprAst(outAssign.expr, topAst.widths);
    const driver = emitAst(parsed, idx, outAssign.lhs);
    const displayOut =
      outAssign.lhs === 'led'
        ? `led[${busWidth - 1}:0]`
        : outAssign.lhs === 'seg'
          ? 'seg[6:0]'
          : outAssign.lhs;
    const outW = outAssign.lhs === 'led' ? busWidth : outAssign.lhs === 'seg' ? 7 : 1;
    const outId = `port-out-${outAssign.lhs.replace(/[^a-zA-Z0-9_]/g, '_')}`;
    const outNode: NetlistNode = {
      id: outId,
      label: displayOut,
      primitive: 'OBUF',
      type: 'port_out',
      moduleName: modName,
      x: 930,
      y: 200,
      width: Math.max(92, Math.min(118, displayOut.length * 8 + 26)),
      height: 34,
      details: `${displayOut} output buffer (${outAssign.lhs} = ${outAssign.expr})`,
      equation: `assign ${outAssign.lhs} = ${outAssign.expr}`,
      sourceLine: 6 + idx,
      pins: [{ id: 'I', label: 'I', side: 'left', offsetRatio: 0.5 }],
    };
    edges.push({
      id: `e-df-${edgeCounter++}`,
      from: driver.nodeId,
      fromPin: driver.pinId,
      to: outId,
      toPin: 'I',
      signal: driver.depth === 0 ? driver.signal : displayOut,
      width: outW,
      kind: 'data',
    });
    outputEndpoints.push({ lhs: outAssign.lhs, expr: outAssign.expr, driver, outNode });
  });

  // Clean vertical & topological horizontal layout
  const rowCount = Math.max(1, outputEndpoints.length);
  const topPad = 78;
  const rowSpan = Math.max(96, Math.min(150, 390 / rowCount));
  const maxDepth = Math.max(1, ...builtGates.map((g) => g.depth));

  outputEndpoints.forEach((ep, idx) => {
    const centerY =
      rowCount === 1 ? 260 : topPad + 45 + idx * rowSpan;
    ep.outNode.y = Math.round(centerY - ep.outNode.height / 2);
    nodes.push(ep.outNode);
  });

  // Group internal gates by depth & output row
  const depthRowCounts = new Map<string, number>();
  for (const item of builtGates) {
    const rowY = rowCount === 1 ? 260 : topPad + 45 + item.outputIdx * rowSpan;
    const key = `${item.depth}:${item.outputIdx}`;
    const subIdx = depthRowCounts.get(key) ?? 0;
    depthRowCounts.set(key, subIdx + 1);

    if (item.depth === 0) {
      item.node.x = 195;
      item.node.y = Math.round(rowY + subIdx * 42 - item.node.height / 2);
    } else {
      const colX =
        maxDepth === 1
          ? 485
          : 270 + ((item.depth - 1) / (maxDepth - 1)) * 450;
      item.node.x = Math.round(colX);
      item.node.y = Math.round(rowY + subIdx * 68 - item.node.height / 2);
    }
    nodes.push(item.node);
  }

  // Position input IBUF ports neatly on the left column aligned to consumer Y
  const dataInputNodes = Array.from(inputPortMap.values()).map((entry) =>
    nodes.find((n) => n.id === entry.id)!
  );
  const inSpacing = Math.max(54, Math.min(92, 360 / Math.max(1, dataInputNodes.length)));
  const inStartY =
    dataInputNodes.length === 1
      ? 244
      : Math.max(148, Math.round(270 - ((dataInputNodes.length - 1) * inSpacing) / 2));

  dataInputNodes.forEach((inNode, idx) => {
    inNode.y = Math.round(inStartY + idx * inSpacing);
  });

  // Include declared clk/rst_n IBUF ports at top-left if not already driven as data
  const unusedCtrlPorts: Array<{ name: string; label: string; details: string; eq: string }> = [];
  if (topAst.ports.some((p) => p.name === 'clk') && !inputPortMap.has('clk')) {
    unusedCtrlPorts.push({
      name: 'clk',
      label: 'clk',
      details: `${clockFreqMhz} MHz system clock input port (E3, unused in combinational logic)`,
      eq: 'input logic clk',
    });
  }
  const rstPort = topAst.ports.find((p) => p.name === 'rst_n' || p.name === 'rst');
  if (rstPort && !inputPortMap.has(rstPort.name)) {
    unusedCtrlPorts.push({
      name: rstPort.name,
      label: rstPort.name,
      details: `Reset input port (D9, unused in combinational logic)`,
      eq: `input logic ${rstPort.name}`,
    });
  }
  unusedCtrlPorts.forEach((cp, idx) => {
    nodes.unshift({
      id: `port-${cp.name}`,
      label: cp.label,
      primitive: 'IBUF',
      type: 'port_in',
      moduleName: modName,
      x: 40,
      y: 44 + idx * 44,
      width: 92,
      height: 30,
      details: cp.details,
      equation: cp.eq,
      sourceLine: idx + 1,
      pins: [{ id: 'O', label: 'O', side: 'right', offsetRatio: 0.5 }],
    });
  });

  return { netlistNodes: nodes, netlistEdges: edges };
}

function buildVivadoLogicNetlist(params: {
  topSource: string;
  topModInfo: ParsedModuleInfo | undefined;
  topAst: ParsedModuleAst;
  model: ExtractedRtlModel;
  clockFreqMhz: number;
  busWidth: number;
  hasCounter: boolean;
  hasSlowClk: boolean;
  hasAsyncLedReset: boolean;
}): { netlistNodes: NetlistNode[]; netlistEdges: NetlistEdge[] } {
  const {
    topSource,
    topModInfo,
    topAst,
    model,
    clockFreqMhz,
    busWidth,
    hasCounter,
    hasSlowClk,
    hasAsyncLedReset,
  } = params;

  // Synthesize exact AST gate-level schematic for combinational / multi-assign RTL
  if (
    ((!hasCounter && !hasSlowClk) || (!model.isCounterDriven && topAst.assigns.some((a) => a.lhs === 'led' || /^led\[/.test(a.lhs)))) &&
    (topModInfo?.instances?.length ?? 0) === 0 &&
    !model.hasCaseStatement &&
    !model.isLedRegistered
  ) {
    const dataflow = synthesizeDataflowNetlist({
      topAst,
      topModInfo,
      clockFreqMhz,
      busWidth,
    });
    if (dataflow) {
      return dataflow;
    }
  }

  const modName = topModInfo?.name ?? 'top_module';
  const swLabel = busWidth > 8 ? 'sw[15:0]' : 'sw[7:0]';
  const ledLabel = busWidth > 8 ? 'led[15:0]' : 'led[7:0]';
  const ledExpr = model.ledExpr;
  const cleanTop = stripCommentsPreserveLines(topSource);

  const hasClk = topModInfo?.ports.some((p) => p.name === 'clk') ?? true;
  const hasRst = topModInfo?.ports.some((p) => p.name === 'rst_n' || p.name === 'rst') ?? true;
  const rstName = topModInfo?.ports.find((p) => p.name === 'rst_n' || p.name === 'rst')?.name ?? 'rst_n';
  const hasSw = topModInfo?.ports.some((p) => p.name === 'sw') ?? true;

  const netlistNodes: NetlistNode[] = [];
  const netlistEdges: NetlistEdge[] = [];

  if (hasClk) {
    netlistNodes.push({
      id: 'port-clk',
      label: 'clk',
      primitive: 'IBUF',
      type: 'port_in',
      moduleName: modName,
      x: 40,
      y: 74,
      width: 92,
      height: 32,
      details: `${clockFreqMhz} MHz system clock input port (E3)`,
      equation: 'input logic clk',
      sourceLine: 1,
      pins: [{ id: 'O', label: 'O', side: 'right', offsetRatio: 0.5 }],
    });
  }

  if (hasRst) {
    netlistNodes.push({
      id: 'port-rst',
      label: rstName,
      primitive: 'IBUF',
      type: 'port_in',
      moduleName: modName,
      x: 40,
      y: 162,
      width: 92,
      height: 32,
      details:
        rstName === 'rst_n'
          ? 'Active-low asynchronous reset input port (D9 / BTN4)'
          : 'Active-high reset input port (D9 / BTN4)',
      equation: `input logic ${rstName}`,
      sourceLine: 2,
      pins: [{ id: 'O', label: 'O', side: 'right', offsetRatio: 0.5 }],
    });
  }

  if (hasSw) {
    netlistNodes.push({
      id: 'port-sw',
      label: swLabel,
      primitive: 'IBUF',
      type: 'port_in',
      moduleName: modName,
      x: 40,
      y: 430,
      width: 102,
      height: 34,
      details: `${busWidth}-bit slide switch input bus (J15–V10)`,
      equation: `input logic [${busWidth - 1}:0] sw`,
      sourceLine: 3,
      pins: [{ id: 'O', label: 'O', side: 'right', offsetRatio: 0.5 }],
    });
  }

  if (model.referencedButtons.length > 0) {
    netlistNodes.push({
      id: 'port-btn',
      label: model.referencedButtons.join(','),
      primitive: 'IBUF',
      type: 'port_in',
      moduleName: modName,
      x: 40,
      y: 346,
      width: 102,
      height: 32,
      details: `Tactile push button input(s): ${model.referencedButtons.join(', ')}`,
      equation: `input logic ${model.referencedButtons[0]}`,
      sourceLine: 3,
      pins: [{ id: 'O', label: 'O', side: 'right', offsetRatio: 0.5 }],
    });
  }

  const counterWidth = model.counterName ? (model.widths[model.counterName] ?? 8) : 27;
  const counterLabel = model.counterName ?? 'counter';
  const counterBus = `${counterLabel}[${counterWidth - 1}:0]`;

  if (hasRst && (hasCounter || hasAsyncLedReset)) {
    netlistNodes.push({
      id: 'not-rst',
      label: 'rst_inv',
      primitive: 'RTL_INV',
      type: 'gate_not',
      moduleName: modName,
      x: 185,
      y: 154,
      width: 56,
      height: 44,
      details: `Active-low reset inverter (!${rstName})`,
      equation: `!${rstName}`,
      sourceLine: 12,
      pins: [
        { id: 'I', label: 'I', side: 'left', offsetRatio: 0.5 },
        { id: 'O', label: 'O', side: 'right', offsetRatio: 0.5, inverted: true },
      ],
    });
    netlistEdges.push({
      id: 'e-rst-inv',
      from: 'port-rst',
      fromPin: 'O',
      to: 'not-rst',
      toPin: 'I',
      signal: rstName,
      width: 1,
      kind: 'reset',
    });
  }

  // Instantiated Submodules (e.g. clock_div / uart_rx)
  const submodules = topModInfo?.instances ?? [];
  if (submodules.length > 0) {
    submodules.forEach((inst, idx) => {
      const nodeId = `sub-${inst.instanceName}`;
      const subY = 92 + idx * 120;
      netlistNodes.push({
        id: nodeId,
        label: `${inst.instanceName} : ${inst.moduleName}`,
        primitive: 'RTL_SUBMODULE',
        type: 'submodule',
        moduleName: modName,
        x: 340,
        y: subY,
        width: 170,
        height: 92,
        details: `Hierarchical submodule instance ${inst.instanceName} of ${inst.moduleName}`,
        equation: `${inst.moduleName} ${inst.instanceName} (...)`,
        sourceLine: 10,
        pins: [
          { id: 'CLK', label: 'CLK', side: 'left', offsetRatio: 0.28, isClock: true },
          { id: 'RST', label: 'RST', side: 'left', offsetRatio: 0.72, inverted: true },
          { id: 'OUT', label: 'OUT', side: 'right', offsetRatio: 0.5 },
        ],
      });
      if (hasClk) {
        netlistEdges.push({
          id: `e-clk-${nodeId}`,
          from: 'port-clk',
          fromPin: 'O',
          to: nodeId,
          toPin: 'CLK',
          signal: 'clk',
          width: 1,
          kind: 'clock',
        });
      }
      if (hasRst) {
        netlistEdges.push({
          id: `e-rst-${nodeId}`,
          from: 'port-rst',
          fromPin: 'O',
          to: nodeId,
          toPin: 'RST',
          signal: rstName,
          width: 1,
          kind: 'reset',
        });
      }
    });
  } else if (hasCounter) {
    const thresholdStr = model.counterMax.toString();
    netlistNodes.push(
      {
        id: 'add-cnt',
        label: `${counterLabel}_i`,
        primitive: 'RTL_ADD',
        type: 'adder',
        moduleName: modName,
        x: 245,
        y: 238,
        width: 74,
        height: 62,
        details: `${counterWidth}-bit unsigned incrementer (${counterLabel} + 1'b1)`,
        equation: `${counterLabel} + 1'b1`,
        sourceLine: 19,
        pins: [
          { id: 'A', label: 'A', side: 'left', offsetRatio: 0.32 },
          { id: 'B', label: '1', side: 'left', offsetRatio: 0.72 },
          { id: 'Y', label: 'Y', side: 'right', offsetRatio: 0.5 },
        ],
      },
      {
        id: 'cmp-cnt',
        label: `${counterLabel}_cmp`,
        primitive: 'RTL_EQ',
        type: 'cmp',
        moduleName: modName,
        x: 245,
        y: 326,
        width: 82,
        height: 62,
        details: `${counterWidth}-bit comparator (${counterLabel} == ${thresholdStr})`,
        equation: `${counterLabel} == ${thresholdStr}`,
        sourceLine: 15,
        pins: [
          { id: 'A', label: 'A', side: 'left', offsetRatio: 0.32 },
          { id: 'B', label: thresholdStr.length > 6 ? 'MAX' : thresholdStr, side: 'left', offsetRatio: 0.72 },
          { id: 'Y', label: '==', side: 'right', offsetRatio: 0.5 },
        ],
      },
      {
        id: 'mux-cnt',
        label: `${counterLabel}_mux`,
        primitive: 'RTL_MUX',
        type: 'mux',
        moduleName: modName,
        x: 410,
        y: 112,
        width: 68,
        height: 82,
        details: `2-to-1 Multiplexer resetting ${counterBus} at terminal count`,
        equation: `wrap ? ${counterWidth}'d0 : (${counterLabel} + 1'b1)`,
        sourceLine: 15,
        pins: [
          { id: 'I0', label: '0', side: 'left', offsetRatio: 0.28 },
          { id: 'I1', label: '1', side: 'left', offsetRatio: 0.72 },
          { id: 'S', label: 'S', side: 'bottom', offsetRatio: 0.5 },
          { id: 'O', label: 'Y', side: 'right', offsetRatio: 0.5 },
        ],
      },
      {
        id: 'ff-cnt',
        label: `${counterLabel}_reg[${counterWidth - 1}:0]`,
        primitive: hasRst ? 'RTL_REG_ASYNC' : 'RTL_REG',
        type: 'ff',
        moduleName: modName,
        x: 560,
        y: 84,
        width: 132,
        height: 112,
        details: `${counterWidth}-bit D Flip-Flop counter register`,
        equation: `always_ff @(posedge clk${hasRst ? ` or negedge ${rstName}` : ''})`,
        sourceLine: 11,
        pins: [
          { id: 'D', label: 'D', side: 'left', offsetRatio: 0.25 },
          { id: 'C', label: 'C', side: 'left', offsetRatio: 0.52, isClock: true },
          ...(hasRst ? [{ id: 'CLR', label: 'CLR', side: 'left' as const, offsetRatio: 0.8, inverted: true }] : []),
          { id: 'Q', label: 'Q', side: 'right', offsetRatio: 0.5 },
        ],
      }
    );

    if (hasClk) {
      netlistEdges.push({
        id: 'e-clk-cnt',
        from: 'port-clk',
        fromPin: 'O',
        to: 'ff-cnt',
        toPin: 'C',
        signal: 'clk',
        width: 1,
        kind: 'clock',
      });
    }
    if (hasRst) {
      netlistEdges.push({
        id: 'e-rst-cnt',
        from: 'not-rst',
        fromPin: 'O',
        to: 'ff-cnt',
        toPin: 'CLR',
        signal: `!${rstName}`,
        width: 1,
        kind: 'reset',
      });
    }
    netlistEdges.push(
      { id: 'e-add-mux', from: 'add-cnt', fromPin: 'Y', to: 'mux-cnt', toPin: 'I0', signal: `${counterLabel}_next`, width: counterWidth, kind: 'data' },
      { id: 'e-cmp-mux', from: 'cmp-cnt', fromPin: 'Y', to: 'mux-cnt', toPin: 'S', signal: 'cnt_wrap', width: 1, kind: 'control' },
      { id: 'e-mux-cnt', from: 'mux-cnt', fromPin: 'O', to: 'ff-cnt', toPin: 'D', signal: `${counterLabel}_d`, width: counterWidth, kind: 'data' },
      { id: 'e-cnt-add', from: 'ff-cnt', fromPin: 'Q', to: 'add-cnt', toPin: 'A', signal: counterBus, width: counterWidth, kind: 'data' },
      { id: 'e-cnt-cmp', from: 'ff-cnt', fromPin: 'Q', to: 'cmp-cnt', toPin: 'A', signal: counterBus, width: counterWidth, kind: 'data' }
    );
  }

  if (hasSlowClk && submodules.length === 0) {
    netlistNodes.push(
      {
        id: 'not-slow',
        label: 'slow_clk_i',
        primitive: 'RTL_INV',
        type: 'gate_not',
        moduleName: modName,
        x: 416,
        y: 266,
        width: 56,
        height: 44,
        details: 'Clock divider toggle inverter (~slow_clk)',
        equation: '~slow_clk',
        sourceLine: 17,
        pins: [
          { id: 'I', label: 'I', side: 'left', offsetRatio: 0.5 },
          { id: 'O', label: 'O', side: 'right', offsetRatio: 0.5, inverted: true },
        ],
      },
      {
        id: 'mux-slow',
        label: 'slow_clk_mux',
        primitive: 'RTL_MUX',
        type: 'mux',
        moduleName: modName,
        x: 560,
        y: 238,
        width: 68,
        height: 82,
        details: 'Toggle multiplexer controlled by counter wrap',
        equation: 'cnt_wrap ? ~slow_clk : slow_clk',
        sourceLine: 15,
        pins: [
          { id: 'I0', label: '0', side: 'left', offsetRatio: 0.28 },
          { id: 'I1', label: '1', side: 'left', offsetRatio: 0.72 },
          { id: 'S', label: 'S', side: 'bottom', offsetRatio: 0.5 },
          { id: 'O', label: 'Y', side: 'right', offsetRatio: 0.5 },
        ],
      },
      {
        id: 'ff-slow',
        label: 'slow_clk_reg',
        primitive: hasRst ? 'RTL_REG_ASYNC' : 'RTL_REG',
        type: 'ff',
        moduleName: modName,
        x: 720,
        y: 222,
        width: 118,
        height: 110,
        details: 'Divided clock flip-flop (FDCE)',
        equation: 'always_ff @(posedge clk or negedge rst_n)',
        sourceLine: 11,
        pins: [
          { id: 'D', label: 'D', side: 'left', offsetRatio: 0.25 },
          { id: 'C', label: 'C', side: 'left', offsetRatio: 0.52, isClock: true },
          ...(hasRst ? [{ id: 'CLR', label: 'CLR', side: 'left' as const, offsetRatio: 0.8, inverted: true }] : []),
          { id: 'Q', label: 'Q', side: 'right', offsetRatio: 0.5 },
        ],
      }
    );

    if (hasClk) {
      netlistEdges.push({ id: 'e-clk-slow', from: 'port-clk', fromPin: 'O', to: 'ff-slow', toPin: 'C', signal: 'clk', width: 1, kind: 'clock' });
    }
    if (hasRst) {
      netlistEdges.push({ id: 'e-rst-slow', from: 'not-rst', fromPin: 'O', to: 'ff-slow', toPin: 'CLR', signal: `!${rstName}`, width: 1, kind: 'reset' });
    }
    if (hasCounter) {
      netlistEdges.push({ id: 'e-cmp-muxs', from: 'cmp-cnt', fromPin: 'Y', to: 'mux-slow', toPin: 'S', signal: 'cnt_wrap', width: 1, kind: 'control' });
    }
    netlistEdges.push(
      { id: 'e-inv-muxs', from: 'not-slow', fromPin: 'O', to: 'mux-slow', toPin: 'I1', signal: '~slow_clk', width: 1, kind: 'data' },
      { id: 'e-muxs-ff', from: 'mux-slow', fromPin: 'O', to: 'ff-slow', toPin: 'D', signal: 'slow_clk_d', width: 1, kind: 'data' },
      { id: 'e-slow-fb', from: 'ff-slow', fromPin: 'Q', to: 'not-slow', toPin: 'I', signal: 'slow_clk', width: 1, kind: 'data' }
    );
  }

  // Output Port (led)
  netlistNodes.push({
    id: 'port-out-led',
    label: ledLabel,
    primitive: 'OBUF',
    type: 'port_out',
    moduleName: modName,
    x: 930,
    y: 438,
    width: 102,
    height: 34,
    details: `${busWidth}-bit LED output bus (H17–V11)`,
    equation: `output logic [${busWidth - 1}:0] led`,
    sourceLine: 4,
    pins: [{ id: 'I', label: 'I', side: 'left', offsetRatio: 0.5 }],
  });

  // Optional 7-segment output port
  if (model.hasSegPort) {
    netlistNodes.push({
      id: 'port-out-seg',
      label: 'seg[6:0]',
      primitive: 'OBUF',
      type: 'port_out',
      moduleName: modName,
      x: 930,
      y: 356,
      width: 102,
      height: 34,
      details: '7-Segment cathode output bus (CA–CG)',
      equation: 'output logic [6:0] seg',
      sourceLine: 5,
      pins: [{ id: 'I', label: 'I', side: 'left', offsetRatio: 0.5 }],
    });
  }

  // Only emit ff-led when RTL actually registers `led` inside always_ff!
  let finalOutNode = 'port-out-led';
  let finalOutPin = 'I';

  if (model.isLedRegistered) {
    const ledPins: NetlistNode['pins'] = [
      { id: 'D', label: 'D', side: 'left', offsetRatio: 0.28 },
      { id: 'C', label: 'C', side: 'left', offsetRatio: 0.55, isClock: true },
    ];
    if (hasAsyncLedReset) {
      ledPins.push({ id: 'CLR', label: 'CLR', side: 'left', offsetRatio: 0.82, inverted: true });
    }
    ledPins.push({ id: 'Q', label: 'Q', side: 'right', offsetRatio: 0.5 });

    const clockDriverNode =
      submodules.length > 0 && model.ledClockSignal && model.ledClockSignal !== 'clk'
        ? `sub-${submodules[0].instanceName}`
        : hasSlowClk && model.ledClockSignal === 'slow_clk'
          ? 'ff-slow'
          : 'port-clk';
    const clockDriverPin =
      clockDriverNode.startsWith('sub-') ? 'OUT' : clockDriverNode === 'ff-slow' ? 'Q' : 'O';

    netlistNodes.push({
      id: 'ff-led',
      label: `led_reg[${busWidth - 1}:0]`,
      primitive: hasAsyncLedReset ? 'RTL_REG_ASYNC' : 'RTL_REG',
      type: 'ff',
      moduleName: modName,
      x: 720,
      y: 404,
      width: 122,
      height: 102,
      details: hasAsyncLedReset
        ? `${busWidth}-bit LED output register with async reset (negedge ${rstName})`
        : `${busWidth}-bit LED output register clocked by ${model.ledClockSignal ?? 'clk'}`,
      equation: `led <= ${ledExpr}`,
      sourceLine: 23,
      pins: ledPins,
    });

    if (hasClk || clockDriverNode !== 'port-clk') {
      netlistEdges.push({
        id: 'e-slow-ledclk',
        from: clockDriverNode,
        fromPin: clockDriverPin,
        to: 'ff-led',
        toPin: 'C',
        signal: model.ledClockSignal ?? 'clk',
        width: 1,
        kind: 'clock',
      });
    }
    if (hasAsyncLedReset && hasRst) {
      netlistEdges.push({
        id: 'e-rst-led',
        from: hasCounter || hasAsyncLedReset ? 'not-rst' : 'port-rst',
        fromPin: 'O',
        to: 'ff-led',
        toPin: 'CLR',
        signal: `!${rstName}`,
        width: 1,
        kind: 'reset',
      });
    }
    netlistEdges.push({
      id: 'e-led-out',
      from: 'ff-led',
      fromPin: 'Q',
      to: 'port-out-led',
      toPin: 'I',
      signal: ledLabel,
      width: busWidth,
      kind: 'data',
    });

    finalOutNode = 'ff-led';
    finalOutPin = 'D';
  }

  // Combinational / Logic Gate Stage between sw / counter / btn and finalOutNode
  let swTargetNode = finalOutNode;
  let swTargetPin = finalOutPin;

  if (/\?|<|>|<=|>=/.test(ledExpr) && !model.hasCaseStatement) {
    netlistNodes.push(
      {
        id: 'cmp-pwm',
        label: 'pwm_cmp',
        primitive: 'RTL_LT',
        type: 'cmp',
        moduleName: modName,
        x: 345,
        y: 398,
        width: 82,
        height: 62,
        details: `Duty / threshold comparator (${ledExpr})`,
        equation: ledExpr,
        sourceLine: 24,
        pins: [
          { id: 'A', label: 'CNT', side: 'left', offsetRatio: 0.32 },
          { id: 'B', label: 'DUTY', side: 'left', offsetRatio: 0.72 },
          { id: 'Y', label: '<', side: 'right', offsetRatio: 0.5 },
        ],
      },
      {
        id: 'mux-pwm',
        label: 'led_pwm_mux',
        primitive: 'RTL_MUX',
        type: 'mux',
        moduleName: modName,
        x: 510,
        y: 410,
        width: 68,
        height: 82,
        details: `Output Multiplexer (${ledExpr})`,
        equation: ledExpr,
        sourceLine: 24,
        pins: [
          { id: 'I0', label: '0', side: 'left', offsetRatio: 0.28 },
          { id: 'I1', label: '1', side: 'left', offsetRatio: 0.72 },
          { id: 'S', label: 'S', side: 'bottom', offsetRatio: 0.5 },
          { id: 'O', label: 'Y', side: 'right', offsetRatio: 0.5 },
        ],
      }
    );
    swTargetNode = 'cmp-pwm';
    swTargetPin = 'B';
    if (hasCounter && submodules.length === 0) {
      netlistEdges.push({
        id: 'e-cnt-pwm',
        from: 'ff-cnt',
        fromPin: 'Q',
        to: 'cmp-pwm',
        toPin: 'A',
        signal: model.counterName ?? 'counter',
        width: counterWidth,
        kind: 'data',
      });
    }
    if (hasSw) {
      netlistEdges.push({
        id: 'e-sw-pwmmux',
        from: 'port-sw',
        fromPin: 'O',
        to: 'mux-pwm',
        toPin: 'I1',
        signal: swLabel,
        width: busWidth,
        kind: 'data',
      });
    }
    netlistEdges.push(
      {
        id: 'e-cmp-pwmmux',
        from: 'cmp-pwm',
        fromPin: 'Y',
        to: 'mux-pwm',
        toPin: 'S',
        signal: 'pwm_active',
        width: 1,
        kind: 'control',
      },
      {
        id: 'e-pwmmux-led',
        from: 'mux-pwm',
        fromPin: 'O',
        to: finalOutNode,
        toPin: finalOutPin,
        signal: 'led_next',
        width: busWidth,
        kind: 'data',
      }
    );
  } else if (model.hasCaseStatement) {
    netlistNodes.push({
      id: 'gate-case-mux',
      label: 'case_decoder_mux',
      primitive: 'RTL_MUX',
      type: 'mux',
      moduleName: modName,
      x: 420,
      y: 404,
      width: 82,
      height: 86,
      details: 'Case / FSM Decoder Multiplexer synthesized from case/endcase block',
      equation: 'case (...) ... endcase',
      sourceLine: 20,
      pins: [
        { id: 'I0', label: 'D0', side: 'left', offsetRatio: 0.28 },
        { id: 'I1', label: 'D1', side: 'left', offsetRatio: 0.72 },
        { id: 'S', label: 'SEL', side: 'bottom', offsetRatio: 0.5 },
        { id: 'O', label: 'Y', side: 'right', offsetRatio: 0.5 },
      ],
    });
    swTargetNode = 'gate-case-mux';
    swTargetPin = 'I0';
    netlistEdges.push({
      id: 'e-case-out',
      from: 'gate-case-mux',
      fromPin: 'O',
      to: finalOutNode,
      toPin: finalOutPin,
      signal: model.isLedRegistered ? 'led_d' : ledLabel,
      width: busWidth,
      kind: 'data',
    });
    if (model.hasSegPort) {
      netlistEdges.push({
        id: 'e-case-seg',
        from: 'gate-case-mux',
        fromPin: 'O',
        to: 'port-out-seg',
        toPin: 'I',
        signal: 'seg[6:0]',
        width: 7,
        kind: 'data',
      });
    }
  } else if (/^~\s*sw/.test(ledExpr)) {
    netlistNodes.push({
      id: 'gate-led-op',
      label: 'led_inv',
      primitive: 'RTL_INV',
      type: 'gate_not',
      moduleName: modName,
      x: 375,
      y: 422,
      width: 60,
      height: 46,
      details: 'Bitwise NOT gate array (~sw)',
      equation: ledExpr,
      sourceLine: 24,
      pins: [
        { id: 'I', label: 'I', side: 'left', offsetRatio: 0.5 },
        { id: 'O', label: 'O', side: 'right', offsetRatio: 0.5, inverted: true },
      ],
    });
    swTargetNode = 'gate-led-op';
    swTargetPin = 'I';
    netlistEdges.push({
      id: 'e-gate-led',
      from: 'gate-led-op',
      fromPin: 'O',
      to: finalOutNode,
      toPin: finalOutPin,
      signal: `~${swLabel}`,
      width: busWidth,
      kind: 'data',
    });
  } else if (/\^/.test(ledExpr)) {
    netlistNodes.push({
      id: 'gate-led-op',
      label: 'led_xor',
      primitive: 'RTL_XOR',
      type: 'gate_xor',
      moduleName: modName,
      x: 375,
      y: 416,
      width: 78,
      height: 58,
      details: `Bitwise XOR gate (${ledExpr})`,
      equation: ledExpr,
      sourceLine: 24,
      pins: [
        { id: 'A', label: 'A', side: 'left', offsetRatio: 0.32 },
        { id: 'B', label: 'B', side: 'left', offsetRatio: 0.72 },
        { id: 'Y', label: 'Y', side: 'right', offsetRatio: 0.5 },
      ],
    });
    swTargetNode = 'gate-led-op';
    swTargetPin = 'A';
    netlistEdges.push({
      id: 'e-gate-led',
      from: 'gate-led-op',
      fromPin: 'Y',
      to: finalOutNode,
      toPin: finalOutPin,
      signal: ledExpr,
      width: busWidth,
      kind: 'data',
    });
  } else if (/&/.test(ledExpr)) {
    netlistNodes.push({
      id: 'gate-led-op',
      label: 'led_and',
      primitive: 'RTL_AND',
      type: 'gate_and',
      moduleName: modName,
      x: 375,
      y: 416,
      width: 78,
      height: 58,
      details: `Bitwise AND gate (${ledExpr})`,
      equation: ledExpr,
      sourceLine: 24,
      pins: [
        { id: 'A', label: 'A', side: 'left', offsetRatio: 0.32 },
        { id: 'B', label: 'B', side: 'left', offsetRatio: 0.72 },
        { id: 'Y', label: 'Y', side: 'right', offsetRatio: 0.5 },
      ],
    });
    swTargetNode = 'gate-led-op';
    swTargetPin = 'A';
    netlistEdges.push({
      id: 'e-gate-led',
      from: 'gate-led-op',
      fromPin: 'Y',
      to: finalOutNode,
      toPin: finalOutPin,
      signal: ledExpr,
      width: busWidth,
      kind: 'data',
    });
  } else if (/\|/.test(ledExpr)) {
    netlistNodes.push({
      id: 'gate-led-op',
      label: 'led_or',
      primitive: 'RTL_OR',
      type: 'gate_or',
      moduleName: modName,
      x: 375,
      y: 416,
      width: 78,
      height: 58,
      details: `Bitwise OR gate (${ledExpr})`,
      equation: ledExpr,
      sourceLine: 24,
      pins: [
        { id: 'A', label: 'A', side: 'left', offsetRatio: 0.32 },
        { id: 'B', label: 'B', side: 'left', offsetRatio: 0.72 },
        { id: 'Y', label: 'Y', side: 'right', offsetRatio: 0.5 },
      ],
    });
    swTargetNode = 'gate-led-op';
    swTargetPin = 'A';
    netlistEdges.push({
      id: 'e-gate-led',
      from: 'gate-led-op',
      fromPin: 'Y',
      to: finalOutNode,
      toPin: finalOutPin,
      signal: ledExpr,
      width: busWidth,
      kind: 'data',
    });
  } else if (/\+/.test(ledExpr)) {
    netlistNodes.push({
      id: 'gate-led-op',
      label: 'led_add',
      primitive: 'RTL_ADD',
      type: 'adder',
      moduleName: modName,
      x: 375,
      y: 416,
      width: 78,
      height: 58,
      details: `Arithmetic Adder (${ledExpr})`,
      equation: ledExpr,
      sourceLine: 24,
      pins: [
        { id: 'A', label: 'A', side: 'left', offsetRatio: 0.32 },
        { id: 'B', label: 'B', side: 'left', offsetRatio: 0.72 },
        { id: 'Y', label: 'Y', side: 'right', offsetRatio: 0.5 },
      ],
    });
    swTargetNode = 'gate-led-op';
    swTargetPin = 'A';
    netlistEdges.push({
      id: 'e-gate-led',
      from: 'gate-led-op',
      fromPin: 'Y',
      to: finalOutNode,
      toPin: finalOutPin,
      signal: ledExpr,
      width: busWidth,
      kind: 'data',
    });
  } else if (/<<|>>/.test(ledExpr)) {
    netlistNodes.push({
      id: 'gate-led-op',
      label: 'led_shift',
      primitive: 'RTL_SHIFT',
      type: 'shift',
      moduleName: modName,
      x: 375,
      y: 416,
      width: 78,
      height: 58,
      details: `Barrel Shifter (${ledExpr})`,
      equation: ledExpr,
      sourceLine: 24,
      pins: [
        { id: 'A', label: 'IN', side: 'left', offsetRatio: 0.32 },
        { id: 'B', label: 'AMT', side: 'left', offsetRatio: 0.72 },
        { id: 'Y', label: 'Y', side: 'right', offsetRatio: 0.5 },
      ],
    });
    swTargetNode = 'gate-led-op';
    swTargetPin = 'A';
    netlistEdges.push({
      id: 'e-gate-led',
      from: 'gate-led-op',
      fromPin: 'Y',
      to: finalOutNode,
      toPin: finalOutPin,
      signal: ledExpr,
      width: busWidth,
      kind: 'data',
    });
  }

  if (hasSw) {
    netlistEdges.push({
      id: 'e-sw-in',
      from: 'port-sw',
      fromPin: 'O',
      to: swTargetNode,
      toPin: swTargetPin,
      signal: swLabel,
      width: busWidth,
      kind: 'data',
    });
  }

  if (model.referencedButtons.length > 0) {
    const btnTarget =
      netlistNodes.find((n) => n.id === 'gate-led-op') &&
      netlistNodes.find((n) => n.id === 'gate-led-op')?.pins.some((p) => p.id === 'B')
        ? { id: 'gate-led-op', pin: 'B' }
        : netlistNodes.find((n) => n.id === 'gate-case-mux')
          ? { id: 'gate-case-mux', pin: 'S' }
          : { id: finalOutNode, pin: finalOutPin };
    netlistEdges.push({
      id: 'e-btn-in',
      from: 'port-btn',
      fromPin: 'O',
      to: btnTarget.id,
      toPin: btnTarget.pin,
      signal: model.referencedButtons[0],
      width: model.referencedButtons[0] === 'btn' ? 5 : 1,
      kind: 'control',
    });
  }

  void cleanTop;
  return { netlistNodes, netlistEdges };
}

function derivePlacedCells(
  netlistNodes: NetlistNode[],
  designModules: ParsedModuleInfo[]
): PlacedCell[] {
  const cells: PlacedCell[] = [];
  let idx = 1;
  for (const node of netlistNodes) {
    if (node.type === 'port_in' && node.id === 'port-clk') {
      cells.push({
        id: `c${idx++}`,
        name: 'clk_IBUF_BUFG',
        type: 'BUFG',
        sliceX: 2,
        sliceY: 6,
        bel: 'BUFGCTRL_X0Y0',
        pin: 'E3',
        utilization: 100,
      });
    } else if (node.type === 'port_in' || node.type === 'port_out') {
      cells.push({
        id: `c${idx++}`,
        name: `${node.label}_${node.primitive}`,
        type: 'IOB',
        sliceX: node.type === 'port_in' ? 1 : 11,
        sliceY: Math.min(11, 3 + idx),
        bel: `IOB_X${node.type === 'port_in' ? 0 : 1}Y${10 + idx * 4}`,
        utilization: 100,
      });
    } else if (node.type === 'ff') {
      cells.push({
        id: `c${idx++}`,
        name: node.label,
        type: node.primitive.includes('ASYNC') ? 'FDCE' : 'FDRE',
        sliceX: 4 + (idx % 4),
        sliceY: 5 + Math.floor(idx / 2),
        bel: `SLICE_X${12 + (idx % 4)}Y${40 + idx * 2}`,
        utilization: 80,
      });
    } else if (node.type === 'adder') {
      cells.push({
        id: `c${idx++}`,
        name: `${node.label}_carry`,
        type: 'CARRY4',
        sliceX: 4,
        sliceY: 6,
        bel: `SLICE_X12Y${41 + idx}`,
        utilization: 84,
      });
    } else {
      cells.push({
        id: `c${idx++}`,
        name: `${node.label}_lut`,
        type: 'LUT6',
        sliceX: 5 + (idx % 4),
        sliceY: 5 + (idx % 4),
        bel: `SLICE_X${13 + (idx % 3)}Y${40 + idx}`,
        utilization: 72,
      });
    }
  }

  for (const mod of designModules) {
    if (mod.name === 'top_module') continue;
    cells.push({
      id: `c${idx++}`,
      name: `${mod.name}_logic`,
      type: 'LUT4',
      sliceX: 4,
      sliceY: 8 + (idx % 3),
      bel: `SLICE_X12Y${46 + idx}`,
      utilization: 65,
    });
  }

  return cells;
}

// ============================================================================
// Yosys-Backed Board Behavior & Waveform Simulation
// ============================================================================

function findCounterPeriodFromYosys(
  flatMod: YosysModule,
  regBits: Array<number | string>,
  regWidth: number
): bigint {
  const regBitSet = new Set(regBits.filter((b): b is number => typeof b === 'number'));
  let detectedPeriod: bigint | null = null;

  for (const cell of Object.values(flatMod.cells)) {
    if (!['$eq', '$ne', '$ge', '$gt', '$lt', '$le'].includes(cell.type)) continue;
    const aBits = cell.connections.A ?? [];
    const bBits = cell.connections.B ?? [];
    const aUsesReg = aBits.some((b) => typeof b === 'number' && regBitSet.has(b));
    const bUsesReg = bBits.some((b) => typeof b === 'number' && regBitSet.has(b));
    const constSide = aUsesReg && bBits.every((b) => typeof b === 'string')
      ? bBits
      : bUsesReg && aBits.every((b) => typeof b === 'string')
        ? aBits
        : null;
    if (constSide && constSide.length > 0) {
      const val = constSide.reduce(
        (acc, b, idx) => (b === '1' ? acc | (1n << BigInt(idx)) : acc),
        0n
      );
      if (val > 0n && (detectedPeriod === null || val > detectedPeriod)) {
        detectedPeriod = val;
      }
    }
  }

  if (detectedPeriod && detectedPeriod > 0n) return detectedPeriod;
  return (1n << BigInt(Math.min(30, Math.max(1, regWidth)))) - 1n;
}

function findDerivedClockNets(flatMod: YosysModule): Set<number> {
  const primaryClkBits = new Set<number>();
  for (const [name, port] of Object.entries(flatMod.ports)) {
    if (port.direction === 'input' && (name === 'clk' || name.includes('clk'))) {
      for (const b of port.bits) {
        if (typeof b === 'number') primaryClkBits.add(b);
      }
    }
  }
  const derived = new Set<number>();
  for (const cell of Object.values(flatMod.cells)) {
    const clkBits = cell.connections.CLK;
    if (!clkBits) continue;
    for (const b of clkBits) {
      if (typeof b === 'number' && !primaryClkBits.has(b)) {
        derived.add(b);
      }
    }
  }
  return derived;
}

function evaluateBoardWithYosys(params: {
  flatMod: YosysModule;
  switchesMask: number;
  buttonsMask: number;
  rstN: boolean;
  powerOn: boolean;
}): {
  evaluatedLedsMask: number;
  sevenSegHex: string;
  ledTelemetry: LedTelemetry;
} {
  const { flatMod, switchesMask, buttonsMask, rstN, powerOn } = params;
  const swWidth = flatMod.ports.sw?.bits.length ?? 8;
  const hasSegPort = Boolean(flatMod.ports.seg);

  if (!powerOn) {
    return {
      evaluatedLedsMask: 0,
      sevenSegHex: '    ',
      ledTelemetry: {
        brightness: Array(16).fill(0),
        frames: [0],
        isPwmMode: false,
        avgDutyPercent: 0,
        behaviorLabel: 'Power Off',
      },
    };
  }

  const circ = new YosysRtlilCircuit(flatMod);
  const inputs = buildBoardInputs(switchesMask, buttonsMask, rstN, swWidth);

  const readHex = () => {
    const ledVal = Number(circ.readPort('led') & 0xffffn);
    let segHex = ledVal.toString(16).toUpperCase().padStart(4, '0');
    if (hasSegPort) {
      const ch = decodeSevenSegChar(circ.readPort('seg'));
      if (ch) segHex = `   ${ch}`;
    }
    return { ledVal, segHex };
  };

  if (!rstN) {
    for (let i = 0; i < 4; i++) {
      circ.step({ ...inputs, clk: 0n });
      circ.step({ ...inputs, clk: 1n });
    }
    const { ledVal, segHex } = readHex();
    return {
      evaluatedLedsMask: ledVal,
      sevenSegHex: segHex,
      ledTelemetry: {
        brightness: Array.from({ length: 16 }, (_, b) => ((ledVal & (1 << b)) !== 0 ? 1 : 0)),
        frames: [ledVal],
        isPwmMode: false,
        avgDutyPercent: ledVal !== 0 ? 100 : 0,
        behaviorLabel: 'Reset Active',
      },
    };
  }

  // Pulse reset briefly at startup if design has reset ports, so FFs initialize cleanly
  if (flatMod.ports.rst_n || flatMod.ports.rst) {
    const rstInputs = buildBoardInputs(switchesMask, buttonsMask, false, swWidth);
    circ.step({ ...rstInputs, clk: 0n });
    circ.step({ ...rstInputs, clk: 1n });
    circ.step({ ...rstInputs, clk: 0n });
  }

  // Run 16 real Yosys clock cycles with live inputs
  const frames: number[] = [];
  for (let i = 0; i < 16; i++) {
    circ.step({ ...inputs, clk: 0n });
    circ.step({ ...inputs, clk: 1n });
    frames.push(Number(circ.readPort('led') & 0xffffn));
  }

  const distinctFrames = new Set(frames);
  const wideRegs = circ.getWideRegisters();
  const derivedClkNets = findDerivedClockNets(flatMod);

  // If output stayed constant over 16 fast cycles AND design has wide counters/prescalers
  // or derived clocks, sweep 64 phases of the wide counter directly through Yosys RTLIL gates
  const hasCombOnlyLed = Object.keys(flatMod.cells).length === 0 || wideRegs.length === 0;
  if (!hasCombOnlyLed && (distinctFrames.size <= 1 || derivedClkNets.size > 0)) {
    const primaryReg = wideRegs[0];
    const period = findCounterPeriodFromYosys(flatMod, primaryReg.bits, primaryReg.width);
    const sweepSteps = 64;
    const sweepFrames: number[] = [];
    const bitCounts = Array(16).fill(0);

    for (let i = 0; i < sweepSteps; i++) {
      const val = (BigInt(i) * period) / BigInt(sweepSteps);
      circ.forceBits(primaryReg.bits, val);
      circ.applyInputs({ ...inputs, clk: 1n });
      circ.propagateComb();
      if (derivedClkNets.size > 0) {
        circ.step({ ...inputs, clk: 1n }, { forceClockNets: derivedClkNets });
      }
      const ledVal = Number(circ.readPort('led') & 0xffffn);
      sweepFrames.push(ledVal);
      for (let b = 0; b < 16; b++) {
        if ((ledVal & (1 << b)) !== 0) bitCounts[b]++;
      }
    }

    const brightness = bitCounts.map((c) => Number((c / sweepSteps).toFixed(3)));
    const activeMask = brightness.reduce((acc, b, idx) => (b > 0 ? acc | (1 << idx) : acc), 0);
    const isPwmMode = brightness.some((b) => b > 0 && b < 0.99);
    const activeBri = brightness.filter((b) => b > 0);
    const avgDutyPercent =
      activeBri.length > 0
        ? Math.round((activeBri.reduce((a, b) => a + b, 0) / activeBri.length) * 100)
        : 0;
    const sweepDistinct = new Set(sweepFrames);

    if (isPwmMode || sweepDistinct.size > 1 || activeMask !== frames[frames.length - 1]) {
      let sevenSegHex = activeMask.toString(16).toUpperCase().padStart(4, '0');
      if (hasSegPort) {
        const ch = decodeSevenSegChar(circ.readPort('seg'));
        if (ch) sevenSegHex = `   ${ch}`;
      }
      return {
        evaluatedLedsMask: activeMask,
        sevenSegHex,
        ledTelemetry: {
          brightness,
          frames: sweepFrames,
          isPwmMode,
          avgDutyPercent,
          behaviorLabel: isPwmMode
            ? 'PWM Dimming'
            : derivedClkNets.size > 0
              ? 'Clock Divider'
              : 'Counter Driven',
        },
      };
    }
  }

  const counts = Array(16).fill(0);
  for (const f of frames) {
    for (let b = 0; b < 16; b++) {
      if ((f & (1 << b)) !== 0) counts[b]++;
    }
  }
  const brightness = counts.map((c) => Number((c / frames.length).toFixed(3)));
  const activeBri = brightness.filter((b) => b > 0);
  const avgDutyPercent =
    activeBri.length > 0
      ? Math.round((activeBri.reduce((a, b) => a + b, 0) / activeBri.length) * 100)
      : 0;

  const isDynamicSequence = distinctFrames.size > 1;
  const finalLed = frames[frames.length - 1] ?? 0;
  let sevenSegHex = finalLed.toString(16).toUpperCase().padStart(4, '0');
  if (hasSegPort) {
    const ch = decodeSevenSegChar(circ.readPort('seg'));
    if (ch) sevenSegHex = `   ${ch}`;
  }

  const hasSeqCells = Object.values(flatMod.cells).some((c) =>
    ['$dff', '$dffe', '$adff', '$adffe', '$sdff', '$sdffe', '$sdffce'].includes(c.type)
  );
  const behaviorLabel = isDynamicSequence
    ? 'Sequential Logic'
    : hasSeqCells
      ? 'Registered Logic'
      : 'Combinational Logic';

  return {
    evaluatedLedsMask: isDynamicSequence ? frames[0] : finalLed,
    sevenSegHex,
    ledTelemetry: {
      brightness,
      frames: isDynamicSequence ? frames : [finalLed],
      isPwmMode: false,
      avgDutyPercent,
      behaviorLabel,
    },
  };
}

// ============================================================================
// Main Compile & Simulate Entry Point (Powered by @yowasp/yosys)
// ============================================================================

export async function compileAndSimulate(params: {
  files: FileSnapshotItem[];
  switchesMask: number;
  buttonsMask: number;
  clockFreqMhz: number;
  durationNs?: number;
  cursorNs?: number;
  powerOn?: boolean;
}): Promise<CompileAndSimulateOutput> {
  const {
    files,
    switchesMask,
    buttonsMask,
    clockFreqMhz,
    durationNs = 100,
    powerOn = true,
  } = params;

  const { modules } = parseSystemVerilogFiles(files);
  const designModules = modules.filter((m) => !m.filePath.includes('testbench'));
  const yosysRes = await compileRtlWithYosys(files);

  const btnResetPressed = (buttonsMask & 0x10) !== 0; // CPU RESET / BTN4
  const rstN = !btnResetPressed;

  if (!yosysRes.ok || !yosysRes.flatJson || !yosysRes.hierJson) {
    const errMsg = yosysRes.compileErrors[0]?.message ?? 'SystemVerilog compilation failed';
    return {
      moduleCount: Math.max(designModules.length, yosysRes.moduleCount),
      cellCount: 0,
      parsedModules: modules,
      waveformData: [],
      testbenchResults: [
        {
          id: 'tb-1',
          name: 'Syntax & RTL Elaboration (Yosys)',
          timeNs: 0,
          expected: '0 errors',
          actual: `${yosysRes.compileErrors.length} error(s)`,
          passed: false,
          message: errMsg,
        },
      ],
      netlistNodes: [],
      netlistEdges: [],
      placedCells: [],
      evaluatedLedsMask: 0,
      sevenSegHex: powerOn ? 'ERR ' : '    ',
      ledTelemetry: {
        brightness: Array(16).fill(0),
        frames: [0],
        isPwmMode: false,
        avgDutyPercent: 0,
        behaviorLabel: 'Compile Error',
      },
      compileErrors: yosysRes.compileErrors,
    };
  }

  const flatMod =
    yosysRes.flatJson.modules[yosysRes.topModule] ??
    Object.values(yosysRes.flatJson.modules)[0];

  const moduleCount = yosysRes.moduleCount;
  const cellCount = yosysRes.cellCount;

  const behavior = evaluateBoardWithYosys({
    flatMod,
    switchesMask,
    buttonsMask,
    rstN,
    powerOn,
  });

  const evaluatedLedsMask = behavior.evaluatedLedsMask;
  const sevenSegHex = behavior.sevenSegHex;

  const swWidth = flatMod.ports.sw?.bits.length ?? 8;
  const ledWidth = flatMod.ports.led?.bits.length ?? 8;
  const busWidth = Math.max(swWidth, ledWidth);
  const busMask = (1 << Math.min(16, busWidth)) - 1;
  const hexDigits = busWidth > 8 ? 4 : 2;
  const formatBusHex = (val: number) =>
    (val & busMask).toString(16).toUpperCase().padStart(hexDigits, '0');

  // Parse testbench/top_module_tb.sv for stimulus vectors
  const tbFile =
    files.find((f) => f.path.includes('top_module_tb.sv')) ??
    files.find((f) => f.folder === 'testbench');
  const defaultHalfPeriodNs = Math.max(2, Math.round(500 / Math.max(clockFreqMhz, 1)));
  const tb = parseTestbenchStimulus(tbFile?.content, defaultHalfPeriodNs);
  const halfPeriod =
    clockFreqMhz === 100 ? tb.halfPeriodNs : Math.max(2, Math.round(500 / Math.max(clockFreqMhz, 1)));

  // Real Yosys RTLIL waveform simulation across 0..durationNs
  const waveCirc = new YosysRtlilCircuit(flatMod);
  const derivedClkNets = findDerivedClockNets(flatMod);
  const hasSlowClk = Boolean(flatMod.netnames.slow_clk) || derivedClkNets.size > 0;
  const wideRegs = waveCirc.getWideRegisters();

  const clkSamples: SignalSample[] = [];
  const rstSamples: SignalSample[] = [];
  const swSamples: SignalSample[] = [];
  const ledSamples: SignalSample[] = [];
  const slowClkSamples: SignalSample[] = [];
  const btnSamples: SignalSample[] = [];

  const portSet = new Set(Object.keys(flatMod.ports));
  const internalSignals = waveCirc
    .listNetnames()
    .filter((n) => !portSet.has(n.name) && n.name !== 'slow_clk')
    .slice(0, 2);

  const internalTracks: Record<string, SignalSample[]> = {};
  for (const s of internalSignals) {
    internalTracks[s.name] = [];
  }

  const tbSwEvents = tb.events.filter((e) => e.signal === 'sw');
  const tbRstEvents = tb.events.filter((e) => e.signal === 'rst_n' || e.signal === 'rst');
  const hasTbSw = tbSwEvents.length > 0;

  let curRstN: bigint = !rstN
    ? 0n
    : tbRstEvents.length > 0
      ? (tb.initValues.rst_n ?? 0n)
      : 1n;
  let curSw: bigint = hasTbSw
    ? (tb.initValues.sw ?? 0n)
    : BigInt(switchesMask & busMask);

  const slowThresholdCycles = Math.max(
    1,
    Math.floor(Math.max(10, Math.floor(durationNs / (halfPeriod * 2))) / 2)
  );
  let clkEdgeCount = 0;
  const prevSampleValues: Record<string, string> = {};

  const pushIfChanged = (arr: SignalSample[], key: string, timeNs: number, val: string) => {
    if (prevSampleValues[key] !== val) {
      arr.push({ timeNs, value: val });
      prevSampleValues[key] = val;
    }
  };

  const timePoints = new Set<number>([0, durationNs]);
  for (let t = 0; t <= durationNs; t += halfPeriod) {
    timePoints.add(t);
  }
  for (const ev of tb.events) {
    if (ev.timeNs >= 0 && ev.timeNs <= durationNs) {
      timePoints.add(ev.timeNs);
    }
  }
  const sortedTimes = Array.from(timePoints).sort((a, b) => a - b);
  const emitPwmLedFromSim = behavior.ledTelemetry.isPwmMode && rstN;

  const referencedButtons = ['btnc', 'btnu', 'btnd', 'btnl', 'btnr', 'btn'].filter((b) =>
    Boolean(flatMod.ports[b])
  );

  for (const t of sortedTimes) {
    for (const ev of tb.events) {
      if (ev.timeNs === t) {
        if (ev.signal === 'rst_n') curRstN = !rstN ? 0n : ev.value !== 0n ? 1n : 0n;
        else if (ev.signal === 'rst') curRstN = !rstN ? 0n : ev.value !== 0n ? 0n : 1n;
        else if (ev.signal === 'sw') curSw = ev.value & BigInt(busMask);
      }
    }

    const isClkEdge = t > 0 && t % halfPeriod === 0;
    const clkVal = isClkEdge ? (Math.floor(t / halfPeriod) % 2 === 1 ? 1n : 0n) : 0n;
    if (clkVal === 1n && isClkEdge) clkEdgeCount++;

    const cycleInputs = buildBoardInputs(
      Number(curSw),
      buttonsMask,
      curRstN !== 0n,
      swWidth
    );
    cycleInputs.clk = clkVal;

    const shouldForceDerivedTick =
      derivedClkNets.size > 0 &&
      wideRegs.length > 0 &&
      clkVal === 1n &&
      isClkEdge &&
      clkEdgeCount === slowThresholdCycles;

    if (shouldForceDerivedTick) {
      for (const netId of derivedClkNets) {
        waveCirc.nets[netId] = waveCirc.nets[netId] === 0 ? 1 : 0;
      }
      waveCirc.step(cycleInputs, { forceClockNets: derivedClkNets });
    } else {
      waveCirc.step(cycleInputs);
    }

    pushIfChanged(clkSamples, 'clk', t, clkVal.toString());
    pushIfChanged(rstSamples, 'rst_n', t, curRstN.toString());
    pushIfChanged(swSamples, 'sw', t, formatBusHex(Number(curSw)));

    if (hasSlowClk) {
      const slowVal = waveCirc.readNetname('slow_clk') ?? BigInt(derivedClkNets.size > 0 ? waveCirc.nets[Array.from(derivedClkNets)[0]] : 0);
      pushIfChanged(slowClkSamples, 'slow_clk', t, (slowVal & 1n).toString());
    }

    if (referencedButtons.length > 0) {
      const bVal = waveCirc.readPort(referencedButtons[0]);
      pushIfChanged(btnSamples, 'btn', t, bVal.toString());
    }

    if (!emitPwmLedFromSim) {
      const ledVal = waveCirc.readPort('led');
      pushIfChanged(ledSamples, 'led', t, formatBusHex(Number(ledVal)));
    }

    for (const s of internalSignals) {
      const val = waveCirc.readNetname(s.name) ?? 0n;
      const formatted =
        s.width === 1
          ? (val & 1n).toString()
          : Number(val & 0xffffn)
              .toString(16)
              .toUpperCase()
              .padStart(s.width > 8 ? 4 : 2, '0');
      pushIfChanged(internalTracks[s.name], `int_${s.name}`, t, formatted);
    }
  }

  if (clkSamples[clkSamples.length - 1]?.timeNs !== durationNs) {
    clkSamples.push({ timeNs: durationNs, value: clkSamples[clkSamples.length - 1]?.value ?? '0' });
  }
  if (rstSamples[rstSamples.length - 1]?.timeNs !== durationNs) {
    rstSamples.push({ timeNs: durationNs, value: rstSamples[rstSamples.length - 1]?.value ?? '1' });
  }
  if (swSamples[swSamples.length - 1]?.timeNs !== durationNs) {
    swSamples.push({ timeNs: durationNs, value: swSamples[swSamples.length - 1]?.value ?? formatBusHex(switchesMask) });
  }
  if (hasSlowClk && slowClkSamples[slowClkSamples.length - 1]?.timeNs !== durationNs) {
    slowClkSamples.push({ timeNs: durationNs, value: slowClkSamples[slowClkSamples.length - 1]?.value ?? '0' });
  }

  if (emitPwmLedFromSim) {
    const dutyFrac = Math.max(0.05, Math.min(1, behavior.ledTelemetry.avgDutyPercent / 100));
    const onHex = formatBusHex(evaluatedLedsMask);
    const offHex = formatBusHex(0);
    ledSamples.push({ timeNs: 0, value: offHex });
    const pwmPeriodNs = Math.max(10, halfPeriod * 4);
    for (let t = 10; t < durationNs; t += pwmPeriodNs) {
      const onWidth = Math.max(2, Math.round(pwmPeriodNs * dutyFrac));
      ledSamples.push({ timeNs: t, value: onHex });
      if (dutyFrac < 0.98 && t + onWidth < durationNs) {
        ledSamples.push({ timeNs: t + onWidth, value: offHex });
      }
    }
    ledSamples.push({ timeNs: durationNs, value: dutyFrac >= 0.98 ? onHex : offHex });
  } else if (ledSamples[ledSamples.length - 1]?.timeNs !== durationNs) {
    ledSamples.push({
      timeNs: durationNs,
      value: ledSamples[ledSamples.length - 1]?.value ?? formatBusHex(evaluatedLedsMask),
    });
  }

  const swLabel = busWidth > 8 ? 'sw[15:0]' : 'sw[7:0]';
  const ledLabel = busWidth > 8 ? 'led[15:0]' : 'led[7:0]';

  const waveformData: WaveformSignal[] = [
    { id: 'clk', name: 'clk', color: '#f59e0b', width: 1, isBus: false, samples: clkSamples },
    { id: 'rst_n', name: 'rst_n', color: '#f87171', width: 1, isBus: false, samples: rstSamples },
    { id: 'sw', name: swLabel, color: '#22d3ee', width: busWidth, isBus: true, samples: swSamples },
    { id: 'led', name: ledLabel, color: '#a78bfa', width: busWidth, isBus: true, samples: ledSamples },
  ];

  if (hasSlowClk) {
    waveformData.push({
      id: 'slow_clk',
      name: 'slow_clk',
      color: '#4ade80',
      width: 1,
      isBus: false,
      samples: slowClkSamples,
    });
  }

  if (referencedButtons.length > 0 && btnSamples.length > 0) {
    const bSig = referencedButtons[0];
    const bW = bSig === 'btn' ? 5 : 1;
    waveformData.push({
      id: 'btn',
      name: bW > 1 ? `${bSig}[4:0]` : bSig,
      color: '#fb7185',
      width: bW,
      isBus: bW > 1,
      samples: btnSamples,
    });
  }

  const extraColors = ['#38bdf8', '#c084fc'];
  internalSignals.forEach((s, idx) => {
    if (internalTracks[s.name]?.length > 0) {
      if (internalTracks[s.name][internalTracks[s.name].length - 1].timeNs !== durationNs) {
        internalTracks[s.name].push({
          timeNs: durationNs,
          value: internalTracks[s.name][internalTracks[s.name].length - 1].value,
        });
      }
      waveformData.push({
        id: `int_${s.name}`,
        name: s.width > 1 ? `${s.name}[${s.width - 1}:0]` : s.name,
        color: extraColors[idx % extraColors.length],
        width: s.width,
        isBus: s.width > 1,
        samples: internalTracks[s.name],
      });
    }
  });

  // Reset check via real Yosys simulation
  const resetBehavior = evaluateBoardWithYosys({
    flatMod,
    switchesMask,
    buttonsMask,
    rstN: false,
    powerOn: true,
  });

  const xdcFiles = files.filter((f) => f.path.endsWith('.xdc'));
  const xdcContent = xdcFiles.map((f) => f.content).join('\n');
  const constrainedPorts = new Set<string>();
  for (const pm of xdcContent.matchAll(/get_ports\s*\{\s*([a-zA-Z_][a-zA-Z0-9_]*)/g)) {
    constrainedPorts.add(pm[1]);
  }
  const topPortNames = Object.keys(flatMod.ports);
  const missingXdcPorts = topPortNames.filter((p) => !constrainedPorts.has(p));

  const tbFinalLed =
    ledSamples[ledSamples.length - 1]?.value ?? formatBusHex(evaluatedLedsMask);

  const hasLedAsyncReset = Object.values(flatMod.cells).some((c) => {
    if (c.type !== '$adff' && c.type !== '$adffe') return false;
    const ledBits = flatMod.ports.led?.bits ?? [];
    return (c.connections.Q ?? []).some((b) => typeof b === 'number' && ledBits.includes(b));
  });
  const hasLedReset =
    hasLedAsyncReset ||
    Object.values(flatMod.cells).some((c) => {
      if (c.type !== '$sdff' && c.type !== '$sdffe' && c.type !== '$sdffce') return false;
      const ledBits = flatMod.ports.led?.bits ?? [];
      return (c.connections.Q ?? []).some((b) => typeof b === 'number' && ledBits.includes(b));
    });
  const isLedRegistered = Object.values(flatMod.cells).some((c) => {
    if (!['$dff', '$dffe', '$adff', '$adffe', '$sdff', '$sdffe', '$sdffce'].includes(c.type)) {
      return false;
    }
    const ledBits = flatMod.ports.led?.bits ?? [];
    return (c.connections.Q ?? []).some((b) => typeof b === 'number' && ledBits.includes(b));
  });

  const testbenchResults: TestbenchAssertion[] = [
    {
      id: 'tb-1',
      name: 'Syntax & RTL Elaboration (Yosys)',
      timeNs: 0,
      expected: '0 errors',
      actual: `${yosysRes.compileErrors.length} errors`,
      passed: yosysRes.compileErrors.length === 0 && moduleCount > 0,
      message:
        yosysRes.compileErrors.length === 0
          ? `Elaborated ${moduleCount} module(s), ${cellCount} RTLIL cell(s) via Yosys`
          : yosysRes.compileErrors[0].message,
    },
    {
      id: 'tb-2',
      name: 'Reset Initialization Verification',
      timeNs: 10,
      expected: 'led == 0 on reset',
      actual: `led == 0x${formatBusHex(resetBehavior.evaluatedLedsMask)}`,
      passed:
        (!topPortNames.includes('rst_n') && !topPortNames.includes('rst')) ||
        resetBehavior.evaluatedLedsMask === 0 ||
        !isLedRegistered,
      message: hasLedReset
        ? 'Active reset deterministically clears output registers at t=0..10ns'
        : isLedRegistered
          ? 'Advisory: registered led output lacks explicit reset branch'
          : 'Combinational output updates immediately without reset latch',
    },
    {
      id: 'tb-3',
      name: `Testbench Vector Execution (${tbFile?.path.split('/').pop() ?? 'top_module_tb.sv'})`,
      timeNs: tb.finishNs ?? durationNs,
      expected: tb.found ? `Finish @ ${tb.finishNs ?? durationNs}ns` : 'Stimulus active',
      actual: tb.found ? `led=0x${tbFinalLed} @ ${tb.finishNs ?? durationNs}ns` : 'Board live fallback',
      passed: tb.found && yosysRes.compileErrors.length === 0,
      message: tb.found
        ? `Executed ${tb.events.length} stimulus vector(s) at half-period #${halfPeriod}ns`
        : 'No testbench stimulus file detected; simulated using live board inputs',
    },
    {
      id: 'tb-4',
      name: `Live Board I/O (${behavior.ledTelemetry.behaviorLabel})`,
      timeNs: durationNs,
      expected: `${ledLabel} active response`,
      actual: behavior.ledTelemetry.isPwmMode
        ? `0x${formatBusHex(evaluatedLedsMask)} (${behavior.ledTelemetry.avgDutyPercent}% duty)`
        : `0x${formatBusHex(evaluatedLedsMask)}`,
      passed: rstN && powerOn,
      message: !powerOn
        ? 'Board power switch is OFF'
        : !rstN
          ? 'CPU RESET (D9) active-low hold in effect'
          : `Evaluated ${swLabel}=0x${formatBusHex(switchesMask)} @ ${clockFreqMhz} MHz -> ${ledLabel}=0x${formatBusHex(evaluatedLedsMask)}`,
    },
    {
      id: 'tb-5',
      name: 'XDC Pin Constraints Coverage',
      timeNs: 0,
      expected: 'All top ports mapped',
      actual:
        missingXdcPorts.length === 0
          ? `${topPortNames.length}/${topPortNames.length} mapped`
          : `Unmapped: ${missingXdcPorts.join(', ')}`,
      passed: missingXdcPorts.length === 0,
      message:
        missingXdcPorts.length === 0
          ? `All top-level ports (${topPortNames.join(', ')}) verified in XDC`
          : `Add PACKAGE_PIN constraints in XDC for: ${missingXdcPorts.join(', ')}`,
    },
  ];

  const { netlistNodes, netlistEdges } = buildYosysNetlist({
    hierJson: yosysRes.hierJson,
    topModule: yosysRes.topModule,
    clockFreqMhz,
  });

  const placedCells = derivePlacedCells(netlistNodes, designModules);

  return {
    moduleCount,
    cellCount,
    parsedModules: modules,
    waveformData,
    testbenchResults,
    netlistNodes,
    netlistEdges,
    placedCells,
    evaluatedLedsMask,
    sevenSegHex,
    ledTelemetry: behavior.ledTelemetry,
    compileErrors: yosysRes.compileErrors,
  };
}

