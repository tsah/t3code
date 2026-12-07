import { assert, describe, expect, it } from "@effect/vitest";
import {
  CheckpointId,
  MessageId,
  NodeId,
  type OrchestrationV2AppThread,
  type OrchestrationV2Checkpoint,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  type ServerProvider,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ForkThreadLinks from "./ForkThreadLinks.ts";
import * as ForkUsageTakeover from "./ForkUsageTakeover.ts";
import {
  buildHandoverReport,
  HANDOVER_LIMITS,
  pickTakeoverTarget,
  takeoverOrder,
} from "./UsageTakeoverPlan.ts";

const NOW = "2026-12-07T12:00:00.000Z";
const NOW_MS = Date.parse(NOW);
const CLAUDE = ProviderInstanceId.make("claudeAgent");
const PERSONAL = ProviderInstanceId.make("claudeAgent_claude_personal");
const TWEEZR = ProviderInstanceId.make("claudeAgent_claude_tweezr_2");
const CODEX = ProviderInstanceId.make("codex");
const CHAIN = [CLAUDE, PERSONAL, TWEEZR, CODEX];

function provider(
  instanceId: ProviderInstanceId,
  overrides: Partial<ServerProvider> = {},
): ServerProvider {
  const codex = instanceId === CODEX;
  return {
    instanceId,
    driver: ProviderDriverKind.make(codex ? "codex" : "claudeAgent"),
    displayName: instanceId,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: NOW,
    models: codex
      ? [
          {
            slug: "gpt-5.5",
            name: "GPT-5.5",
            isCustom: false,
            isDefault: true,
            capabilities: null,
          },
          { slug: "gpt-5-mini", name: "GPT-5 mini", isCustom: false, capabilities: null },
        ]
      : [
          { slug: "claude-opus-5-5", name: "Opus 5.5", isCustom: false, capabilities: null },
          { slug: "claude-fable", name: "Fable", isCustom: false, capabilities: null },
        ],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

const limited = {
  usageLimits: {
    checkedAt: NOW,
    windows: [
      {
        id: "weekly",
        kind: "weekly" as const,
        label: "Weekly",
        usedPercent: 100,
        resetsAt: "2026-12-08T00:00:00.000Z",
      },
    ],
  },
};

const opus = (instanceId: ProviderInstanceId) => ({ instanceId, model: "claude-opus-5-5" });

describe("takeover chain", () => {
  it("reads the chain from the entry after the limited instance and wraps to its start", () => {
    const providers = CHAIN.map((id) => provider(id));
    expect(takeoverOrder({ chain: CHAIN, providers, current: PERSONAL })).toEqual([
      TWEEZR,
      CODEX,
      CLAUDE,
    ]);
    // An empty chain is every instance the server lists, in its order.
    expect(takeoverOrder({ chain: [], providers, current: TWEEZR })).toEqual([
      CODEX,
      CLAUDE,
      PERSONAL,
    ]);
    // An instance outside the chain starts it from the top.
    expect(
      takeoverOrder({ chain: [TWEEZR, CODEX], providers, current: ProviderInstanceId.make("x") }),
    ).toEqual([TWEEZR, CODEX]);
  });

  it("skips limited, disabled, signed-out, and already used instances, keeping the model", () => {
    const pick = pickTakeoverTarget({
      chain: CHAIN,
      providers: [
        provider(CLAUDE),
        provider(PERSONAL, limited),
        provider(TWEEZR, { auth: { status: "unauthenticated" } }),
        provider(CODEX),
      ],
      current: opus(CLAUDE),
      tried: new Set([CLAUDE]),
      enabledForProject: () => true,
      now: NOW_MS,
    });
    expect(pick.skipped).toEqual([
      { instanceId: PERSONAL, reason: "usage_limited" },
      { instanceId: TWEEZR, reason: "unauthenticated" },
    ]);
    // Codex does not offer the Claude model, so its default stands in.
    expect(pick.target?.modelSelection).toEqual({ instanceId: CODEX, model: "gpt-5.5" });

    const sameDriver = pickTakeoverTarget({
      chain: CHAIN,
      providers: CHAIN.map((id) => provider(id)),
      current: {
        ...opus(CLAUDE),
        options: [{ id: "effort", value: "high" }],
      },
      tried: new Set([CLAUDE]),
      enabledForProject: () => true,
      now: NOW_MS,
    });
    expect(sameDriver.target?.modelSelection).toEqual({
      instanceId: PERSONAL,
      model: "claude-opus-5-5",
      options: [{ id: "effort", value: "high" }],
    });
  });

  it("is exhausted when every other instance is used, limited, or off, and never loops back", () => {
    const pick = pickTakeoverTarget({
      chain: CHAIN,
      providers: [
        provider(CLAUDE),
        provider(PERSONAL),
        provider(TWEEZR, limited),
        provider(CODEX, { enabled: false }),
      ],
      // A successor on PERSONAL of a thread that started on CLAUDE.
      current: opus(PERSONAL),
      tried: new Set([PERSONAL, CLAUDE]),
      enabledForProject: () => true,
      now: NOW_MS,
    });
    expect(pick.target).toBeNull();
    expect(pick.skipped).toEqual([
      { instanceId: TWEEZR, reason: "usage_limited" },
      { instanceId: CODEX, reason: "disabled" },
      { instanceId: CLAUDE, reason: "already_tried" },
    ]);
  });
});

describe("handover report", () => {
  it("keeps the goal and the last assistant message whole and stays under the cap", () => {
    const goal = "Build the usage-limit takeover feature.";
    const last = `Halfway through the reactor. ${"x".repeat(5_000)}`;
    const report = buildHandoverReport({
      oldThreadTitle: "Takeover",
      oldThreadLink: "[Takeover](t3://thread)",
      fromLabel: "claudeAgent (Opus 5.5)",
      toLabel: "codex (GPT-5.5)",
      failureMessage: "You've hit your limit.",
      resetAt: "2026-12-08T00:00:00.000Z",
      branch: "tsah/auto-switch",
      worktreePath: "/work/tree",
      messages: [
        { role: "user", text: goal },
        ...Array.from({ length: 40 }, (_, index) => ({
          role: index % 2 === 0 ? ("assistant" as const) : ("user" as const),
          text: `message ${index} ${"y".repeat(3_000)}`,
        })),
        { role: "assistant", text: last },
      ],
      changedFiles: ["apps/server/src/fork/ForkUsageTakeover.ts"],
    });
    expect(report.length).toBeLessThanOrEqual(HANDOVER_LIMITS.total);
    expect(report).toContain(goal);
    expect(report).toContain(last);
    expect(report).toContain("Worktree `/work/tree` on branch `tsah/auto-switch`");
    expect(report).toContain("- `apps/server/src/fork/ForkUsageTakeover.ts`");
    expect(report).toContain("message 39");
    expect(report).not.toContain("message 0 ");
    expect(report).toContain("## Continue");
  });
});

const PROJECT = ProjectId.make("project");
const OLD = ThreadId.make("thread:old");
const RUN = RunId.make("run:old:2");
const ROOT = NodeId.make("node:old:2");
const at = DateTime.makeUnsafe(NOW);

function makeThread(
  id: ThreadId,
  instanceId: ProviderInstanceId,
  overrides: Partial<OrchestrationV2AppThread> = {},
) {
  return {
    id,
    projectId: PROJECT,
    title: "Ship takeover",
    providerInstanceId: instanceId,
    modelSelection: opus(instanceId),
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: "tsah/auto-switch",
    worktreePath: "/work/tree",
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
    archivedAt: null,
    deletedAt: null,
    createdAt: at,
    updatedAt: at,
    ...overrides,
  } as OrchestrationV2AppThread;
}

const failedRun = {
  id: RUN,
  threadId: OLD,
  ordinal: 2,
  providerInstanceId: CLAUDE,
  modelSelection: opus(CLAUDE),
  providerThreadId: null,
  rootNodeId: ROOT,
  status: "failed",
  requestedAt: at,
  startedAt: at,
  completedAt: at,
} as OrchestrationV2Run;

const limitError = {
  id: TurnItemId.make("item:limit"),
  threadId: OLD,
  runId: RUN,
  nodeId: ROOT,
  ordinal: 3,
  status: "failed",
  updatedAt: at,
  type: "error",
  failure: {
    class: "usage_limit",
    message: "You've hit your limit.",
    code: null,
    retryable: false,
    resetAt: "2026-12-08T00:00:00.000Z",
  },
} as OrchestrationV2TurnItem;

const messages = [
  { id: MessageId.make("m1"), role: "user", text: "Build the takeover.", createdAt: at },
  { id: MessageId.make("m2"), role: "assistant", text: "Working on the reactor.", createdAt: at },
] as Array<OrchestrationV2ConversationMessage>;

const checkpoints = [
  {
    id: CheckpointId.make("cp1"),
    capturedAt: at,
    files: [
      {
        path: "apps/server/src/fork/ForkUsageTakeover.ts",
        kind: "added",
        additions: 10,
        deletions: 0,
      },
    ],
  },
] as unknown as Array<OrchestrationV2Checkpoint>;

const failedEvent = {
  type: "run.updated",
  threadId: OLD,
  payload: failedRun,
} as OrchestrationV2DomainEvent;

const makeHarness = (input: {
  readonly settings: Parameters<typeof ServerSettings.ServerSettingsService.layerTest>[0];
  readonly providers: ReadonlyArray<ServerProvider>;
}) =>
  Effect.gen(function* () {
    const threads = yield* Ref.make(new Map([[OLD, makeThread(OLD, CLAUDE)]]));
    const launches = yield* Ref.make<Array<ThreadLaunch.ThreadLaunchInput>>([]);
    const notices = yield* Ref.make<Array<string>>([]);
    const dependencies = Layer.mergeAll(
      Layer.mock(Orchestrator.OrchestratorV2)({ streamDomainEvents: Stream.empty }),
      Layer.mock(ProjectionStore.ProjectionStoreV2)({
        findThread: (threadId) =>
          Ref.get(threads).pipe(Effect.map((map) => map.get(threadId) ?? null)),
        getThreadRecords: ((threadId: ThreadId) =>
          Ref.get(threads).pipe(
            Effect.map((map) => ({
              thread: map.get(threadId)!,
              runs: threadId === OLD ? [failedRun] : [],
              turnItems: threadId === OLD ? [limitError] : [],
              messages,
              checkpoints,
            })),
          )) as unknown as ProjectionStore.ProjectionStoreV2["Service"]["getThreadRecords"],
      }),
      Layer.mock(ProviderRegistry.ProviderRegistry)({
        getProviders: Effect.succeed(input.providers),
      }),
      Layer.mock(ThreadLaunch.ThreadLaunchService)({
        launch: (launch) =>
          Effect.gen(function* () {
            yield* Ref.update(launches, (all) => [...all, launch]);
            const thread = makeThread(launch.threadId!, launch.modelSelection.instanceId, {
              title: launch.title,
              modelSelection: launch.modelSelection,
            });
            yield* Ref.update(threads, (map) => new Map(map).set(thread.id, thread));
            return {
              threadId: thread.id,
              projection: { thread } as ThreadLaunch.ThreadLaunchResult["projection"],
              resumed: false,
            };
          }),
      }),
      Layer.mock(EventSink.EventSinkV2)({
        write: (batch) =>
          Ref.update(notices, (all) => [
            ...all,
            ...batch.events.flatMap((event) =>
              event.type === "turn-item.updated" && event.payload.type === "system_notice"
                ? [event.payload.message]
                : [],
            ),
          ]).pipe(Effect.as([])),
      }),
      IdAllocator.layer,
      ForkThreadLinks.layer.pipe(Layer.provide(Layer.fresh(SqlitePersistence.layerMemory))),
      ServerSettings.ServerSettingsService.layerTest(input.settings),
    );
    return {
      threads,
      launches,
      notices,
      layer: ForkUsageTakeover.layer.pipe(Layer.provideMerge(dependencies)),
    };
  });

describe("ForkUsageTakeover", () => {
  it.effect("launches one successor in the same worktree and links it to the limited thread", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        settings: {
          forkUsageTakeover: { enabled: true, chain: CHAIN },
          providerInstances: {
            [PERSONAL]: { driver: ProviderDriverKind.make("claudeAgent"), enabled: true },
            [TWEEZR]: { driver: ProviderDriverKind.make("claudeAgent"), enabled: true },
          },
        },
        providers: [
          provider(CLAUDE, limited),
          provider(PERSONAL, limited),
          provider(TWEEZR),
          provider(CODEX),
        ],
      });
      yield* Effect.gen(function* () {
        const takeover = yield* ForkUsageTakeover.ForkUsageTakeover;
        yield* takeover.handle(failedEvent);
        // The error item's event and a repeat of the run's both arrive for the same stop.
        yield* takeover.handle(failedEvent);

        const launches = yield* Ref.get(harness.launches);
        expect(launches).toHaveLength(1);
        const launch = launches[0]!;
        const successor = ForkUsageTakeover.successorIds(OLD, RUN).threadId;
        expect(launch.threadId).toBe(successor);
        expect(launch.title).toBe("Ship takeover (takeover)");
        expect(launch.modelSelection).toEqual(opus(TWEEZR));
        expect(launch.runtimeMode).toBe("full-access");
        expect(launch.workspaceStrategy).toEqual({
          type: "existing_worktree",
          worktreePath: "/work/tree",
          branch: "tsah/auto-switch",
        });
        expect(launch.initialMessage?.text).toContain("Build the takeover.");
        expect(launch.initialMessage?.text).toContain("Working on the reactor.");

        const links = yield* ForkThreadLinks.ForkThreadLinks;
        expect((yield* links.parentsOf([successor])).get(successor)).toEqual({
          threadId: OLD,
          kind: "successor",
        });
        const notices = yield* Ref.get(harness.notices);
        assert.isTrue(
          notices.length > 0 && notices.every((notice) => notice.includes("continues this work")),
        );
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect("leaves a notice and launches nothing when every instance is limited", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        settings: { forkUsageTakeover: { enabled: true } },
        providers: CHAIN.map((id) => provider(id, limited)),
      });
      const outcome = yield* Effect.gen(function* () {
        return yield* (yield* ForkUsageTakeover.ForkUsageTakeover).takeOver(OLD);
      }).pipe(Effect.provide(harness.layer));
      expect(outcome.type).toBe("exhausted");
      expect(yield* Ref.get(harness.launches)).toHaveLength(0);
      const notices = yield* Ref.get(harness.notices);
      expect(notices).toHaveLength(1);
      expect(notices[0]).toContain("no other provider instance could continue");
    }),
  );

  it.effect("does nothing for a thread that opted out of the global setting", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        settings: { forkUsageTakeover: { enabled: true, threads: { [OLD]: "off" } } },
        providers: CHAIN.map((id) => provider(id)),
      });
      yield* Effect.gen(function* () {
        yield* (yield* ForkUsageTakeover.ForkUsageTakeover).handle(failedEvent);
      }).pipe(Effect.provide(harness.layer));
      expect(yield* Ref.get(harness.launches)).toHaveLength(0);
      expect(yield* Ref.get(harness.notices)).toHaveLength(0);
    }),
  );
});
