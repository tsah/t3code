---
name: t3-project-orchestrator
description: Coordinate an explicitly requested T3 project through a manager, area orchestrators, worker threads, a local task ledger and T3 Inbox. Use for projects enrolled in this workflow or when the user asks to set it up. Skip ordinary coding requests and projects using a different workflow.
---

# T3 project orchestration

Use the project ID from T3 and a single host for all roles. Read the project's instructions. Establish the goal, permitted changes, constraints and acceptance check. Stay within the user's delegated authority. A role grants no additional permissions. Follow the host's limits on thread creation and delegation. When workers are not authorized, do the work in the current thread or ask for the missing authorization.

Read [the role instructions](references/roles.md) for your assignment. If no role is named, start by summarizing the proposed division of work. For a small project one thread can act as manager and orchestrator. Never install another workflow or import other personas.

## Working agreement

1. Confirm the current project and thread with T3. Use the same project ID across worktrees. Read the [ledger commands](references/ledger.md) and check existing rows before starting. Use the bundled Python script relative to this skill's location. Keep IDs and secrets out of the product repository.
2. The manager routes a goal to one orchestrator. That owner starts a row before launching work. Use short unique task keys. Track independent tasks separately. Never let multiple threads edit the same checkout concurrently.
3. For each authorized new thread use `t3_thread_launch`. Supply the project, a descriptive title and a stable clientRequestId per launch. For edits choose a separate worktree from the agreed base. Keep parent notifications on. Pass the absolute path to this SKILL.md, project ID, task key, role, owner, scope, restrictions and acceptance check in the first message. Include required context because a new thread starts without your conversation. Record the returned worker ID.
4. Treat an idle notification as a cue to read the thread. Check evidence and outstanding commands before declaring success. After an interruption check history and real thread state before retrying. Stopping a parent leaves launched workers running.
5. For a decision, the owner records the question and recommendation and posts the generated card using `t3_inbox_post`. Check the returned status and ID. Never claim a card was posted if suppressed or refused. Track the ID in the owning conversation. Use the same key on retries and look up the existing card before reposting.
6. On an Inbox answer, verify the card, task and current revision. Read the user's words. A follow-up question does not grant approval. Answer in the requested place. When the decision is clear, the owner records it and sends the next instruction to the worker. On dismissal or snooze, do not infer a decision. If asked to pause, also contact active workers and confirm they stopped safely.
7. Record results with evidence and any remaining limits. Tell the manager what changed and which checks passed. Ask before publishing, merging, deploying, spending money or changing access unless the user already authorized that action. Never schedule routines implicitly.
