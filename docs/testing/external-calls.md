# Tests never call external services

Every test (unit, integration and database) runs with `src/test/no-external-calls-setup.ts`. A connection to anything but this machine or the test database is refused, and the test that made it fails, even when the code swallows the error.

The message names the host:

```
The test called api.example.com for real. Replace the call with a fake one
```

Replace the call in the test, for example with `vi.stubGlobal("fetch", ...)`, `vi.spyOn(...)` or `vi.mock(...)`. There is no list of exceptions: a test that needs a server starts one on `127.0.0.1`. To test a host name, pass a `lookup` that answers `127.0.0.1`.

Name lookups through `dns.lookup` are refused in the same way. Other DNS queries (`dns.resolve`), UDP, worker threads, programs that a test starts and the separate configurations under `scripts/` are not covered.
