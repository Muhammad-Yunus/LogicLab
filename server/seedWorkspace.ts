import crypto from 'crypto';
import { eq } from 'drizzle-orm';
import { db } from './db.js';
import { compileAndSimulate } from './verilogEngine.js';
import {
  copilotMessages,
  hardwareStates,
  pinAssignments,
  projectFiles,
  projectRevisions,
  projects,
  simulationRuns,
  type FileSnapshotItem,
} from '../src/db/schema.js';

export const CANONICAL_FILES: FileSnapshotItem[] = [
  {
    path: 'src/top_module.sv',
    folder: 'src',
    language: 'SystemVerilog',
    content: `module top_module (input  logic clk,
  input  logic rst_n,
  input  logic [7:0] sw,
  output logic [7:0] led
);

// 100 MHz to 1 Hz clock divider
logic [26:0] counter;
logic slow_clk;

always_ff @(posedge clk or negedge rst_n) begin
  if (!rst_n) begin
    counter <= 27'd0;
    slow_clk <= 1'b0;
  end else if (counter == 27'd49_999_999) begin
    counter <= 27'd0;
    slow_clk <= ~slow_clk;
  end else begin
    counter <= counter + 1'b1;
  end
end

always_ff @(posedge slow_clk)
  led <= sw;

endmodule`,
  },
  {
    path: 'src/uart_rx.sv',
    folder: 'src',
    language: 'SystemVerilog',
    content: `module uart_rx #(
  parameter int CLK_FREQ = 100_000_000,
  parameter int BAUD_RATE = 115200
) (
  input  logic clk,
  input  logic rst_n,
  input  logic rx_serial,
  output logic [7:0] rx_byte,
  output logic rx_valid
);

localparam int CLKS_PER_BIT = CLK_FREQ / BAUD_RATE;

typedef enum logic [1:0] {
  IDLE,
  START_BIT,
  DATA_BITS,
  STOP_BIT
} state_t;

state_t state;
logic [15:0] clk_count;
logic [2:0] bit_index;
logic [7:0] shift_reg;

always_ff @(posedge clk or negedge rst_n) begin
  if (!rst_n) begin
    state <= IDLE;
    clk_count <= 16'd0;
    bit_index <= 3'd0;
    shift_reg <= 8'h00;
    rx_byte <= 8'h00;
    rx_valid <= 1'b0;
  end else begin
    rx_valid <= 1'b0;
    case (state)
      IDLE: begin
        clk_count <= 16'd0;
        bit_index <= 3'd0;
        if (!rx_serial) state <= START_BIT;
      end
      START_BIT: begin
        if (clk_count == (CLKS_PER_BIT - 1) / 2) begin
          clk_count <= 16'd0;
          state <= (!rx_serial) ? DATA_BITS : IDLE;
        end else begin
          clk_count <= clk_count + 1'b1;
        end
      end
      DATA_BITS: begin
        if (clk_count < CLKS_PER_BIT - 1) begin
          clk_count <= clk_count + 1'b1;
        end else begin
          clk_count <= 16'd0;
          shift_reg[bit_index] <= rx_serial;
          if (bit_index == 3'd7) begin
            state <= STOP_BIT;
          end else begin
            bit_index <= bit_index + 1'b1;
          end
        end
      end
      STOP_BIT: begin
        if (clk_count == CLKS_PER_BIT - 1) begin
          rx_byte <= shift_reg;
          rx_valid <= 1'b1;
          state <= IDLE;
        end else begin
          clk_count <= clk_count + 1'b1;
        end
      end
    endcase
  end
end

endmodule`,
  },
  {
    path: 'src/clock_div.sv',
    folder: 'src',
    language: 'SystemVerilog',
    content: `module clock_div #(
  parameter int DIVISOR = 50_000_000
) (
  input  logic clk_in,
  input  logic rst_n,
  output logic clk_out
);

logic [26:0] cnt;

always_ff @(posedge clk_in or negedge rst_n) begin
  if (!rst_n) begin
    cnt <= 27'd0;
    clk_out <= 1'b0;
  end else if (cnt == DIVISOR - 1) begin
    cnt <= 27'd0;
    clk_out <= ~clk_out;
  end else begin
    cnt <= cnt + 1'b1;
  end
end

endmodule`,
  },
  {
    path: 'testbench/top_module_tb.sv',
    folder: 'testbench',
    language: 'SystemVerilog',
    content: `\`timescale 1ns/1ps

module top_module_tb;
  logic clk = 1'b0;
  logic rst_n = 1'b0;
  logic [7:0] sw = 8'h00;
  logic [7:0] led;

  top_module dut (
    .clk(clk),
    .rst_n(rst_n),
    .sw(sw),
    .led(led)
  );

  // 100 MHz clock (10 ns period)
  always #5 clk = ~clk;

  initial begin
    #10 rst_n = 1'b1;
    #6  sw = 8'h2C;
    #24 sw = 8'hA5;
    #30 sw = 8'h2C;
    #30 $finish;
  end
endmodule`,
  },
  {
    path: 'constraints/arty_a7.xdc',
    folder: 'constraints',
    language: 'XDC',
    content: `## Digilent Nexys 4 DDR / Artix-7 Pin Constraints
set_property -dict { PACKAGE_PIN E3    IOSTANDARD LVCMOS33 } [get_ports { clk }];
create_clock -add -name sys_clk_pin -period 10.00 -waveform {0 5} [get_ports { clk }];

## Reset Button (CPU_RESET / BTN4)
set_property -dict { PACKAGE_PIN D9    IOSTANDARD LVCMOS33 } [get_ports { rst_n }];

## Slide Switches SW[15:0]
set_property -dict { PACKAGE_PIN J15   IOSTANDARD LVCMOS33 } [get_ports { sw[0] }];
set_property -dict { PACKAGE_PIN L16   IOSTANDARD LVCMOS33 } [get_ports { sw[1] }];
set_property -dict { PACKAGE_PIN M13   IOSTANDARD LVCMOS33 } [get_ports { sw[2] }];
set_property -dict { PACKAGE_PIN R15   IOSTANDARD LVCMOS33 } [get_ports { sw[3] }];
set_property -dict { PACKAGE_PIN R17   IOSTANDARD LVCMOS33 } [get_ports { sw[4] }];
set_property -dict { PACKAGE_PIN T18   IOSTANDARD LVCMOS33 } [get_ports { sw[5] }];
set_property -dict { PACKAGE_PIN U18   IOSTANDARD LVCMOS33 } [get_ports { sw[6] }];
set_property -dict { PACKAGE_PIN R13   IOSTANDARD LVCMOS33 } [get_ports { sw[7] }];

## Status LEDs LED[15:0]
set_property -dict { PACKAGE_PIN H17   IOSTANDARD LVCMOS33 } [get_ports { led[0] }];
set_property -dict { PACKAGE_PIN K15   IOSTANDARD LVCMOS33 } [get_ports { led[1] }];
set_property -dict { PACKAGE_PIN J13   IOSTANDARD LVCMOS33 } [get_ports { led[2] }];
set_property -dict { PACKAGE_PIN N14   IOSTANDARD LVCMOS33 } [get_ports { led[3] }];
set_property -dict { PACKAGE_PIN R18   IOSTANDARD LVCMOS33 } [get_ports { led[4] }];
set_property -dict { PACKAGE_PIN V17   IOSTANDARD LVCMOS33 } [get_ports { led[5] }];
set_property -dict { PACKAGE_PIN U17   IOSTANDARD LVCMOS33 } [get_ports { led[6] }];
set_property -dict { PACKAGE_PIN U16   IOSTANDARD LVCMOS33 } [get_ports { led[7] }];`,
  },
];

