# OpenAgent

A local orchestrator that takes a coding task from idea to a verified change.

Early development: the engine saves runs and their events, and clients can follow them live. It
doesn't work on tasks yet.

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
npm run openagent events
```

The engine listens on localhost only. At each launch it creates a new token and stores it in
`~/.openagent/engine.json`, readable only by you. Runs are saved in `runs.db` beside it. Set
`OPENAGENT_HOME` to use another folder.

## Layout

- `packages/protocol`: message formats shared by the engine and its clients
- `packages/engine`: the engine and the `openagent` command-line tool
- `samples/notes`: a small web app that OpenAgent is tested on. It is a separate project with its
  own dependencies, as a user's project would be
