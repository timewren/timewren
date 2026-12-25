// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrandProvider } from "@/components/BrandContext";
import { loadMessages } from "@/i18n/messages/load";
import { getBrand } from "@/lib/brand";
import { WaitingForTeam } from "./WaitingForTeam";

const h = vi.hoisted(() => ({
  accept: vi.fn(),
  create: vi.fn(),
  open: vi.fn(),
}));
vi.mock("@/lib/auth-client", () => ({
  authClient: {
    organization: { acceptInvitation: h.accept, create: h.create },
  },
}));
vi.mock("@/lib/org-switch", () => ({ switchActiveOrganization: h.open }));

type Invitation = NonNullable<
  Parameters<typeof WaitingForTeam>[0]["invitations"]
>[number];
const team = (name: string, hasSeat = false): Invitation => ({
  invitationId: `inv-${name}`,
  organizationName: name,
  hasSeat,
});
const full = { data: null, error: { code: "SEAT_LIMIT_REACHED" } };
const joined = { data: { member: { organizationId: "org-1" } }, error: null };

let root: ReturnType<typeof createRoot> | undefined;
const onSignOut = vi.fn();
const onChanged = vi.fn();
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const mock of [h.accept, h.create, h.open, onSignOut, onChanged]) {
    mock.mockReset();
  }
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  vi.unstubAllGlobals();
});

