# OpenAgent

A local orchestrator that takes a coding task from idea to a verified change.

Early development: a run goes through the whole flow, with returns, questions and limits, but every
step is a stand-in that does no work yet.

## Develop

You need Node 24. The exact version is in `.nvmrc`.

```sh
npm run setup   # install dependencies
npm run check   # build, lint and test everything, including the sample project
```

Start the engine, then ask for its status from a second terminal:

```sh
npm run openagent engine
npm run openagent status
npm run openagent -- create samples/notes "Add search" --mode feature
npm run openagent start <run>
npm run openagent events
npm run openagent answer <run> approve
```

A scenario file scripts the stand-in steps. This one makes the first review fail:

```json
{ "steps": { "review": [{ "verdict": "fail", "reason": "Race condition" }] } }
```

```sh
npm run openagent -- engine --scenario scenario.json
```

The engine listens on localhost only. At each launch it creates a new token and stores it in
`~/.openagent/engine.json`, readable only by you. Runs are saved beside it, and
continue at the next start if the engine stops. Set `OPENAGENT_HOME` to use another folder.

## Layout

- `packages/protocol`: message formats shared by the engine and its clients
- `packages/engine`: the engine and the `openagent` command-line tool
- `samples/notes`: a small web app that OpenAgent is tested on. It is a separate project with its
  own dependencies, as a user's project would be
