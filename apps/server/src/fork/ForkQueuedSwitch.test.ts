import { expect, it } from "@effect/vitest";
import { ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { OrchestratorDispatchError } from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ForkQueuedSwitch from "./ForkQueuedSwitch.ts";

const worker = ThreadId.make("thread:worker");
const personal = {
  instanceId: ProviderInstanceId.make("claudeAgent_claude_personal"),
  model: "claude-opus-5-5",
};

const refusal = new OrchestratorDispatchError({
  commandId: "command:1" as never,
  commandType: "thread.provider_instance.switch",
  cause:
    "The current session is still running background agents or commands, and this change would end them. Wait for them to finish, or press Stop, then try again.",
});

const setup = (state: { busy: boolean; background: boolean }) => {
  const dispatched: Array<Record<string, unknown>> = [];
  const threads = Layer.succeed(ThreadManagementService.ThreadManagementService, {
    getThreadShell: (threadId: ThreadId) =>
      Effect.succeed(
        threadId === worker
          ? {
              id: worker,
              deletedAt: null,
              activeRunId: state.busy ? "run:2" : null,
              providerInstanceId: ProviderInstanceId.make("codex"),
            }
          : null,
      ),
    dispatch: (command: Record<string, unknown>) =>
      state.background
        ? Effect.fail(refusal)
        : Effect.sync(() => {
            dispatched.push(command);
            return { sequence: 1 };
          }),
  } as unknown as ThreadManagementService.ThreadManagementService["Service"]);
  const layer = Layer.merge(
    ForkQueuedSwitch.layer.pipe(Layer.provide(Layer.fresh(SqlitePersistence.layerMemory))),
    threads,
  );
  return { dispatched, layer };
};

it("recognises upstream's background-work refusal and nothing else", () => {
  expect(ForkQueuedSwitch.isBackgroundWorkRefusal(refusal)).toBe(true);
  expect(ForkQueuedSwitch.isBackgroundWorkRefusal({ cause: { cause: refusal } })).toBe(true);
  expect(ForkQueuedSwitch.isBackgroundWorkRefusal(new Error("Thread not found"))).toBe(false);
  expect(ForkQueuedSwitch.isBackgroundWorkRefusal(undefined)).toBe(false);
});

it.effect("a saved switch waits for the turn and background work, then applies once", () => {
  const state = { busy: true, background: true };
  const { dispatched, layer } = setup(state);
  return Effect.gen(function* () {
    const queued = yield* ForkQueuedSwitch.ForkQueuedSwitch;
    yield* queued.queue({ threadId: worker, modelSelection: personal });

    yield* queued.applyDue; // a turn is running
    state.busy = false;
    yield* queued.applyDue; // background work still refuses
    expect(dispatched).toEqual([]);

    state.background = false;
    yield* queued.applyDue;
    yield* queued.applyDue; // already applied: nothing left to send
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0]).toMatchObject({ threadId: worker, modelSelection: personal });
  }).pipe(Effect.provide(layer));
});

it.effect("a newer switch replaces the saved one, and cancel drops it", () => {
  const { dispatched, layer } = setup({ busy: false, background: false });
  return Effect.gen(function* () {
    const queued = yield* ForkQueuedSwitch.ForkQueuedSwitch;
    yield* queued.queue({ threadId: worker, modelSelection: { ...personal, model: "old" } });
    yield* queued.queue({ threadId: worker, modelSelection: personal });
    yield* queued.applyDue;
    expect(dispatched.map((command) => command.modelSelection)).toEqual([personal]);

    yield* queued.queue({ threadId: worker, modelSelection: personal });
    yield* queued.cancel(worker);
    yield* queued.applyDue;
    expect(dispatched).toHaveLength(1);
  }).pipe(Effect.provide(layer));
});
