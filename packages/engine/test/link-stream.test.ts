import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { type AddressInfo, connect, createServer, type Socket } from "node:net";
import { buffer } from "node:stream/consumers";
import { setTimeout as delay } from "node:timers/promises";
import { expect, test, vi } from "vitest";
import { LinkStream, windowBytes } from "../src/link-stream.ts";

const frame = (kind: number, number: number, data = Buffer.alloc(0)) => {
  const header = Buffer.from([kind, 0, 0, 0, 0]);
  header.writeUInt32BE(number, 1);
  return Buffer.concat([header, data]);
};

/** A stream, and the other end of its socket. */
async function open() {
  const server = createServer({ allowHalfOpen: true }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const container = connect((server.address() as AddressInfo).port, "127.0.0.1");
  const [socket] = (await once(server, "connection")) as [Socket];
  server.close();
  container.on("error", () => {});
  const sent: Buffer[] = [];
  container.on("data", (part: Buffer) => sent.push(part));
  return { stream: new LinkStream(socket), container, sent: () => Buffer.concat(sent) };
}

test("frames are put together again, wherever the socket cuts them", async () => {
  const { stream, container } = await open();
  const data = randomBytes(300);
  const frames = Buffer.concat([
    frame(0, 100, data.subarray(0, 100)),
    frame(0, 200, data.subarray(100)),
    frame(2, 0),
  ]);
  container.setNoDelay(true);
  const received = buffer(stream);
  for (const byte of frames) container.write(Buffer.from([byte]));
  expect((await received).equals(data)).toBe(true);
  stream.destroy();
});

test("the socket closes only when both sides have ended and the container has everything", async () => {
  const { stream, container, sent } = await open();
  stream.resume().end("bye");
  await vi.waitFor(() => expect(sent().at(-5)).toBe(2));
  container.write(frame(2, 0));
  await delay(50);
  expect(stream.destroyed).toBe(false);
  container.write(frame(3, 0));
  await once(container, "end");
  expect(stream.errored).toBe(null);
});

test("a container that takes nothing holds the sender back, until it does", async () => {
  const { stream, container, sent } = await open();
  stream.write(randomBytes(2 * windowBytes));
  await delay(100);
  expect(sent().length).toBeLessThan(1.1 * windowBytes);
  container.write(frame(1, windowBytes));
  await vi.waitFor(() => expect(sent().length).toBeGreaterThan(2 * windowBytes));
  stream.destroy();
});

test("a container only hears that it may send more once its data was taken", async () => {
  const { stream, container, sent } = await open();
  for (let kilobytes = 0; kilobytes < 512; kilobytes += 64) {
    container.write(frame(0, 65_536, randomBytes(65_536)));
  }
  await delay(100);
  const granted = () => {
    let sum = 0;
    for (let at = 0; at < sent().length; at += 5) sum += sent().readUInt32BE(at + 1);
    return sum;
  };
  expect(granted()).toBeLessThan(2 * 65_536);
  stream.resume();
  await vi.waitFor(() => expect(granted()).toBe(512 * 1024));
  stream.destroy();
});

test.each([
  ["sends more than it may", frame(0, windowBytes + 1), "more than it may"],
  ["gives up", frame(4, 0), "ended the connection"],
  ["disappears", undefined, "broke"],
])("a container that %s is not mistaken for one that ended", async (_what, data, message) => {
  const { stream, container } = await open();
  if (data) container.write(data);
  else container.destroy();
  const [error] = await once(stream, "error");
  expect(error.message).toContain(message);
});
