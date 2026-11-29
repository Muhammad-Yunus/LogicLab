import crypto from 'crypto';
import { runYosys, type Tree } from '@yowasp/yosys';
import type { FileSnapshotItem } from '../src/db/schema.js';
import type {
  CompileErrorItem,
  NetlistEdge,
  NetlistNode,
  NetlistNodeType,
  NetlistPin,
} from '../src/types/logiclab.js';

// ============================================================================
// Yosys JSON Schema Types
// ============================================================================

export type YosysBit = number | '0' | '1' | 'x' | 'z';

export interface YosysPort {
  direction: 'input' | 'output' | 'inout';
  bits: YosysBit[];
  offset?: number;
  upto?: number;
  signed?: number;
}

export interface YosysCell {
  hide_name?: number;
  type: string;
  parameters?: Record<string, string>;
  attributes?: Record<string, string>;
  port_directions?: Record<string, 'input' | 'output' | 'inout'>;
  connections: Record<string, YosysBit[]>;
}

export interface YosysNetname {
  hide_name?: number;
  bits: YosysBit[];
  attributes?: Record<string, string>;
}

export interface YosysModule {
  attributes?: Record<string, string>;
  ports: Record<string, YosysPort>;
  cells: Record<string, YosysCell>;
  netnames: Record<string, YosysNetname>;
}

export interface YosysJson {
  creator?: string;
  modules: Record<string, YosysModule>;
}

export interface YosysCompileResult {
  ok: boolean;
  topModule: string;
  hierJson: YosysJson | null;
  flatJson: YosysJson | null;
  compileErrors: CompileErrorItem[];
  warnings: CompileErrorItem[];
  moduleCount: number;
  cellCount: number;
}

// ============================================================================
// Parameter Parsing Utilities
// ============================================================================

