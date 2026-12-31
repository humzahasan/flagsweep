# FlagSweep

An AI agent that finds stale feature flags in a React app and prepares their removal for a person to approve.

- `server/`: Fastify API, agent loop, flag reading, review, evals. TypeScript, run with `tsx`.
- `console/`: the web console. React and Vite. It imports its types from `server/src/types.ts`.
- `sample-app/`: the app that gets swept. React in plain JavaScript.
- `e2e/`: the browser test, on a throwaway repo with a scripted model.
- `flagsweep.config.json`: which app to sweep and how to read its flag file.

## Commands

- `npm run dev`: server on 4310, console on 5310
- `npm test`, `npm run test:browser`, `npm run typecheck`, `npm run build`

## Rules

- The model never gets a tool that writes to the repo, pushes or merges. Only the server does, after a person approves.
- Test through the HTTP API with the scripted model (`server/src/models/scripted.ts`), not through internals.
- API keys stay on the server. They never go into the browser, the traces, an error message or the repo.
- TypeScript stays on version 6, because version 7 has no JavaScript compiler API and FlagSweep needs it.
- Use the words in `GLOSSARY.md`.

## Agent skills

### Issue tracker

Issues live in this repo's GitHub Issues. See `docs/agents/issue-tracker.md`.

### Domain docs

One `GLOSSARY.md` at the root. See `docs/agents/domain.md`.
