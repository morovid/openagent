import { Readable } from "node:stream";
import type { BrowserPicture } from "./contracts.ts";

/** The pictures as bytes, in the format that `BrowserView` describes. */
export function pictureStream(pictures: AsyncIterable<BrowserPicture>): Readable {
  const messages = async function* () {
    for await (const { view, picture } of pictures) {
      const text = Buffer.from(JSON.stringify(view));
      const lengths = Buffer.alloc(8);
      lengths.writeUInt32BE(text.length, 0);
      lengths.writeUInt32BE(picture?.length ?? 0, 4);
      yield Buffer.concat([lengths, text, ...(picture ? [picture] : [])]);
    }
  };
  // Holds as little as possible, so that a slow viewer gets the newest picture next.
  return Readable.from(messages(), { objectMode: false, highWaterMark: 1 });
}
