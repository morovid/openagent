import { randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import { once } from "node:events";
import { createServer, type IncomingMessage, request, type Server } from "node:http";
import { type AddressInfo, BlockList, connect, isIPv6, type ListenOptions } from "node:net";
import type { Duplex } from "node:stream";
import { isAllowed } from "./allowed-sites.ts";
import { LinkStream } from "./link-stream.ts";

/*
 * The only way out for an agent's commands. Each engine has one proxy and shares nothing with other
 * engines. Each agent has its own access with its own rules, so agents of different projects can
 * work at the same time.
 *
 * A container has no network, only a socket of its own that leads here. The program in
 * `packages/link` runs in the container and passes every connection to that socket. Through the
 * same socket, the proxy reaches the programs inside. So it also connects the containers of one
 * agent with each other, and containers of different agents never meet.
 *
 * Commands that run on the Mac itself use a port instead, and a secret that says who they are.
 *
 * The proxy sees host names only. What goes to an allowed site is encrypted and not looked at.
 */

export interface ProxyAccess {
  /** The address for `HTTPS_PROXY`, including the secret. */
  url: string;
  /** Allows one more site from now on. */
  allow(site: string): void;
  /** Creates the socket for one container. The agent's other containers reach it by this name. */
  connect(name: string, socketPath: string): Promise<void>;
  /** Connects to a port in one of the agent's containers. Rejects when nothing listens there. */
  reach(name: string, port: number): Promise<Duplex>;
  /** Resolves once the container is connected. */
  connected(name: string): Promise<void>;
  /** Opens a port that needs no secret, for a program that can't keep one. Returns its address. */
  listen(): Promise<string>;
  /** Takes the access away, also from connections that are still open. */
  revoke(): void;
}

/** Connections from inside a container that wait until someone wants to reach it. */
class Container {
  readonly #idle: Duplex[] = [];
  readonly #wanted: ((connection: Duplex) => void)[] = [];

  offer(connection: Duplex): void {
    const wanted = this.#wanted.shift();
    if (wanted) {
      wanted(connection);
      return;
    }
    this.#idle.push(connection);
    connection.once("close", () => this.#drop(connection));
  }

  #drop(connection: Duplex): void {
    const index = this.#idle.indexOf(connection);
    if (index >= 0) this.#idle.splice(index, 1);
  }

  async #take(): Promise<Duplex> {
    const idle = this.#idle.shift();
    if (idle) return idle;
    return new Promise((resolve, reject) => {
      const wanted = (connection: Duplex) => {
        clearTimeout(timer);
        resolve(connection);
      };
      const timer = setTimeout(() => {
        this.#wanted.splice(this.#wanted.indexOf(wanted), 1);
        reject(new Error("The container doesn't answer"));
      }, containerTimeoutMs);
      this.#wanted.push(wanted);
    });
  }

  async connected(): Promise<void> {
    this.offer(await this.#take());
  }

  async reach(port: number): Promise<Duplex> {
    const connection = await this.#take();
    connection.write(
      `HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: openagent-link\r\nOpenagent-Port: ${port}\r\n\r\n`,
    );
    // One byte says that a program listens on the port. Otherwise the connection just closes.
    return new Promise((resolve, reject) => {
      const settle = (act: () => void) => {
        clearTimeout(timer);
        connection.off("readable", read);
        connection.off("close", closed);
        connection.off("end", closed);
        act();
      };
      const read = () => {
        if (!connection.read(1)) return;
        const head = connection.read() ?? undefined;
        settle(() => resolve(new LinkStream(connection, head)));
      };
      const closed = () =>
        settle(() => {
          connection.destroy();
          reject(new Error(`Nothing listens on port ${port}`));
        });
      const timer = setTimeout(closed, containerTimeoutMs);
      connection.on("readable", read);
      connection.on("close", closed);
      connection.on("end", closed);
    });
  }
}

const containerTimeoutMs = 10_000;

export interface AccessOptions {
  /**
   * Lets it reach servers on this computer too, but only those its sites name, such as
   * `localhost:3000`.
   */
  ownServers?: boolean;
}

const ownNames = ["localhost", "127.0.0.1"];

interface Client {
  sites: string[];
  ownServers: boolean;
  refused: (site: string) => void;
  connections: Set<Duplex>;
  containers: Map<string, Container>;
  servers: Set<Server>;
  revoked: boolean;
}

export interface NetworkProxyOptions {
  /** Finds the address of a host. Tests replace it. */
  resolve?: (host: string) => Promise<string>;
  /** Tests allow it, because their sites run on this computer. */
  allowLocalAddresses?: boolean;
}

/*
 * Addresses on this computer or its network. A public name must not lead there. There is a list for
 * each kind of address, because Node also compares IPv4 addresses, as `::ffff:…`, with IPv6 rules.
 */
const local = { ipv4: new BlockList(), ipv6: new BlockList() };
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 3],
] as const) {
  local.ipv4.addSubnet(address, prefix, "ipv4");
}
// Everything outside 2000::/3, which is all that is public, plus two ways to wrap an IPv4 address.
for (const [address, prefix] of [
  ["::", 3],
  ["4000::", 2],
  ["8000::", 1],
  ["2001::", 32],
  ["2002::", 16],
] as const) {
  local.ipv6.addSubnet(address, prefix, "ipv6");
}

