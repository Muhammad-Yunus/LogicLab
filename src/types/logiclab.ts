export type WorkspaceTab =
  | 'hardware'
  | 'waveform'
  | 'netlist'
  | 'testbench'
  | 'code';

export type ActivityPanel =
  | 'explorer'
  | 'search'
  | 'revisions'
  | 'constraints'
  | 'ip_catalog';

export interface AuthUser {
  id: number;
  email: string;
  name: string;
  role: string;
}

export interface ProjectRecord {
  id: number;
  userId: number | null;
  name: string;
  boardTarget: string;
  clockFreqMhz: number;
  isDefaultWorkspace: boolean;
  shareSlug: string;
  updatedAt: string;
}

export interface ProjectFileRecord {
  id: number;
  projectId: number;
  path: string;
  folder: string;
  language: string;
  content: string;
  updatedAt: string;
}

export interface PinAssignmentRecord {
  id: number;
  projectId: number;
  signalName: string;
  pinCode: string;
  boardPort: string;
  direction: string;
  width: number;
}

export interface HardwareStateRecord {
  id: number;
  projectId: number;
  switchesMask: number;
  buttonsMask: number;
  ledsMask: number;
  sevenSegHex: string;
  clockSourceLabel: string;
  isRunning: boolean;
  powerOn: boolean;
  updatedAt: string;
}

export interface SignalSample {
  timeNs: number;
  value: string;
}

export interface WaveformSignal {
  id: string;
  name: string;
  color: string;
  width: number;
  isBus: boolean;
  samples: SignalSample[];
}

export interface TestbenchAssertion {
  id: string;
  name: string;
  timeNs: number;
  expected: string;
  actual: string;
  passed: boolean;
  message: string;
}

export type NetlistNodeType =
  | 'port_in'
  | 'port_out'
  | 'ff'
  | 'mux'
  | 'gate_not'
  | 'gate_and'
  | 'gate_or'
  | 'gate_xor'
  | 'cmp'
  | 'adder'
  | 'shift'
  | 'submodule';

export interface NetlistPin {
  id: string;
  label: string;
  side: 'left' | 'right' | 'top' | 'bottom';
  offsetRatio: number;
  inverted?: boolean;
  isClock?: boolean;
}

export interface NetlistNode {
  id: string;
  label: string;
  primitive: string;
  type: NetlistNodeType;
  moduleName: string;
  x: number;
  y: number;
  width: number;
  height: number;
  details: string;
  equation?: string;
  sourceLine?: number;
  pins: NetlistPin[];
}

export interface NetlistEdge {
  id: string;
  from: string;
  fromPin: string;
  to: string;
  toPin: string;
  signal: string;
  width: number;
  kind?: 'data' | 'clock' | 'reset' | 'control';
}

export interface PlacedCell {
  id: string;
  name: string;
  type: 'FDCE' | 'FDRE' | 'LUT4' | 'LUT6' | 'CARRY4' | 'BUFG' | 'IOB';
  sliceX: number;
  sliceY: number;
  bel: string;
  pin?: string;
  utilization: number;
}

export interface SimulationRunRecord {
  id: number;
  projectId: number;
  durationNs: number;
  cursorNs: number;
  nsPerDiv: number;
  moduleCount: number;
  cellCount: number;
  status: string;
  waveformData: WaveformSignal[];
  testbenchResults: TestbenchAssertion[];
  netlistNodes: NetlistNode[];
  netlistEdges: NetlistEdge[];
  placedCells: PlacedCell[];
  updatedAt: string;
}

export interface ProjectRevisionRecord {
  id: number;
  projectId: number;
  summary: string;
  filesSnapshot: Array<{
    path: string;
    folder: string;
    language: string;
    content: string;
  }>;
  createdAt: string;
}

export interface SuggestedFix {
  title: string;
  description: string;
  filePath: string;
  originalSnippet: string;
  replacementSnippet: string;
  updatedContent: string;
  applied?: boolean;
}

export interface CopilotMessageRecord {
  id: number;
  projectId: number;
  role: 'assistant' | 'user';
  title?: string | null;
  content: string;
  suggestedFix?: SuggestedFix | null;
  agentActivity?: string[] | null;
  createdAt: string;
}

export interface ParsedModuleInfo {
  name: string;
  filePath: string;
  ports: Array<{ direction: 'input' | 'output' | 'inout'; width: number; name: string }>;
  signals: Array<{ name: string; width: number }>;
  alwaysBlocks: number;
  assignCount: number;
  instances: Array<{ moduleName: string; instanceName: string }>;
  outlineItems: Array<{ label: string; kind: 'module' | 'port' | 'logic' | 'always' }>;
}

export interface CompileErrorItem {
  file: string;
  line: number;
  message: string;
}

export interface LedTelemetry {
  brightness: number[]; // 16 entries (0..1) representing simulated PWM duty / brightness
  frames: number[]; // Sequence of 16-bit LED masks across simulation ticks
  isPwmMode: boolean;
  avgDutyPercent: number;
  behaviorLabel: string;
}

export interface WorkspacePayload {
  project: ProjectRecord;
  projects: ProjectRecord[];
  files: ProjectFileRecord[];
  pins: PinAssignmentRecord[];
  hardwareState: HardwareStateRecord;
  simulationRun: SimulationRunRecord;
  revisions: ProjectRevisionRecord[];
  copilotMessages: CopilotMessageRecord[];
  parsedModules: ParsedModuleInfo[];
  compileErrors: CompileErrorItem[];
  ledTelemetry?: LedTelemetry;
}