export const CANONICAL_PINS = [
  { signalName: 'clk', pinCode: 'E3', boardPort: 'CLK100', direction: 'input', width: 1 },
  { signalName: 'rst_n', pinCode: 'D9', boardPort: 'BTN4', direction: 'input', width: 1 },
  { signalName: 'sw[15:0]', pinCode: 'J15-V10', boardPort: 'SW', direction: 'input', width: 16 },
  { signalName: 'led[15:0]', pinCode: 'H17-V11', boardPort: 'LED', direction: 'output', width: 16 },
];

export async function createProjectWorkspaceInDb(params: {
  userId: number | null;
  name?: string;
  isDefaultWorkspace?: boolean;
}) {
  if (!db) throw new Error('Database not configured');

  const shareSlug = crypto.randomBytes(6).toString('hex');
  const [project] = await db
    .insert(projects)
    .values({
      userId: params.userId,
      name: params.name ?? 'BLINK_UART',
      boardTarget: 'Digilent Nexys 4 DDR · Artix-7',
      clockFreqMhz: 100,
      isDefaultWorkspace: params.isDefaultWorkspace ?? false,
      shareSlug,
    })
    .returning();

  await db.insert(projectFiles).values(
    CANONICAL_FILES.map((f) => ({
      projectId: project.id,
      path: f.path,
      folder: f.folder,
      language: f.language,
      content: f.content,
    }))
  );

  await db.insert(pinAssignments).values(
    CANONICAL_PINS.map((p) => ({
      projectId: project.id,
      ...p,
    }))
  );

  const initialSwitches = 0xa52c;
  const sim = await compileAndSimulate({
    files: CANONICAL_FILES,
    switchesMask: initialSwitches,
    buttonsMask: 0,
    clockFreqMhz: 100,
    durationNs: 100,
    powerOn: true,
  });

  await db.insert(hardwareStates).values({
    projectId: project.id,
    switchesMask: initialSwitches,
    buttonsMask: 0,
    ledsMask: sim.evaluatedLedsMask,
    sevenSegHex: sim.sevenSegHex,
    clockSourceLabel: '100 MHz',
    isRunning: true,
    powerOn: true,
  });

  await db.insert(simulationRuns).values({
    projectId: project.id,
    durationNs: 100,
    cursorNs: 62,
    nsPerDiv: 10,
    moduleCount: sim.moduleCount,
    cellCount: sim.cellCount,
    status: 'LIVE',
    waveformData: sim.waveformData,
    testbenchResults: sim.testbenchResults,
    netlistNodes: sim.netlistNodes,
    netlistEdges: sim.netlistEdges,
    placedCells: sim.placedCells,
  });

  await db.insert(projectRevisions).values({
    projectId: project.id,
    userId: params.userId,
    summary: 'Initial RTL synthesis & Nexys 4 DDR constraint mapping',
    filesSnapshot: CANONICAL_FILES,
  });

  const updatedResetContent = CANONICAL_FILES[0].content.replace(
    `always_ff @(posedge slow_clk)\n  led <= sw;`,
    `always_ff @(posedge slow_clk or negedge rst_n) begin\n  if (!rst_n)\n    led <= 8'h00;\n  else\n    led <= sw;\nend`
  );

  await db.insert(copilotMessages).values({
    projectId: project.id,
    userId: params.userId,
    role: 'assistant',
    title: 'Design analyzed successfully.',
    content:
      'Your clock divider generates a stable 1 Hz signal. I found one opportunity to improve reset behavior.',
    suggestedFix: {
      title: 'Add asynchronous reset to LED output register',
      description:
        'Currently led <= sw lacks a reset clause. Adding negedge rst_n prevents unknown X states on power-up.',
      filePath: 'src/top_module.sv',
      originalSnippet: `always_ff @(posedge slow_clk)\n  led <= sw;`,
      replacementSnippet: `always_ff @(posedge slow_clk or negedge rst_n) begin\n  if (!rst_n)\n    led <= 8'h00;\n  else\n    led <= sw;\nend`,
      updatedContent: updatedResetContent,
    },
    agentActivity: [
      'Compiled 4 design sources',
      'Generated testbench',
      'Monitoring simulation',
    ],
  });

  return project;
}

export async function getOrInitDefaultWorkspace() {
  if (!db) throw new Error('Database not configured');
  const existing = await db
    .select()
    .from(projects)
    .where(eq(projects.isDefaultWorkspace, true))
    .limit(1);

  if (existing.length > 0) {
    return existing[0];
  }

  return createProjectWorkspaceInDb({
    userId: null,
    name: 'BLINK_UART',
    isDefaultWorkspace: true,
  });
}
