# OpenAgent

A local orchestrator that takes a coding task from idea to a verified change.

Early development: a run goes through the whole flow, with returns, questions and limits, but every
step is a stand-in that does no work yet. The part that runs agents exists and can be tried alone.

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

## Agents

Agents run with [OpenCode](https://opencode.ai), inside the engine. Give one a task without a run:

```sh
npm run openagent -- agent samples/notes "Which stores exist?" --model anthropic/<model>
```

It prints what the agent does, then its verdict with the tokens used. The agent can only read, unless
you add `--write`.

### Provider keys

On a Mac, save a key in the Keychain. The command asks for the key, so it stays out of your shell
history:

```sh
security add-generic-password -s openagent -a anthropic -w
```

During development, an environment variable works too, and wins over the Keychain:

| Provider     | Variable             |
| ------------ | -------------------- |
| `anthropic`  | `ANTHROPIC_API_KEY`  |
| `openai`     | `OPENAI_API_KEY`     |
| `google`     | `GEMINI_API_KEY`     |
| `openrouter` | `OPENROUTER_API_KEY` |

Other providers go in `~/.openagent/providers.json`, in OpenCode's format. A model server on your own
computer, such as Ollama, needs no key:

```json
{
  "ollama": {
    "package": "@opencode/ai/providers/openai-compatible",
    "settings": { "baseURL": "http://localhost:11434/v1" },
    "models": { "<model>": { "limit": { "context": 32000, "output": 8000 } } }
  }
}
```

### What an agent can reach

- A reading agent has no tool that changes files or runs commands.
- File tools refuse paths outside the working folder, also through links.
- On a Mac, commands of a writing agent run in the sandbox built into macOS. They can change only the
  working folder, and can't read your home folder, except for the tools on your `PATH` and Git's
  settings. The Keychain, other apps and other processes are out of reach.
- On other systems, commands are **not** confined. They run as you.
- Commands never get the provider keys in their environment.
- On a Mac, those commands reach only allowed sites. See below.
- Settings and plugins of your own OpenCode, or of the project, don't apply. The project's
  `AGENTS.md` or `CLAUDE.md` does.

### Which sites commands can reach

Package registries (npm, Yarn, PyPI, crates.io, Go and RubyGems) and nodejs.org always work. Allow
more for a project in its `.openagent/config.json`:

```json
{ "network": { "allow": ["github.com", "*.example.com", "api.example.com:8443"] } }
```

Agents can read this file but not change it. A refused site shows up in the run's events.

The engine runs a small proxy for this, and the sandbox blocks every other way out. Each agent has
its own secret for the proxy, which applies the rules of that agent's project. Several engines don't
interfere, because each has its own proxy on its own port.

The proxy sees site names, not the encrypted content, so an allowed site can receive anything the
agent can read. Commands can also reach all servers on your own computer, because tests need them. macOS's
certificate service is blocked, as it could carry data out. Tools written in Go need it for HTTPS, so
they probably can't download anything in the sandbox.

## Layout

- `packages/protocol`: message formats shared by the engine and its clients
- `packages/engine`: the engine and the `openagent` command-line tool
- `samples/notes`: a small web app that OpenAgent is tested on. It is a separate project with its
  own dependencies, as a user's project would be
