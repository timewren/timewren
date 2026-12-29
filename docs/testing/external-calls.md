# Vitest tests never call external services

The unit and integration tests (`vitest.config.ts`) and the database tests (`vitest.dbtest.config.ts`) run with `src/test/no-external-calls-setup.ts`. A connection to anything but this machine or the test database is refused, and the test that made it fails, even when the code swallows the error.

The test database is the host in `TEST_DATABASE_URL`. The host in `DATABASE_URL` counts only in the model tests (`TT_DB_TESTS=1`).

A call that a test does not wait for is refused too, but it can be reported on the next test, or not at all after the last test in a file.

The message names the host:

```
The test called api.example.com for real. Replace the call with a fake one
```

Replace the call in the test, for example with `vi.stubGlobal("fetch", ...)`, `vi.spyOn(...)` or `vi.mock(...)`. There is no list of exceptions: a test that needs a server starts one on `127.0.0.1`. To test a host name, pass a `lookup` that answers `127.0.0.1`.

Name lookups through `dns.lookup` are refused in the same way. These are not covered:

- other DNS queries (`dns.resolve`), UDP and worker threads
- programs that a test starts
- `globalSetup` files
- the separate Vitest configurations under `scripts/`
- Playwright tests, including `tests/synthetic`
- tests run with `node --test`
