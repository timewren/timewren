/** setupFile for alle tests: se no-external-calls.ts. */
import { afterAll, afterEach } from "vitest";
import { assertNoExternalCalls } from "./no-external-calls";

afterEach(assertNoExternalCalls);
// Reports what no afterEach has seen, e.g. a call from afterAll. A call that no
// test waits for can still come too late to be reported.
afterAll(assertNoExternalCalls);