async function render(invitations?: Invitation[], confirmEmail = false) {
  const messages = (await loadMessages("da")) as never;
  const el = document.createElement("div");
  root = createRoot(el);
  await act(async () =>
    root?.render(
      <NextIntlClientProvider locale="da" messages={messages}>
        <BrandProvider value={getBrand("timetrack")}>
          <WaitingForTeam
            invitations={invitations}
            confirmEmail={confirmEmail}
            onSignOut={onSignOut}
            onChanged={onChanged}
          />
        </BrandProvider>
      </NextIntlClientProvider>,
    ),
  );
  const button = (name: string) =>
    [...el.querySelectorAll("button")].find((b) => b.textContent === name);
  const click = (name: string) => act(async () => button(name)?.click());
  const submit = () =>
    act(async () => el.querySelector("form")?.requestSubmit());
  return {
    el,
    button,
    click,
    submit,
    async createOwn(name: string) {
      await click("Opret dit eget arbejdsområde");
      const input = el.querySelector("input") as HTMLInputElement;
      await act(async () => {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )?.set?.call(input, name);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(h.create).not.toHaveBeenCalled();
      await submit();
    },
  };
}

describe("siden for en bruger uden organisation", () => {
  it("fuldt team: forklarer ventetiden og prøver igen uden at gå videre", async () => {
    h.accept.mockResolvedValue(full);
    const { el, click } = await render([team("Firma")]);
    expect(el.querySelector("h1")?.textContent).toBe(
      "Teamet har ikke en ledig plads lige nu",
    );
    expect(el.textContent).toContain("Du er inviteret til Firma.");
    expect(el.textContent).not.toMatch(/udløbet|brugt|gik galt/);

    await click("Prøv igen");
    expect(h.accept).toHaveBeenCalledExactlyOnceWith({
      invitationId: "inv-Firma",
    });
    expect(el.querySelector('[role="status"]')?.textContent).toBe(
      "Der er stadig ikke en ledig plads.",
    );
    expect(h.open).not.toHaveBeenCalled();
  });

  it("er der kommet en plads, åbnes teamet", async () => {
    h.accept.mockResolvedValue(joined);
    const { click } = await render([team("Firma")]);
    await click("Prøv igen");
    expect(h.open).toHaveBeenCalledExactlyOnceWith("org-1", "/dashboard");
  });

  it("med en ledig plads står der ikke, at teamet er fuldt", async () => {
    const { el, button } = await render([team("Firma", true)]);
    expect(el.querySelector("h1")?.textContent).toBe(
      "Der er en ledig plads til dig",
    );
    expect(el.textContent).not.toContain("ikke en ledig plads");
    expect(button("Bliv medlem")).toBeDefined();
  });

  it("flere invitationer: den med en ledig plads prøves først, og kun ét team åbnes", async () => {
    h.accept.mockResolvedValue(joined);
    const { el, click } = await render([team("Et"), team("To", true)]);
    expect(el.textContent).toContain("inviteret til To.");
    await click("Bliv medlem");
    expect(h.accept).toHaveBeenCalledExactlyOnceWith({
      invitationId: "inv-To",
    });
  });

  it("er invitationen ikke længere åben, hentes siden på ny", async () => {
    h.accept.mockResolvedValue({
      data: null,
      error: { code: "INVITATION_NOT_FOUND" },
    });
    const { click } = await render([team("Firma")]);
    await click("Prøv igen");
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("uden en invitation nævnes hverken et team, der venter, eller en plads", async () => {
    const { el, button, click } = await render([]);
    expect(el.querySelector("h1")?.textContent).toBe(
      "Du har ikke et arbejdsområde endnu",
    );
    expect(el.textContent).not.toMatch(/inviteret|plads/);
    expect(button("Prøv igen")).toBeUndefined();
    await click("Log ud");
    expect(onSignOut).toHaveBeenCalledTimes(1);
  });

  it("er pladsen taget af en anden imens, står der ikke længere, at den er ledig", async () => {
    h.accept.mockResolvedValue(full);
    const { el, button, click } = await render([team("Firma", true)]);
    await click("Bliv medlem");
    expect(el.querySelector("h1")?.textContent).toBe(
      "Teamet har ikke en ledig plads lige nu",
    );
    expect(button("Prøv igen")?.disabled).toBe(false);
  });

  it("en fejl på den første invitation stopper ikke den næste", async () => {
    h.accept
      .mockResolvedValueOnce({ data: null, error: { code: "ANDET" } })
      .mockResolvedValueOnce(joined);
    const { click } = await render([team("Et", true), team("To", true)]);
    await click("Bliv medlem");
    expect(h.accept).toHaveBeenCalledTimes(2);
    expect(h.open).toHaveBeenCalledExactlyOnceWith("org-1", "/dashboard");
  });

  it("skal brugeren logge ind igen, står der det", async () => {
    const message = "Log ud og ind igen";
    h.accept.mockResolvedValue({
      data: null,
      error: { code: "SIGN_IN_AGAIN", message },
    });
    const { el, click } = await render([team("Firma")]);
    await click("Prøv igen");
    expect(el.querySelector('[role="status"]')?.textContent).toBe(message);
    expect(h.open).not.toHaveBeenCalled();
  });

  it("er mailen ikke bekræftet, står der, hvad en inviteret bruger skal gøre", async () => {
    const { el } = await render([], true);
    expect(el.textContent).toContain("bekræft din e-mailadresse");
  });

  it("kan invitationerne ikke hentes, kan brugeren prøve igen", async () => {
    const { el, button, click } = await render();
    expect(el.textContent).not.toMatch(/arbejdsområde|inviteret|plads/);
    expect(button("Log ud")).toBeDefined();
    await click("Prøv igen");
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(h.accept).not.toHaveBeenCalled();
  });

  it("et eget arbejdsområde oprettes først, når brugeren har navngivet det", async () => {
    h.create.mockResolvedValue({ data: { id: "org-2" }, error: null });
    const { button, createOwn } = await render([team("Firma")]);
    await createOwn("Værksted Ø");
    expect(h.create).toHaveBeenCalledExactlyOnceWith({
      name: "Værksted Ø",
      slug: expect.stringMatching(/^[a-z0-9-]+$/),
    });
    expect(h.open).toHaveBeenCalledExactlyOnceWith("org-2", "/dashboard");
    expect(h.accept).not.toHaveBeenCalled();
    // Låst, mens dashboardet hentes, så et klik mere ikke opretter et til.
    expect(button("Opret arbejdsområde")?.disabled).toBe(true);
  });

  it("er arbejdsområdet oprettet, åbnes appen, også når skiftet fejler", async () => {
    const replace = vi.spyOn(window.location, "replace").mockReturnValue();
    h.create.mockResolvedValue({ data: { id: "org-2" }, error: null });
    h.open.mockRejectedValue(new Error("netværk"));
    const { el, button, createOwn } = await render([team("Firma")]);
    await createOwn("Værksted");
    expect(replace).toHaveBeenCalledExactlyOnceWith("/dashboard");
    expect(el.textContent).not.toContain("blev ikke oprettet");
    expect(button("Opret arbejdsområde")?.disabled).toBe(true);
    replace.mockRestore();
  });

  it("går svaret tabt, opretter et nyt forsøg ikke et arbejdsområde mere", async () => {
    const replace = vi.spyOn(window.location, "replace").mockReturnValue();
    h.create.mockRejectedValueOnce(new Error("netværk")).mockResolvedValueOnce({
      data: null,
      error: { code: "ORGANIZATION_ALREADY_EXISTS" },
    });
    const { el, submit, createOwn } = await render([team("Firma")]);
    await createOwn("Værksted");
    expect(el.textContent).toContain("Arbejdsområdet blev ikke oprettet.");
    await submit();
    const [first, second] = h.create.mock.calls;
    expect(second).toEqual(first);
    expect(replace).toHaveBeenCalledExactlyOnceWith("/dashboard");
    replace.mockRestore();
  });
});
