import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { and, asc, desc, eq } from 'drizzle-orm';
import {
  db,
  ensureDatabaseSchema,
  isDatabaseConfigured,
  pool,
} from './server/db.js';
import {
  hashPassword,
  optionalAuthMiddleware,
  requireAuthMiddleware,
  signAuthToken,
  verifyPassword,
  type AuthenticatedRequest,
} from './server/auth.js';
import {
  compileAndSimulate,
  parseSystemVerilogFiles,
} from './server/verilogEngine.js';
import {
  createProjectWorkspaceInDb,
  getOrInitDefaultWorkspace,
} from './server/seedWorkspace.js';
import {
  copilotMessages,
  hardwareStates,
  pinAssignments,
  projectFiles,
  projectRevisions,
  projects,
  simulationRuns,
  users,
  type FileSnapshotItem,
  type SuggestedFix,
} from './src/db/schema.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);

interface OpenAICompatibleConfig {
  endpoint: string;
  model: string;
  secret: string;
}

interface CopilotAgentResult {
  title?: string;
  message?: string;
  agentActivity?: string[];
  hasSuggestedFix?: boolean;
  shouldApplyDirectly?: boolean;
  fixTitle?: string;
  fixDescription?: string;
  fixFilePath?: string;
  fixOriginalSnippet?: string;
  fixReplacementSnippet?: string;
  fixUpdatedContent?: string;
}

function getOpenAICompatibleConfig(): OpenAICompatibleConfig | null {
  const rawBaseUrl = process.env.AI_BASE_URL?.trim() ?? '';
  const model = process.env.AI_MODEL?.trim() ?? '';
  const secret = process.env.AI_SECRET?.trim() ?? '';

  if (!rawBaseUrl || !model) return null;

  const isLocalEndpoint = /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?(\/|$)/i.test(
    rawBaseUrl
  );
  if (!secret && !isLocalEndpoint) return null;

  const normalized = rawBaseUrl.replace(/\/+$/, '');
  const endpoint = normalized.endsWith('/chat/completions')
    ? normalized
    : `${normalized}/chat/completions`;

  return { endpoint, model, secret };
}

function extractJsonPayload(rawText: string): CopilotAgentResult {
  const trimmed = rawText.trim();
  if (!trimmed) return {};

  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed;

  try {
    return JSON.parse(candidate) as CopilotAgentResult;
  } catch {
    const firstBrace = candidate.indexOf('{');
    const lastBrace = candidate.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        return JSON.parse(candidate.slice(firstBrace, lastBrace + 1)) as CopilotAgentResult;
      } catch {
        // Fallback to plain text response
      }
    }
    return {
      title: 'Design analyzed successfully.',
      message: trimmed,
      agentActivity: ['Analyzed RTL source files'],
      hasSuggestedFix: false,
      shouldApplyDirectly: false,
    };
  }
}

async function callOpenAICompatibleAgent(
  config: OpenAICompatibleConfig,
  systemInstruction: string,
  userPrompt: string
): Promise<CopilotAgentResult> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (config.secret) {
    headers.Authorization = `Bearer ${config.secret}`;
  }

  const baseBody = {
    model: config.model,
    temperature: 0.2,
    messages: [
      { role: 'system', content: systemInstruction },
      { role: 'user', content: userPrompt },
    ],
  };

  let response = await fetch(config.endpoint, {
    method: 'POST',
    headers,
    signal: AbortSignal.timeout(45000),
    body: JSON.stringify({
      ...baseBody,
      response_format: { type: 'json_object' },
    }),
  });

  if (!response.ok && response.status === 400) {
    const errBody = await response.text().catch(() => '');
    if (/response_format|json_object/i.test(errBody)) {
      response = await fetch(config.endpoint, {
        method: 'POST',
        headers,
        signal: AbortSignal.timeout(45000),
        body: JSON.stringify(baseBody),
      });
    } else {
      throw new Error(`AI service error (${response.status}): ${errBody || response.statusText}`);
    }
  }

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(`AI service error (${response.status}): ${errText || response.statusText}`);
  }

  const data = (await response.json()) as {
    choices?: Array<{
      message?: {
        content?: string | Array<{ type?: string; text?: string }>;
      };
    }>;
  };

  const rawContent = data.choices?.[0]?.message?.content;
  const textContent =
    typeof rawContent === 'string'
      ? rawContent
      : Array.isArray(rawContent)
        ? rawContent
            .map((part) => (typeof part?.text === 'string' ? part.text : ''))
            .join('')
        : '';

  return extractJsonPayload(textContent);
}

function parseClockMhz(label: string): number {
  const m = label.match(/(\d+(?:\.\d+)?)\s*(MHz|Hz)/i);
  if (!m) return 100;
  const num = Number(m[1]);
  if (m[2].toLowerCase() === 'hz') return Math.max(1, Math.round(num));
  return Math.max(1, Math.round(num));
}

