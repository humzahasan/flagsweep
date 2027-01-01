# FlagSweep

FlagSweep finds stale feature flags in a React app and prepares their removal for a person to approve.

## Flags

**Flag**:
A named switch that the app reads to choose between two branches of code.
_Avoid_: Toggle, feature gate

**Flag file**:
The file in the target app that lists its **Flags**, with their **Rollout** and dates. An app can have **other flag files** beside the main one, such as one for each environment.
_Avoid_: Manifest, registry

**Rollout**:
The share of users a **Flag** is on for, from 0 to 100.
_Avoid_: Percentage, exposure

**Kill switch**:
A **Flag** that stays forever so that people can turn a feature off in an emergency.
_Avoid_: Permanent flag, ops flag

**Age**:
How long ago a **Flag**'s **Rollout** last changed. An **at least** age is counted from the oldest version in git, when the **Rollout** is the same in all of them. An **estimated** age is counted from the date the flag was added instead.
_Avoid_: Staleness

**Stale**:
Fully on or fully off, with an **Age** of 90 days or more.
_Avoid_: Dead, expired

**Unused entry**:
A **Flag** in the **Flag file** that the code never mentions.
_Avoid_: Orphan

**Target**:
The app that FlagSweep works on.
_Avoid_: Host repo, client

## Work

**Run**:
The agent's work on one **Flag**, from start to **Decision**. The server's one diff for all old **Unused entries** is a run too.
_Avoid_: Job, session

**Sweep**:
All the **Runs** started together for one **Target**, under one cost limit.
_Avoid_: Batch, scan

**Step**:
One tool call by the agent, or one reply without a tool call.
_Avoid_: Turn, iteration

**Refusal**:
The server's answer to an edit that breaks the rules.
_Avoid_: Block, rejection

**Decision**:
What the agent concludes about a **Flag**: keep the "on" code, keep the "off" code, leave it, or hand it over. The server's own diff is decided as "remove unused entries".
_Avoid_: Verdict, action

**Hand over**:
To end a **Run** without a diff because a person must decide.
_Avoid_: Escalate, fail

**Review**:
A person's approval or rejection of a diff.
_Avoid_: Sign-off

## Evals

**Case**:
One **Flag** in the frozen app with a known right **Decision**.
_Avoid_: Test, sample

**Try**:
One **Run** of a **Case**. Every case gets three.
_Avoid_: Attempt, trial

**Agent version**:
A short code that changes whenever the prompt, the tools or the model changes.
_Avoid_: Build, revision
