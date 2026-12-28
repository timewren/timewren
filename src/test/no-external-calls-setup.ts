/** setupFile for alle tests: se no-external-calls.ts. */
import { afterAll, afterEach } from "vitest";
import { assertNoExternalCalls } from "./no-external-calls";

afterEach(assertNoExternalCalls);
// Kald fra beforeAll og kald, der først kommer efter den sidste test.
afterAll(assertNoExternalCalls);
