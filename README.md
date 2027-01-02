# OpenAgent

A local orchestrator that takes a coding task from idea to a verified change.

Early development: a run goes through the whole flow, with returns, questions and limits, but every
step is a stand-in that does no work yet. The part that runs agents exists and can be tried alone. The
Mac app shows runs and their test browsers, but creating and answering them still needs the command-line tool.

## Develop

You need Node 24. The exact version is in `.nvmrc`. Tests of containers are skipped unless Apple's
`container` or Docker is running.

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

## Mac app

```sh
npm run app        # build packages/app/dist/OpenAgent.app
npm run app:test   # test it
```

This needs a Mac with Apple silicon, macOS 26, Xcode 26 and a current Rust (`rustup default stable`).
The first build downloads Node and [TinyASR](https://github.com/dkaraush/tinyasr), which recognizes
speech. The finished app contains everything it runs, so a Mac that only uses it needs none of these.

The app starts its own engine, and a new one if it crashes. Closing the window leaves the engine and its
runs working. Quitting the app stops the engine, and the runs continue when it starts again. If an engine
runs already, for example in a terminal, the app uses that one and leaves it running. Both keep their data
in `~/.openagent`, so the command-line tool also works with the app's engine. The engine writes its
messages to `engine.log` there.

The app is signed for use on your own Mac only. To sign it as a developer, name a certificate from your
Keychain: `npm run app -- --sign "Developer ID Application: …"`.

Messages from the engine are Swift types generated from `packages/protocol`. Run `npm run swift-types`
after you change that package.

## Test browser

Each run can have a browser to test a web app in. It has no window and starts with a clean profile. It
never uses your pointer, your keyboard or your own browser. Start the app you want to test, then open it,
either with the globe button in the Mac app or from the command line:

```sh
npm run openagent -- browser <run> http://localhost:3000
```

The Mac app shows the page live. With "Take Over" you use it yourself, and scripts wait until you hand it
back. A script is a list of actions. Elements are found as in
[Playwright](https://playwright.dev/docs/other-locators):

```json
[
  { "kind": "fill", "target": "role=textbox[name=\"New note\"]", "text": "Milk" },
  { "kind": "click", "target": "role=button[name=\"Add\"]" },
  { "kind": "wait-for", "target": "text=Milk" },
  { "kind": "screenshot" }
]
```

```sh
npm run openagent -- browser <run> http://localhost:3000 --script script.json
npm run openagent -- browser <run> --close
```

Screenshots, console messages and failed requests are saved with the run. The browser closes when the run
or the engine ends.

Pages load only from addresses you opened and from the sites in the project's `network.allow`. An app that
uses another server on your computer needs that one in the list too, such as `localhost:8080`.

The first browser downloads Chromium's version without a window into `~/.openagent/browsers`. Set
`OPENAGENT_CHROMIUM` to use another program.

When you take over, some things don't work yet: file choosers, lists inside embedded pages, pop-ups for
dates and colors, and copying text from the page to your Mac.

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
- Commands run in a Linux container that holds the working folder and nothing else of your computer.
  Git's own files and the project's `.openagent` folder can only be read there.
- Commands have no network. They reach allowed sites and the project's services, and nothing else.
- Commands never get the provider keys.
- Settings and plugins of your own OpenCode, or of the project, don't apply. The project's
  `AGENTS.md` or `CLAUDE.md` does.

### Containers

On a Mac, commands run with [Apple's container tool](https://github.com/apple/container). Install it,
and start its service with `container system start`. On Linux, Docker is used.

A project chooses the image for its commands, and the services it needs, in `.openagent/config.json`:

```json
{
  "commands": { "image": "node:24-bookworm" },
  "services": {
    "db": {
      "image": "postgres:18",
      "environment": { "POSTGRES_PASSWORD": "notes" },
      "ports": [5432],
      "ready": ["pg_isready", "-h", "127.0.0.1"]
    },
    "api": {
      "image": "node:24-bookworm",
      "command": ["npm", "start"],
      "project": true,
      "ports": [8080]
    }
  }
}
```

Each agent gets all of these for itself, so agents don't disturb each other's data. They start with the
agent's first command, one after the other in the given order, and are removed when the agent ends.
Commands and services reach each other by name, such as `db:5432`. With `project`, a service gets the
working folder too.

Dependencies with compiled parts, such as some npm packages, are installed for Linux in the working
folder. Install them again before you use that folder on your Mac.

A project that needs the Mac itself, for example for Xcode, sets `"commands": { "macOS": true }`. Its
commands then run on the Mac in the sandbox built into macOS. They can change only the working folder
and can't read your home folder, except for the tools on your `PATH` and Git's settings. They can also
reach all servers on your own computer, and it has no services. Tools written in Go probably can't
download anything there, because macOS's certificate service is blocked.

### Which sites commands can reach

Package registries (npm, Yarn, PyPI, crates.io, Go and RubyGems) and nodejs.org always work. Allow
more for a project in its `.openagent/config.json`:

```json
{ "network": { "allow": ["github.com", "*.example.com", "api.example.com:8443"] } }
```

A program that tries another site sees a refused connection. The agent is told which sites were
blocked, and can ask for one. You decide, and your answer counts until the run ends:

```sh
npm run openagent -- site <run> <site>
npm run openagent -- site <run> <site> --deny
```

Every connection goes through the proxy of the engine, without any settings in the container: a small
program in it (`packages/link`) catches all traffic and passes it on through a socket. So it also works
for tools that ignore proxy settings. Programs in the container can't look up names or reach an address
in another way. UDP, except for name lookups, and connections to IPv6 addresses don't work. Several
engines don't interfere, because each has its own proxy.

The proxy sees site names, not the encrypted content, so an allowed site can receive anything the
agent can read.

## Layout

- `packages/protocol`: message formats shared by the engine and its clients
- `packages/app`: the Mac app. `OpenAgentCore` in it talks to the engine, and also builds on Linux
- `packages/engine`: the engine and the `openagent` command-line tool
- `packages/link`: the program that connects a container to the engine. It is written in Go and built
  on first use, in a container if Go isn't installed
- `samples/notes`: a small web app that OpenAgent is tested on. It is a separate project with its
  own dependencies, as a user's project would be