export function isLocal(address: string): boolean {
  const kind = isIPv6(address) ? "ipv6" : "ipv4";
  return local[kind].check(address, kind);
}

class Refusal extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export class NetworkProxy {
  readonly #clients = new Map<string, Client>();
  readonly #server: Server;
  readonly #resolve: (host: string) => Promise<string>;
  readonly #allowLocalAddresses: boolean;
  #port = 0;

  private constructor({ resolve, allowLocalAddresses = false }: NetworkProxyOptions) {
    this.#resolve = resolve ?? (async (host) => (await lookup(host)).address);
    this.#allowLocalAddresses = allowLocalAddresses;
    this.#server = this.#serve((incoming) => this.#identify(incoming));
  }

  #serve(identify: (incoming: IncomingMessage) => Client): Server {
    const server = createServer();
    server.on(
      "connect",
      (incoming, socket, head) => void this.#tunnel(identify, incoming, socket, head),
    );
    server.on("request", async (incoming, response) => {
      try {
        const client = identify(incoming);
        const url = parseUrl(incoming.url ?? "");
        const port = Number(url.port || 80);
        const address = await this.#admit(client, url.hostname, port);
        const { "proxy-authorization": _, "proxy-connection": __, ...headers } = incoming.headers;
        const outgoing = request({
          host: address,
          port,
          method: incoming.method,
          path: `${url.pathname}${url.search}`,
          // Always the site that was checked.
          headers: { ...headers, host: url.host },
          setHost: false,
        });
        track(client, incoming.socket);
        outgoing.on("response", (answer) => {
          response.writeHead(answer.statusCode ?? 502, answer.headers);
          answer.pipe(response);
          answer.on("error", () => response.destroy());
        });
        outgoing.on("error", () => {
          if (response.headersSent) response.destroy();
          else response.writeHead(502).end("The site could not be reached\n");
        });
        response.on("close", () => outgoing.destroy());
        incoming.pipe(outgoing);
      } catch (error) {
        const { status, message } = asRefusal(error);
        response.writeHead(status, challenge(status)).end(`${message}\n`);
      }
    });
    return server;
  }

  static async start(options: NetworkProxyOptions = {}): Promise<NetworkProxy> {
    const proxy = new NetworkProxy(options);
    await listen(proxy.#server, { host: "127.0.0.1", port: 0 });
    proxy.#port = (proxy.#server.address() as AddressInfo).port;
    return proxy;
  }

  /** Lets one agent reach these sites. `refused` hears of every other one it tries. */
  open(
    sites: readonly string[],
    refused: (site: string) => void = () => {},
    { ownServers = false }: AccessOptions = {},
  ): ProxyAccess {
    const secret = randomBytes(24).toString("base64url");
    const client: Client = {
      sites: [...sites],
      ownServers,
      refused,
      connections: new Set(),
      containers: new Map(),
      servers: new Set(),
      revoked: false,
    };
    this.#clients.set(secret, client);
    const find = (name: string) => {
      const container = client.containers.get(name);
      if (!container) throw new Error(`There is no container ${name}`);
      return container;
    };
    return {
      url: `http://agent:${secret}@127.0.0.1:${this.#port}`,
      allow: (site) => void client.sites.push(site),
      connect: (name, socketPath) => this.#connectContainer(client, name, socketPath),
      reach: async (name, port) => find(name).reach(port),
      connected: async (name) => find(name).connected(),
      listen: async () => {
        const server = this.#serve(() => client);
        client.servers.add(server);
        await listen(server, { host: "127.0.0.1", port: 0 });
        return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      },
      revoke: () => {
        this.#clients.delete(secret);
        end(client);
      },
    };
  }

  async #connectContainer(client: Client, name: string, socketPath: string): Promise<void> {
    const container = new Container();
    const server = createServer((incoming, response) => {
      // Something other than a normal connection was tried. There is no way to pass that on.
      if (incoming.url === "/datagram") client.refused(`${incoming.headers.host} (UDP)`);
      response.writeHead(incoming.url === "/datagram" ? 204 : 404).end();
    });
    server.on(
      "connect",
      (incoming, socket, head) =>
        void this.#tunnel(
          () => client,
          incoming,
          socket,
          head,
          () => new LinkStream(socket, head),
        ),
    );
    server.on("upgrade", (_incoming, socket) => {
      socket.on("error", () => socket.destroy());
      track(client, socket);
      container.offer(socket);
    });
    client.containers.set(name, container);
    client.servers.add(server);
    await listen(server, socketPath);
  }

  async close(): Promise<void> {
    for (const client of this.#clients.values()) end(client);
    this.#clients.clear();
    const closed = new Promise((resolve) => this.#server.close(resolve));
    this.#server.closeAllConnections();
    await closed;
  }

  async #tunnel(
    identify: (incoming: IncomingMessage) => Client,
    incoming: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    /** Turns the socket of a container into a stream, once the proxy has answered. */
    linked?: () => Duplex,
  ): Promise<void> {
    socket.on("error", () => socket.destroy());
    try {
      const client = identify(incoming);
      track(client, socket);
      const { hostname, port } = parseUrl(`http://${incoming.url}`);
      const site = await this.#dial(client, hostname, Number(port || 80));
      track(client, site);
      if (client.revoked || socket.destroyed) {
        site.destroy();
        socket.destroy();
        return;
      }
      socket.write("HTTP/1.1 200 Connection established\r\n\r\n");
      const own = linked?.() ?? socket;
      if (!linked) site.write(head);
      site.pipe(own);
      own.pipe(site);
      // A side that broke must not look like one that ended.
      for (const [one, other] of [
        [site, own],
        [own, site],
      ] as const) {
        one.on("error", () => other.destroy());
        one.on("close", () => {
          if (!one.readableEnded) other.destroy();
        });
      }
    } catch (error) {
      const { status, message } = asRefusal(error);
      refuse(socket, status, message);
    }
  }

  async #dial(client: Client, hostname: string, port: number): Promise<Duplex> {
    const container = client.containers.get(hostname);
    if (container) {
      return container.reach(port).catch((error: Error) => {
        throw new Refusal(502, `${hostname}: ${error.message}`);
      });
    }
    const site = connect({
      host: await this.#admit(client, hostname, port),
      port,
      allowHalfOpen: true,
    });
    await once(site, "connect").catch(() => {
      throw new Refusal(502, "The site could not be reached");
    });
    return site;
  }

  #identify({ headers }: IncomingMessage): Client {
    const [scheme, encoded = ""] = (headers["proxy-authorization"] ?? "").split(" ");
    const [, secret = ""] = Buffer.from(encoded, "base64").toString().split(":");
    const client = scheme?.toLowerCase() === "basic" ? this.#clients.get(secret) : undefined;
    if (!client) throw new Refusal(407, "OpenAgent doesn't know who is asking");
    return client;
  }

  /** The address to connect to. It is looked up once, so it can't change after the check. */
  async #admit(client: Client, bracketed: string, port: number): Promise<string> {
    const host = bracketed.replace(/^\[|\]$/g, "");
    const site = [80, 443].includes(port) ? host : `${host}:${port}`;
    if (!isAllowed(client.sites, host, port)) {
      client.refused(site);
      throw new Refusal(403, `OpenAgent doesn't allow ${site} for this project`);
    }
    // Left as a name, because some servers listen on only one of the two addresses of localhost.
    if (client.ownServers && ownNames.includes(host)) return host;
    let address: string;
    try {
      address = await this.#resolve(host);
    } catch {
      throw new Refusal(502, `${host} was not found`);
    }
    if (isLocal(address) && !this.#allowLocalAddresses) {
      client.refused(site);
      throw new Refusal(403, `${site} leads to a local address`);
    }
    // It may have been revoked during the lookup.
    if (client.revoked) throw new Refusal(407, "The work has ended");
    return address;
  }
}

