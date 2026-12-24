import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { dirname, basename, join } from "node:path";
import { CodingTools } from "@earendil-works/pi-durable/tools";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { existsSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { goalsExtension } from "../persistent-goals/extension";
import { connectGoals, type InputOptions, type GoalCommands } from "../persistent-goals/session";
import type { GoalCatalogue } from "../persistent-goals/catalogue";
import { openCatalogue } from "../db";
import { createMcpTools, stableToolName, type RuntimeTool } from "../mcp/tools";
import { openMcpBarrier } from "../mcp/barrier";
import type { McpConfig } from "../mcp/client";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
  runtimeProvider,
  runtimeCredentialStore,
  runtimeAuthContext,
} from "./provider";
import { createModels } from "@earendil-works/pi-ai/models";
import {
  Harness,
  createRegistry,
  hook,
  GenerationTask,
  ConversationBusy,
  InboxDoc,
  LiveDoc,
  defineDoc,
  type Cursor,
  type SetTimer,
  type EntryRecord,
  type InboxState,
  type LiveState,
  type SubmissionRecord,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { projectState } from "./projection";
import { ASSISTANT_INSTRUCTIONS } from "./prompt";
import { ApiError } from "../errors";
import { conversationTitle } from "./conversation-title";
import { requireWorkingDirectory } from "./working-directory";
import { effectiveModelMetadata } from "../model-limits";
import {
  automaticCompactionPolicy,
  estimateFixedTokens,
  runtimeModelLimits,
} from "./compaction";
import type { ConversationSnapshot, ProviderSelection } from "../../contracts";
// Fingerprints survive native withdrawal, when a queued input has no transcript entry.
const InputReceipts = defineDoc({
  kind: "app.input-receipts", version: 1, scope: "conversation", history: "latest", fork: "initial",
  initial: () => ({ hashes: {} as Record<string, string> }),
  checkpointWhen: () => true,
});
const fingerprint = (value: string) => createHash("sha256").update(value).digest("hex");
export type ChatEndpointConfig = {
  baseUrl: string;
  apiKey: string;
  modelId: string;
  models?: string[];
  modelMetadata?: import("../../contracts").EffectiveModelMetadata;
  useAmbientCredentials?: boolean;
  service?: string;
  authMode?: import("../providers").AuthMode;
  protocol?: import("../providers").CustomProtocol;
  credentialEnv?: Record<string, string>;
  credentialId?: string;
  model?: import("@earendil-works/pi-ai").Model<
    import("@earendil-works/pi-ai").Api
  >;
};
export interface AgentSession extends GoalCommands {
  configurationChanged(): void;
  snapshot(): Promise<ConversationSnapshot>;
  submit(requestId: string, content: string, timezone?: string): Promise<{ id: string }>;
  steer(submissionId: string): Promise<void>;
  stop(): Promise<void>;
  acknowledgeInterruption(): Promise<void>;
  watch(listener: (snapshot: ConversationSnapshot) => void): () => void;
  close(): Promise<void>;
}
export async function openAgentSession(
  id: string,
  file: string,
  endpoint: ChatEndpointConfig,
  loadEndpoint?: () => ChatEndpointConfig,
  toolOptions: {
    goalCatalogue?: GoalCatalogue;
    now?: () => number;
    setTimer?: SetTimer;
    selection?: () => ProviderSelection;
    workingDirectory?: string;
    naming?: { title?: string; save: (title: string) => void };
    mcpServerIds?: string[];
    mcpConfigs?: McpConfig[];
    tools?: RuntimeTool[];
    loadMcpConfigs?: () => McpConfig[];
    loadSkillContext?: () => string;
  } = {},
): Promise<AgentSession> {
  const workspace = toolOptions.workingDirectory ?? join(
    dirname(file),
    "workspaces",
    basename(file, ".sqlite"),
  );
  if (!toolOptions.workingDirectory) await mkdir(workspace, { recursive: true });
  const barrier = openMcpBarrier(`${file}.mcp.sqlite`);
  const manifestFile = `${file}.mcp-tools.json`;
  function saveManifest() {
    writeFileSync(`${manifestFile}.tmp`, JSON.stringify(mcp.descriptors), {
      mode: 0o600,
    });
    renameSync(`${manifestFile}.tmp`, manifestFile);
  }
  let mcp: Awaited<ReturnType<typeof createMcpTools>>;
  try {
    mcp = await createMcpTools(
      toolOptions.mcpServerIds ?? [],
      toolOptions.mcpConfigs ?? [],
      barrier,
      existsSync(manifestFile)
        ? JSON.parse(readFileSync(manifestFile, "utf8"))
        : undefined,
    );
    saveManifest();
  } catch (error) {
    barrier.close();
    throw error;
  }
  // Keep the active run's skill discovery context stable across crash recovery.
  const skillContextFile = `${file}.skills.json`;
  let skillContext =
    toolOptions.loadSkillContext && existsSync(skillContextFile)
      ? (JSON.parse(readFileSync(skillContextFile, "utf8")) as string)
      : "";
  const registry = createRegistry();
  registry.install(CodingTools);
  registry.install({
    name: "assistant-policy",
    sections: [{ key: "assistant", tag: false, render: () => ASSISTANT_INSTRUCTIONS }],
  });
  let abortUncertainRun: () => Promise<void> = async () => {};
  const hooks = [
    hook(GenerationTask, {
      async beforeRequest(request, _api, hookContext) {
        if (barrier.uncertainty()) {
          // Conversation.abort waits for idle; never await our own task here.
          void abortUncertainRun().catch(() => {});
          const signal = hookContext.abortSignal;
          if (signal && !signal.aborted)
            await new Promise<void>((resolve) =>
              signal.addEventListener("abort", () => resolve(), { once: true }),
            );
          throw new ApiError(
            409,
            "MCP_UNCERTAIN",
            "Acknowledge the uncertain MCP action before continuing",
          );
        }
        if (!skillContext) return undefined;
        // Providers that support positional system messages need the baseline first.
        const offset = request.messages[0]?.role === "system" ? 1 : 0;
        return {
          messages: [
            ...request.messages.slice(0, offset),
            { role: "user" as const, content: skillContext, timestamp: 0 },
            ...request.messages.slice(offset),
          ],
        };
      },
    }),
  ];
  registry.install({
    name: "application",
    hooks,
    tools: [...mcp.tools, ...(toolOptions.tools ?? [])],
  });
  const now = toolOptions.now ?? Date.now;
  const local = toolOptions.goalCatalogue
    ? undefined
    : openCatalogue(join(dirname(file), "catalogue.sqlite"));
  const catalogue = toolOptions.goalCatalogue ?? local!.goals;
  registry.install(
    goalsExtension(
      id,
      () => catalogue.count(),
      (name) =>
        mcp.descriptors.some(
          (d) =>
            stableToolName(d.serverId, d.tool.name) === name && d.tool.annotations?.readOnlyHint === true,
        ),
    ),
  );
  const models = createModels({
    credentials: runtimeCredentialStore(() => endpoint),
    authContext: runtimeAuthContext(() => endpoint),
  });
  function configure(value: ChatEndpointConfig) {
    // Keep the advertised catalog limits public while the runtime model carries
    // a limit the compaction policy and SDK dispatch can both honor.
    endpoint = value.model
      ? { ...value, model: runtimeModelLimits(value.model) }
      : value;
    models.setProvider(runtimeProvider(endpoint));
  }
  configure(endpoint);
  function compactionBudget() {
    const schemas = registry.snapshot().tools().map(({ tool }) => ({
      name: tool.name, description: tool.description, parameters: tool.parameters,
    }));
    return automaticCompactionPolicy(effectiveModelMetadata(endpoint),
      estimateFixedTokens(ASSISTANT_INSTRUCTIONS + skillContext + JSON.stringify(schemas)));
  }
  const storage = await openNodeSqliteStorage(file);
  let harness: Awaited<ReturnType<typeof Harness.open>>;
  try {
    harness = await Harness.open(
      storage,
      {
        now,
        setTimer: toolOptions.setTimer,
        models,
        registry,
        async env({ cwd = workspace }) {
          if (toolOptions.workingDirectory) await requireWorkingDirectory(cwd);
          return new NodeExecutionEnv({ cwd });
        },
      },
      context,
    );
  } catch (error) {
    local?.close();
    await storage.close(context);
    await mcp.close();
    barrier.close();
    throw error;
  }
  try {
    const root = await harness.root(context, {
      agent: {
        model: { provider: "chat", modelId: endpoint.modelId },
        cwd: toolOptions.workingDirectory,
      },
    });
    abortUncertainRun = async () => {
      await root.abort(context);
    };
    const naming = toolOptions.naming;
    let title = naming?.title;
    function nameFrom(entry: EntryRecord) {
      const message = entry.model?.find((item) => item.role === "user");
      if (!message || !naming) return;
      const content = typeof message.content === "string" ? message.content
          : message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
      const generated = conversationTitle(content);
      naming.save(generated);
      title = generated;
    }
    if (naming && !title) {
      // The public watch is a bounded window. Find the first user request in
      // full history when opening sessions created before titles were saved.
      let cursor: Cursor | undefined;
      do {
        const page = await root.entries({ order: "ascending" }, 32, cursor, context);
        const first = page.items.find((entry) => entry.kind === "pi.user");
        if (first) {
          nameFrom(first);
          break;
        }
        cursor = page.next;
      } while (cursor);
    }
    const committed = await root.watch(context);
    let revision = 0;
    let latest: SubmissionRecord | undefined = (
      await storage.scanSubmissions(
        { conversationId: root.id, order: "descending" },
        1,
        undefined,
        context,
      )
    ).items[0];
    const cancelling = new Set<number>();
    const initialRun = (
      committed.value.docs["pi.live"] as LiveState | undefined
    )?.run;
    if (!initialRun && !(committed.value.docs["pi.live"] as LiveState | undefined)?.compactions?.length) {
      try {
        await root.configure({ compaction: compactionBudget() }, context);
      } catch (error) {
        // Keep existing history readable when fixed context no longer fits.
        // Admission repeats validation and returns the actionable error.
        if (!(error instanceof ApiError && error.code === "CONTEXT_BUDGET")) throw error;
      }
    }
    if (
      initialRun &&
      (await harness.getTask(initialRun.taskId, context))?.abortRequested
    )
      cancelling.add(initialRun.taskId);
    const listeners = new Set<(snapshot: ConversationSnapshot) => void>();
    let closed = false;
    let admissionLine: Promise<unknown> = Promise.resolve();
    const liveState = () => committed.value.docs["pi.live"] as LiveState | undefined;
    const goals = await connectGoals({
      id,
      harness,
      root,
      catalogue,
      now,
      submit: submitInput,
      live: liveState,
    });
    function snapshot(): ConversationSnapshot {
      const view = committed.value;
      const live = view.docs["pi.live"] as LiveState | undefined;
      const result = projectState({
        id,
        revision: String(revision),
        entries: view.entries,
        live,
        latest,
        abortRequested: live?.run && cancelling.has(live.run.taskId),
      });
      goals.project(result, live);
      if (title) result.title = title;
      result.queue = ((view.docs["pi.inbox"] as InboxState | undefined)?.items ?? []).flatMap((item) =>
        item.mode === "write"
          ? []
          : [
              {
          id: String(item.id),
                content:
                  typeof item.content === "string"
                    ? item.content
                    : item.content.map((part) => ("text" in part ? part.text : "")).join(""),
          mode: item.mode,
        }]);
      const uncertainty = barrier.uncertainty();
      if (uncertainty) {
        result.mcpUncertainty = uncertainty;
        result.status = "interrupted";
      }
      if (toolOptions.selection) result.selection = toolOptions.selection();
      return result;
    }
    function publish() {
      if (closed) return;
      revision++;
      for (const listener of listeners) {
        try {
          listener(structuredClone(snapshot()));
        } catch {
          /* Isolate disconnected browsers. */
        }
      }
    }
    // Outcomes and abort marks are durable tables, not fields on pi.live.
    // The observer only reads the publication; it never re-enters Session APIs.
    const commitObservation = harness.observeCommits({
      advance(publication) {
        let changed = false;
        let firstUser: EntryRecord | undefined;
        for (const change of publication.changes) {
          if (
            change.type === "submission" &&
            change.value.conversationId === root.id &&
            (!latest || change.value.id >= latest.id)
          ) {
            latest = change.value;
            changed = true;
          }
          if (
            naming && !title && change.type === "entry" &&
            change.value.conversationId === root.id && change.value.kind === "pi.user" &&
            (!firstUser || change.value.id < firstUser.id)
          ) firstUser = change.value;
          if (goals.observe(change)) changed = true;
          if (change.type === "task") {
            if (
              change.value.abortRequested &&
              change.value.state.status !== "terminal"
            )
              cancelling.add(change.value.id);
            else cancelling.delete(change.value.id);
            changed = true;
          }
        }
        if (firstUser) nameFrom(firstUser);
        if (changed || firstUser) queueMicrotask(publish);
      },
      end() {},
    });
    committed.start(async () => {
      barrier.committed(
        committed.value.entries.flatMap((e) =>
          (e.model ?? []).flatMap((m) => (m.role === "toolResult" ? [m.toolCallId] : [])),
        ),
      );
      goals.reconcile();
      publish();
    });
    harness.resume();
    goals.reconcile();
    async function prepareIdleSession() {
      // An answered generation may still have a background summary using
      // its captured provider. Finish that native work before replacing it.
      for (const compaction of liveState()?.compactions ?? [])
        await harness.waitForTask(compaction.taskId, context);
      if (toolOptions.loadMcpConfigs) {
        const next = await createMcpTools(
          toolOptions.mcpServerIds ?? [],
          toolOptions.loadMcpConfigs(),
          barrier,
        );
        await mcp.close();
        mcp = next;
        saveManifest();
        registry.install({
          name: "application",
          hooks,
          tools: [...mcp.tools, ...(toolOptions.tools ?? [])],
        });
      }
      if (loadEndpoint) {
        configure(loadEndpoint());
      }
      if (endpoint.service && endpoint.service !== "custom") {
        try {
          if (
            !(await models.getAuth("chat", {
              signal: AbortSignal.timeout(30000),
            }))
          )
            throw Error("Not configured");
        } catch {
          throw new ApiError(401, "AUTH_REQUIRED", "Connect this provider in Settings before sending");
        }
      }
      if (toolOptions.loadSkillContext) {
        skillContext = toolOptions.loadSkillContext();
        writeFileSync(`${skillContextFile}.tmp`, JSON.stringify(skillContext), { mode: 0o600 });
        renameSync(`${skillContextFile}.tmp`, skillContextFile);
      }
      // Persist alongside the native agent. Recovery keeps the captured
      // policy; queued/steered input never changes the active run budget.
      await root.configure(
        {
          model: { provider: "chat", modelId: endpoint.modelId },
          compaction: compactionBudget(),
        },
        context,
      );
    }

    function submitInput(requestId: string, content: string, options: InputOptions) {
      const { wake, answerTask } = options;
      if (!wake && requestId.startsWith("unattended:"))
        throw new ApiError(400, "INVALID_INPUT", "Reserved request ID");
      const admitted = admissionLine.then(async () => {
        // Read receipts and native input content on pi’s transaction line so a
        // boundary cannot place or withdraw the item between these reads.
        const previous = await root.commit(async (tx) => {
          const previous = await tx.submissionByRequest(root.id, requestId);
          if (!previous) return goals.beforeInput(tx, requestId, content, options);
          const receipts = await tx.doc(InputReceipts, root.id);
          const saved = receipts.hashes[fingerprint(requestId)];
          const entry = previous.entry === undefined ? undefined : await tx.entry(previous.entry);
          const inbox = await tx.doc(InboxDoc, root.id);
          const queued = inbox.items.find((item) => item.id === previous.id);
          const original =
            entry?.model?.[0]?.content ?? (queued && queued.mode !== "write" ? queued.content : undefined);
          if (
            answerTask ||
            previous.type !== "input" ||
            (saved ? saved !== fingerprint(content) : original !== content)
          )
            throw new ApiError(
              409,
              "REQUEST_CONFLICT",
              "Request ID was already used with different content",
            );
          return { id: String(previous.id) };
        }, context);
        if (previous) return previous;
        if (toolOptions.workingDirectory) await requireWorkingDirectory(workspace);
        if (barrier.uncertainty())
          throw new ApiError(409, "MCP_UNCERTAIN", "Acknowledge the uncertain MCP action first");
        if (!liveState()?.run) await prepareIdleSession();
        try {
          return await root.commit(async (tx) => {
            const receipts = await tx.doc(InputReceipts, root.id);
            const submissionId = await goals.admit(tx, requestId, content, options);
            receipts.hashes[fingerprint(requestId)] = fingerprint(content);
            return { id: String(submissionId) };
          }, context);
        } catch (error) {
          if (error instanceof ConversationBusy) throw new ApiError(409, "BUSY", "Conversation is busy");
          throw error;
        }
      });
      admissionLine = admitted.catch(() => {});
      return admitted;
    }
    return {
      configurationChanged: publish,
      async snapshot() {
        return structuredClone(snapshot());
      },
      submit: (requestId, content, timezone) => submitInput(requestId, content, { timezone }),
      ...goals.commands,
      async acknowledgeInterruption() {
        if ((committed.value.docs["pi.live"] as LiveState | undefined)?.run)
          throw new ApiError(
            409,
            "BUSY",
            "Wait for the interrupted run to settle",
          );
        barrier.acknowledge();
        publish();
      },
      async steer(submissionId) {
        if (barrier.uncertainty())
          throw new ApiError(409, "MCP_UNCERTAIN", "Acknowledge the uncertain MCP action first");
        // Serialize against pi boundary placement: promote the existing item without
        // withdrawing/re-admitting it or changing its deduplication identity.
        await root.commit(async (tx) => {
          const live = await tx.doc(LiveDoc, root.id);
          const inbox = await tx.doc(InboxDoc, root.id);
          const item = inbox.items.find((item) => String(item.id) === submissionId);
          if (!item || item.mode === "write")
            throw new ApiError(409, "NOT_QUEUED", "This message has already left the queue");
          if (!live.run) throw new ApiError(409, "NOT_RUNNING", "Send another message to resume the paused queue");
          item.mode = "steer";
        }, context);
      },
      async stop() {
        await root.abort(context);
      },
      watch(listener) {
        listeners.add(listener);
        try {
          listener(snapshot());
        } catch (error) {
          listeners.delete(listener);
          throw error;
        }
        return () => {
          listeners.delete(listener);
        };
      },
      async close() {
        closed = true;
        await goals.close();
        commitObservation.detach();
        listeners.clear();
        await committed.stop();
        await harness.close(context);
        await mcp.close();
        local?.close();
        barrier.close();
      },
    };
  } catch (error) {
    await harness.close(context);
    await mcp.close();
    local?.close();
    barrier.close();
    throw error;
  }
}
