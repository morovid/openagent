import { randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import { createServer, type IncomingMessage, request, type Server } from "node:http";
import { type AddressInfo, BlockList, connect, isIPv6 } from "node:net";
import type { Duplex } from "node:stream";
import { isAllowed } from "./allowed-sites.ts";

/*
 * The only way from an agent's commands to the internet. Each engine has one proxy, on a port of
 * its own, so engines share nothing. Each agent gets a secret of its own, and the proxy applies the
 * rules that belong to it. So agents of different projects can work at the same time.
 *
 * It sees host names only. What goes to an allowed site is encrypted and not looked at.
 */

export interface ProxyAccess {
  /** The address for `HTTPS_PROXY`, including the secret. */
  url: string;
  /** Takes the access away, also from connections that are still open. */
  revoke(): void;
}

interface Client {
  sites: readonly string[];
  refused: (site: string) => void;
  connections: Set<Duplex>;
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
    this.#server = createServer();
    this.#server.on(
      "connect",
      (incoming, socket, head) => void this.#tunnel(incoming, socket, head),
    );
    this.#server.on("request", async (incoming, response) => {
      try {
        const client = this.#identify(incoming);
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
  }

  static async start(options: NetworkProxyOptions = {}): Promise<NetworkProxy> {
    const proxy = new NetworkProxy(options);
    await new Promise<void>((resolve, reject) => {
      proxy.#server.once("error", reject);
      proxy.#server.listen(0, "127.0.0.1", resolve);
    });
    proxy.#port = (proxy.#server.address() as AddressInfo).port;
    return proxy;
  }

  /** Lets one agent reach these sites. `refused` hears of every other one it tries. */
  open(sites: readonly string[], refused: (site: string) => void = () => {}): ProxyAccess {
    const secret = randomBytes(24).toString("base64url");
    const client: Client = { sites, refused, connections: new Set() };
    this.#clients.set(secret, client);
    return {
      url: `http://agent:${secret}@127.0.0.1:${this.#port}`,
      revoke: () => {
        this.#clients.delete(secret);
        for (const connection of client.connections) connection.destroy();
      },
    };
  }

  async close(): Promise<void> {
    for (const client of this.#clients.values()) {
      for (const connection of client.connections) connection.destroy();
    }
    this.#clients.clear();
    const closed = new Promise((resolve) => this.#server.close(resolve));
    this.#server.closeAllConnections();
    await closed;
  }

  async #tunnel(incoming: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    socket.on("error", () => socket.destroy());
    try {
      const client = this.#identify(incoming);
      const { hostname, port } = parseUrl(`http://${incoming.url}`);
      const address = await this.#admit(client, hostname, Number(port || 80));
      const site = connect({ host: address, port: Number(port || 80) });
      track(client, socket);
      track(client, site);
      site.on("error", () => {
        if (site.connecting || !site.remoteAddress)
          refuse(socket, 502, "The site could not be reached");
        else socket.destroy();
      });
      site.on("connect", () => {
        socket.write("HTTP/1.1 200 Connection established\r\n\r\n");
        site.write(head);
        site.pipe(socket);
        socket.pipe(site);
      });
      site.on("close", () => socket.end());
      socket.on("close", () => site.destroy());
    } catch (error) {
      const { status, message } = asRefusal(error);
      refuse(socket, status, message);
    }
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
    if (![...this.#clients.values()].includes(client)) throw new Refusal(407, "The work has ended");
    return address;
  }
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