export function parseYosysParamInt(raw: string | undefined, fallback = 0): number {
  if (raw === undefined || raw === null) return fallback;
  if (/^[01xzXZ]+$/.test(raw)) {
    const clean = raw.replace(/[xzXZ]/g, '0');
    return parseInt(clean, 2) | 0;
  }
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

export function parseYosysParamBigInt(raw: string | undefined, fallback = 0n): bigint {
  if (raw === undefined || raw === null || raw.length === 0) return fallback;
  if (/^[01xzXZ]+$/.test(raw)) {
    const clean = raw.replace(/[xzXZ]/g, '0');
    return BigInt('0b' + clean);
  }
  try {
    return BigInt(raw);
  } catch {
    return fallback;
  }
}

function maskOfWidth(w: number): bigint {
  if (w <= 0) return 0n;
  return (1n << BigInt(w)) - 1n;
}

function signExtendBigInt(val: bigint, width: number, isSigned: boolean): bigint {
  if (width <= 0) return 0n;
  const masked = val & maskOfWidth(width);
  if (!isSigned) return masked;
  const signBit = 1n << BigInt(width - 1);
  if ((masked & signBit) !== 0n) {
    return masked - (1n << BigInt(width));
  }
  return masked;
}

// ============================================================================
// Async Mutex + LRU Cache for @yowasp/yosys
// ============================================================================

let yosysQueue: Promise<void> = Promise.resolve();
function withYosysLock<T>(fn: () => Promise<T>): Promise<T> {
  const prev = yosysQueue;
  let release!: () => void;
  yosysQueue = new Promise<void>((res) => {
    release = res;
  });
  return prev.then(fn).finally(() => release());
}

const MAX_CACHE_SIZE = 48;
const yosysCompileCache = new Map<string, YosysCompileResult>();

function setCacheEntry(key: string, val: YosysCompileResult) {
  if (yosysCompileCache.has(key)) {
    yosysCompileCache.delete(key);
  } else if (yosysCompileCache.size >= MAX_CACHE_SIZE) {
    const oldest = yosysCompileCache.keys().next().value;
    if (oldest !== undefined) yosysCompileCache.delete(oldest);
  }
  yosysCompileCache.set(key, val);
}

function stripAnsi(text: string): string {
  return text.replace(/\x1b\[[0-9;]*m/g, '');
}

function parseYosysDiagnostics(
  rawLog: string,
  defaultFile: string
): { errors: CompileErrorItem[]; warnings: CompileErrorItem[] } {
  const errors: CompileErrorItem[] = [];
  const warnings: CompileErrorItem[] = [];
  const lines = stripAnsi(rawLog)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  for (const line of lines) {
    // e.g. "src/top_module.sv:7: ERROR: syntax error, unexpected TOK_OR"
    const m = line.match(/^([^:\n]+\.(?:sv|v|svh|vh)):(\d+)(?:\.\d+-\d+)?:\s*(ERROR|Warning):\s*(.+)$/i);
    if (m) {
      const file = m[1].replace(/^\.\//, '');
      const lineNum = Math.max(1, Number(m[2]));
      const level = m[3].toLowerCase();
      let msg = m[4].trim();

      if (msg.includes('unexpected TOK_OR')) {
        msg += " (use '|' or '||' instead of 'or' in SystemVerilog expressions)";
      } else if (msg.includes('unexpected TOK_AND')) {
        msg += " (use '&' or '&&' instead of 'and' in SystemVerilog expressions)";
      } else if (msg.includes('unexpected TOK_XOR')) {
        msg += " (use '^' instead of 'xor' in SystemVerilog expressions)";
      }

      const item: CompileErrorItem = { file, line: lineNum, message: msg };
      if (level === 'error') errors.push(item);
      else warnings.push(item);
      continue;
    }

    const genErr = line.match(/^ERROR:\s*(.+)$/i);
    if (genErr) {
      errors.push({ file: defaultFile, line: 1, message: genErr[1].trim() });
      continue;
    }

    const genWarn = line.match(/^Warning:\s*(.+)$/i);
    if (genWarn) {
      warnings.push({ file: defaultFile, line: 1, message: genWarn[1].trim() });
    }
  }

  return { errors, warnings };
}

function buildYosysFsTree(files: FileSnapshotItem[]): { tree: Tree; paths: string[] } {
  const tree: Tree = {};
  const paths: string[] = [];

  for (const f of files) {
    const cleanPath = f.path.replace(/^\/+/, '');
    const parts = cleanPath.split('/').filter(Boolean);
    if (parts.length === 0) continue;

    let cursor: Tree = tree;
    for (let i = 0; i < parts.length - 1; i++) {
      const dir = parts[i];
      if (!cursor[dir] || typeof cursor[dir] !== 'object' || cursor[dir] instanceof Uint8Array) {
        cursor[dir] = {};
      }
      cursor = cursor[dir] as Tree;
    }
    cursor[parts[parts.length - 1]] = f.content;
    paths.push(cleanPath);
  }

  return { tree, paths };
}

function detectTopModuleName(rtlFiles: FileSnapshotItem[], hint?: string): string {
  if (hint) return hint;
  const allNames: string[] = [];
  for (const f of rtlFiles) {
    const stripped = f.content
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');
    for (const m of stripped.matchAll(/\bmodule\s+([a-zA-Z_][a-zA-Z0-9_]*)\b/g)) {
      allNames.push(m[1]);
    }
  }
  if (allNames.includes('top_module')) return 'top_module';
  const topFile = rtlFiles.find((f) => f.path.includes('top_module'));
  if (topFile) {
    const m = topFile.content.match(/\bmodule\s+([a-zA-Z_][a-zA-Z0-9_]*)\b/);
    if (m) return m[1];
  }
  return allNames[0] ?? 'top_module';
}

function getReachableRtlFiles(
  rtlFiles: FileSnapshotItem[],
  topModule: string
): FileSnapshotItem[] {
  const fileByModule = new Map<string, FileSnapshotItem>();
  const headerOrPkgFiles = new Set<FileSnapshotItem>();

  for (const f of rtlFiles) {
    if (/\.(svh|vh)$/i.test(f.path)) {
      headerOrPkgFiles.add(f);
    }
    const stripped = f.content
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');
    if (/\bpackage\s+[a-zA-Z_][a-zA-Z0-9_]*/.test(stripped)) {
      headerOrPkgFiles.add(f);
    }
    for (const m of stripped.matchAll(/\bmodule\s+([a-zA-Z_][a-zA-Z0-9_]*)\b/g)) {
      fileByModule.set(m[1], f);
    }
  }

  const topFile = fileByModule.get(topModule);
  if (!topFile) return rtlFiles;

  const reachable = new Set<FileSnapshotItem>(headerOrPkgFiles);
  const queue: FileSnapshotItem[] = [topFile];
  reachable.add(topFile);

  const knownModules = Array.from(fileByModule.keys());

  while (queue.length > 0) {
    const cur = queue.shift()!;
    const stripped = cur.content
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');

    for (const modName of knownModules) {
      const targetFile = fileByModule.get(modName);
      if (!targetFile || reachable.has(targetFile)) continue;
      const refRegex = new RegExp(`\\b${modName}\\b`);
      if (refRegex.test(stripped)) {
        reachable.add(targetFile);
        queue.push(targetFile);
      }
    }
  }

  return rtlFiles.filter((f) => reachable.has(f));
}

async function runYosysCompilePass(
  targetFiles: FileSnapshotItem[],
  topModule: string,
  defaultFile: string
): Promise<YosysCompileResult> {
  const { tree, paths } = buildYosysFsTree(targetFiles);
  const quotedPaths = paths.map((p) => `"${p}"`).join(' ');
  const yosysScript = [
    `read_verilog -sv ${quotedPaths}`,
    `hierarchy -check -top ${topModule}`,
    `proc`,
    `opt_expr`,
    `opt_clean`,
    `memory_dff`,
    `opt_clean`,
    `write_json hier.json`,
    `flatten`,
    `opt_expr`,
    `opt_clean`,
    `write_json flat.json`,
  ].join('; ');

  let stdoutStr = '';
  let stderrStr = '';
  const decoder = new TextDecoder();

  try {
    const outTree = await runYosys(['-q', '-p', yosysScript], tree, {
      fetchProgress: () => {},
      stdout: (bytes) => {
        if (bytes) stdoutStr += decoder.decode(bytes, { stream: true });
      },
      stderr: (bytes) => {
        if (bytes) stderrStr += decoder.decode(bytes, { stream: true });
      },
    });

    const hierRaw = outTree?.['hier.json'];
    const flatRaw = outTree?.['flat.json'];
    if (typeof hierRaw !== 'string' || typeof flatRaw !== 'string') {
      const diag = parseYosysDiagnostics(`${stderrStr}\n${stdoutStr}`, defaultFile);
      return {
        ok: false,
        topModule,
        hierJson: null,
        flatJson: null,
        compileErrors:
          diag.errors.length > 0
            ? diag.errors
            : [{ file: defaultFile, line: 1, message: 'Yosys elaboration produced no netlist.' }],
        warnings: diag.warnings,
        moduleCount: 0,
        cellCount: 0,
      };
    }

    const hierJson = JSON.parse(hierRaw) as YosysJson;
    const flatJson = JSON.parse(flatRaw) as YosysJson;
    const diag = parseYosysDiagnostics(`${stderrStr}\n${stdoutStr}`, defaultFile);

    const moduleNames = Object.keys(hierJson.modules || {});
    const topFlatMod = flatJson.modules?.[topModule];
    const cellCount = Object.values(topFlatMod?.cells || {}).filter(
      (c) => c.type !== '$scopeinfo'
    ).length;

    return {
      ok: diag.errors.length === 0,
      topModule,
      hierJson,
      flatJson,
      compileErrors: diag.errors,
      warnings: diag.warnings,
      moduleCount: Math.max(1, moduleNames.length),
      cellCount,
    };
  } catch (err) {
    const diag = parseYosysDiagnostics(`${stderrStr}\n${stdoutStr}`, defaultFile);
    const fallbackMsg =
      err instanceof Error && !err.message.startsWith('Exited with status')
        ? err.message
        : 'SystemVerilog compilation failed.';
    return {
      ok: false,
      topModule,
      hierJson: null,
      flatJson: null,
      compileErrors:
        diag.errors.length > 0
          ? diag.errors
          : [{ file: defaultFile, line: 1, message: fallbackMsg }],
      warnings: diag.warnings,
      moduleCount: 0,
      cellCount: 0,
    };
  }
}

export async function compileRtlWithYosys(
  files: FileSnapshotItem[],
  topModuleHint?: string
): Promise<YosysCompileResult> {
  const rtlFiles = files
    .filter(
      (f) =>
        f.folder !== 'testbench' &&
        f.folder !== 'constraints' &&
        (f.folder === 'src' || /\.(sv|v|svh|vh)$/i.test(f.path))
    )
    .sort((a, b) => a.path.localeCompare(b.path));

  const topModule = detectTopModuleName(rtlFiles, topModuleHint);
  const defaultFile = rtlFiles[0]?.path ?? 'src/top_module.sv';

  if (rtlFiles.length === 0) {
    return {
      ok: false,
      topModule,
      hierJson: null,
      flatJson: null,
      compileErrors: [
        { file: defaultFile, line: 1, message: 'No Verilog/SystemVerilog source files found.' },
      ],
      warnings: [],
      moduleCount: 0,
      cellCount: 0,
    };
  }

  const reachableFiles = getReachableRtlFiles(rtlFiles, topModule);
  const targetFiles = reachableFiles.length > 0 ? reachableFiles : rtlFiles;

  const hashInput = JSON.stringify({
    topModule,
    files: targetFiles.map((f) => [f.path, f.content]),
  });
  const cacheKey = crypto.createHash('sha256').update(hashInput).digest('hex');
  const cached = yosysCompileCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const result = await withYosysLock(async (): Promise<YosysCompileResult> => {
    const cachedInside = yosysCompileCache.get(cacheKey);
    if (cachedInside) return cachedInside;

    const pass1 = await runYosysCompilePass(targetFiles, topModule, defaultFile);
    if (!pass1.ok && targetFiles.length < rtlFiles.length) {
      const passAll = await runYosysCompilePass(rtlFiles, topModule, defaultFile);
      if (passAll.ok) return passAll;
    }
    return pass1;
  });

  setCacheEntry(cacheKey, result);
  return result;
}

// ============================================================================
// Universal Bit-Exact Yosys RTLIL Simulator
// ============================================================================

const SEQ_CELL_TYPES = new Set([
  '$dff',
  '$dffe',
  '$adff',
  '$adffe',
  '$sdff',
  '$sdffe',
  '$sdffce',
  '$dffsr',
  '$dffsre',
  '$aldff',
  '$aldffe',
  '$sr',
]);

const LATCH_CELL_TYPES = new Set(['$dlatch', '$adlatch', '$dlatchsr']);

interface MemRuntimeState {
  cellName: string;
  cell: YosysCell;
  width: number;
  size: number;
  abits: number;
  offset: number;
  rdPorts: number;
  wrPorts: number;
  rdClkEnable: bigint;
  rdClkPolarity: bigint;
  rdEnPolarity: bigint;
  wrClkEnable: bigint;
  wrClkPolarity: bigint;
  data: bigint[];
}

export class YosysRtlilCircuit {
  readonly mod: YosysModule;
  readonly maxNetId: number;
  nets: Uint8Array;
  prevNets: Uint8Array;

  private readonly combCells: Array<{ name: string; cell: YosysCell }> = [];
  private readonly seqCells: Array<{ name: string; cell: YosysCell }> = [];
  private readonly latchCells: Array<{ name: string; cell: YosysCell }> = [];
  private readonly mems: MemRuntimeState[] = [];

  constructor(mod: YosysModule) {
    this.mod = mod;

    let maxId = 2;
    const scanBits = (bits?: YosysBit[]) => {
      if (!bits) return;
      for (const b of bits) {
        if (typeof b === 'number' && b > maxId) maxId = b;
      }
    };

    for (const p of Object.values(mod.ports)) scanBits(p.bits);
    for (const n of Object.values(mod.netnames)) scanBits(n.bits);
    for (const c of Object.values(mod.cells)) {
      for (const b of Object.values(c.connections)) scanBits(b);
    }

    this.maxNetId = maxId;
    this.nets = new Uint8Array(maxId + 1);
    this.prevNets = new Uint8Array(maxId + 1);

    const rawComb: Array<{ name: string; cell: YosysCell }> = [];
    for (const [name, cell] of Object.entries(mod.cells)) {
      if (cell.type === '$scopeinfo' || cell.type === '$print' || cell.type === '$check') {
        continue;
      }
      if (SEQ_CELL_TYPES.has(cell.type)) {
        this.seqCells.push({ name, cell });
      } else if (LATCH_CELL_TYPES.has(cell.type)) {
        this.latchCells.push({ name, cell });
      } else if (cell.type === '$mem_v2' || cell.type === '$mem') {
        this.mems.push(this.initMemState(name, cell));
      } else {
        rawComb.push({ name, cell });
      }
    }

    this.combCells = this.topoSortComb(rawComb);
    this.reset();
  }

  private initMemState(name: string, cell: YosysCell): MemRuntimeState {
    const p = cell.parameters ?? {};
    const width = Math.max(1, parseYosysParamInt(p.WIDTH, 8));
    const size = Math.max(1, parseYosysParamInt(p.SIZE, 16));
    const abits = Math.max(1, parseYosysParamInt(p.ABITS, 4));
    const offset = parseYosysParamInt(p.OFFSET, 0);
    const rdPorts = Math.max(0, parseYosysParamInt(p.RD_PORTS, 1));
    const wrPorts = Math.max(0, parseYosysParamInt(p.WR_PORTS, 1));
    const rdClkEnable = parseYosysParamBigInt(p.RD_CLK_ENABLE, 0n);
    const rdClkPolarity = parseYosysParamBigInt(p.RD_CLK_POLARITY, (1n << BigInt(rdPorts)) - 1n);
    const rdEnPolarity = parseYosysParamBigInt(p.RD_EN_POLARITY, (1n << BigInt(rdPorts)) - 1n);
    const wrClkEnable = parseYosysParamBigInt(p.WR_CLK_ENABLE, (1n << BigInt(wrPorts)) - 1n);
    const wrClkPolarity = parseYosysParamBigInt(p.WR_CLK_POLARITY, (1n << BigInt(wrPorts)) - 1n);

    const cappedSize = Math.min(size, 65536);
    const data: bigint[] = new Array(cappedSize).fill(0n);
    const initStr = p.INIT;
    if (initStr && /^[01xzXZ]+$/.test(initStr)) {
      const initBig = parseYosysParamBigInt(initStr, 0n);
      const wordMask = maskOfWidth(width);
      for (let i = 0; i < cappedSize; i++) {
        data[i] = (initBig >> BigInt(i * width)) & wordMask;
      }
    }

    return {
      cellName: name,
      cell,
      width,
      size: cappedSize,
      abits,
      offset,
      rdPorts,
      wrPorts,
      rdClkEnable,
      rdClkPolarity,
      rdEnPolarity,
      wrClkEnable,
      wrClkPolarity,
      data,
    };
  }

  private topoSortComb(
    cells: Array<{ name: string; cell: YosysCell }>
  ): Array<{ name: string; cell: YosysCell }> {
    const bitDriver = new Map<number, number>();
    cells.forEach((entry, idx) => {
      const dirs = entry.cell.port_directions ?? {};
      for (const [portName, bits] of Object.entries(entry.cell.connections)) {
        const dir = dirs[portName];
        if (dir === 'output' || (!dir && (portName === 'Y' || portName === 'Q'))) {
          for (const b of bits) {
            if (typeof b === 'number') bitDriver.set(b, idx);
          }
        }
      }
    });

    const indegree = new Int32Array(cells.length);
    const adj: number[][] = Array.from({ length: cells.length }, () => []);
    cells.forEach((entry, idx) => {
      const dirs = entry.cell.port_directions ?? {};
      const seenDrivers = new Set<number>();
      for (const [portName, bits] of Object.entries(entry.cell.connections)) {
        const dir = dirs[portName];
        if (dir === 'output' || (!dir && (portName === 'Y' || portName === 'Q'))) continue;
        for (const b of bits) {
          if (typeof b !== 'number') continue;
          const drv = bitDriver.get(b);
          if (drv !== undefined && drv !== idx && !seenDrivers.has(drv)) {
            seenDrivers.add(drv);
            adj[drv].push(idx);
            indegree[idx]++;
          }
        }
      }
    });

    const queue: number[] = [];
    for (let i = 0; i < cells.length; i++) {
      if (indegree[i] === 0) queue.push(i);
    }

    const ordered: Array<{ name: string; cell: YosysCell }> = [];
    const visited = new Uint8Array(cells.length);
    let head = 0;
    while (head < queue.length) {
      const u = queue[head++];
      visited[u] = 1;
      ordered.push(cells[u]);
      for (const v of adj[u]) {
        indegree[v]--;
        if (indegree[v] === 0) queue.push(v);
      }
    }

    // Append any remaining cells (e.g. combinational feedback) at the end
    for (let i = 0; i < cells.length; i++) {
      if (!visited[i]) ordered.push(cells[i]);
    }
    return ordered;
  }

  reset() {
    this.nets.fill(0);
    // Initialize sequential Q outputs to reset/init values if provided
    for (const { cell } of this.seqCells) {
      const qBits = cell.connections.Q;
      if (!qBits) continue;
      const arstVal = cell.parameters?.ARST_VALUE;
      const initAttr = this.findRegInitForBits(qBits);
      const initBig = initAttr ?? (arstVal ? parseYosysParamBigInt(arstVal, 0n) : 0n);
      this.writeBits(qBits, initBig, this.nets);
    }
    this.prevNets.set(this.nets);
  }

  private findRegInitForBits(bits: YosysBit[]): bigint | null {
    for (const net of Object.values(this.mod.netnames)) {
      if (!net.attributes?.init) continue;
      if (net.bits.length === bits.length && net.bits.every((b, idx) => b === bits[idx])) {
        return parseYosysParamBigInt(net.attributes.init, 0n);
      }
    }
    return null;
  }

  readBits(bits: YosysBit[] | undefined, arr: Uint8Array = this.nets): bigint {
    if (!bits || bits.length === 0) return 0n;
    let out = 0n;
    for (let i = 0; i < bits.length; i++) {
      const b = bits[i];
      const bitVal = typeof b === 'number' ? arr[b] : b === '1' ? 1 : 0;
      if (bitVal) out |= 1n << BigInt(i);
    }
    return out;
  }

  writeBits(bits: YosysBit[] | undefined, val: bigint, arr: Uint8Array = this.nets) {
    if (!bits || bits.length === 0) return;
    for (let i = 0; i < bits.length; i++) {
      const b = bits[i];
      if (typeof b === 'number') {
        arr[b] = Number((val >> BigInt(i)) & 1n);
      }
    }
  }

  applyInputs(inputs: Record<string, bigint>) {
    for (const [portName, port] of Object.entries(this.mod.ports)) {
      if (port.direction !== 'input' && port.direction !== 'inout') continue;
      if (inputs[portName] !== undefined) {
        this.writeBits(port.bits, inputs[portName], this.nets);
      }
    }
  }

  readPort(portName: string): bigint {
    const port = this.mod.ports[portName];
    if (!port) return 0n;
    return this.readBits(port.bits, this.nets);
  }

  readNetname(name: string): bigint | null {
    const nn = this.mod.netnames[name];
    if (!nn) return null;
    return this.readBits(nn.bits, this.nets);
  }

  getPortWidth(portName: string): number {
    return this.mod.ports[portName]?.bits.length ?? 0;
  }

  listNetnames(): Array<{ name: string; width: number; bits: YosysBit[] }> {
    return Object.entries(this.mod.netnames)
      .filter(([name, nn]) => !nn.hide_name && !name.startsWith('$'))
      .map(([name, nn]) => ({ name, width: nn.bits.length, bits: nn.bits }));
  }

  getWideRegisters(): Array<{ name: string; width: number; bits: YosysBit[] }> {
    const regs: Array<{ name: string; width: number; bits: YosysBit[] }> = [];
    const outputPortNames = new Set(
      Object.entries(this.mod.ports)
        .filter(([, p]) => p.direction === 'output')
        .map(([n]) => n)
    );
    const qSets = new Set<string>();
    for (const { cell } of this.seqCells) {
      const q = cell.connections.Q;
      if (q && q.length >= 6) {
        qSets.add(q.join(','));
      }
    }
    for (const [name, nn] of Object.entries(this.mod.netnames)) {
      if (nn.hide_name || name.startsWith('$') || outputPortNames.has(name)) continue;
      if (nn.bits.length >= 6 && qSets.has(nn.bits.join(','))) {
        regs.push({ name, width: nn.bits.length, bits: nn.bits });
      }
    }
    if (regs.length === 0) {
      for (const { name, cell } of this.seqCells) {
        const q = cell.connections.Q;
        if (!q || q.length < 6) continue;
        const isOutPort = Object.entries(this.mod.ports).some(
          ([pn, pt]) => outputPortNames.has(pn) && pt.bits.length === q.length && pt.bits.every((b, idx) => b === q[idx])
        );
        if (!isOutPort) {
          regs.push({ name, width: q.length, bits: q });
        }
      }
    }
    regs.sort((a, b) => b.width - a.width);
    return regs;
  }

  forceBits(bits: YosysBit[], value: bigint) {
    this.writeBits(bits, value, this.nets);
  }

  private evalCombCell(cell: YosysCell): boolean {
    const c = cell.connections;
    const p = cell.parameters ?? {};
    const aSigned = parseYosysParamInt(p.A_SIGNED, 0) !== 0;
    const bSigned = parseYosysParamInt(p.B_SIGNED, 0) !== 0;
    const aWidth = parseYosysParamInt(p.A_WIDTH, c.A?.length ?? 0);
    const bWidth = parseYosysParamInt(p.B_WIDTH, c.B?.length ?? 0);
    const yBits = c.Y;
    const yWidth = parseYosysParamInt(p.Y_WIDTH, yBits?.length ?? parseYosysParamInt(p.WIDTH, 1));
    const yMask = maskOfWidth(yWidth);

    const readA = () => this.readBits(c.A);
    const readB = () => this.readBits(c.B);

    let out = 0n;
    switch (cell.type) {
      case '$not':
        out = (~signExtendBigInt(readA(), aWidth, aSigned)) & yMask;
        break;
      case '$pos':
        out = signExtendBigInt(readA(), aWidth, aSigned) & yMask;
        break;
      case '$neg':
        out = (-signExtendBigInt(readA(), aWidth, aSigned)) & yMask;
        break;
      case '$logic_not':
        out = readA() === 0n ? 1n : 0n;
        break;
      case '$reduce_and': {
        const a = readA();
        out = (a & maskOfWidth(aWidth)) === maskOfWidth(aWidth) ? 1n : 0n;
        break;
      }
      case '$reduce_or':
      case '$reduce_bool':
        out = readA() !== 0n ? 1n : 0n;
        break;
      case '$reduce_xor': {
        let a = readA() & maskOfWidth(aWidth);
        let par = 0n;
        while (a > 0n) {
          par ^= a & 1n;
          a >>= 1n;
        }
        out = par;
        break;
      }
      case '$reduce_xnor': {
        let a = readA() & maskOfWidth(aWidth);
        let par = 1n;
        while (a > 0n) {
          par ^= a & 1n;
          a >>= 1n;
        }
        out = par;
        break;
      }
      case '$and': {
        const s = aSigned && bSigned;
        out = (signExtendBigInt(readA(), aWidth, s) & signExtendBigInt(readB(), bWidth, s)) & yMask;
        break;
      }
      case '$or': {
        const s = aSigned && bSigned;
        out = (signExtendBigInt(readA(), aWidth, s) | signExtendBigInt(readB(), bWidth, s)) & yMask;
        break;
      }
      case '$xor': {
        const s = aSigned && bSigned;
        out = (signExtendBigInt(readA(), aWidth, s) ^ signExtendBigInt(readB(), bWidth, s)) & yMask;
        break;
      }
      case '$xnor': {
        const s = aSigned && bSigned;
        out = (~(signExtendBigInt(readA(), aWidth, s) ^ signExtendBigInt(readB(), bWidth, s))) & yMask;
        break;
      }
      case '$logic_and':
        out = readA() !== 0n && readB() !== 0n ? 1n : 0n;
        break;
      case '$logic_or':
        out = readA() !== 0n || readB() !== 0n ? 1n : 0n;
        break;
      case '$eq':
      case '$eqx': {
        const s = aSigned && bSigned;
        out = signExtendBigInt(readA(), aWidth, s) === signExtendBigInt(readB(), bWidth, s) ? 1n : 0n;
        break;
      }
      case '$ne':
      case '$nex': {
        const s = aSigned && bSigned;
        out = signExtendBigInt(readA(), aWidth, s) !== signExtendBigInt(readB(), bWidth, s) ? 1n : 0n;
        break;
      }
      case '$lt': {
        const s = aSigned && bSigned;
        out = signExtendBigInt(readA(), aWidth, s) < signExtendBigInt(readB(), bWidth, s) ? 1n : 0n;
        break;
      }
      case '$le': {
        const s = aSigned && bSigned;
        out = signExtendBigInt(readA(), aWidth, s) <= signExtendBigInt(readB(), bWidth, s) ? 1n : 0n;
        break;
      }
      case '$gt': {
        const s = aSigned && bSigned;
        out = signExtendBigInt(readA(), aWidth, s) > signExtendBigInt(readB(), bWidth, s) ? 1n : 0n;
        break;
      }
      case '$ge': {
        const s = aSigned && bSigned;
        out = signExtendBigInt(readA(), aWidth, s) >= signExtendBigInt(readB(), bWidth, s) ? 1n : 0n;
        break;
      }
      case '$add': {
        const s = aSigned && bSigned;
        out = (signExtendBigInt(readA(), aWidth, s) + signExtendBigInt(readB(), bWidth, s)) & yMask;
        break;
      }
      case '$sub': {
        const s = aSigned && bSigned;
        out = (signExtendBigInt(readA(), aWidth, s) - signExtendBigInt(readB(), bWidth, s)) & yMask;
        break;
      }
      case '$mul': {
        const s = aSigned && bSigned;
        out = (signExtendBigInt(readA(), aWidth, s) * signExtendBigInt(readB(), bWidth, s)) & yMask;
        break;
      }
      case '$div':
      case '$divfloor': {
        const s = aSigned && bSigned;
        const b = signExtendBigInt(readB(), bWidth, s);
        out = b === 0n ? 0n : (signExtendBigInt(readA(), aWidth, s) / b) & yMask;
        break;
      }
      case '$mod':
      case '$modfloor': {
        const s = aSigned && bSigned;
        const b = signExtendBigInt(readB(), bWidth, s);
        out = b === 0n ? 0n : (signExtendBigInt(readA(), aWidth, s) % b) & yMask;
        break;
      }
      case '$pow': {
        const s = aSigned && bSigned;
        const a = signExtendBigInt(readA(), aWidth, s);
        const b = readB();
        out = b > 256n ? 0n : (a ** b) & yMask;
        break;
      }
      case '$shl':
      case '$sshl': {
        const a = signExtendBigInt(readA(), aWidth, aSigned);
        const b = readB();
        out = b > BigInt(yWidth + 64) ? 0n : (a << b) & yMask;
        break;
      }
      case '$shr': {
        const a = readA() & maskOfWidth(aWidth);
        const b = readB();
        out = (a >> b) & yMask;
        break;
      }
      case '$sshr': {
        const a = signExtendBigInt(readA(), aWidth, aSigned);
        const b = readB();
        out = (a >> b) & yMask;
        break;
      }
      case '$shift':
      case '$shiftx': {
        const a = signExtendBigInt(readA(), aWidth, aSigned);
        const b = signExtendBigInt(readB(), bWidth, bSigned);
        if (b < 0n) {
          out = (a << (-b)) & yMask;
        } else {
          out = (a >> b) & yMask;
        }
        break;
      }
      case '$mux': {
        const s = this.readBits(c.S);
        out = (s !== 0n ? readB() : readA()) & yMask;
        break;
      }
      case '$pmux': {
        const w = parseYosysParamInt(p.WIDTH, yWidth);
        const sWidth = parseYosysParamInt(p.S_WIDTH, c.S?.length ?? 1);
        const sVal = this.readBits(c.S);
        const bAll = readB();
        const wMask = maskOfWidth(w);
        out = readA() & wMask;
        for (let i = 0; i < sWidth; i++) {
          if (((sVal >> BigInt(i)) & 1n) !== 0n) {
            out = (bAll >> BigInt(i * w)) & wMask;
            break;
          }
        }
        break;
      }
      case '$bmux': {
        const w = parseYosysParamInt(p.WIDTH, yWidth);
        const sVal = Number(this.readBits(c.S));
        const aAll = readA();
        out = (aAll >> BigInt(sVal * w)) & maskOfWidth(w);
        break;
      }
      case '$demux': {
        const w = parseYosysParamInt(p.WIDTH, c.A?.length ?? 1);
        const sVal = Number(this.readBits(c.S));
        out = ((readA() & maskOfWidth(w)) << BigInt(sVal * w)) & yMask;
        break;
      }
      case '$lut': {
        const lut = parseYosysParamBigInt(p.LUT, 0n);
        const idx = readA();
        out = (lut >> idx) & 1n;
        break;
      }
      case '$slice': {
        const offset = parseYosysParamInt(p.OFFSET, 0);
        out = (readA() >> BigInt(offset)) & yMask;
        break;
      }
      case '$concat': {
        const a = readA() & maskOfWidth(aWidth);
        const b = readB() & maskOfWidth(bWidth);
        out = (a | (b << BigInt(aWidth))) & yMask;
        break;
      }
      case '$buf':
        out = readA() & yMask;
        break;
      case '$tribuf': {
        const en = this.readBits(c.EN);
        if (en === 0n) return false;
        out = readA() & yMask;
        break;
      }
      case '$_NOT_':
        out = readA() ^ 1n;
        break;
      case '$_AND_':
        out = readA() & readB() & 1n;
        break;
      case '$_OR_':
        out = (readA() | readB()) & 1n;
        break;
      case '$_XOR_':
        out = (readA() ^ readB()) & 1n;
        break;
      case '$_XNOR_':
        out = (readA() ^ readB() ^ 1n) & 1n;
        break;
      case '$_NAND_':
        out = (readA() & readB() & 1n) ^ 1n;
        break;
      case '$_NOR_':
        out = ((readA() | readB()) & 1n) ^ 1n;
        break;
      case '$_MUX_': {
        const s = this.readBits(c.S);
        out = s !== 0n ? readB() & 1n : readA() & 1n;
        break;
      }
      default:
        return false;
    }

    const prev = this.readBits(yBits);
    if (prev !== out) {
      this.writeBits(yBits, out);
      return true;
    }
    return false;
  }

  private evalAsyncResetsAndLatches(): boolean {
    let changed = false;

    // Async memory read ports
    for (const m of this.mems) {
      const addrAll = this.readBits(m.cell.connections.RD_ADDR);
      const dataOutBits = m.cell.connections.RD_DATA;
      if (!dataOutBits) continue;
      const addrMask = maskOfWidth(m.abits);
      const wordMask = maskOfWidth(m.width);
      for (let r = 0; r < m.rdPorts; r++) {
        if (((m.rdClkEnable >> BigInt(r)) & 1n) !== 0n) continue; // synchronous read
        const rawAddr = Number((addrAll >> BigInt(r * m.abits)) & addrMask) - m.offset;
        const word = rawAddr >= 0 && rawAddr < m.size ? m.data[rawAddr] : 0n;
        const sliceBits = dataOutBits.slice(r * m.width, (r + 1) * m.width);
        const cur = this.readBits(sliceBits);
        if (cur !== (word & wordMask)) {
          this.writeBits(sliceBits, word & wordMask);
          changed = true;
        }
      }
    }

    // Async reset / load on sequential FFs
    for (const { cell } of this.seqCells) {
      const c = cell.connections;
      const p = cell.parameters ?? {};
      const qBits = c.Q;
      if (!qBits) continue;

      if (cell.type === '$adff' || cell.type === '$adffe') {
        const arstPol = parseYosysParamInt(p.ARST_POLARITY, 1);
        const arst = Number(this.readBits(c.ARST) & 1n);
        if (arst === arstPol) {
          const val = parseYosysParamBigInt(p.ARST_VALUE, 0n) & maskOfWidth(qBits.length);
          if (this.readBits(qBits) !== val) {
            this.writeBits(qBits, val);
            changed = true;
          }
        }
      } else if (cell.type === '$aldff' || cell.type === '$aldffe') {
        const aloadPol = parseYosysParamInt(p.ALOAD_POLARITY, 1);
        const aload = Number(this.readBits(c.ALOAD) & 1n);
        if (aload === aloadPol) {
          const val = this.readBits(c.AD) & maskOfWidth(qBits.length);
          if (this.readBits(qBits) !== val) {
            this.writeBits(qBits, val);
            changed = true;
          }
        }
      } else if (cell.type === '$dffsr' || cell.type === '$dffsre' || cell.type === '$sr') {
        const setPol = parseYosysParamInt(p.SET_POLARITY, 1);
        const clrPol = parseYosysParamInt(p.CLR_POLARITY, 1);
        const setVal = this.readBits(c.SET);
        const clrVal = this.readBits(c.CLR);
        let qVal = this.readBits(qBits);
        const origQ = qVal;
        for (let i = 0; i < qBits.length; i++) {
          const sBit = Number((setVal >> BigInt(i)) & 1n);
          const cBit = Number((clrVal >> BigInt(i)) & 1n);
          if (cBit === clrPol) {
            qVal &= ~(1n << BigInt(i));
          } else if (sBit === setPol) {
            qVal |= 1n << BigInt(i);
          }
        }
        if (qVal !== origQ) {
          this.writeBits(qBits, qVal);
          changed = true;
        }
      }
    }

    // Transparent latches
    for (const { cell } of this.latchCells) {
      const c = cell.connections;
      const p = cell.parameters ?? {};
      const qBits = c.Q;
      if (!qBits) continue;
      if (cell.type === '$adlatch') {
        const arstPol = parseYosysParamInt(p.ARST_POLARITY, 1);
        if (Number(this.readBits(c.ARST) & 1n) === arstPol) {
          const val = parseYosysParamBigInt(p.ARST_VALUE, 0n) & maskOfWidth(qBits.length);
          if (this.readBits(qBits) !== val) {
            this.writeBits(qBits, val);
            changed = true;
          }
          continue;
        }
      }
      const enPol = parseYosysParamInt(p.EN_POLARITY, 1);
      if (Number(this.readBits(c.EN) & 1n) === enPol) {
        const dVal = this.readBits(c.D) & maskOfWidth(qBits.length);
        if (this.readBits(qBits) !== dVal) {
          this.writeBits(qBits, dVal);
          changed = true;
        }
      }
    }

    return changed;
  }

  propagateComb(maxIterations = 12) {
    for (let iter = 0; iter < maxIterations; iter++) {
      let changed = false;
      if (this.evalAsyncResetsAndLatches()) changed = true;
      for (const { cell } of this.combCells) {
        if (this.evalCombCell(cell)) changed = true;
      }
      if (!changed) break;
    }
  }

  private hasClockEdge(clkBits: YosysBit[] | undefined, polarity: number): boolean {
    if (!clkBits || clkBits.length === 0) return false;
    const b = clkBits[0];
    if (typeof b !== 'number') return false;
    const prev = this.prevNets[b];
    const curr = this.nets[b];
    return polarity === 1 ? prev === 0 && curr === 1 : prev === 1 && curr === 0;
  }

  /**
   * Evaluates one simulation time step (combinational + edge-triggered FFs/RAMs).
   * Callers should toggle clock inputs (e.g. clk=0 then clk=1) across steps so rising/falling edges fire naturally.
   */
  step(inputs: Record<string, bigint>, options?: { forceClockNets?: Set<number> }) {
    this.applyInputs(inputs);
    this.propagateComb();

    // Sample all sequential cells BEFORE committing (true non-blocking assignment NBA semantics)
    const pendingWrites: Array<{ bits: YosysBit[]; val: bigint }> = [];
    const pendingMemWrites: Array<{ mem: MemRuntimeState; addr: number; data: bigint; mask: bigint }> = [];

    for (const { cell } of this.seqCells) {
      const c = cell.connections;
      const p = cell.parameters ?? {};
      const qBits = c.Q;
      if (!qBits || cell.type === '$sr') continue;

      // Skip clock update if async reset/load/set/clr is active
      if (cell.type === '$adff' || cell.type === '$adffe') {
        const arstPol = parseYosysParamInt(p.ARST_POLARITY, 1);
        if (Number(this.readBits(c.ARST) & 1n) === arstPol) continue;
      }
      if (cell.type === '$aldff' || cell.type === '$aldffe') {
        const aloadPol = parseYosysParamInt(p.ALOAD_POLARITY, 1);
        if (Number(this.readBits(c.ALOAD) & 1n) === aloadPol) continue;
      }

      const clkPol = parseYosysParamInt(p.CLK_POLARITY, 1);
      const clkBit = c.CLK?.[0];
      const forcedEdge =
        options?.forceClockNets && typeof clkBit === 'number' && options.forceClockNets.has(clkBit);
      if (!forcedEdge && !this.hasClockEdge(c.CLK, clkPol)) continue;

      const enPol = parseYosysParamInt(p.EN_POLARITY, 1);
      const enActive = c.EN ? Number(this.readBits(c.EN) & 1n) === enPol : true;
      const wMask = maskOfWidth(qBits.length);

      let nextVal = this.readBits(qBits);
      if (cell.type === '$dff' || cell.type === '$adff' || cell.type === '$aldff' || cell.type === '$dffsr') {
        nextVal = this.readBits(c.D) & wMask;
      } else if (cell.type === '$dffe' || cell.type === '$adffe' || cell.type === '$aldffe' || cell.type === '$dffsre') {
        if (enActive) nextVal = this.readBits(c.D) & wMask;
      } else if (cell.type === '$sdff') {
        const srstPol = parseYosysParamInt(p.SRST_POLARITY, 1);
        if (Number(this.readBits(c.SRST) & 1n) === srstPol) {
          nextVal = parseYosysParamBigInt(p.SRST_VALUE, 0n) & wMask;
        } else {
          nextVal = this.readBits(c.D) & wMask;
        }
      } else if (cell.type === '$sdffe') {
        const srstPol = parseYosysParamInt(p.SRST_POLARITY, 1);
        if (Number(this.readBits(c.SRST) & 1n) === srstPol) {
          nextVal = parseYosysParamBigInt(p.SRST_VALUE, 0n) & wMask;
        } else if (enActive) {
          nextVal = this.readBits(c.D) & wMask;
        }
      } else if (cell.type === '$sdffce') {
        if (enActive) {
          const srstPol = parseYosysParamInt(p.SRST_POLARITY, 1);
          if (Number(this.readBits(c.SRST) & 1n) === srstPol) {
            nextVal = parseYosysParamBigInt(p.SRST_VALUE, 0n) & wMask;
          } else {
            nextVal = this.readBits(c.D) & wMask;
          }
        }
      }

      pendingWrites.push({ bits: qBits, val: nextVal });
    }

    // Synchronous memory write/read ports
    for (const m of this.mems) {
      const c = m.cell.connections;
      const addrMask = maskOfWidth(m.abits);
      const wordMask = maskOfWidth(m.width);

      // Write ports
      const wrClkAll = c.WR_CLK ?? [];
      const wrEnAll = c.WR_EN ?? [];
      const wrAddrAll = c.WR_ADDR ?? [];
      const wrDataAll = c.WR_DATA ?? [];
      for (let w = 0; w < m.wrPorts; w++) {
        if (((m.wrClkEnable >> BigInt(w)) & 1n) === 0n) continue;
        const clkBit = wrClkAll[w];
        const pol = Number((m.wrClkPolarity >> BigInt(w)) & 1n);
        const forced = options?.forceClockNets && typeof clkBit === 'number' && options.forceClockNets.has(clkBit);
        if (!forced && !this.hasClockEdge([clkBit], pol)) continue;

        const wrEnWord = this.readBits(wrEnAll.slice(w * m.width, (w + 1) * m.width));
        if (wrEnWord === 0n) continue;
        const addr = Number(this.readBits(wrAddrAll.slice(w * m.abits, (w + 1) * m.abits)) & addrMask) - m.offset;
        if (addr >= 0 && addr < m.size) {
          const dataWord = this.readBits(wrDataAll.slice(w * m.width, (w + 1) * m.width)) & wordMask;
          pendingMemWrites.push({ mem: m, addr, data: dataWord, mask: wrEnWord });
        }
      }

      // Sync read ports
      const rdClkAll = c.RD_CLK ?? [];
      const rdEnAll = c.RD_EN ?? [];
      const rdAddrAll = c.RD_ADDR ?? [];
      const rdDataAll = c.RD_DATA ?? [];
      for (let r = 0; r < m.rdPorts; r++) {
        if (((m.rdClkEnable >> BigInt(r)) & 1n) === 0n) continue;
        const clkBit = rdClkAll[r];
        const pol = Number((m.rdClkPolarity >> BigInt(r)) & 1n);
        const forced = options?.forceClockNets && typeof clkBit === 'number' && options.forceClockNets.has(clkBit);
        if (!forced && !this.hasClockEdge([clkBit], pol)) continue;

        const enPol = Number((m.rdEnPolarity >> BigInt(r)) & 1n);
        const enBit = rdEnAll[r] !== undefined ? Number(this.readBits([rdEnAll[r]]) & 1n) : enPol;
        if (enBit !== enPol) continue;

        const addr = Number(this.readBits(rdAddrAll.slice(r * m.abits, (r + 1) * m.abits)) & addrMask) - m.offset;
        const val = addr >= 0 && addr < m.size ? m.data[addr] & wordMask : 0n;
        pendingWrites.push({
          bits: rdDataAll.slice(r * m.width, (r + 1) * m.width),
          val,
        });
      }
    }

    // Commit NBA register & memory writes
    for (const pw of pendingWrites) {
      this.writeBits(pw.bits, pw.val, this.nets);
    }
    for (const mw of pendingMemWrites) {
      const cur = mw.mem.data[mw.addr];
      mw.mem.data[mw.addr] = (cur & ~mw.mask) | (mw.data & mw.mask);
    }

    // Re-propagate combinational cone after register updates
    this.propagateComb();

    // Secondary edge propagation: if a derived clock (e.g. slow_clk) toggled during this step,
    // immediately trigger registers clocked by that derived clock on the same cycle boundary.
    const secondaryWrites: Array<{ bits: YosysBit[]; val: bigint }> = [];
    for (const { cell } of this.seqCells) {
      const c = cell.connections;
      const p = cell.parameters ?? {};
      const qBits = c.Q;
      if (!qBits || cell.type === '$sr') continue;
      const clkBit = c.CLK?.[0];
      if (typeof clkBit !== 'number') continue;
      // Only fire secondary clocks that changed *during* this step (skip primary clock pins already processed)
      const isPrimaryInput = Object.values(this.mod.ports).some(
        (pt) => pt.direction === 'input' && pt.bits.includes(clkBit)
      );
      if (isPrimaryInput) continue;

      const clkPol = parseYosysParamInt(p.CLK_POLARITY, 1);
      if (!this.hasClockEdge(c.CLK, clkPol)) continue;

      if (cell.type === '$adff' || cell.type === '$adffe') {
        const arstPol = parseYosysParamInt(p.ARST_POLARITY, 1);
        if (Number(this.readBits(c.ARST) & 1n) === arstPol) continue;
      }
      const enPol = parseYosysParamInt(p.EN_POLARITY, 1);
      const enActive = c.EN ? Number(this.readBits(c.EN) & 1n) === enPol : true;
      if (!enActive && (cell.type === '$dffe' || cell.type === '$adffe' || cell.type === '$sdffe' || cell.type === '$sdffce')) {
        continue;
      }
      secondaryWrites.push({ bits: qBits, val: this.readBits(c.D) & maskOfWidth(qBits.length) });
    }
    if (secondaryWrites.length > 0) {
      for (const sw of secondaryWrites) this.writeBits(sw.bits, sw.val, this.nets);
      this.propagateComb();
    }

    this.prevNets.set(this.nets);
  }
}

// ============================================================================
// Vivado-Style RTL Elaborated Netlist Builder from Yosys JSON
// ============================================================================

function mapYosysCellVisual(cell: YosysCell): {
  type: NetlistNodeType;
  primitive: string;
  shortLabel: string;
} {
  switch (cell.type) {
    case '$and':
    case '$logic_and':
    case '$reduce_and':
    case '$_AND_':
    case '$_NAND_':
      return { type: 'gate_and', primitive: 'RTL_AND', shortLabel: 'and' };
    case '$or':
    case '$logic_or':
    case '$reduce_or':
    case '$reduce_bool':
    case '$_OR_':
    case '$_NOR_':
      return { type: 'gate_or', primitive: 'RTL_OR', shortLabel: 'or' };
    case '$xor':
    case '$reduce_xor':
    case '$_XOR_':
      return { type: 'gate_xor', primitive: 'RTL_XOR', shortLabel: 'xor' };
    case '$xnor':
    case '$reduce_xnor':
    case '$_XNOR_':
      return { type: 'gate_xor', primitive: 'RTL_XNOR', shortLabel: 'xnor' };
    case '$not':
    case '$logic_not':
    case '$_NOT_':
    case '$neg':
      return { type: 'gate_not', primitive: 'RTL_INV', shortLabel: 'inv' };
    case '$add':
      return { type: 'adder', primitive: 'RTL_ADD', shortLabel: 'add' };
    case '$sub':
      return { type: 'adder', primitive: 'RTL_SUB', shortLabel: 'sub' };
    case '$mul':
      return { type: 'adder', primitive: 'RTL_MUL', shortLabel: 'mul' };
    case '$lt':
      return { type: 'cmp', primitive: 'RTL_LT', shortLabel: 'lt' };
    case '$le':
      return { type: 'cmp', primitive: 'RTL_LE', shortLabel: 'le' };
    case '$gt':
      return { type: 'cmp', primitive: 'RTL_GT', shortLabel: 'gt' };
    case '$ge':
      return { type: 'cmp', primitive: 'RTL_GE', shortLabel: 'ge' };
    case '$eq':
    case '$eqx':
      return { type: 'cmp', primitive: 'RTL_EQ', shortLabel: 'eq' };
    case '$ne':
    case '$nex':
      return { type: 'cmp', primitive: 'RTL_NEQ', shortLabel: 'neq' };
    case '$shl':
    case '$sshl':
      return { type: 'shift', primitive: 'RTL_SHL', shortLabel: 'shl' };
    case '$shr':
    case '$sshr':
    case '$shift':
    case '$shiftx':
      return { type: 'shift', primitive: 'RTL_SHR', shortLabel: 'shr' };
    case '$mux':
    case '$pmux':
    case '$bmux':
    case '$_MUX_':
      return { type: 'mux', primitive: 'RTL_MUX', shortLabel: 'mux' };
    case '$dff':
      return { type: 'ff', primitive: 'FDRE', shortLabel: 'reg' };
    case '$dffe':
      return { type: 'ff', primitive: 'FDRE_E', shortLabel: 'reg' };
    case '$adff':
    case '$adffe':
      return { type: 'ff', primitive: 'FDCE', shortLabel: 'reg' };
    case '$sdff':
    case '$sdffe':
    case '$sdffce':
      return { type: 'ff', primitive: 'FDSE', shortLabel: 'reg' };
    case '$dlatch':
    case '$adlatch':
      return { type: 'ff', primitive: 'LDCE', shortLabel: 'latch' };
    case '$mem_v2':
    case '$mem':
      return { type: 'submodule', primitive: 'RTL_RAM', shortLabel: 'mem' };
    default:
      if (!cell.type.startsWith('$')) {
        return { type: 'submodule', primitive: cell.type, shortLabel: cell.type };
      }
      return { type: 'adder', primitive: cell.type.replace(/^\$/, 'RTL_').toUpperCase(), shortLabel: 'op' };
  }
}

function parseSourceLineAttr(src: string | undefined): number | undefined {
  if (!src) return undefined;
  const m = src.match(/:(\d+)/);
  return m ? Number(m[1]) : undefined;
}

function formatConstBits(bits: YosysBit[]): string {
  const val = bits.reduce((acc, b, idx) => (b === '1' ? acc | (1n << BigInt(idx)) : acc), 0n);
  if (bits.length <= 4) return `${bits.length}'d${val.toString(10)}`;
  return `${bits.length}'h${val.toString(16).toUpperCase()}`;
}

export function buildYosysNetlist(params: {
  hierJson: YosysJson;
  topModule: string;
  clockFreqMhz: number;
}): { netlistNodes: NetlistNode[]; netlistEdges: NetlistEdge[] } {
  const { hierJson, topModule, clockFreqMhz } = params;
  const mod = hierJson.modules[topModule] ?? Object.values(hierJson.modules)[0];
  if (!mod) return { netlistNodes: [], netlistEdges: [] };

  // Build lookup: netId -> human netname (prefer named user signals over $auto)
  const bitToNamedSignal = new Map<number, { name: string; bitIdx: number; totalWidth: number }>();
  for (const [netName, nn] of Object.entries(mod.netnames)) {
    if (nn.hide_name || netName.startsWith('$')) continue;
    nn.bits.forEach((b, idx) => {
      if (typeof b === 'number' && !bitToNamedSignal.has(b)) {
        bitToNamedSignal.set(b, { name: netName, bitIdx: idx, totalWidth: nn.bits.length });
      }
    });
  }

  const describeBits = (bits: YosysBit[]): string => {
    if (bits.length === 0) return "1'b0";
    if (bits.every((b) => typeof b === 'string')) return formatConstBits(bits);
    const numBits = bits.filter((b): b is number => typeof b === 'number');
    if (numBits.length === 0) return "1'b0";
    const first = bitToNamedSignal.get(numBits[0]);
    if (!first) return `net_${numBits[0]}`;
    if (first.totalWidth === 1) return first.name;
    if (bits.length === first.totalWidth) return `${first.name}[${first.totalWidth - 1}:0]`;
    if (bits.length === 1) return `${first.name}[${first.bitIdx}]`;
    const last = bitToNamedSignal.get(numBits[numBits.length - 1]);
    if (last && last.name === first.name) {
      return `${first.name}[${last.bitIdx}:${first.bitIdx}]`;
    }
    return `${first.name}[${bits.length - 1}:0]`;
  };

  const nodes: NetlistNode[] = [];
  const edges: NetlistEdge[] = [];

  // Map each numeric net ID to its producing cell output pin
  interface DriverEndpoint {
    nodeId: string;
    pinId: string;
    signal: string;
    width: number;
    depth: number;
  }
  const bitProducer = new Map<number, DriverEndpoint>();

  // 1. Create cell nodes (skip internal helper $scopeinfo)
  const cellEntries = Object.entries(mod.cells).filter(
    ([, c]) => c.type !== '$scopeinfo' && c.type !== '$print' && c.type !== '$check'
  );

  // Limit schematic node count gracefully for huge designs (e.g. > 80 cells)
  const visibleCells = cellEntries.slice(0, 80);
  const cellNodeMap = new Map<string, NetlistNode>();

  visibleCells.forEach(([cellName, cell], idx) => {
    const vis = mapYosysCellVisual(cell);
    const dirs = cell.port_directions ?? {};
    const connEntries = Object.entries(cell.connections);

    const inputPorts: string[] = [];
    const outputPorts: string[] = [];
    for (const [pName] of connEntries) {
      const dir = dirs[pName];
      if (dir === 'output' || (!dir && (pName === 'Y' || pName === 'Q' || pName === 'RD_DATA'))) {
        outputPorts.push(pName);
      } else {
        inputPorts.push(pName);
      }
    }

    const pins: NetlistPin[] = [];
    if (vis.type === 'mux') {
      pins.push(
        { id: 'A', label: '0', side: 'left', offsetRatio: 0.28 },
        { id: 'B', label: '1', side: 'left', offsetRatio: 0.72 },
        { id: 'S', label: 'S', side: 'bottom', offsetRatio: 0.5 },
        { id: 'Y', label: 'Y', side: 'right', offsetRatio: 0.5 }
      );
    } else if (vis.type === 'gate_not') {
      pins.push(
        { id: inputPorts[0] ?? 'A', label: 'I', side: 'left', offsetRatio: 0.5 },
        { id: outputPorts[0] ?? 'Y', label: 'O', side: 'right', offsetRatio: 0.5, inverted: true }
      );
    } else if (vis.type === 'gate_and' || vis.type === 'gate_or' || vis.type === 'gate_xor') {
      const in0 = inputPorts[0] ?? 'A';
      const in1 = inputPorts[1];
      pins.push({ id: in0, label: in0, side: 'left', offsetRatio: in1 ? 0.32 : 0.5 });
      if (in1) pins.push({ id: in1, label: in1, side: 'left', offsetRatio: 0.72 });
      const out0 = outputPorts[0] ?? 'Y';
      pins.push({ id: out0, label: out0, side: 'right', offsetRatio: 0.5 });
    } else if (vis.type === 'adder' || vis.type === 'cmp' || vis.type === 'shift') {
      const inCount = Math.max(1, inputPorts.length);
      inputPorts.forEach((pName, i) => {
        pins.push({
          id: pName,
          label: pName,
          side: 'left',
          offsetRatio: inCount === 1 ? 0.5 : 0.28 + (i / (inCount - 1)) * 0.44,
        });
      });
      outputPorts.forEach((pName, i) => {
        pins.push({
          id: pName,
          label: pName,
          side: 'right',
          offsetRatio: outputPorts.length === 1 ? 0.5 : 0.3 + (i / (outputPorts.length - 1)) * 0.4,
        });
      });
    } else {
      // Flip-Flops, RAMs, Submodules
      const inCount = Math.max(1, inputPorts.length);
      inputPorts.forEach((pName, i) => {
        const isClock = pName === 'CLK' || pName === 'clk' || pName === 'clk_in';
        const isReset = pName === 'ARST' || pName === 'SRST' || pName === 'CLR';
        const pol =
          pName === 'ARST'
            ? parseYosysParamInt(cell.parameters?.ARST_POLARITY, 1)
            : pName === 'SRST'
              ? parseYosysParamInt(cell.parameters?.SRST_POLARITY, 1)
              : 1;
        pins.push({
          id: pName,
          label: pName === 'CLK' ? 'C' : pName === 'ARST' ? 'CLR' : pName === 'SRST' ? 'R' : pName === 'EN' ? 'CE' : pName,
          side: 'left',
          offsetRatio: inCount === 1 ? 0.55 : 0.28 + (i / (inCount - 1)) * 0.58,
          isClock,
          inverted: isReset && pol === 0,
        });
      });
      outputPorts.forEach((pName, i) => {
        pins.push({
          id: pName,
          label: pName,
          side: 'right',
          offsetRatio: outputPorts.length === 1 ? 0.55 : 0.35 + (i / (outputPorts.length - 1)) * 0.35,
        });
      });
    }

    const outBits = outputPorts[0] ? cell.connections[outputPorts[0]] ?? [] : [];
    const outSigDesc = describeBits(outBits);
    const cleanOutName = outSigDesc.replace(/[^a-zA-Z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || `cell_${idx}`;
    const label =
      vis.type === 'ff'
        ? `${cleanOutName}_reg`
        : vis.type === 'submodule'
          ? cellName.replace(/^\$/, '')
          : `${cleanOutName}_${vis.shortLabel}`;

    const w =
      vis.type === 'gate_not'
        ? 60
        : vis.type === 'gate_and' || vis.type === 'gate_or' || vis.type === 'gate_xor'
          ? 80
          : vis.type === 'mux'
            ? 72
            : vis.type === 'ff' || vis.type === 'submodule'
              ? Math.max(122, Math.min(156, inputPorts.length * 14 + 92))
              : 86;
    const h =
      vis.type === 'gate_not'
        ? 46
        : vis.type === 'gate_and' || vis.type === 'gate_or' || vis.type === 'gate_xor'
          ? 58
          : vis.type === 'mux'
            ? 84
            : vis.type === 'ff' || vis.type === 'submodule'
              ? Math.max(94, 42 + inputPorts.length * 20)
              : Math.max(58, 30 + inputPorts.length * 16);

    const nodeId = `ycell-${idx}`;
    const inSummary = inputPorts.map((pn) => `${pn}=${describeBits(cell.connections[pn] ?? [])}`).join(', ');
    const node: NetlistNode = {
      id: nodeId,
      label,
      primitive: vis.primitive,
      type: vis.type,
      moduleName: topModule,
      x: 400,
      y: 160,
      width: w,
      height: h,
      details: `${vis.primitive} synthesized cell (${cell.type})`,
      equation: `${outSigDesc} <= ${vis.primitive}(${inSummary})`,
      sourceLine: parseSourceLineAttr(cell.attributes?.src),
      pins,
    };

    cellNodeMap.set(cellName, node);
    nodes.push(node);

    for (const outP of outputPorts) {
      const ob = cell.connections[outP] ?? [];
      for (const b of ob) {
        if (typeof b === 'number' && !bitProducer.has(b)) {
          bitProducer.set(b, {
            nodeId,
            pinId: outP,
            signal: describeBits(ob),
            width: ob.length,
            depth: 1,
          });
        }
      }
    }
  });

  // 2. Collect input bit usage so unused/unrelated bits aren't forced into fake slices,
  // while individually sliced bits (e.g. sw[0], sw[1], sw[2]) get crisp IBUF nodes!
  const consumedBits = new Set<number>();
  for (const [, cell] of visibleCells) {
    const dirs = cell.port_directions ?? {};
    for (const [pName, bits] of Object.entries(cell.connections)) {
      const dir = dirs[pName];
      if (dir === 'output' || (!dir && (pName === 'Y' || pName === 'Q' || pName === 'RD_DATA'))) continue;
      for (const b of bits) {
        if (typeof b === 'number') consumedBits.add(b);
      }
    }
  }
  for (const [, port] of Object.entries(mod.ports)) {
    if (port.direction === 'output') {
      for (const b of port.bits) {
        if (typeof b === 'number') consumedBits.add(b);
      }
    }
  }

  // Create input IBUF nodes & register their bit producers
  const inputPortsList = Object.entries(mod.ports).filter(([, p]) => p.direction === 'input');
  const inputPortNodes: NetlistNode[] = [];

  for (const [portName, port] of inputPortsList) {
    if (port.bits.length === 1) {
      const b = port.bits[0];
      const id = `port-in-${portName}`;
      const node: NetlistNode = {
        id,
        label: portName,
        primitive: 'IBUF',
        type: 'port_in',
        moduleName: topModule,
        x: 40,
        y: 80,
        width: Math.max(88, Math.min(118, portName.length * 8 + 26)),
        height: 32,
        details:
          portName === 'clk'
            ? `${clockFreqMhz} MHz clock input port`
            : `${portName} input port (1-bit)`,
        equation: `input logic ${portName}`,
        sourceLine: 1,
        pins: [{ id: 'O', label: 'O', side: 'right', offsetRatio: 0.5 }],
      };
      inputPortNodes.push(node);
      if (typeof b === 'number') {
        bitProducer.set(b, { nodeId: id, pinId: 'O', signal: portName, width: 1, depth: 0 });
      }
      continue;
    }

    // Multi-bit input port (e.g. sw[15:0]): check whether cells consume individual bits vs whole bus
    const activeIndices: number[] = [];
    port.bits.forEach((b, idx) => {
      if (typeof b === 'number' && consumedBits.has(b)) activeIndices.push(idx);
    });

    const isWholeBusConsumed =
      activeIndices.length === port.bits.length ||
      visibleCells.some(([, c]) =>
        Object.values(c.connections).some(
          (cb) => cb.length > 2 && cb.filter((b) => typeof b === 'number' && port.bits.includes(b)).length > 2
        )
      );

    if (!isWholeBusConsumed && activeIndices.length > 0 && activeIndices.length <= 6) {
      // Emit crisp individual slice IBUFs: sw[0], sw[1], sw[2]
      for (const idx of activeIndices) {
        const b = port.bits[idx];
        const sliceLabel = `${portName}[${idx}]`;
        const id = `port-in-${portName}_${idx}`;
        const node: NetlistNode = {
          id,
          label: sliceLabel,
          primitive: 'IBUF',
          type: 'port_in',
          moduleName: topModule,
          x: 40,
          y: 160,
          width: Math.max(88, Math.min(118, sliceLabel.length * 8 + 26)),
          height: 32,
          details: `${sliceLabel} input slice`,
          equation: `input logic ${sliceLabel}`,
          sourceLine: 1,
          pins: [{ id: 'O', label: 'O', side: 'right', offsetRatio: 0.5 }],
        };
        inputPortNodes.push(node);
        if (typeof b === 'number') {
          bitProducer.set(b, { nodeId: id, pinId: 'O', signal: sliceLabel, width: 1, depth: 0 });
        }
      }
    } else {
      const busLabel = `${portName}[${port.bits.length - 1}:0]`;
      const id = `port-in-${portName}`;
      const node: NetlistNode = {
        id,
        label: busLabel,
        primitive: 'IBUF',
        type: 'port_in',
        moduleName: topModule,
        x: 40,
        y: 160,
        width: Math.max(92, Math.min(122, busLabel.length * 8 + 26)),
        height: 32,
        details: `${busLabel} input bus (${port.bits.length}-bit)`,
        equation: `input logic [${port.bits.length - 1}:0] ${portName}`,
        sourceLine: 1,
        pins: [{ id: 'O', label: 'O', side: 'right', offsetRatio: 0.5 }],
      };
      inputPortNodes.push(node);
      for (const b of port.bits) {
        if (typeof b === 'number') {
          bitProducer.set(b, {
            nodeId: id,
            pinId: 'O',
            signal: busLabel,
            width: port.bits.length,
            depth: 0,
          });
        }
      }
    }
  }

  // 3. Create output OBUF nodes (handling per-bit drivers vs unified bus outputs)
  const outputPortsList = Object.entries(mod.ports).filter(([, p]) => p.direction === 'output');
  const outputPortNodes: NetlistNode[] = [];
  const outputConnections: Array<{ outNodeId: string; driver: DriverEndpoint; outSignal: string; width: number }> = [];

  for (const [portName, port] of outputPortsList) {
    // Find which bits have actual drivers (not floating/undriven without producer)
    const bitDrivers = port.bits.map((b, idx) => ({
      idx,
      b,
      drv: typeof b === 'number' ? bitProducer.get(b) : undefined,
    }));

    const netDrivenBits = bitDrivers.filter((bd) => bd.drv !== undefined);
    const constDrivenBits = bitDrivers.filter(
      (bd) => bd.drv === undefined && typeof bd.b === 'string' && bd.b !== 'x' && bd.b !== 'z'
    );
    const drivenBits = netDrivenBits.length > 0 ? netDrivenBits : constDrivenBits;
    const uniqueDriverNodes = new Set(drivenBits.map((bd) => bd.drv?.nodeId).filter(Boolean));

    const shouldSplitBits =
      port.bits.length > 1 &&
      netDrivenBits.length > 0 &&
      netDrivenBits.length <= 6 &&
      (uniqueDriverNodes.size > 1 || netDrivenBits.length < port.bits.length);

    if (shouldSplitBits) {
      for (const bd of drivenBits) {
        const sliceLabel = `${portName}[${bd.idx}]`;
        const outId = `port-out-${portName}_${bd.idx}`;
        const outNode: NetlistNode = {
          id: outId,
          label: sliceLabel,
          primitive: 'OBUF',
          type: 'port_out',
          moduleName: topModule,
          x: 930,
          y: 200,
          width: Math.max(92, Math.min(118, sliceLabel.length * 8 + 26)),
          height: 34,
          details: `${sliceLabel} output port`,
          equation: `output logic ${sliceLabel}`,
          sourceLine: 2,
          pins: [{ id: 'I', label: 'I', side: 'left', offsetRatio: 0.5 }],
        };
        outputPortNodes.push(outNode);
        if (bd.drv) {
          outputConnections.push({
            outNodeId: outId,
            driver: bd.drv,
            outSignal: bd.drv.depth === 0 ? bd.drv.signal : sliceLabel,
            width: 1,
          });
        }
      }
    } else {
      const busLabel = port.bits.length > 1 ? `${portName}[${port.bits.length - 1}:0]` : portName;
      const outId = `port-out-${portName}`;
      const outNode: NetlistNode = {
        id: outId,
        label: busLabel,
        primitive: 'OBUF',
        type: 'port_out',
        moduleName: topModule,
        x: 930,
        y: 200,
        width: Math.max(92, Math.min(122, busLabel.length * 8 + 26)),
        height: 34,
        details: `${busLabel} output port (${port.bits.length}-bit)`,
        equation: `output logic ${port.bits.length > 1 ? `[${port.bits.length - 1}:0] ` : ''}${portName}`,
        sourceLine: 2,
        pins: [{ id: 'I', label: 'I', side: 'left', offsetRatio: 0.5 }],
      };
      outputPortNodes.push(outNode);

      const seenDrivers = new Set<string>();
      for (const bd of bitDrivers) {
        if (!bd.drv) continue;
        const key = `${bd.drv.nodeId}:${bd.drv.pinId}`;
        if (seenDrivers.has(key)) continue;
        seenDrivers.add(key);
        outputConnections.push({
          outNodeId: outId,
          driver: bd.drv,
          outSignal: busLabel,
          width: port.bits.length,
        });
      }
    }
  }

  // 4. Wire cell inputs -> producing cells / IBUFs & compute topological depths
  let edgeIdx = 0;
  let constIdx = 0;
  const constNodes: NetlistNode[] = [];
  const cellDepth = new Map<string, number>();
  for (const [, node] of cellNodeMap) cellDepth.set(node.id, 1);

  const wireConnections: Array<{ from: string; fromPin: string; to: string; toPin: string; signal: string; width: number; kind: NetlistEdge['kind'] }> = [];

  for (const [cellName, cell] of visibleCells) {
    const toNode = cellNodeMap.get(cellName);
    if (!toNode) continue;
    const dirs = cell.port_directions ?? {};

    for (const [pName, bits] of Object.entries(cell.connections)) {
      const dir = dirs[pName];
      if (dir === 'output' || (!dir && (pName === 'Y' || pName === 'Q' || pName === 'RD_DATA'))) continue;

      const kind: NetlistEdge['kind'] =
        pName === 'CLK' || pName === 'clk' || pName === 'clk_in'
          ? 'clock'
          : pName === 'ARST' || pName === 'SRST' || pName === 'CLR' || pName === 'rst_n'
            ? 'reset'
            : pName === 'S' || pName === 'EN'
              ? 'control'
              : 'data';

      // Check if all bits are constant literals (e.g. 27'd49999999 or 1'b1)
      if (bits.length > 0 && bits.every((b) => typeof b === 'string')) {
        // Avoid cluttering MUX/FF pins with trivial unused tie-offs unless useful
        if (bits.length === 1 && bits[0] === '0' && (pName === 'SRST' || pName === 'ARST')) continue;
        const litLabel = formatConstBits(bits);
        const cid = `const-${constIdx++}`;
        const cNode: NetlistNode = {
          id: cid,
          label: litLabel,
          primitive: litLabel.endsWith("'d0") || litLabel === "1'b0" ? 'GND' : 'CONST',
          type: 'port_in',
          moduleName: topModule,
          x: 200,
          y: 120,
          width: Math.max(76, Math.min(118, litLabel.length * 8 + 20)),
          height: 28,
          details: `Constant ${litLabel}`,
          equation: litLabel,
          pins: [{ id: 'O', label: 'O', side: 'right', offsetRatio: 0.5 }],
        };
        constNodes.push(cNode);
        wireConnections.push({
          from: cid,
          fromPin: 'O',
          to: toNode.id,
          toPin: pName,
          signal: litLabel,
          width: bits.length,
          kind,
        });
        continue;
      }

      // Connect each unique driving cell/port feeding this input pin
      const seenProducers = new Set<string>();
      for (const b of bits) {
        if (typeof b !== 'number') continue;
        const drv = bitProducer.get(b);
        if (!drv) continue;
        const key = `${drv.nodeId}:${drv.pinId}`;
        if (seenProducers.has(key)) continue;
        seenProducers.add(key);

        wireConnections.push({
          from: drv.nodeId,
          fromPin: drv.pinId,
          to: toNode.id,
          toPin: pName,
          signal: bits.length === 1 ? drv.signal : describeBits(bits),
          width: bits.length,
          kind,
        });
      }
    }
  }

  // Relax topological depths (ignoring back-edges from sequential FF outputs)
  const ffNodeIds = new Set(nodes.filter((n) => n.type === 'ff').map((n) => n.id));
  for (let pass = 0; pass < 8; pass++) {
    for (const wc of wireConnections) {
      if (ffNodeIds.has(wc.from) && !ffNodeIds.has(wc.to)) {
        // Allow FF -> combinational consumer depth progression when acyclic, guard cycle
        const curTo = cellDepth.get(wc.to) ?? 1;
        const curFrom = cellDepth.get(wc.from) ?? 1;
        if (curTo <= curFrom && curFrom < 6) {
          cellDepth.set(wc.to, curFrom + 1);
        }
        continue;
      }
      if (!cellDepth.has(wc.to)) continue;
      const fromD = wc.from.startsWith('port-in-') || wc.from.startsWith('const-') ? 0 : (cellDepth.get(wc.from) ?? 1);
      const nextD = Math.min(7, fromD + 1);
      if (nextD > (cellDepth.get(wc.to) ?? 1)) {
        cellDepth.set(wc.to, nextD);
      }
    }
  }

  // Add wire edges & output edges
  for (const wc of wireConnections) {
    edges.push({
      id: `e-y-${edgeIdx++}`,
      from: wc.from,
      fromPin: wc.fromPin,
      to: wc.to,
      toPin: wc.toPin,
      signal: wc.signal,
      width: wc.width,
      kind: wc.kind,
    });
  }
  for (const oc of outputConnections) {
    edges.push({
      id: `e-y-${edgeIdx++}`,
      from: oc.driver.nodeId,
      fromPin: oc.driver.pinId,
      to: oc.outNodeId,
      toPin: 'I',
      signal: oc.outSignal,
      width: oc.width,
      kind: 'data',
    });
  }

  // 5. Clean Topological Layout (Ports left/right, internal gates & FFs in columns inside [190..870])
  const allInternal = [...constNodes, ...nodes];
  const depthBuckets = new Map<number, NetlistNode[]>();
  for (const n of allInternal) {
    const d = n.id.startsWith('const-') ? 1 : (cellDepth.get(n.id) ?? 1);
    const list = depthBuckets.get(d) ?? [];
    list.push(n);
    depthBuckets.set(d, list);
  }

  const sortedDepths = Array.from(depthBuckets.keys()).sort((a, b) => a - b);
  const colCount = Math.max(1, sortedDepths.length);
  sortedDepths.forEach((d, colIdx) => {
    const bucket = depthBuckets.get(d) ?? [];
    const colX = colCount === 1 ? 485 : 195 + (colIdx / (colCount - 1)) * 560;
    const totalH = bucket.reduce((acc, n) => acc + n.height + 36, -36);
    let curY = Math.max(76, Math.round(270 - totalH / 2));
    for (const n of bucket) {
      n.x = Math.round(colX);
      n.y = curY;
      curY += n.height + 36;
    }
  });

  // Layout input IBUFs cleanly on left column
  const inSpacing = Math.max(48, Math.min(84, 410 / Math.max(1, inputPortNodes.length)));
  const inStartY =
    inputPortNodes.length === 1
      ? 244
      : Math.max(66, Math.round(270 - ((inputPortNodes.length - 1) * inSpacing) / 2));
  inputPortNodes.forEach((n, idx) => {
    n.x = 40;
    n.y = Math.round(inStartY + idx * inSpacing);
  });

  // Layout output OBUFs cleanly on right column
  const outSpacing = Math.max(58, Math.min(120, 400 / Math.max(1, outputPortNodes.length)));
  const outStartY =
    outputPortNodes.length === 1
      ? 244
      : Math.max(82, Math.round(270 - ((outputPortNodes.length - 1) * outSpacing) / 2));
  outputPortNodes.forEach((n, idx) => {
    n.x = 930;
    n.y = Math.round(outStartY + idx * outSpacing);
  });

  return {
    netlistNodes: [...inputPortNodes, ...allInternal, ...outputPortNodes],
    netlistEdges: edges,
  };
}
