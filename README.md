<div align="center">

# LogicLab

**Browser-based SystemVerilog IDE, real Yosys RTL synthesizer, interactive Artix-7 FPGA board simulator, and autonomous Logic Copilot.**

[![React](https://img.shields.io/badge/React-19-149eca?style=flat-square&logo=react&logoColor=white)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178c6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Vite](https://img.shields.io/badge/Vite-8-646cff?style=flat-square&logo=vite&logoColor=white)](https://vite.dev/)
[![Express](https://img.shields.io/badge/Express-4-000000?style=flat-square&logo=express&logoColor=white)](https://expressjs.com/)
[![Yosys](https://img.shields.io/badge/Yosys-WASM%20RTLIL-0ea5e9?style=flat-square)](https://yosyshq.net/yosys/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Drizzle%20ORM-336791?style=flat-square&logo=postgresql&logoColor=white)](https://orm.drizzle.team/)
[![Tailwind CSS](https://img.shields.io/badge/Tailwind%20CSS-v4-06b6d4?style=flat-square&logo=tailwindcss&logoColor=white)](https://tailwindcss.com/)
[![FPGA Target](https://img.shields.io/badge/Target-Nexys%204%20DDR%20%C2%B7%20Artix--7-10b981?style=flat-square)](#)

</div>

---

## Preview

<!-- Full-width Hero Screenshot -->
<p align="center">
  <img src="docs/hardware-board.png" alt="LogicLab Interactive Nexys 4 DDR FPGA Board & Logic Copilot" width="100%" />
</p>

<!-- 3-Column, 1-Row Feature Grid -->
<table>
  <tr>
    <td width="33.3%" align="center">
      <img src="docs/waveform-view.png" alt="Digital Waveform Viewer with Expandable Bus Bits" width="100%" />
      <br />
      <sub><strong>Waveform Viewer</strong> — Expandable bus signals (<code>sw[7:0]</code>, <code>led[7:0]</code>), zoom, &amp; cursor measurement</sub>
    </td>
    <td width="33.3%" align="center">
      <img src="docs/netlist-view.png" alt="RTL Elaborated Schematic Netlist" width="100%" />
      <br />
      <sub><strong>RTL Netlist Schematic</strong> — Real Yosys-elaborated gates, FFs, MUXes, &amp; port slices</sub>
    </td>
    <td width="33.3%" align="center">
      <img src="docs/code-editor.png" alt="SystemVerilog Code Editor and Logic Copilot" width="100%" />
      <br />
      <sub><strong>SystemVerilog IDE &amp; Copilot</strong> — Live elaboration, revision snapshots, &amp; AI code edits</sub>
    </td>
  </tr>
</table>

---

## Project Structure

```text
.
├── docs/                           # Documentation & README screenshots
│   ├── hardware-board.png
│   ├── waveform-view.png
│   ├── netlist-view.png
│   └── code-editor.png
├── server/                         # Backend engines & persistence
│   ├── auth.ts                     # Scrypt password hashing & HMAC session cookies
│   ├── db.ts                       # PostgreSQL pool, Drizzle ORM client & auto-DDL bootstrap
│   ├── seedWorkspace.ts            # Canonical Nexys 4 DDR project files & XDC constraints
│   ├── verilogEngine.ts            # Simulation orchestrator, testbench & board evaluator
│   └── yosysEngine.ts              # @yowasp/yosys WASM compiler, RTLIL sim & netlist builder
├── src/
│   ├── components/
│   │   ├── ActivityRail.tsx        # Left IDE rail (Explorer, Search, Revisions, IP Catalog)
│   │   ├── CodeView.tsx            # Multi-file SystemVerilog / XDC editor with diagnostics
│   │   ├── HardwareView.tsx        # Interactive Digilent Nexys 4 DDR board & PWM LED renderer
│   │   ├── LeftSidebarPanel.tsx    # File tree, module outline, timeline & IP templates
│   │   ├── LogicCopilotSidebar.tsx # OpenAI-compatible AI RTL agent panel
│   │   ├── Modals.tsx              # Auth, New Project, New File, Pin Editor, & Share modals
│   │   ├── NetlistView.tsx         # Interactive SVG RTL schematic & cell property inspector
│   │   ├── TestbenchView.tsx       # Stimulus matrix & live simulation assertion log
│   │   ├── TopBar.tsx              # Menu bar, cloud sync, Run/Stop, theme toggle, & share
│   │   ├── WaveformView.tsx        # Oscilloscope-style timing view with expandable bus slices
│   │   └── WorkspaceTabs.tsx       # Hardware / Waveform / Netlist / Testbench / Code switcher
│   ├── db/
│   │   └── schema.ts               # Drizzle PostgreSQL schema & shared JSON payload types
│   ├── types/
│   │   └── logiclab.ts             # Shared TypeScript interfaces for workspace state
│   ├── App.tsx                     # Workspace state management & API client
│   ├── index.css                   # Tailwind CSS v4 entry & theme tokens
│   └── main.tsx                    # React 19 mount entry
├── server.ts                       # Unified Express API + Vite SSR/static production server
├── drizzle.config.ts               # Drizzle Kit PostgreSQL migration config
├── vite.config.ts                  # Vite bundler & Tailwind plugin setup
├── tsconfig.json                   # TypeScript compiler configuration
├── .env.example                    # Environment variable template
└── package.json                    # Scripts & dependencies
```

---

## App System Architecture

LogicLab runs as a **full-stack monorepo** where a single Node.js/Express server (`server.ts`) serves the React SPA, persists workspaces in PostgreSQL, synthesizes SystemVerilog in-process via WebAssembly Yosys, and proxies autonomous RTL edits through an OpenAI-compatible LLM endpoint.

```mermaid
flowchart LR
  UI["React 19 SPA<br/>(Hardware / Waveform / Netlist / Testbench / Code)"] -->|REST JSON| API["Express Server<br/>(server.ts)"]

  subgraph Engine["RTL Synthesis & Simulation"]
    API --> VE["verilogEngine.ts<br/>Board, Testbench & Waveform Sim"]
    VE --> YE["yosysEngine.ts<br/>@yowasp/yosys WASM + RTLIL Circuit"]
    YE -->|Elaborated JSON + Netlist| VE
  end

  subgraph Persistence["Data & Auth"]
    API --> ORM["Drizzle ORM<br/>(server/db.ts)"]
    ORM --> PG[("PostgreSQL")]
    API --> AUTH["Cookie Auth<br/>(server/auth.ts)"]
  end

  subgraph Agent["Autonomous Copilot"]
    API -->|AI_BASE_URL / AI_MODEL / AI_SECRET| LLM["OpenAI-Compatible<br/>Chat Completions API"]
  end
```

### Core Pipeline
1. **Reachable RTL Elaboration (`yosysEngine.ts`)**: Computes the dependency closure starting from `top_module`, compiles SystemVerilog inside `@yowasp/yosys` (`read_verilog -sv; hierarchy -check -top ...; proc; opt_expr; opt_clean; memory_dff; write_json`), and caches AST/netlist results via SHA-256 LRU caching.
2. **Bit-Exact RTLIL Simulation (`YosysRtlilCircuit`)**: Topologically sorts combinational cells (`$and`, `$or`, `$xor`, `$add`, `$sub`, `$lt`, `$mux`, `$pmux`, `$lut`, etc.) and evaluates edge-triggered flip-flops (`$dff`, `$adff`, `$sdff`), latches, and `$mem_v2` blocks with non-blocking assignment semantics.
3. **Hardware & PWM Evaluation (`verilogEngine.ts`)**: Evaluates live switch/button/reset inputs, performs 64-phase counter sweeps for PWM dimming and clock-divider designs, parses `top_module_tb.sv` stimulus vectors, and checks `.xdc` pin coverage.
4. **Live Schematic Synthesis (`buildYosysNetlist`)**: Converts Yosys hierarchical JSON directly into interactive Vivado-style schematic nodes (`IBUF`, `OBUF`, `FDCE`/`FDRE`, `RTL_ADD`, `RTL_MUX`, `RTL_LT`, submodules) with topological layout and per-bit slice splitting.
5. **Logic Copilot Agent (`server.ts`)**: Sends project RTL sources and live I/O context to any OpenAI-compatible `/chat/completions` service (`AI_BASE_URL`, `AI_MODEL`, `AI_SECRET`), applies returned SystemVerilog updates directly to PostgreSQL, saves a revision snapshot, and triggers immediate recompilation.

---

## Tech Stack

| Layer | Technology | Purpose |
| :--- | :--- | :--- |
| **Frontend** | React 19, TypeScript, Vite 8 | Component architecture & fast bundling |
| **Styling & Motion** | Tailwind CSS v4, Lucide React, Motion | Light/dark IDE theme, SVG schematics, board & waveform UI |
| **Backend** | Node.js, Express 4, `tsx` | Unified API server & Vite middleware / static serving |
| **RTL Synthesis** | `@yowasp/yosys` (WebAssembly) | Real SystemVerilog elaboration, optimization & netlist JSON |
| **Simulation** | Custom RTLIL Evaluator (`server/yosysEngine.ts`) | Cycle-accurate combinational, FF, memory & PWM simulation |
| **Database** | PostgreSQL, `pg`, Drizzle ORM & Drizzle Kit | Projects, files, revisions, hardware states, simulations & chat logs |
| **AI Copilot** | OpenAI-Compatible REST API | Configurable via `AI_BASE_URL`, `AI_MODEL`, `AI_SECRET` |

---

## How to Build

### 1. Prerequisites
- **Node.js** `>= 20.x`
- **PostgreSQL** `>= 14` (local instance, Neon, Supabase, or Cloud SQL)
- An OpenAI-compatible API key & endpoint (for Logic Copilot)

### 2. Install Dependencies
```bash
npm install
```

### 3. Configure Environment Variables
Copy `.env.example` to `.env` and fill in your credentials:
```bash
cp .env.example .env
```

```env
# OpenAI-compatible AI Agent Service
AI_BASE_URL="https://api.openai.com/v1"
AI_MODEL="gpt-4o-mini"
AI_SECRET="your-api-key"

# Public URL of the app (optional in local dev)
APP_URL="http://localhost:3000"

# PostgreSQL connection
DATABASE_HOST="localhost"
DATABASE_PORT=5432
DATABASE_NAME="logiclab"
DATABASE_USER="postgres"
DATABASE_PASSWORD="your-password"
DATABASE_SSL=false
```

### 4. Push Database Schema & Verify Build
```bash
# Sync Drizzle PostgreSQL tables
npm run db:push

# Type-check TypeScript
npm run lint

# Build production frontend bundle (outputs to dist/)
npm run build
```

### 5. Run Locally
```bash
# Development server (Express + Vite middleware on port 3000)
npm run dev
```
Open `http://localhost:3000` in your browser.

---

## How to Deploy

LogicLab compiles the client into `dist/` via Vite and runs `server.ts` on `PORT` (default `3000`) to serve both `/api/*` endpoints and the built frontend bundle in production (`NODE_ENV=production`).

### Option A: Cloud Run / Container / PaaS (Render, Railway, Fly.io)
1. **Build command:**
   ```bash
   npm install && npm run build
   ```
2. **Start command:**
   ```bash
   NODE_ENV=production npm start
   ```
3. **Required runtime environment variables:**
   - `PORT=3000` (or platform-injected `PORT`)
   - `NODE_ENV=production`
   - `DATABASE_HOST`, `DATABASE_PORT`, `DATABASE_NAME`, `DATABASE_USER`, `DATABASE_PASSWORD`, `DATABASE_SSL`
   - `AI_BASE_URL`, `AI_MODEL`, `AI_SECRET`
   - `APP_URL` (your deployed HTTPS URL)

> Note: On startup, `ensureDatabaseSchema()` in `server/db.ts` automatically initializes required tables if they do not exist, or you can run `npm run db:push` in your CI/CD release step.

### Option B: Docker
```dockerfile
FROM node:20-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build
ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000
CMD ["npm", "start"]
```
