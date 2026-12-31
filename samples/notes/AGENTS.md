# Notes

A small web app: an API in `src`, a page without a build step in `public`, tests in `test`.

- Run `npm run check` before you finish. It runs the type check, lint and tests.
- `npm start` serves the app on `PORT`, 3000 by default.
- Notes are kept in memory unless `DATABASE_URL` points to Postgres. `compose.yaml` starts one.
- Set `TEST_DATABASE_URL` to run the storage tests against Postgres too. They empty the table.
- Both stores must behave the same, so add storage tests to the shared list in `store.test.ts`.
