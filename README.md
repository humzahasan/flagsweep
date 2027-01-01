# FlagSweep

An AI agent that finds stale feature flags in a React app, decides which branch of the code to keep, and prepares the removal as a pull request. A person approves or rejects every change.

It works on React apps written in TypeScript or in plain JavaScript.

## What a run does

```text
Start run
  → list_flags      the flag's rollout and age
  → search_code     where the flag is used
  → read_file       the code around it
  → propose_change  edit a temporary copy
  → run_typecheck   check that nothing broke
  → finish          keep on, keep off, leave it, or hand it over
  → you review the diff
       approve → the server creates the branch and the pull request
       reject  → you say why, and the run ends
```

The model picks each step, so the order can vary. The code it reads is sent to the model provider that you choose. Files that usually hold secrets, such as `.env`, `.npmrc` and private keys, are left out. It works in a temporary copy, and none of its tools can write to your repo, push or merge.

| Flag | Decision |
|---|---|
| On for everyone for 90 days or more | Remove the flag, keep the "on" code |
| Off for everyone for 90 days or more | Remove the flag, keep the "off" code |
| Changed less than 90 days ago | Leave it |
| No date anywhere | Hand over to a person |
| On for some users | Leave it |
| Kill switch | Leave it |
| Set differently in another flag file | Leave it |
| Name built while the app runs | Hand over to a person |
| Used in the code but missing from the flag file | Hand over to a person |

The model decides, and the server checks. An edit that breaks a rule in the table is refused, and the refusal shows up in the run.

## Start it

You need Node 22.18 or newer.

```bash
npm install
```

```bash
cp .env.example .env
```

```bash
npm run dev
```

Open http://localhost:5310. The flag list and the unused-entries diff work without a model. Runs, sweeps and evals need one:

1. In `.env`, set `GEMINI_API_KEY`. The default model is Gemini 3.5 Flash-Lite.
2. Restart the server. If something is missing, the console says what.

Flash-Lite is the default because it is the one that works on a free key. In December 2026 a free key ran out after about 450 calls in a day, which is around 55 runs. The same key allowed Gemini Helium 20 calls a day, about two runs. When Google asks for a short wait, the run waits and goes on. When the day's calls are used up, the run is handed over and says when to start again.

To use another model, set `FLAGSWEEP_MODEL` in `.env` as `provider:model`, with the key for that provider. The provider is `gemini`, `openai` or `anthropic`. A server that follows the OpenAI format works too, with `OPENAI_BASE_URL`. Then add the model's price to `prices` in `flagsweep.config.json`, in dollars for one million tokens. The cost limit needs it, so check the prices there against your provider's from time to time.

Set `GITHUB_TOKEN` as well if you want an approval to open a pull request. The token needs write access to contents and pull requests. Without it, an approval creates a local branch.

## Use it on your own app

Edit `flagsweep.config.json`:

| Setting | Meaning |
|---|---|
| `target` | The folder of the app, relative to the config file. It should be in a git repo |
| `source` | The folders with code, inside the target |
| `flagFile` | The flag file, inside the target. JSON or XML |
| `otherFlagFiles` | More flag files with the same layout, such as one for each environment: `["config/*.json"]`. A `*` stands for any part of a name. Leave it out if there is only one file |
| `flagFunctions` | The functions that read a flag, such as `useFlag` |
| `fields` | What your file calls the `name`, `rollout`, `addedAt`, `changedAt` and `permanent` of a flag. If the flags are one part of a larger JSON file, `flags` says which: `"flags": "features"`. An entry can also be just `"my-flag": true` |
| `staleDays` | How old a flag must be. 90 by default |
| `baseBranch` | The branch that pull requests go to |
| `limits` | `steps`, `minutes` and dollars (`runCost`) for one run, dollars for one sweep (`sweepCost`), and runs `atOnce`. For a large app, also `checkSeconds`: how long one edit or one code check may take. 90 by default |

With `otherFlagFiles`, a flag goes only when every file that lists it agrees, and its entry goes from all of them. Its age counts from the newest change in any of them. Without the setting, the Flags page points out files next to the flag file that list the same flags.

