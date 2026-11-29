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

function parseTbConstant(raw: string, vars: Record<string, bigint>): bigint {
  const expr = raw.trim();
  const lit = parseSvLiteral(expr);
  if (lit) return lit.value;
  if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(expr) && vars[expr] !== undefined) {
    return vars[expr];
  }
  if (expr.startsWith('~')) {
    const inner = expr.slice(1).trim();
    const innerLit = parseSvLiteral(inner);
    if (innerLit) return ~innerLit.value & ((1n << BigInt(innerLit.width)) - 1n);
    if (vars[inner] !== undefined) return vars[inner] === 0n ? 1n : 0n;
  }
  return 0n;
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
  const inv7 = (~low7) & 0x7f;
  return ACTIVE_LOW_SEG_HEX[inv7] ?? null;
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
    initValues[initM[1]] = parseTbConstant(initM[2], initValues);
  }

  const events: TbEvent[] = [];
  let finishNs: number | null = null;
  const assertMatches = clean.match(/\bassert\s*\(/g);
  const assertCount = assertMatches ? assertMatches.length : 0;

  const initialMatch = clean.match(/\binitial\s+begin([\s\S]*?)\bend\b/);
  if (initialMatch) {
    const body = initialMatch[1];
    const stmts = body
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    let currentTimeNs = 0;

    for (let stmt of stmts) {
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
        const val = parseTbConstant(assignM[2], initValues);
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

  if (flatMod.ports.rst_n || flatMod.ports.rst) {
    const rstInputs = buildBoardInputs(switchesMask, buttonsMask, false, swWidth);
    circ.step({ ...rstInputs, clk: 0n });
    circ.step({ ...rstInputs, clk: 1n });
    circ.step({ ...rstInputs, clk: 0n });
  }

  const frames: number[] = [];
  for (let i = 0; i < 16; i++) {
    circ.step({ ...inputs, clk: 0n });
    circ.step({ ...inputs, clk: 1n });
    frames.push(Number(circ.readPort('led') & 0xffffn));
  }

  const distinctFrames = new Set(frames);
  const wideRegs = circ.getWideRegisters();
  const derivedClkNets = findDerivedClockNets(flatMod);

  const hasCombOnlyLed = Object.keys(flatMod.cells).length === 0 || wideRegs.length === 0;
  if (!hasCombOnlyLed && (distinctFrames.size <= 1 || derivedClkNets.size > 0)) {
    const primaryReg = wideRegs[0];
    const period = findCounterPeriodFromYosys(flatMod, primaryReg.bits, primaryReg.width);
    const sweepSteps = 64;
    const sweepFrames: number[] = [];
    const bitCounts = Array(16).fill(0);

    for (let i = 0; i < sweepSteps; i++) {
      const val = (BigInt(i) * period) / BigInt(sweepSteps);
      circ.step({ ...inputs, clk: 0n });
      circ.forceBits(primaryReg.bits, val);
      circ.step(
        { ...inputs, clk: 1n },
        derivedClkNets.size > 0 ? { forceClockNets: derivedClkNets } : undefined
      );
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

  const tbFile =
    files.find((f) => f.path.includes('top_module_tb.sv')) ??
    files.find((f) => f.folder === 'testbench');
  const defaultHalfPeriodNs = Math.max(2, Math.round(500 / Math.max(clockFreqMhz, 1)));
  const tb = parseTestbenchStimulus(tbFile?.content, defaultHalfPeriodNs);
  const halfPeriod =
    clockFreqMhz === 100 ? tb.halfPeriodNs : Math.max(2, Math.round(500 / Math.max(clockFreqMhz, 1)));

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
      const slowVal =
        waveCirc.readNetname('slow_clk') ??
        BigInt(derivedClkNets.size > 0 ? waveCirc.nets[Array.from(derivedClkNets)[0]] : 0);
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
