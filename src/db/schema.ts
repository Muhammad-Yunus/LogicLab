import {
  pgTable,
  serial,
  text,
  integer,
  boolean,
  timestamp,
  jsonb,
} from 'drizzle-orm/pg-core';

export interface SignalSample {
  timeNs: number;
  value: string; // '0', '1', or hex string like 'A5', '2C', 'A52C'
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
  offsetRatio: number; // 0..1 along side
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

export interface FileSnapshotItem {
  path: string;
  folder: string;
  language: string;
  content: string;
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

export interface LedTelemetry {
  brightness: number[];
  frames: number[];
  isPwmMode: boolean;
  avgDutyPercent: number;
  behaviorLabel: string;
}

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  email: text('email').notNull().unique(),
  name: text('name').notNull(),
  passwordHash: text('password_hash').notNull(),
  role: text('role').notNull().default('engineer'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const projects = pgTable('projects', {
  id: serial('id').primaryKey(),
  userId: integer('user_id').references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  boardTarget: text('board_target').notNull().default('Digilent Nexys 4 DDR · Artix-7'),
  clockFreqMhz: integer('clock_freq_mhz').notNull().default(100),
  isDefaultWorkspace: boolean('is_default_workspace').notNull().default(false),
  shareSlug: text('share_slug').notNull().unique(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const projectFiles = pgTable('project_files', {
  id: serial('id').primaryKey(),
  projectId: integer('project_id')
    .references(() => projects.id, { onDelete: 'cascade' })
    .notNull(),
  path: text('path').notNull(),
  folder: text('folder').notNull(), // 'src' | 'testbench' | 'constraints'
  language: text('language').notNull().default('SystemVerilog'),
  content: text('content').notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const projectRevisions = pgTable('project_revisions', {
  id: serial('id').primaryKey(),
  projectId: integer('project_id')
    .references(() => projects.id, { onDelete: 'cascade' })
    .notNull(),
  userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
  summary: text('summary').notNull(),
  filesSnapshot: jsonb('files_snapshot').$type<FileSnapshotItem[]>().notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const pinAssignments = pgTable('pin_assignments', {
  id: serial('id').primaryKey(),
  projectId: integer('project_id')
    .references(() => projects.id, { onDelete: 'cascade' })
    .notNull(),
  signalName: text('signal_name').notNull(),
  pinCode: text('pin_code').notNull(),
  boardPort: text('board_port').notNull(),
  direction: text('direction').notNull().default('input'),
  width: integer('width').notNull().default(1),
});

export const hardwareStates = pgTable('hardware_states', {
  id: serial('id').primaryKey(),
  projectId: integer('project_id')
    .references(() => projects.id, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  switchesMask: integer('switches_mask').notNull().default(0xa52c),
  buttonsMask: integer('buttons_mask').notNull().default(0),
  ledsMask: integer('leds_mask').notNull().default(0xa52c),
  sevenSegHex: text('seven_seg_hex').notNull().default('A52C'),
  clockSourceLabel: text('clock_source_label').notNull().default('100 MHz'),
  isRunning: boolean('is_running').notNull().default(true),
  powerOn: boolean('power_on').notNull().default(true),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const simulationRuns = pgTable('simulation_runs', {
  id: serial('id').primaryKey(),
  projectId: integer('project_id')
    .references(() => projects.id, { onDelete: 'cascade' })
    .notNull(),
  durationNs: integer('duration_ns').notNull().default(100),
  cursorNs: integer('cursor_ns').notNull().default(62),
  nsPerDiv: integer('ns_per_div').notNull().default(10),
  moduleCount: integer('module_count').notNull().default(4),
  cellCount: integer('cell_count').notNull().default(127),
  status: text('status').notNull().default('LIVE'),
  waveformData: jsonb('waveform_data').$type<WaveformSignal[]>().notNull(),
  testbenchResults: jsonb('testbench_results').$type<TestbenchAssertion[]>().notNull(),
  netlistNodes: jsonb('netlist_nodes').$type<NetlistNode[]>().notNull(),
  netlistEdges: jsonb('netlist_edges').$type<NetlistEdge[]>().notNull(),
  placedCells: jsonb('placed_cells').$type<PlacedCell[]>().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const copilotMessages = pgTable('copilot_messages', {
  id: serial('id').primaryKey(),
  projectId: integer('project_id')
    .references(() => projects.id, { onDelete: 'cascade' })
    .notNull(),
  userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
  role: text('role').notNull(), // 'assistant' | 'user'
  title: text('title'),
  content: text('content').notNull(),
  suggestedFix: jsonb('suggested_fix').$type<SuggestedFix | null>(),
  agentActivity: jsonb('agent_activity').$type<string[]>(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});
