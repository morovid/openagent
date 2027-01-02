import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { type AddressInfo, connect } from "node:net";
import { afterEach, beforeEach, expect, test } from "vitest";
import { isLocal, NetworkProxy, proxyVariables } from "../src/network-proxy.ts";

let site: Server;
let port: number;
let proxies: NetworkProxy[];

beforeEach(async () => {
  site = createServer((request, response) => {
    let body = "";
    request.on("data", (part) => {
      body += part;
    });
    request.on("end", () =>
      response.end(JSON.stringify({ host: request.headers.host, body, headers: request.headers })),
    );
  }).listen(0, "127.0.0.1");
  await once(site, "listening");
  port = (site.address() as AddressInfo).port;
  proxies = [];
});

afterEach(async () => {
  for (const proxy of proxies) await proxy.close();
  site.closeAllConnections();
  site.close();
});

/** All names lead to the site on this computer. */
async function start() {
  const resolve = async () => "127.0.0.1";
  const proxy = await NetworkProxy.start({ resolve, allowLocalAddresses: true });
  proxies.push(proxy);
  return proxy;
}

/** Uses curl, as an agent's command would. `-p` makes it ask for a tunnel, as it does for HTTPS. */
function curl(proxy: string, ...args: string[]): Promise<{ ok: boolean; output: string }> {
  const env = { PATH: process.env.PATH, ...proxyVariables(proxy) };
  return new Promise((resolve) =>
    execFile("curl", ["-sS", "--max-time", "5", ...args], { env }, (error, stdout, stderr) =>
      resolve({ ok: !error, output: stdout + stderr }),
    ),
  );
}

test.each([
  ["a tunnel", ["-p"]],
  ["a plain request", []],
])("an allowed site is reached with %s", async (_what, args) => {
  const { url } = (await start()).open([`good.example:${port}`]);
  const { ok, output } = await curl(url, ...args, "-d", "hello", `http://good.example:${port}/x`);
  expect(ok, output).toBe(true);
  expect(JSON.parse(output)).toMatchObject({ host: `good.example:${port}`, body: "hello" });
  expect(output).not.toContain("proxy-authorization");
});

test.each([
  ["a tunnel", ["-p"]],
  ["a plain request", []],
])("another site is refused and reported with %s", async (_what, args) => {
  const refused: string[] = [];
  const { url } = (await start()).open(["good.example"], (name) => refused.push(name));
  const { output } = await curl(url, ...args, `http://bad.example:${port}/`);
  expect(output).toMatch(/403|doesn't allow/);
  expect(output).not.toContain('"host"');
  expect(refused).toEqual([`bad.example:${port}`]);
});

test("a plain request can't name one site and ask another", async () => {
  const { url } = (await start()).open([`good.example:${port}`]);
  const { output } = await curl(url, "-H", "Host: bad.example", `http://good.example:${port}/`);
  expect(JSON.parse(output)).toMatchObject({ host: `good.example:${port}` });
});

test("agents of two projects share a proxy, each with its own rules", async () => {
  const proxy = await start();
  const one = proxy.open([`one.example:${port}`]);
  const two = proxy.open([`two.example:${port}`]);
  const reach = async (url: string, name: string) =>
    (await curl(url, "-p", `http://${name}.example:${port}/`)).ok;
  expect(
    await Promise.all([
      reach(one.url, "one"),
      reach(one.url, "two"),
      reach(two.url, "one"),
      reach(two.url, "two"),
    ]),
  ).toEqual([true, false, false, true]);
});

test("engines side by side have their own proxies, and don't accept each other's agents", async () => {
  const [one, two] = [await start(), await start()];
  const own = new URL(one.open([`good.example:${port}`]).url);
  const other = new URL(two.open([`good.example:${port}`]).url);
  expect(own.port).not.toBe(other.port);
  const target = `http://good.example:${port}/`;
  expect((await curl(own.href, "-p", target)).ok).toBe(true);
  own.port = other.port;
  expect((await curl(own.href, "-p", target)).output).toContain("407");
  // One engine closing doesn't disturb the other.
  await one.close();
  proxies = [two];
  expect((await curl(other.href, "-p", target)).ok).toBe(true);
});

test("a request without a known secret is refused", async () => {
  const proxy = await start();
  const { port: proxyPort } = new URL(proxy.open([`good.example:${port}`]).url);
  const { output } = await curl(
    `http://127.0.0.1:${proxyPort}`,
    "-p",
    `http://good.example:${port}/`,
  );
  expect(output).toContain("407");
});

test("revoking ends open connections and refuses new ones", async () => {
  const access = (await start()).open([`good.example:${port}`]);
  const { port: proxyPort, username, password } = new URL(access.url);
  const socket = connect(Number(proxyPort), "127.0.0.1");
  const login = Buffer.from(`${username}:${password}`).toString("base64");
  socket.write(
    `CONNECT good.example:${port} HTTP/1.1\r\nHost: x\r\nProxy-Authorization: Basic ${login}\r\n\r\n`,
  );
  expect(String((await once(socket, "data"))[0])).toContain("200");
  const closed = once(socket, "close");
  access.revoke();
  await closed;
  expect((await curl(access.url, "-p", `http://good.example:${port}/`)).ok).toBe(false);
});

test.each(["140.82.121.3", "1.1.1.1", "2606:4700::6810:622"])("%s is public", (address) => {
  expect(isLocal(address)).toBe(false);
});

test.each(["127.0.0.1", "192.168.1.1", "169.254.169.254", "::1", "fd00::1", "::ffff:10.0.0.1"])(
  "an allowed name that leads to the local address %s is refused",
  async (address) => {
    const proxy = await NetworkProxy.start({ resolve: async () => address });
    proxies.push(proxy);
    const { output } = await curl(proxy.open(["good.example"]).url, "http://good.example/");
    expect(output).toContain("local address");
  },
);
