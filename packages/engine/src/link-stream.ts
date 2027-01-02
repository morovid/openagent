import { Duplex } from "node:stream";

/*
 * One connection between the engine and a container, over a socket that Apple's `container` passes
 * on. It stalls when one side stops reading, or ends its half of the socket while data is still on
 * the way. So both sides always read, and say in the stream itself how much they can take and when
 * their data ends. The engine closes the socket. `packages/link/stream.go` is the other side.
 *
 * A frame has one byte for its kind and four for a number, which is the length of the data that
 * follows, or how many more bytes may be sent.
 */

const kinds = { data: 0, credit: 1, end: 2, done: 3, reset: 4 } as const;
const headerBytes = 5;
/** How much may be on the way without being taken. This limits the memory for each connection. */
export const windowBytes = 1024 * 1024;
const maxDataBytes = 64 * 1024;

function frame(kind: keyof typeof kinds, number = 0): Buffer {
  const header = Buffer.alloc(headerBytes);
  header.writeUInt8(kinds[kind]);
  header.writeUInt32BE(number, 1);
  return header;
}

export class LinkStream extends Duplex {
  readonly #socket: Duplex;
  #received: Buffer[] = [];
  #receivedBytes = 0;
  /** How much the other side can still take. */
  #credit = windowBytes;
  #waiting: (() => void) | undefined;
  /** What was received, but not yet announced as taken. */
  #owed = 0;
  /** How much the other side may still send. */
  #allowance = windowBytes;
  #ended = false;
  #done: (() => void) | undefined;

  /** Takes over the socket. `head` is what was already read from it. */
  constructor(socket: Duplex, head: Buffer = Buffer.alloc(0)) {
    super();
    this.#socket = socket;
    socket.on("error", (error) => this.destroy(error));
    // The container never ends its half alone, so this also means that it is gone.
    for (const event of ["end", "close"]) {
      socket.on(event, () => {
        if (!this.destroyed) this.destroy(new Error("The connection to the container broke"));
      });
    }
    socket.on("data", (part: Buffer) => this.#receive(part));
    if (head.length > 0) this.#receive(head);
  }

  #receive(part: Buffer): void {
    this.#received.push(part);
    this.#receivedBytes += part.length;
    while (!this.destroyed && this.#receivedBytes >= headerBytes) {
      const header = this.#peekHeader();
      const length = header.readUInt8() === kinds.data ? header.readUInt32BE(1) : 0;
      if (length > this.#allowance) {
        this.destroy(new Error("The container sent more than it may"));
        return;
      }
      if (this.#receivedBytes < headerBytes + length) return;
      this.#take(headerBytes);
      this.#handle(header.readUInt8(), header.readUInt32BE(1));
    }
  }

  #peekHeader(): Buffer {
    const [first] = this.#received;
    if (first && first.length >= headerBytes) return first.subarray(0, headerBytes);
    const all = Buffer.concat(this.#received);
    this.#received = [all];
    return all.subarray(0, headerBytes);
  }

  #take(length: number): Buffer {
    const parts: Buffer[] = [];
    let missing = length;
    while (missing > 0) {
      const part = this.#received.shift() as Buffer;
      if (part.length > missing) this.#received.unshift(part.subarray(missing));
      parts.push(part.subarray(0, missing));
      missing -= Math.min(part.length, missing);
    }
    this.#receivedBytes -= length;
    return parts.length === 1 ? (parts[0] as Buffer) : Buffer.concat(parts);
  }

  #handle(kind: number, number: number): void {
    switch (kind) {
      case kinds.data: {
        const data = this.#take(number);
        if (this.#ended || number === 0) break;
        this.#allowance -= number;
        this.#owed += number;
        // Otherwise `_read` is called once the rest has been taken.
        if (this.push(data)) this.#grant();
        break;
      }
      case kinds.credit: {
        this.#credit += number;
        const waiting = this.#waiting;
        this.#waiting = undefined;
        waiting?.();
        break;
      }
      case kinds.end:
        this.#ended = true;
        this.push(null);
        break;
      case kinds.done:
        this.#done?.();
        break;
      default:
        this.destroy(new Error("The container ended the connection"));
    }
  }

  #grant(): void {
    if (this.#owed === 0 || this.#ended) return;
    this.#socket.write(frame("credit", this.#owed));
    this.#allowance += this.#owed;
    this.#owed = 0;
  }

  override _read(): void {
    this.#grant();
  }

  override _write(chunk: Buffer, _encoding: string, callback: (error?: Error) => void): void {
    let rest = chunk;
    const send = () => {
      while (rest.length > 0) {
        const length = Math.min(rest.length, this.#credit, maxDataBytes);
        if (length === 0) {
          this.#waiting = send;
          return;
        }
        this.#credit -= length;
        this.#socket.write(frame("data", length));
        this.#socket.write(rest.subarray(0, length));
        rest = rest.subarray(length);
      }
      callback();
    };
    send();
  }

  /** Waits until the container has everything, because closing the socket earlier could lose it. */
  override _final(callback: (error?: Error) => void): void {
    this.#done = callback;
    this.#socket.write(frame("end"));
  }

  override _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
    this.#socket.destroy();
    callback(error);
  }
}