async function loadFullWorkspace(projectId: number) {
  if (!db) throw new Error('Database not configured');

  const [project] = await db
    .select()
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);

  if (!project) return null;

  const [files, pins, hwList, simList, revisions, messages] = await Promise.all([
    db
      .select()
      .from(projectFiles)
      .where(eq(projectFiles.projectId, projectId))
      .orderBy(asc(projectFiles.id)),
    db
      .select()
      .from(pinAssignments)
      .where(eq(pinAssignments.projectId, projectId))
      .orderBy(asc(pinAssignments.id)),
    db
      .select()
      .from(hardwareStates)
      .where(eq(hardwareStates.projectId, projectId))
      .limit(1),
    db
      .select()
      .from(simulationRuns)
      .where(eq(simulationRuns.projectId, projectId))
      .orderBy(desc(simulationRuns.id))
      .limit(1),
    db
      .select()
      .from(projectRevisions)
      .where(eq(projectRevisions.projectId, projectId))
      .orderBy(desc(projectRevisions.id))
      .limit(20),
    db
      .select()
      .from(copilotMessages)
      .where(eq(copilotMessages.projectId, projectId))
      .orderBy(asc(copilotMessages.id)),
  ]);

  const parsed = parseSystemVerilogFiles(
    files.map((f) => ({
      path: f.path,
      folder: f.folder,
      language: f.language,
      content: f.content,
    }))
  );

  let simulationRun = simList[0] ?? null;
  let hw = hwList[0] ?? null;
  const simOut = await compileAndSimulate({
    files: files.map((f) => ({
      path: f.path,
      folder: f.folder,
      language: f.language,
      content: f.content,
    })),
    switchesMask: hw?.switchesMask ?? 0xa52c,
    buttonsMask: hw?.buttonsMask ?? 0,
    clockFreqMhz: parseClockMhz(hw?.clockSourceLabel ?? '100 MHz'),
    durationNs: simulationRun?.durationNs ?? 100,
    cursorNs: simulationRun?.cursorNs ?? 62,
    powerOn: hw?.powerOn ?? true,
  });

  if (
    hw &&
    hw.powerOn &&
    hw.isRunning &&
    simOut.compileErrors.length === 0 &&
    (hw.ledsMask !== simOut.evaluatedLedsMask || hw.sevenSegHex !== simOut.sevenSegHex)
  ) {
    const [updatedHw] = await db
      .update(hardwareStates)
      .set({
        ledsMask: simOut.evaluatedLedsMask,
        sevenSegHex: simOut.sevenSegHex,
        updatedAt: new Date(),
      })
      .where(eq(hardwareStates.id, hw.id))
      .returning();
    hw = updatedHw ?? hw;
  }

  if (
    simulationRun &&
    (simulationRun.moduleCount !== simOut.moduleCount ||
      simulationRun.cellCount !== simOut.cellCount ||
      !simulationRun.netlistNodes?.[0]?.pins ||
      !simulationRun.netlistEdges?.[0]?.fromPin ||
      JSON.stringify(simulationRun.netlistNodes) !== JSON.stringify(simOut.netlistNodes) ||
      JSON.stringify(simulationRun.waveformData) !== JSON.stringify(simOut.waveformData))
  ) {
    const [updated] = await db
      .update(simulationRuns)
      .set({
        moduleCount: simOut.moduleCount,
        cellCount: simOut.cellCount,
        waveformData: simOut.waveformData,
        testbenchResults: simOut.testbenchResults,
        netlistNodes: simOut.netlistNodes,
        netlistEdges: simOut.netlistEdges,
        placedCells: simOut.placedCells,
        updatedAt: new Date(),
      })
      .where(eq(simulationRuns.id, simulationRun.id))
      .returning();
    simulationRun = updated ?? simulationRun;
  }

  const projectList = project.userId
    ? await db
        .select()
        .from(projects)
        .where(eq(projects.userId, project.userId))
        .orderBy(desc(projects.updatedAt))
    : [project];

  return {
    project,
    projects: projectList,
    files,
    pins,
    hardwareState: hw,
    simulationRun,
    revisions,
    copilotMessages: messages,
    parsedModules: parsed.modules,
    compileErrors: simOut.compileErrors,
    ledTelemetry: simOut.ledTelemetry,
  };
}

async function canAccessProject(
  projectId: number,
  user: AuthenticatedRequest['user'],
  shareSlug?: string
) {
  if (!db) return { allowed: false, project: null, reason: 'DB not configured' };
  const [project] = await db
    .select()
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);

  if (!project) {
    return { allowed: false, project: null, reason: 'Project not found' };
  }
  if (project.isDefaultWorkspace && project.userId === null) {
    return { allowed: true, project };
  }
  if (shareSlug && project.shareSlug === shareSlug) {
    return { allowed: true, project };
  }
  if (user && project.userId === user.userId) {
    return { allowed: true, project };
  }
  return { allowed: false, project, reason: 'Unauthorized access to project' };
}

