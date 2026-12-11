// oxlint-disable t3code/no-mock-soup-in-tests -- Fork test written before upstream banned mocks; move to Story when it next changes.
import { assert, describe, expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  MessageId,
  NodeId,
  type OrchestrationV2AppThread,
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
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ForkUsageTakeover from "./ForkUsageTakeover.ts";
import {
  chainInstances,
  continuationMessageId,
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
  it("reads the chain from the top, so a lower entry never wins over a higher one", () => {
    const providers = CHAIN.map((id) => provider(id));
    // The last Claude account is limited: the other Claude accounts come before Codex.
    expect(takeoverOrder({ chain: CHAIN, providers, current: TWEEZR })).toEqual([
      CLAUDE,
      PERSONAL,
      CODEX,
    ]);
    // An empty chain is every instance the server lists, in its order.
    expect(takeoverOrder({ chain: [], providers, current: PERSONAL })).toEqual([
      CLAUDE,
      TWEEZR,
      CODEX,
    ]);
    // An instance outside the chain leaves the chain as it is.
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
      { instanceId: CLAUDE, reason: "already_tried" },
      { instanceId: TWEEZR, reason: "usage_limited" },
      { instanceId: CODEX, reason: "disabled" },
    ]);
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

const userMessage = MessageId.make("m1");

const messageOf = (id: MessageId, text: string) =>
  ({ id, role: "user", text, createdAt: at }) as OrchestrationV2ConversationMessage;

const failedEvent = {
  type: "run.updated",
  threadId: OLD,
  payload: failedRun,
} as OrchestrationV2DomainEvent;

/**
 * A thread on CLAUDE whose latest run failed on a usage limit. A send through ThreadManagement
 * switches the thread and adds a run on the instance it names, as upstream's dispatch does.
 */
const makeHarness = (input: {
  readonly settings: Parameters<typeof ServerSettings.ServerSettingsService.layerTest>[0];
  readonly providers: ReadonlyArray<ServerProvider>;
}) =>
  Effect.gen(function* () {
    const thread = yield* Ref.make(makeThread(OLD, CLAUDE));
    const runs = yield* Ref.make<Array<OrchestrationV2Run>>([
      { ...failedRun, userMessageId: userMessage } as OrchestrationV2Run,
    ]);
    const items = yield* Ref.make<Array<OrchestrationV2TurnItem>>([limitError]);
    const messages = yield* Ref.make([messageOf(userMessage, "Build the takeover.")]);
    const sends = yield* Ref.make<Array<ThreadManagement.ThreadManagementSendInput>>([]);
    const notices = yield* Ref.make<Array<string>>([]);

    /** The new run fails on a usage limit too, so the next stop continues down the chain. */
    const limitLatestRun = Effect.gen(function* () {
      const latest = (yield* Ref.get(runs)).at(-1)!;
      const failed = { ...latest, status: "failed", completedAt: at } as OrchestrationV2Run;
      yield* Ref.update(runs, (all) => [...all.slice(0, -1), failed]);
      yield* Ref.update(items, (all) => [
        ...all,
        { ...limitError, id: TurnItemId.make(`item:${latest.id}`), runId: latest.id },
      ]);
      return { type: "run.updated", threadId: OLD, payload: failed } as OrchestrationV2DomainEvent;
    });

    const dependencies = Layer.mergeAll(
      Layer.mock(Orchestrator.OrchestratorV2)({ streamDomainEvents: Stream.empty }),
      Layer.mock(ProjectionStore.ProjectionStoreV2)({
        findThread: (threadId) =>
          Ref.get(thread).pipe(Effect.map((value) => (value.id === threadId ? value : null))),
        getThreadRecords: ((
          _threadId: ThreadId,
          _fields: unknown,
          filter?: { messageIds?: ReadonlyArray<string>; turnItemRunIds?: ReadonlyArray<string> },
        ) =>
          Effect.gen(function* () {
            return {
              thread: yield* Ref.get(thread),
              runs: yield* Ref.get(runs),
              turnItems: (yield* Ref.get(items)).filter(
                (item) =>
                  filter?.turnItemRunIds === undefined ||
                  filter.turnItemRunIds.includes(item.runId!),
              ),
              messages: (yield* Ref.get(messages)).filter(
                (message) =>
                  filter?.messageIds === undefined || filter.messageIds.includes(message.id),
              ),
            };
          })) as unknown as ProjectionStore.ProjectionStoreV2["Service"]["getThreadRecords"],
      }),
      Layer.mock(ProviderRegistry.ProviderRegistry)({
        getProviders: Effect.succeed(input.providers),
      }),
      Layer.mock(ThreadManagement.ThreadManagementService)({
        sendToThread: (send) =>
          Effect.gen(function* () {
            yield* Ref.update(sends, (all) => [...all, send]);
            const selection = send.modelSelection!;
            yield* Ref.update(thread, (value) => ({
              ...value,
              providerInstanceId: selection.instanceId,
              modelSelection: selection,
            }));
            const ordinal = (yield* Ref.get(runs)).length + 2;
            const run = {
              ...failedRun,
              id: RunId.make(`run:old:${ordinal}`),
              ordinal,
              providerInstanceId: selection.instanceId,
              modelSelection: selection,
              userMessageId: send.messageId,
              status: "running",
              completedAt: null,
            } as OrchestrationV2Run;
            yield* Ref.update(runs, (all) => [...all, run]);
            const message = messageOf(send.messageId, send.text);
            yield* Ref.update(messages, (all) => [...all, message]);
            return {
              run,
              message,
            } as unknown as ThreadManagement.ThreadManagementSendResult;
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
      ServerSettings.ServerSettingsService.layerTest(input.settings),
    );
    return {
      thread,
      sends,
      notices,
      limitLatestRun,
      layer: ForkUsageTakeover.layer.pipe(Layer.provideMerge(dependencies)),
    };
  });

const chainSettings = {
  forkUsageTakeover: { enabled: true, chain: CHAIN },
  providerInstances: {
    [PERSONAL]: { driver: ProviderDriverKind.make("claudeAgent"), enabled: true },
    [TWEEZR]: { driver: ProviderDriverKind.make("claudeAgent"), enabled: true },
  },
};

describe("takeover chain history", () => {
  it("follows continuations back and stops at a message someone sent", () => {
    const run = (ordinal: number, instanceId: ProviderInstanceId, userMessageId: string) =>
      ({
        id: RunId.make(`run:old:${ordinal}`),
        providerInstanceId: instanceId,
        userMessageId: MessageId.make(userMessageId),
      }) as OrchestrationV2Run;
    const runs = [
      run(1, CODEX, "m0"),
      run(2, CLAUDE, "m1"),
      run(3, PERSONAL, continuationMessageId(OLD, RunId.make("run:old:2"))),
      run(4, TWEEZR, continuationMessageId(OLD, RunId.make("run:old:3"))),
      run(5, TWEEZR, "m2"),
    ];
    expect([...chainInstances(OLD, runs, runs[3]!)]).toEqual([TWEEZR, PERSONAL, CLAUDE]);
    // A new message starts a new chain; CODEX before it does not count.
    expect([...chainInstances(OLD, runs, runs[4]!)]).toEqual([TWEEZR]);
  });
});

describe("ForkUsageTakeover", () => {
  it.effect("switches the limited thread in place and sends one continuation", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        settings: chainSettings,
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
        expect(yield* takeover.takeOver(OLD)).toEqual({
          type: "skipped",
          reason: "not_usage_limited",
        });

        const sends = yield* Ref.get(harness.sends);
        expect(sends).toHaveLength(1);
        const send = sends[0]!;
        expect(send.threadId).toBe(OLD);
        expect(send.messageId).toBe(continuationMessageId(OLD, RUN));
        expect(send.modelSelection).toEqual(opus(TWEEZR));
        expect(send).toMatchObject({ createdBy: "agent", creationSource: "server", mode: "auto" });
        expect(send.text).toContain("hit its usage limit");
        expect((yield* Ref.get(harness.thread)).providerInstanceId).toBe(TWEEZR);
        const notices = yield* Ref.get(harness.notices);
        assert.isTrue(
          notices.length === 1 &&
            notices[0]!.includes("switched to claudeAgent_claude_tweezr_2 (Opus 5.5)"),
        );
      }).pipe(Effect.provide(harness.layer.pipe(Layer.provideMerge(NodeCrypto.layerSecureRandom))));
    }),
  );

  it.effect("moves further down the chain when the new instance is limited too", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        settings: chainSettings,
        providers: CHAIN.map((id) => provider(id)),
      });
      yield* Effect.gen(function* () {
        const takeover = yield* ForkUsageTakeover.ForkUsageTakeover;
        yield* takeover.handle(failedEvent);
        yield* takeover.handle(yield* harness.limitLatestRun);
        yield* takeover.handle(yield* harness.limitLatestRun);
        // Every instance in the chain is used now, and none is tried twice.
        yield* harness.limitLatestRun;
        const exhausted = yield* takeover.takeOver(OLD);
        assert(exhausted.type === "exhausted");
        expect(exhausted.skipped.map((entry) => entry.reason)).toEqual([
          "already_tried",
          "already_tried",
          "already_tried",
        ]);
        expect((yield* Ref.get(harness.sends)).map((send) => send.modelSelection)).toEqual([
          opus(PERSONAL),
          opus(TWEEZR),
          { instanceId: CODEX, model: "gpt-5.5" },
        ]);
      }).pipe(Effect.provide(harness.layer.pipe(Layer.provideMerge(NodeCrypto.layerSecureRandom))));
    }),
  );

  it.effect("only leaves a notice when every instance is limited", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        settings: { forkUsageTakeover: { enabled: true } },
        providers: CHAIN.map((id) => provider(id, limited)),
      });
      const outcome = yield* Effect.gen(function* () {
        return yield* (yield* ForkUsageTakeover.ForkUsageTakeover).takeOver(OLD);
      }).pipe(Effect.provide(harness.layer.pipe(Layer.provideMerge(NodeCrypto.layerSecureRandom))));
      expect(outcome.type).toBe("exhausted");
      expect(yield* Ref.get(harness.sends)).toHaveLength(0);
      expect((yield* Ref.get(harness.thread)).providerInstanceId).toBe(CLAUDE);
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
      }).pipe(Effect.provide(harness.layer.pipe(Layer.provideMerge(NodeCrypto.layerSecureRandom))));
      expect(yield* Ref.get(harness.sends)).toHaveLength(0);
      expect(yield* Ref.get(harness.notices)).toHaveLength(0);
    }),
  );
});
