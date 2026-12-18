import { expect, it, vi } from "vitest";
import { clients, projects } from "@/lib/db/schema";
import { createExampleProject } from "../seed-demo-data";

it.each(["org", undefined])(
  "creates one demo client and linked project in scope %s",
  async (orgId) => {
    const values = vi.fn();
    const tx = {
      execute: vi.fn(),
      query: {
        clients: {
          findFirst: vi
            .fn()
            .mockResolvedValueOnce(undefined)
            .mockResolvedValue({ id: "existing" }),
        },
      },
      insert: vi.fn((table: unknown) => ({
        values: (row: unknown) => {
          values(row);
          return {
            returning: async () => [
              { id: table === clients ? "client" : "project" },
            ],
          };
        },
      })),
    };
    const db = {
      transaction: async (fn: (arg: typeof tx) => unknown) => fn(tx),
    };
    const create = () =>
      createExampleProject(
        db as never,
        { userId: "owner", orgId },
        { client: "Demo client", project: "Demo project" },
      );
    expect(await create()).toEqual({
      clientId: "client",
      projectId: "project",
    });
    const scope = { userId: "owner", organizationId: orgId ?? null };
    expect(values).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        ...scope,
        name: "Demo client",
        isDemoData: true,
      }),
    );
    expect(tx.insert).toHaveBeenNthCalledWith(2, projects);
    expect(values).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        ...scope,
        name: "Demo project",
        clientId: "client",
      }),
    );
    expect(await create()).toBeNull();
    expect(values).toHaveBeenCalledTimes(2);
  },
);
