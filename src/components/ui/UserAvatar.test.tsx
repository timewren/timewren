// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { UserAvatar } from "./UserAvatar";

let container: HTMLElement;
let root: Root;
beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(() => act(() => root.unmount()));

function show(image: string | null, userId: string | null = "user 1") {
  act(() =>
    root.render(<UserAvatar userId={userId} name="Anna Berg" image={image} />),
  );
  return container.querySelector("img")?.getAttribute("src") ?? null;
}

describe("UserAvatar", () => {
  it.each([
    "https://lh3.googleusercontent.com/a/x=s96-c",
    "HTTPS://avatars.githubusercontent.com/u/1",
    "http://example.com/a.png",
    "https://storage.example/bucket/profile/u1/1.webp",
  ])("shows %s through our own server", (image) => {
    expect(show(image)).toMatch(
      /^\/api\/users\/user%201\/avatar\?v=[0-9a-z]+$/,
    );
  });

  it.each([
    "//example.com/a.png",
    "/\\example.com/a.png",
    "/\t/example.com/a.png",
    " https://example.com/a.png",
    "ftp://example.com/a.png",
    "data:text/html,x",
  ])("shows initials instead of %j", (image) => {
    expect(show(image)).toBeNull();
    expect(container.textContent).toBe("AB");
  });

  it.each([
    "/api/auth/sign-out",
    "/api/files/public/logos/u1/1.webp",
    "/api/files/public/profile/../../../auth/sign-out",
    "/api/files/public/profile/u1/1.webp?next=/x",
    "/testimonials/a.jpg",
  ])("does not load another path on our own site: %s", (image) => {
    expect(show(image)).toBeNull();
    expect(container.textContent).toBe("AB");
  });

  it.each([
    "/api/files/public/profile/u1/1.webp",
    "data:image/png;base64,AAAA",
  ])("keeps our own picture %s as it is", (image) => {
    expect(show(image)).toBe(image);
  });

  it("shows initials without a picture or without a user id", () => {
    expect(show(null)).toBeNull();
    expect(show("https://cdn.discordapp.com/a.png", null)).toBeNull();
    expect(container.textContent).toBe("AB");
  });

  it("asks again when the picture changes", () => {
    const first = show("https://cdn.discordapp.com/a.png");
    expect(show("https://cdn.discordapp.com/b.png")).not.toBe(first);
  });

  it("shows initials when the picture cannot be loaded", () => {
    show("https://cdn.discordapp.com/a.png");
    act(() => {
      container.querySelector("img")?.dispatchEvent(new Event("error"));
    });
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toBe("AB");
    // Et nyt billede prøves igen
    expect(show("https://cdn.discordapp.com/b.png")).not.toBeNull();
  });
});
