import type { AddressInfo } from "node:net";
import { createApp } from "./app.ts";
import { memoryStore, postgresStore } from "./store.ts";

const databaseUrl = process.env.DATABASE_URL;
const store = databaseUrl ? await postgresStore(databaseUrl) : memoryStore();
const server = createApp(store);

server.listen(Number(process.env.PORT ?? 3000), "127.0.0.1", () => {
  const { port } = server.address() as AddressInfo;
  console.log(`Notes on http://localhost:${port} (${databaseUrl ? "Postgres" : "memory"})`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    server.close(() => store.close());
    server.closeAllConnections();
  });
}