If your file has no date for the last change, FlagSweep reads it from git history. A flag that is the same in every version git has is at least as old as the oldest one. If that is under 90 days, it counts from the date the flag was added, and marks that age as estimated.

## Sweeps

**Start sweep** starts a run for every flag that needs one, three at a time. Before each run it checks that the run fits under the cost limit, $5 by default. When there is no room it pauses, keeps its queue, and waits for you to continue. Flags that clearly stay are set aside without a model call. A flag that the agent already decided on isn't swept again until there is a new commit, and one whose diff you approved or rejected isn't swept again at all. You can still start a run for it by hand.

Entries that the code never mentions come out as one diff, also without a model call. It includes entries that are on for only some users, since no code asks for them, and says how many. Kill switches, entries under 90 days old and entries without a date are left out. So is every name that the code might put together while it runs: the flag list says which line is the reason.

## Evals

Twelve cases, two for each of six situations: one easy, one hard. Each case runs three times on a frozen copy of the sample app, and plain code scores the result. The Evals page compares two agent versions and lists what got worse first. An agent version is a short code that changes whenever the prompt, the tools or the model changes.

One set of evals makes 250 to 300 model calls. These are the results with Gemini 3.5 Flash-Lite on 30 and 31 December 2026:

| Agent | Passed | Wrong diffs that reached review |
|---|---|---|
| First version | 23 of 36 | 4 |
| Second version, with a clearer prompt | 15 of 19, then the free key ran out | 1 |
| Third version, which also undoes edits for the wrong branch | 31 of 36 | 0 |

From the first to the third version no case got worse, and six got better. The biggest change is a kill switch that only a comment marks: the first version removed it in 3 of 3 tries, the third left it alone in 3 of 3.

Two cases still fail in 2 of 3 tries: a flag that is off for everyone and read as `!flag`, and a flag name looked up in an object. One more, a flag that is on for 99% of users, fails in 1 of 3. Each time the run ended without a diff.

The prompt was changed after seeing the first version fail on these same cases, so expect less on code it hasn't seen. The undo came up in two tries, both times on the last step, so no live run has shown yet that the agent recovers from it.

## How it is built

- `server/`: Fastify, SQLite and a hand-written agent loop, in TypeScript. Every model and tool call is saved with its tokens and time.
- `console/`: the web console, in React with Vite. Updates arrive as server-sent events.
- `sample-app/`: an orders dashboard in plain JavaScript, with a messy flag file to sweep. `npm run sample` starts it.

```bash
npm test
```

```bash
npm run test:browser
```

```bash
npm run typecheck
```

The tests use a scripted model, so they need no key and cost nothing. The browser test needs Chromium once: `npx playwright install chromium`. GitHub runs all of them, and builds the console and the sample app, on every pull request.

## Known limits

- The server can only protect a kill switch that the flag file marks as permanent. One that is only marked in a comment depends on the model noticing it, and then on you.
- The server checks which branch the agent says it kept, not whether the code matches. Read the diff.
- JavaScript has no types, so its code check is lighter. The review screen says so on every JavaScript diff.
- FlagSweep follows a flag's name through constants, enums, renamed functions, and your own hooks and components. It can't follow a name that comes from a server, so with one of those in the code it offers no unused entries for removal.
- FlagSweep only knows the flag files in the config. A value that is set anywhere else, such as in an environment variable, stays unseen.
- FlagSweep sees one repo. If another app reads the same flag file, an entry can look unused when it isn't.
- In test files, FlagSweep skips a flag name that it can't work out, because tests often replace the flag function with their own.
- A very large repo needs time and memory. With 14,000 source files, the flag list took about 40 seconds and 4 GB, and one edit about 90 seconds. Raise `limits.checkSeconds` and `limits.minutes` for a repo like that.
- Every pull request from a sweep edits the flag file, so merging one can cause a conflict in the next.
- A run can pass its cost limit by one model call, because the price of a call is only known afterwards. A sweep can pass its limit by one call for each run that is working.
- The console has no sign-in. The server only answers on your own machine.