async function main() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });
  app.use(express.json({ limit: '2mb' }));

  // Verify DB readiness middleware for /api/* except /api/health
  const requireDb = async (
    _req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    if (!isDatabaseConfigured() || !db) {
      res.status(503).json({
        error:
          'PostgreSQL database is not configured. Please add DATABASE_HOST, DATABASE_PORT, DATABASE_NAME, DATABASE_USER, and DATABASE_PASSWORD in Settings > Secrets.',
        code: 'DB_NOT_CONFIGURED',
      });
      return;
    }
    try {
      await ensureDatabaseSchema();
      next();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Database connection error';
      res.status(503).json({
        error: `PostgreSQL connection error: ${msg}`,
        code: 'DB_CONNECTION_FAILED',
      });
    }
  };

  // Health check
  app.get('/api/health', async (_req, res) => {
    if (!isDatabaseConfigured() || !pool) {
      res.json({
        ok: true,
        dbConfigured: false,
        dbConnected: false,
        message: 'DATABASE_HOST / DATABASE_USER / DATABASE_PASSWORD missing in environment',
      });
      return;
    }
    try {
      await ensureDatabaseSchema();
      await pool.query('SELECT 1');
      res.json({ ok: true, dbConfigured: true, dbConnected: true });
    } catch (err) {
      res.status(503).json({
        ok: false,
        dbConfigured: true,
        dbConnected: false,
        error: err instanceof Error ? err.message : 'Connection failed',
      });
    }
  });

  // Auth: Register
  app.post('/api/auth/register', requireDb, async (req, res) => {
    try {
      const email = String(req.body?.email ?? '').trim().toLowerCase();
      const name = String(req.body?.name ?? '').trim();
      const password = String(req.body?.password ?? '');

      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        res.status(400).json({ error: 'Valid email address is required.' });
        return;
      }
      if (!name || name.length < 2) {
        res.status(400).json({ error: 'Display name must be at least 2 characters.' });
        return;
      }
      if (password.length < 8) {
        res.status(400).json({ error: 'Password must be at least 8 characters.' });
        return;
      }

      const existing = await db!
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, email))
        .limit(1);

      if (existing.length > 0) {
        res.status(409).json({ error: 'An account with this email already exists.' });
        return;
      }

      const passwordHash = hashPassword(password);
      const [user] = await db!
        .insert(users)
        .values({
          email,
          name,
          passwordHash,
          role: 'engineer',
        })
        .returning({
          id: users.id,
          email: users.email,
          name: users.name,
          role: users.role,
          createdAt: users.createdAt,
        });

      // Provision user's own BLINK_UART FPGA workspace in PostgreSQL
      const project = await createProjectWorkspaceInDb({
        userId: user.id,
        name: 'BLINK_UART',
        isDefaultWorkspace: false,
      });

      const token = signAuthToken(user);
      res.status(201).json({ token, user, defaultProjectId: project.id });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Registration failed',
      });
    }
  });

  // Auth: Login
  app.post('/api/auth/login', requireDb, async (req, res) => {
    try {
      const email = String(req.body?.email ?? '').trim().toLowerCase();
      const password = String(req.body?.password ?? '');

      if (!email || !password) {
        res.status(400).json({ error: 'Email and password are required.' });
        return;
      }

      const [user] = await db!
        .select()
        .from(users)
        .where(eq(users.email, email))
        .limit(1);

      if (!user || !verifyPassword(password, user.passwordHash)) {
        res.status(401).json({ error: 'Invalid email or password.' });
        return;
      }

      const token = signAuthToken({
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
      });

      res.json({
        token,
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          role: user.role,
          createdAt: user.createdAt,
        },
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Login failed',
      });
    }
  });

  // Auth: Current user + projects
  app.get('/api/auth/me', requireDb, requireAuthMiddleware, async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.user!.userId;
      const [user] = await db!
        .select({
          id: users.id,
          email: users.email,
          name: users.name,
          role: users.role,
          createdAt: users.createdAt,
        })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);

      if (!user) {
        res.status(401).json({ error: 'User not found' });
        return;
      }

      const userProjects = await db!
        .select()
        .from(projects)
        .where(eq(projects.userId, userId))
        .orderBy(desc(projects.updatedAt));

      res.json({ user, projects: userProjects });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load profile',
      });
    }
  });

  // Workspace bootstrap / fetch
  app.get('/api/workspace', requireDb, optionalAuthMiddleware, async (req: AuthenticatedRequest, res) => {
    try {
      const shareSlug = typeof req.query.share === 'string' ? req.query.share.trim() : '';
      const requestedProjectId = req.query.projectId ? Number(req.query.projectId) : null;

      let targetProjectId: number | null = null;

      if (shareSlug) {
        const [shared] = await db!
          .select()
          .from(projects)
          .where(eq(projects.shareSlug, shareSlug))
          .limit(1);
        if (!shared) {
          res.status(404).json({ error: 'Shared workspace not found.' });
          return;
        }
        targetProjectId = shared.id;
      } else if (requestedProjectId && Number.isFinite(requestedProjectId)) {
        const access = await canAccessProject(requestedProjectId, req.user);
        if (!access.allowed || !access.project) {
          res.status(403).json({ error: access.reason ?? 'Forbidden' });
          return;
        }
        targetProjectId = access.project.id;
      } else if (req.user) {
        const userProjects = await db!
          .select()
          .from(projects)
          .where(eq(projects.userId, req.user.userId))
          .orderBy(desc(projects.updatedAt))
          .limit(1);

        if (userProjects.length > 0) {
          targetProjectId = userProjects[0].id;
        } else {
          const created = await createProjectWorkspaceInDb({
            userId: req.user.userId,
            name: 'BLINK_UART',
            isDefaultWorkspace: false,
          });
          targetProjectId = created.id;
        }
      } else {
        const def = await getOrInitDefaultWorkspace();
        targetProjectId = def.id;
      }

      const workspace = await loadFullWorkspace(targetProjectId);
      if (!workspace) {
        res.status(404).json({ error: 'Workspace not found.' });
        return;
      }

      // Include list of accessible user projects if authenticated
      let projectList = [workspace.project];
      if (req.user) {
        projectList = await db!
          .select()
          .from(projects)
          .where(eq(projects.userId, req.user.userId))
          .orderBy(desc(projects.updatedAt));
      }

      res.json({ ...workspace, projects: projectList });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load workspace',
      });
    }
  });

  // Create new project (authenticated)
  app.post('/api/projects', requireDb, requireAuthMiddleware, async (req: AuthenticatedRequest, res) => {
    try {
      const name = String(req.body?.name ?? '').trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_') || 'FPGA_PROJECT';
      const project = await createProjectWorkspaceInDb({
        userId: req.user!.userId,
        name,
        isDefaultWorkspace: false,
      });
      const workspace = await loadFullWorkspace(project.id);
      res.status(201).json(workspace);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to create project',
      });
    }
  });

  // Save & compile a project file
  app.put(
    '/api/projects/:id/files/:fileId',
    requireDb,
    optionalAuthMiddleware,
    async (req: AuthenticatedRequest, res) => {
      try {
        const projectId = Number(req.params.id);
        const fileId = Number(req.params.fileId);
        const content = typeof req.body?.content === 'string' ? req.body.content : null;
        const summary =
          typeof req.body?.summary === 'string' && req.body.summary.trim()
            ? req.body.summary.trim()
            : 'Updated RTL source';
        const appliedMessageId =
          typeof req.body?.appliedMessageId === 'number' &&
          Number.isFinite(req.body.appliedMessageId)
            ? req.body.appliedMessageId
            : null;

        if (!Number.isFinite(projectId) || !Number.isFinite(fileId) || content === null) {
          res.status(400).json({ error: 'Invalid file update payload.' });
          return;
        }

        const access = await canAccessProject(projectId, req.user);
        if (!access.allowed || !access.project) {
          res.status(403).json({ error: access.reason ?? 'Forbidden' });
          return;
        }

        await db!
          .update(projectFiles)
          .set({ content, updatedAt: new Date() })
          .where(eq(projectFiles.id, fileId));

        await db!
          .update(projects)
          .set({ updatedAt: new Date() })
          .where(eq(projects.id, projectId));

        if (appliedMessageId !== null) {
          const [msg] = await db!
            .select()
            .from(copilotMessages)
            .where(eq(copilotMessages.id, appliedMessageId))
            .limit(1);
          if (msg && msg.projectId === projectId && msg.suggestedFix) {
            await db!
              .update(copilotMessages)
              .set({
                suggestedFix: {
                  ...msg.suggestedFix,
                  applied: true,
                },
              })
              .where(eq(copilotMessages.id, msg.id));
          }
        }

        const files = await db!
          .select()
          .from(projectFiles)
          .where(eq(projectFiles.projectId, projectId))
          .orderBy(asc(projectFiles.id));

        const snapshot: FileSnapshotItem[] = files.map((f) => ({
          path: f.path,
          folder: f.folder,
          language: f.language,
          content: f.content,
        }));

        await db!.insert(projectRevisions).values({
          projectId,
          userId: req.user?.userId ?? null,
          summary,
          filesSnapshot: snapshot,
        });

        const [hw] = await db!
          .select()
          .from(hardwareStates)
          .where(eq(hardwareStates.projectId, projectId))
          .limit(1);

        const [prevSim] = await db!
          .select()
          .from(simulationRuns)
          .where(eq(simulationRuns.projectId, projectId))
          .orderBy(desc(simulationRuns.id))
          .limit(1);

        const simOut = await compileAndSimulate({
          files: snapshot,
          switchesMask: hw?.switchesMask ?? 0xa52c,
          buttonsMask: hw?.buttonsMask ?? 0,
          clockFreqMhz: parseClockMhz(hw?.clockSourceLabel ?? '100 MHz'),
          durationNs: prevSim?.durationNs ?? 100,
          cursorNs: prevSim?.cursorNs ?? 62,
          powerOn: hw?.powerOn ?? true,
        });

        if (hw) {
          await db!
            .update(hardwareStates)
            .set({
              ledsMask: simOut.evaluatedLedsMask,
              sevenSegHex: simOut.sevenSegHex,
              updatedAt: new Date(),
            })
            .where(eq(hardwareStates.id, hw.id));
        }

        if (prevSim) {
          await db!
            .update(simulationRuns)
            .set({
              moduleCount: simOut.moduleCount,
              cellCount: simOut.cellCount,
              status: hw?.isRunning === false ? 'PAUSED' : 'LIVE',
              waveformData: simOut.waveformData,
              testbenchResults: simOut.testbenchResults,
              netlistNodes: simOut.netlistNodes,
              netlistEdges: simOut.netlistEdges,
              placedCells: simOut.placedCells,
              updatedAt: new Date(),
            })
            .where(eq(simulationRuns.id, prevSim.id));
        }

        const workspace = await loadFullWorkspace(projectId);
        res.json(workspace);
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to save file',
        });
      }
    }
  );

  // Add new file to project
  app.post(
    '/api/projects/:id/files',
    requireDb,
    optionalAuthMiddleware,
    async (req: AuthenticatedRequest, res) => {
      try {
        const projectId = Number(req.params.id);
        const rawPath = String(req.body?.path ?? '')
          .trim()
          .replace(/\\/g, '/')
          .replace(/^\.\//, '')
          .replace(/^\/+/, '');
        const folder = String(req.body?.folder ?? 'src').trim();
        const language = String(req.body?.language ?? 'SystemVerilog').trim();
        const content = String(req.body?.content ?? '');

        if (
          !Number.isFinite(projectId) ||
          !rawPath ||
          rawPath.includes('..') ||
          !/^[a-zA-Z0-9_./-]+$/.test(rawPath)
        ) {
          res.status(400).json({ error: 'Valid relative file path is required.' });
          return;
        }

        const access = await canAccessProject(projectId, req.user);
        if (!access.allowed) {
          res.status(403).json({ error: access.reason ?? 'Forbidden' });
          return;
        }

        const existingFile = await db!
          .select({ id: projectFiles.id })
          .from(projectFiles)
          .where(and(eq(projectFiles.projectId, projectId), eq(projectFiles.path, rawPath)))
          .limit(1);

        if (existingFile.length > 0) {
          res.status(409).json({ error: `File "${rawPath}" already exists in project.` });
          return;
        }

        await db!.insert(projectFiles).values({
          projectId,
          path: rawPath,
          folder: ['src', 'testbench', 'constraints'].includes(folder) ? folder : 'src',
          language,
          content,
        });

        const files = await db!
          .select()
          .from(projectFiles)
          .where(eq(projectFiles.projectId, projectId))
          .orderBy(asc(projectFiles.id));

        const snapshot: FileSnapshotItem[] = files.map((f) => ({
          path: f.path,
          folder: f.folder,
          language: f.language,
          content: f.content,
        }));

        await db!.insert(projectRevisions).values({
          projectId,
          userId: req.user?.userId ?? null,
          summary: `Added ${rawPath}`,
          filesSnapshot: snapshot,
        });

        const [hw] = await db!
          .select()
          .from(hardwareStates)
          .where(eq(hardwareStates.projectId, projectId))
          .limit(1);
        const [prevSim] = await db!
          .select()
          .from(simulationRuns)
          .where(eq(simulationRuns.projectId, projectId))
          .orderBy(desc(simulationRuns.id))
          .limit(1);

        const simOut = await compileAndSimulate({
          files: snapshot,
          switchesMask: hw?.switchesMask ?? 0xa52c,
          buttonsMask: hw?.buttonsMask ?? 0,
          clockFreqMhz: parseClockMhz(hw?.clockSourceLabel ?? '100 MHz'),
          durationNs: prevSim?.durationNs ?? 100,
          cursorNs: prevSim?.cursorNs ?? 62,
          powerOn: hw?.powerOn ?? true,
        });

        if (prevSim) {
          await db!
            .update(simulationRuns)
            .set({
              moduleCount: simOut.moduleCount,
              cellCount: simOut.cellCount,
              waveformData: simOut.waveformData,
              testbenchResults: simOut.testbenchResults,
              netlistNodes: simOut.netlistNodes,
              netlistEdges: simOut.netlistEdges,
              placedCells: simOut.placedCells,
              updatedAt: new Date(),
            })
            .where(eq(simulationRuns.id, prevSim.id));
        }

        const workspace = await loadFullWorkspace(projectId);
        res.status(201).json(workspace);
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to create file',
        });
      }
    }
  );

  // Update hardware board state (switches, buttons, clock source, power, run/stop, reset)
  app.put(
    '/api/projects/:id/hardware',
    requireDb,
    optionalAuthMiddleware,
    async (req: AuthenticatedRequest, res) => {
      try {
        const projectId = Number(req.params.id);
        if (!Number.isFinite(projectId)) {
          res.status(400).json({ error: 'Invalid project ID' });
          return;
        }

        const access = await canAccessProject(projectId, req.user);
        if (!access.allowed) {
          res.status(403).json({ error: access.reason ?? 'Forbidden' });
          return;
        }

        const [hw] = await db!
          .select()
          .from(hardwareStates)
          .where(eq(hardwareStates.projectId, projectId))
          .limit(1);

        if (!hw) {
          res.status(404).json({ error: 'Hardware state not found' });
          return;
        }

        const reset = Boolean(req.body?.reset);
        const switchesMask = reset
          ? 0
          : typeof req.body?.switchesMask === 'number'
            ? req.body.switchesMask & 0xffff
            : hw.switchesMask;
        const buttonsMask = reset
          ? 0
          : typeof req.body?.buttonsMask === 'number'
            ? req.body.buttonsMask & 0x3f
            : hw.buttonsMask;
        const clockSourceLabel =
          typeof req.body?.clockSourceLabel === 'string'
            ? req.body.clockSourceLabel
            : hw.clockSourceLabel;
        const isRunning =
          typeof req.body?.isRunning === 'boolean' ? req.body.isRunning : hw.isRunning;
        const powerOn =
          typeof req.body?.powerOn === 'boolean' ? req.body.powerOn : hw.powerOn;

        const files = await db!
          .select()
          .from(projectFiles)
          .where(eq(projectFiles.projectId, projectId))
          .orderBy(asc(projectFiles.id));

        const [prevSim] = await db!
          .select()
          .from(simulationRuns)
          .where(eq(simulationRuns.projectId, projectId))
          .orderBy(desc(simulationRuns.id))
          .limit(1);

        const simOut = await compileAndSimulate({
          files: files.map((f) => ({
            path: f.path,
            folder: f.folder,
            language: f.language,
            content: f.content,
          })),
          switchesMask,
          buttonsMask,
          clockFreqMhz: parseClockMhz(clockSourceLabel),
          durationNs: prevSim?.durationNs ?? 100,
          cursorNs: prevSim?.cursorNs ?? 62,
          powerOn,
        });

        const [updatedHw] = await db!
          .update(hardwareStates)
          .set({
            switchesMask,
            buttonsMask,
            ledsMask: !powerOn ? 0 : isRunning ? simOut.evaluatedLedsMask : hw.ledsMask,
            sevenSegHex: !powerOn ? '    ' : isRunning ? simOut.sevenSegHex : hw.sevenSegHex,
            clockSourceLabel,
            isRunning,
            powerOn,
            updatedAt: new Date(),
          })
          .where(eq(hardwareStates.id, hw.id))
          .returning();

        let updatedSim = prevSim;
        if (prevSim) {
          const [s] = await db!
            .update(simulationRuns)
            .set({
              moduleCount: simOut.moduleCount,
              cellCount: simOut.cellCount,
              status: isRunning ? 'LIVE' : 'STOPPED',
              waveformData: simOut.waveformData,
              testbenchResults: simOut.testbenchResults,
              netlistNodes: simOut.netlistNodes,
              netlistEdges: simOut.netlistEdges,
              placedCells: simOut.placedCells,
              updatedAt: new Date(),
            })
            .where(eq(simulationRuns.id, prevSim.id))
            .returning();
          updatedSim = s;
        }

        res.json({
          hardwareState: updatedHw,
          simulationRun: updatedSim,
          compileErrors: simOut.compileErrors,
          ledTelemetry: simOut.ledTelemetry,
        });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to update hardware state',
        });
      }
    }
  );

  // Update simulation cursor / zoom / duration
  app.put(
    '/api/projects/:id/simulation',
    requireDb,
    optionalAuthMiddleware,
    async (req: AuthenticatedRequest, res) => {
      try {
        const projectId = Number(req.params.id);
        if (!Number.isFinite(projectId)) {
          res.status(400).json({ error: 'Invalid project ID' });
          return;
        }

        const access = await canAccessProject(projectId, req.user);
        if (!access.allowed) {
          res.status(403).json({ error: access.reason ?? 'Forbidden' });
          return;
        }

        const [prevSim] = await db!
          .select()
          .from(simulationRuns)
          .where(eq(simulationRuns.projectId, projectId))
          .orderBy(desc(simulationRuns.id))
          .limit(1);

        if (!prevSim) {
          res.status(404).json({ error: 'Simulation run not found' });
          return;
        }

        const cursorNs =
          typeof req.body?.cursorNs === 'number'
            ? Math.max(0, Math.min(500, Math.round(req.body.cursorNs)))
            : prevSim.cursorNs;
        const nsPerDiv =
          typeof req.body?.nsPerDiv === 'number'
            ? Math.max(2, Math.min(50, Math.round(req.body.nsPerDiv)))
            : prevSim.nsPerDiv;
        const durationNs =
          typeof req.body?.durationNs === 'number'
            ? Math.max(40, Math.min(500, Math.round(req.body.durationNs)))
            : prevSim.durationNs;

        let waveformData = prevSim.waveformData;
        let testbenchResults = prevSim.testbenchResults;

        if (durationNs !== prevSim.durationNs || req.body?.rerun) {
          const files = await db!
            .select()
            .from(projectFiles)
            .where(eq(projectFiles.projectId, projectId));
          const [hw] = await db!
            .select()
            .from(hardwareStates)
            .where(eq(hardwareStates.projectId, projectId))
            .limit(1);
          const simOut = await compileAndSimulate({
            files: files.map((f) => ({
              path: f.path,
              folder: f.folder,
              language: f.language,
              content: f.content,
            })),
            switchesMask: hw?.switchesMask ?? 0xa52c,
            buttonsMask: hw?.buttonsMask ?? 0,
            clockFreqMhz: parseClockMhz(hw?.clockSourceLabel ?? '100 MHz'),
            durationNs,
            cursorNs,
            powerOn: hw?.powerOn ?? true,
          });
          waveformData = simOut.waveformData;
          testbenchResults = simOut.testbenchResults;
        }

        const [updated] = await db!
          .update(simulationRuns)
          .set({
            cursorNs,
            nsPerDiv,
            durationNs,
            waveformData,
            testbenchResults,
            updatedAt: new Date(),
          })
          .where(eq(simulationRuns.id, prevSim.id))
          .returning();

        res.json({ simulationRun: updated });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to update simulation',
        });
      }
    }
  );

  // Update pin assignments
  app.put(
    '/api/projects/:id/pins',
    requireDb,
    optionalAuthMiddleware,
    async (req: AuthenticatedRequest, res) => {
      try {
        const projectId = Number(req.params.id);
        const pinsInput = Array.isArray(req.body?.pins) ? req.body.pins : null;
        if (!Number.isFinite(projectId) || !pinsInput || pinsInput.length === 0) {
          res.status(400).json({ error: 'At least one valid pin assignment is required.' });
          return;
        }

        const access = await canAccessProject(projectId, req.user);
        if (!access.allowed) {
          res.status(403).json({ error: access.reason ?? 'Forbidden' });
          return;
        }

        const rows = (pinsInput as Record<string, unknown>[])
          .map((p) => ({
            projectId,
            signalName: String(p.signalName ?? '').trim(),
            pinCode: String(p.pinCode ?? '').trim(),
            boardPort: String(p.boardPort ?? '').trim(),
            direction: ['input', 'output', 'inout'].includes(String(p.direction ?? '').trim())
              ? String(p.direction).trim()
              : 'input',
            width: Math.max(1, Math.min(64, Number(p.width ?? 1) || 1)),
          }))
          .filter((r) => r.signalName.length > 0 && r.pinCode.length > 0);

        if (rows.length === 0) {
          res.status(400).json({ error: 'Pin assignments must include signalName and pinCode.' });
          return;
        }

        await db!.delete(pinAssignments).where(eq(pinAssignments.projectId, projectId));
        const inserted = await db!.insert(pinAssignments).values(rows).returning();
        res.json({ pins: inserted });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to update pin assignments',
        });
      }
    }
  );

  // Restore revision snapshot
  app.post(
    '/api/projects/:id/revisions/:revId/restore',
    requireDb,
    optionalAuthMiddleware,
    async (req: AuthenticatedRequest, res) => {
      try {
        const projectId = Number(req.params.id);
        const revId = Number(req.params.revId);
        if (!Number.isFinite(projectId) || !Number.isFinite(revId)) {
          res.status(400).json({ error: 'Invalid revision ID' });
          return;
        }

        const access = await canAccessProject(projectId, req.user);
        if (!access.allowed) {
          res.status(403).json({ error: access.reason ?? 'Forbidden' });
          return;
        }

        const [rev] = await db!
          .select()
          .from(projectRevisions)
          .where(eq(projectRevisions.id, revId))
          .limit(1);

        if (!rev || rev.projectId !== projectId) {
          res.status(404).json({ error: 'Revision not found' });
          return;
        }

        await db!.delete(projectFiles).where(eq(projectFiles.projectId, projectId));
        await db!.insert(projectFiles).values(
          rev.filesSnapshot.map((f) => ({
            projectId,
            path: f.path,
            folder: f.folder,
            language: f.language,
            content: f.content,
          }))
        );

        await db!.insert(projectRevisions).values({
          projectId,
          userId: req.user?.userId ?? null,
          summary: `Restored snapshot: ${rev.summary}`,
          filesSnapshot: rev.filesSnapshot,
        });

        const [hw] = await db!
          .select()
          .from(hardwareStates)
          .where(eq(hardwareStates.projectId, projectId))
          .limit(1);
        const [prevSim] = await db!
          .select()
          .from(simulationRuns)
          .where(eq(simulationRuns.projectId, projectId))
          .orderBy(desc(simulationRuns.id))
          .limit(1);

        const simOut = await compileAndSimulate({
          files: rev.filesSnapshot,
          switchesMask: hw?.switchesMask ?? 0xa52c,
          buttonsMask: hw?.buttonsMask ?? 0,
          clockFreqMhz: parseClockMhz(hw?.clockSourceLabel ?? '100 MHz'),
          durationNs: prevSim?.durationNs ?? 100,
          cursorNs: prevSim?.cursorNs ?? 62,
          powerOn: hw?.powerOn ?? true,
        });

        if (hw) {
          await db!
            .update(hardwareStates)
            .set({
              ledsMask: simOut.evaluatedLedsMask,
              sevenSegHex: simOut.sevenSegHex,
              updatedAt: new Date(),
            })
            .where(eq(hardwareStates.id, hw.id));
        }

        if (prevSim) {
          await db!
            .update(simulationRuns)
            .set({
              moduleCount: simOut.moduleCount,
              cellCount: simOut.cellCount,
              waveformData: simOut.waveformData,
              testbenchResults: simOut.testbenchResults,
              netlistNodes: simOut.netlistNodes,
              netlistEdges: simOut.netlistEdges,
              placedCells: simOut.placedCells,
              updatedAt: new Date(),
            })
            .where(eq(simulationRuns.id, prevSim.id));
        }

        const workspace = await loadFullWorkspace(projectId);
        res.json(workspace);
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to restore revision',
        });
      }
    }
  );

  // Logic Copilot (Gemini API + PostgreSQL persistence)
  app.post(
    '/api/projects/:id/copilot',
    requireDb,
    optionalAuthMiddleware,
    async (req: AuthenticatedRequest, res) => {
      try {
        const projectId = Number(req.params.id);
        const promptText = String(req.body?.prompt ?? '').trim();
        const activeFilePath = String(req.body?.activeFilePath ?? 'src/top_module.sv');
        const activeFileContent =
          typeof req.body?.activeFileContent === 'string'
            ? req.body.activeFileContent
            : null;

        if (!Number.isFinite(projectId) || !promptText) {
          res.status(400).json({ error: 'Prompt message is required.' });
          return;
        }

        const access = await canAccessProject(projectId, req.user);
        if (!access.allowed) {
          res.status(403).json({ error: access.reason ?? 'Forbidden' });
          return;
        }

        const aiConfig = getOpenAICompatibleConfig();
        if (!aiConfig) {
          res.status(503).json({
            error:
              'AI_BASE_URL, AI_MODEL, and AI_SECRET are not configured in Settings > Secrets.',
          });
          return;
        }

        // Persist user message in PostgreSQL
        await db!.insert(copilotMessages).values({
          projectId,
          userId: req.user?.userId ?? null,
          role: 'user',
          content: promptText,
        });

        const files = await db!
          .select()
          .from(projectFiles)
          .where(eq(projectFiles.projectId, projectId))
          .orderBy(asc(projectFiles.id));

        const [hw] = await db!
          .select()
          .from(hardwareStates)
          .where(eq(hardwareStates.projectId, projectId))
          .limit(1);

        const codeContext = files
          .map((f) => {
            const contentToUse =
              activeFileContent !== null && f.path === activeFilePath
                ? activeFileContent
                : f.content;
            return `--- ${f.path} ---\n${contentToUse}`;
          })
          .join('\n\n');

        const systemInstruction = `You are Logic Copilot, an autonomous FPGA & SystemVerilog engineering agent embedded inside LogicLab (targeting Digilent Nexys 4 DDR Xilinx Artix-7 XC7A100T).
Analyze the user's actual SystemVerilog source files and hardware state.
Keep answers concise, precise, and technical (2-4 sentences).
You MUST reply ONLY with a valid JSON object matching this exact schema (no markdown outside JSON):
{
  "title": "Short 3-6 word summary headline",
  "message": "Concise technical response grounded in the RTL files",
  "agentActivity": ["2-3 short completed verification steps"],
  "hasSuggestedFix": boolean,
  "shouldApplyDirectly": boolean,
  "fixTitle": "Short title of the code change (when hasSuggestedFix is true)",
  "fixDescription": "Short explanation of the change",
  "fixFilePath": "Exact existing project file path such as ${activeFilePath}",
  "fixOriginalSnippet": "Original lines changed",
  "fixReplacementSnippet": "New replacement lines",
  "fixUpdatedContent": "COMPLETE, valid, ready-to-compile contents of the entire target file (never omit lines or use ... placeholders)"
}
Whenever the user asks to modify, fix, add, implement, refactor, invert, connect, or update code (e.g. "Fix timing", "Add UART", "ubah led", "add reset", "update code", "SW0 ON -> D0 ON"):
- Set hasSuggestedFix to true
- Set shouldApplyDirectly to true so LogicLab immediately writes the updated code and recompiles the simulation
- Set fixFilePath to the exact project file path (such as "${activeFilePath}", "src/top_module.sv", "src/uart_rx.sv", "src/clock_div.sv", "testbench/top_module_tb.sv", or "constraints/arty_a7.xdc")
- Provide the COMPLETE file content in fixUpdatedContent.
- IMPORTANT: When replacing or redefining LED/board behavior (e.g., direct switch-to-LED mapping like "SW0 ON -> D0 ON, SW0 OFF -> D0 OFF", or PWM dimming), REPLACE the previous LED driver completely and REMOVE obsolete clock-divider/counter logic (such as unused \`counter\`, \`slow_clk\`, or old \`always_ff\` blocks driving \`led\`) unless the user explicitly asks to keep blinking/counting/timing behavior. Never leave an \`always_ff\` counter driving \`led\` alongside an \`assign led = ...\`.
- For direct switch-to-LED mappings (e.g., SW0 controls LD0/D0), use pure combinational \`assign led = ...\` (e.g., \`assign led = {{(WIDTH-1){1'b0}}, sw[0]};\` or \`assign led[0] = sw[0]; assign led[MSB:1] = '0;\` matching the port width) with no \`counter\` or \`slow_clk\`.
- For LED dimming / PWM requests, drive the PWM comparator using the fast system clock (always_ff @(posedge clk or negedge rst_n)) with an 8-bit pwm_cnt compared against sw[7:0], rather than slow_clk, and remove unused \`slow_clk\` / 27-bit counter logic.
Only set shouldApplyDirectly to false if the user is strictly asking a read-only question/explanation without requesting any code change.`;

        const userPrompt = `Active file: ${activeFilePath}
Hardware state: switches=16'h${(hw?.switchesMask ?? 0).toString(16).toUpperCase().padStart(4, '0')}, leds=16'h${(hw?.ledsMask ?? 0).toString(16).toUpperCase().padStart(4, '0')}, clock=${hw?.clockSourceLabel ?? '100 MHz'}

Project Files:
${codeContext}

User Request: ${promptText}`;

        const parsed = await callOpenAICompatibleAgent(
          aiConfig,
          systemInstruction,
          userPrompt
        );

        let suggestedFix: SuggestedFix | null = null;
        let appliedFilePath: string | null = null;
        let agentActivity = parsed.agentActivity ?? [
          `Compiled ${files.length} design sources`,
          'Evaluated timing & reset paths',
        ];

        if (parsed.hasSuggestedFix && parsed.fixFilePath && parsed.fixUpdatedContent) {
          const cleanReqPath = parsed.fixFilePath.trim().replace(/^\.\//, '').replace(/^\/+/, '');
          const reqBase = cleanReqPath.split('/').pop() ?? cleanReqPath;
          const matchedFile =
            files.find((f) => f.path === cleanReqPath) ??
            files.find((f) => f.path.split('/').pop() === reqBase) ??
            files.find((f) => f.path === activeFilePath) ??
            null;

          const resolvedPath = matchedFile?.path ?? cleanReqPath;
          const nextContent = parsed.fixUpdatedContent.trimEnd();
          const isXdc = resolvedPath.endsWith('.xdc');
          const looksComplete =
            nextContent.length > 15 &&
            (isXdc || (/\bmodule\b/.test(nextContent) && /\bendmodule\b/.test(nextContent)));

          if (looksComplete) {
            const shouldApply = Boolean(parsed.shouldApplyDirectly);

            if (shouldApply) {
              if (matchedFile) {
                await db!
                  .update(projectFiles)
                  .set({ content: nextContent, updatedAt: new Date() })
                  .where(eq(projectFiles.id, matchedFile.id));
              } else {
                const folder = resolvedPath.startsWith('testbench/')
                  ? 'testbench'
                  : resolvedPath.startsWith('constraints/')
                    ? 'constraints'
                    : 'src';
                await db!.insert(projectFiles).values({
                  projectId,
                  path: resolvedPath,
                  folder,
                  language: isXdc ? 'XDC' : 'SystemVerilog',
                  content: nextContent,
                });
              }

              await db!
                .update(projects)
                .set({ updatedAt: new Date() })
                .where(eq(projects.id, projectId));

              const updatedFiles = await db!
                .select()
                .from(projectFiles)
                .where(eq(projectFiles.projectId, projectId))
                .orderBy(asc(projectFiles.id));

              const snapshot: FileSnapshotItem[] = updatedFiles.map((f) => ({
                path: f.path,
                folder: f.folder,
                language: f.language,
                content: f.content,
              }));

              await db!.insert(projectRevisions).values({
                projectId,
                userId: req.user?.userId ?? null,
                summary: `Logic Copilot: ${parsed.fixTitle ?? `Updated ${resolvedPath}`}`,
                filesSnapshot: snapshot,
              });

              const [prevSim] = await db!
                .select()
                .from(simulationRuns)
                .where(eq(simulationRuns.projectId, projectId))
                .orderBy(desc(simulationRuns.id))
                .limit(1);

              const simOut = await compileAndSimulate({
                files: snapshot,
                switchesMask: hw?.switchesMask ?? 0xa52c,
                buttonsMask: hw?.buttonsMask ?? 0,
                clockFreqMhz: parseClockMhz(hw?.clockSourceLabel ?? '100 MHz'),
                durationNs: prevSim?.durationNs ?? 100,
                cursorNs: prevSim?.cursorNs ?? 62,
                powerOn: hw?.powerOn ?? true,
              });

              if (hw) {
                await db!
                  .update(hardwareStates)
                  .set({
                    ledsMask: simOut.evaluatedLedsMask,
                    sevenSegHex: simOut.sevenSegHex,
                    updatedAt: new Date(),
                  })
                  .where(eq(hardwareStates.id, hw.id));
              }

              if (prevSim) {
                await db!
                  .update(simulationRuns)
                  .set({
                    moduleCount: simOut.moduleCount,
                    cellCount: simOut.cellCount,
                    status: hw?.isRunning === false ? 'PAUSED' : 'LIVE',
                    waveformData: simOut.waveformData,
                    testbenchResults: simOut.testbenchResults,
                    netlistNodes: simOut.netlistNodes,
                    netlistEdges: simOut.netlistEdges,
                    placedCells: simOut.placedCells,
                    updatedAt: new Date(),
                  })
                  .where(eq(simulationRuns.id, prevSim.id));
              }

              appliedFilePath = resolvedPath;
              agentActivity = [
                `Updated ${resolvedPath}`,
                `Recompiled ${snapshot.length} sources (${simOut.cellCount} cells)`,
                ...agentActivity.slice(0, 2),
              ];
            }

            suggestedFix = {
              title: parsed.fixTitle ?? 'Updated RTL design',
              description: parsed.fixDescription ?? '',
              filePath: resolvedPath,
              originalSnippet: parsed.fixOriginalSnippet ?? '',
              replacementSnippet: parsed.fixReplacementSnippet ?? '',
              updatedContent: nextContent,
              applied: shouldApply,
            };
          }
        }

        await db!.insert(copilotMessages).values({
          projectId,
          userId: req.user?.userId ?? null,
          role: 'assistant',
          title: parsed.title ?? 'Design analyzed successfully.',
          content: parsed.message ?? 'Analysis completed.',
          suggestedFix,
          agentActivity,
        });

        const updatedMessages = await db!
          .select()
          .from(copilotMessages)
          .where(eq(copilotMessages.projectId, projectId))
          .orderBy(asc(copilotMessages.id));

        const updatedWorkspace = appliedFilePath
          ? await loadFullWorkspace(projectId)
          : null;

        res.json({
          copilotMessages: updatedMessages,
          appliedFilePath,
          workspace: updatedWorkspace,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Copilot request failed';
        res.status(502).json({ error: msg });
      }
    }
  );

  // Reset Logic Copilot thread
  app.delete(
    '/api/projects/:id/copilot',
    requireDb,
    optionalAuthMiddleware,
    async (req: AuthenticatedRequest, res) => {
      try {
        const projectId = Number(req.params.id);
        if (!Number.isFinite(projectId)) {
          res.status(400).json({ error: 'Invalid project ID' });
          return;
        }

        const access = await canAccessProject(projectId, req.user);
        if (!access.allowed) {
          res.status(403).json({ error: access.reason ?? 'Forbidden' });
          return;
        }

        await db!
          .delete(copilotMessages)
          .where(eq(copilotMessages.projectId, projectId));

        const [msg] = await db!
          .insert(copilotMessages)
          .values({
            projectId,
            userId: req.user?.userId ?? null,
            role: 'assistant',
            title: 'New copilot session ready.',
            content:
              'Ask me to explain your SystemVerilog modules, verify clock domain crossings, or optimize Nexys 4 DDR pin constraints.',
            suggestedFix: null,
            agentActivity: ['Monitoring simulation', 'RTL context synced'],
          })
          .returning();

        res.json({ copilotMessages: [msg] });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to reset copilot thread',
        });
      }
    }
  );

  // Global API error handler (prevents leaking stack traces in production)
  app.use(
    (
      err: unknown,
      req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (res.headersSent) {
        next(err);
        return;
      }
      if (req.path.startsWith('/api/')) {
        const message =
          process.env.NODE_ENV === 'production'
            ? 'Internal server error'
            : err instanceof Error
              ? err.message
              : 'Internal server error';
        res.status(500).json({ error: message });
        return;
      }
      next(err);
    }
  );

  // Mount Vite middleware in dev or static files in production
  if (process.env.NODE_ENV === 'production') {
    const distPath = path.resolve(__dirname, 'dist');
    const indexHtmlPath = path.join(distPath, 'index.html');
    if (!fs.existsSync(indexHtmlPath)) {
      console.warn(
        '[LogicLab] Production dist/index.html not found. Run "npm run build" before starting in production.'
      );
    }
    app.use(
      express.static(distPath, {
        maxAge: '1d',
        index: false,
      })
    );
    app.get('/{*splat}', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(indexHtmlPath);
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(
      `LogicLab server running on http://0.0.0.0:${PORT} (${process.env.NODE_ENV || 'development'})`
    );
  });

  const shutdown = async (signal: string) => {
    console.log(`[LogicLab] Received ${signal}, shutting down gracefully...`);
    server.close(async () => {
      if (pool) {
        await pool.end().catch(() => undefined);
      }
      process.exit(0);
    });
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
