import { once } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/** A page for each thing a browser has to deal with. */
const pages: Record<string, string> = {
  "/": `<title>Start</title>
    <input id="text" aria-label="Text"><button onclick="result.textContent = 'Hello ' + text.value">Greet</button>
    <p id="result"></p><a href="/second">Second</a> <a href="/second" target="_blank">New page</a>`,
  "/second": `<title>Second</title><h1>Second page</h1><button onclick="window.close()">Close</button>`,
  "/messages": `<title>Messages</title><script>
    console.log("first", 1); console.error("broken"); fetch("/missing")
    fetch("http://example.com/").catch(() => {})
    setTimeout(() => { throw new Error("unhandled") })</script>`,
  "/dialogs": `<title>Dialogs</title>
    <button id="ask" onclick="document.title = String(confirm('Delete it?'))" style="position:fixed;left:0;top:0;width:200px;height:100px">Ask</button>
    <button id="name" onclick="document.title = prompt('Name?', 'Ada')" style="position:fixed;left:200px;top:0;width:200px;height:100px">Name</button>`,
  "/list": `<title>List</title><select id="list" style="position:fixed;left:0;top:0;width:200px;height:100px"
    onchange="document.title = list.value"><option>One<option disabled>Two<option>Three</select>`,
  "/hands": `<title>Hands</title><body style="height:5000px;margin:0">
    <input id="text" style="position:fixed;left:0;top:0;width:400px;height:100px"><script>
    text.ondblclick = (e) => { document.title = "twice" + (e.shiftKey ? " with Shift" : "") }
    text.onkeydown = (e) => { if (e.key === "Enter") document.title = text.value }
    addEventListener("scroll", () => { document.title = "scrolled" })</script>`,
  "/visits": `<title>Visits</title><p></p><script>
    localStorage.visits = Number(localStorage.visits ?? 0) + 1
    document.querySelector("p").textContent = "Visits: " + localStorage.visits</script>`,
  "/endless": `<title>Endless</title><script>for (let i = 0; i < 1000; i++) console.log(i)</script>`,
};

export async function startSite(): Promise<{ url: string; server: Server }> {
  const server = createServer(({ url = "" }, response) => {
    const page = pages[url];
    response.writeHead(page ? 200 : 404, { "content-type": "text/html; charset=utf-8" });
    response.end(page ?? "Not here");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { url: `http://localhost:${(server.address() as AddressInfo).port}`, server };
}