async function listen(server: Server, where: string | ListenOptions): Promise<void> {
  server.listen(where);
  await once(server, "listening");
}

function end(client: Client): void {
  client.revoked = true;
  // Closing a server also removes its socket file.
  for (const server of client.servers) server.close();
  for (const connection of client.connections) connection.destroy();
}

function track(client: Client, connection: Duplex): void {
  if (client.connections.has(connection)) return;
  client.connections.add(connection);
  connection.once("close", () => client.connections.delete(connection));
}

function parseUrl(text: string): URL {
  const url = URL.parse(text);
  if (url?.protocol !== "http:") throw new Refusal(400, "The proxy can't handle this request");
  return url;
}

const asRefusal = (error: unknown) =>
  error instanceof Refusal ? error : new Refusal(500, "The proxy failed");

const challenge = (status: number): Record<string, string> =>
  status === 407 ? { "proxy-authenticate": 'Basic realm="OpenAgent"' } : {};

function refuse(socket: Duplex, status: number, message: string): void {
  const headers = Object.entries({
    ...challenge(status),
    "content-type": "text/plain",
    "content-length": String(Buffer.byteLength(message) + 1),
    connection: "close",
  }).map(([name, value]) => `${name}: ${value}\r\n`);
  socket.end(`HTTP/1.1 ${status} Refused\r\n${headers.join("")}\r\n${message}\n`);
}

/** What makes command-line tools use the proxy. Only some of them read the upper-case names. */
export function proxyVariables(url: string): Record<string, string> {
  // Node only knows the last one with brackets.
  const own = "localhost,127.0.0.1,::1,[::1]";
  return {
    HTTP_PROXY: url,
    HTTPS_PROXY: url,
    http_proxy: url,
    https_proxy: url,
    NO_PROXY: own,
    no_proxy: own,
    // Node's own `fetch` ignores the others without it.
    NODE_USE_ENV_PROXY: "1",
  };
}
