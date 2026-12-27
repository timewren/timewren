import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildOrganizationDeletionSql } from "@/lib/organization-deletion";
import { connectTestDb, testPostgres } from "@/test/test-db";

// Integration: kræver en Postgres (TEST_DATABASE_URL). Minimalt skema med
// samme FK-semantik som prod: tabeller, der refererer organizations UDEN
// cascade (derfor fejlede Better-Auths organization.delete), og en kæde
// (tidspost -> kunde) der kræver flere gennemløb.
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

describe.skipIf(!TEST_DATABASE_URL)(
  "buildOrganizationDeletionSql (integration)",
  () => {
    const client = testPostgres({ max: 1 });
    const schema = `org_del_${Date.now()}`;

    beforeAll(async () => {
      await connectTestDb(client);
      await client.unsafe(`CREATE SCHEMA ${schema}`);
      await client.unsafe(`SET search_path TO ${schema}`);
      await client.unsafe(`
        CREATE TABLE "user" (id text PRIMARY KEY);
        CREATE TABLE organizations (id text PRIMARY KEY, name text);
        CREATE TABLE verification (id text PRIMARY KEY, identifier text, value text);
        CREATE TABLE members (
          id serial PRIMARY KEY,
          organization_id text NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
          role text NOT NULL
        );
        CREATE TABLE session (
          id serial PRIMARY KEY,
          "userId" text NOT NULL REFERENCES "user"(id),
          "activeOrganizationId" text
        );
        CREATE TABLE subscriptions (
          id serial PRIMARY KEY,
          organization_id text REFERENCES organizations(id),
          user_id text REFERENCES "user"(id),
          status text
        );
        CREATE TABLE clients (
          id serial PRIMARY KEY,
          organization_id text REFERENCES organizations(id),
          user_id text REFERENCES "user"(id)
        );
        CREATE TABLE time_entries (
          id serial PRIMARY KEY,
          organization_id text REFERENCES organizations(id),
          user_id text REFERENCES "user"(id),
          client_id int REFERENCES clients(id)
        );
        CREATE TABLE recurring_time_templates (id serial PRIMARY KEY, organization_id text REFERENCES organizations(id), user_id text, is_active boolean);
        CREATE TABLE generated_time_entries (
          id serial PRIMARY KEY,
          recurring_template_id int REFERENCES recurring_time_templates(id),
          time_entry_id int REFERENCES time_entries(id)
        );
        CREATE TABLE prepaid_packages (id serial PRIMARY KEY, organization_id text REFERENCES organizations(id), user_id text);
        CREATE TABLE prepaid_usage (
          id serial PRIMARY KEY,
          prepaid_package_id int REFERENCES prepaid_packages(id),
          time_entry_id int REFERENCES time_entries(id)
        );

        INSERT INTO "user" VALUES ('owner'), ('colleague'), ('other');
        INSERT INTO organizations VALUES ('doomed', 'Acme ApS'), ('keep', 'Other');
        -- Egen org til låsetesten, så den ikke deler data med slettetesten.
        INSERT INTO organizations VALUES ('locked', 'Lock ApS');
        -- Og til ikke-ejertesten, så den ikke afhænger af slettetestens rækkefølge.
        INSERT INTO organizations VALUES ('guarded', 'Guard ApS');
        INSERT INTO members (organization_id, user_id, role) VALUES
          ('doomed', 'owner', 'owner'), ('doomed', 'colleague', 'member'),
          ('keep', 'other', 'owner'), ('locked', 'owner', 'owner'),
          ('guarded', 'owner', 'owner'), ('guarded', 'colleague', 'member');
        INSERT INTO session ("userId", "activeOrganizationId") VALUES
          ('owner', 'doomed'), ('colleague', 'doomed'), ('other', 'keep');
        INSERT INTO subscriptions (organization_id, user_id, status) VALUES
          ('doomed', 'owner', 'trialing'), ('keep', 'other', 'active');
        INSERT INTO clients (organization_id, user_id) VALUES ('doomed', 'owner'), ('keep', 'other');
        INSERT INTO time_entries (organization_id, user_id, client_id) VALUES
          ('doomed', 'colleague', 1), ('keep', 'other', 2);
        -- Personlig tid uden org hos ejeren: må ikke røres
        INSERT INTO time_entries (organization_id, user_id, client_id) VALUES (NULL, 'owner', NULL);
        INSERT INTO recurring_time_templates (organization_id, user_id, is_active) VALUES ('doomed', 'owner', true);
        INSERT INTO generated_time_entries (recurring_template_id, time_entry_id) VALUES (1, 1);
        INSERT INTO prepaid_packages (organization_id, user_id) VALUES ('doomed', 'owner');
        INSERT INTO prepaid_usage (prepaid_package_id, time_entry_id) VALUES (1, 1);
        -- Spor af opsagte pladser: ejerens personlige består
        INSERT INTO verification VALUES
          ('paid-seats:doomed', 'paid-seats:doomed', '[]'),
          ('paid-seats:keep', 'paid-seats:keep', '[]'),
          ('seat-stop:s1', 'seat-stop:plan-1', 'with-plan:doomed'),
          ('seat-stop:s2', 'seat-stop:plan-2', 'with-plan:keep'),
          ('seat-stop:s3', 'seat-stop:plan-3', 'seats-only:owner');
      `);
    });

    afterAll(async () => {
      await client.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await client.end();
    });

    it("afviser en ikke-ejer og lader alt stå", async () => {
      await expect(
        client.unsafe(buildOrganizationDeletionSql("guarded", "colleague")),
      ).rejects.toThrow(/ikke ejer/);
      expect(
        await client`SELECT id FROM organizations WHERE id = 'guarded'`,
      ).toEqual([{ id: "guarded" }]);
    });

    it("venter på et checkout, der holder org'ens checkout-lås, og sletter først derefter", async () => {
      // Et checkout under oprettelse (withTimewrenCheckoutLock) holder låsen;
      // sletningen må først gå i gang, når checkout'et er færdigt.
      const checkout = testPostgres({ max: 1 });
      const probe = testPostgres({ max: 1 });
      await connectTestDb(checkout, probe);
      const released = Promise.withResolvers<void>();
      const locked = Promise.withResolvers<void>();
      const holder = checkout.begin(async (tx) => {
        await tx`select pg_advisory_xact_lock(hashtext('timewren-checkout:locked'))`;
        locked.resolve();
        await released.promise;
      });
      try {
        await locked.promise;
        let done = false;
        const deletion = client
          .unsafe(buildOrganizationDeletionSql("locked", "owner"))
          .then(() => {
            done = true;
          });
        await new Promise((r) => setTimeout(r, 500));
        expect(done).toBe(false);
        expect(
          await probe.unsafe(
            `SELECT id FROM ${schema}.organizations WHERE id = 'locked'`,
          ),
        ).toEqual([{ id: "locked" }]);
        released.resolve();
        await holder;
        await deletion;
        expect(done).toBe(true);
      } finally {
        released.resolve();
        await holder.catch(() => {});
        await checkout.end();
        await probe.end();
      }
      expect(
        await client`SELECT id FROM organizations WHERE id = 'locked'`,
      ).toEqual([]);
    });

    it("sletter org'en med alle data, men intet hos andre orgs eller personligt", async () => {
      await client.unsafe(buildOrganizationDeletionSql("doomed", "owner"));

      expect(
        await client`SELECT id FROM organizations WHERE id NOT IN ('locked', 'guarded')`,
      ).toEqual([{ id: "keep" }]);
      expect(await client`SELECT organization_id FROM subscriptions`).toEqual([
        { organization_id: "keep" },
      ]);
      expect(
        await client`SELECT organization_id, user_id FROM time_entries ORDER BY id`,
      ).toEqual([
        { organization_id: "keep", user_id: "other" },
        { organization_id: null, user_id: "owner" },
      ]);
      expect(await client`SELECT count(*)::int AS n FROM clients`).toEqual([
        { n: 1 },
      ]);
      expect(
        await client`SELECT count(*)::int AS n FROM prepaid_usage`,
      ).toEqual([{ n: 0 }]);
      // Retten til betalte pladser og sporet forsvinder med organisationen
      expect(await client`SELECT id FROM verification ORDER BY id`).toEqual([
        { id: "paid-seats:keep" },
        { id: "seat-stop:s2" },
        { id: "seat-stop:s3" },
      ]);
      // Brugerne består; sessionerne mister kun den slettede org.
      expect(await client`SELECT count(*)::int AS n FROM "user"`).toEqual([
        { n: 3 },
      ]);
      expect(
        await client`SELECT "userId", "activeOrganizationId" FROM session ORDER BY id`,
      ).toEqual([
        { userId: "owner", activeOrganizationId: null },
        { userId: "colleague", activeOrganizationId: null },
        { userId: "other", activeOrganizationId: "keep" },
      ]);
    });
  },
);
