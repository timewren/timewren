import { expect, it } from "vitest";
import { signupAttribution } from "./signup-attribution";

const header = (attr: object) =>
  `other=1; tt_attr=${encodeURIComponent(JSON.stringify(attr))}; last=2`;

it("reads the columns from the cookie", () => {
  expect(
    signupAttribution(
      header({
        source: "google",
        medium: "cpc",
        landingPage: "/lp/haandvaerker",
        gclid: "abc",
      }),
    ),
  ).toEqual({
    attrSource: "google",
    attrMedium: "cpc",
    attrCampaign: null,
    attrReferrer: null,
    attrLandingPage: "/lp/haandvaerker",
    attrGclid: "abc",
  });
});

it("cleans the landing page", () => {
  const id = "Ab1".repeat(11);
  for (const path of [`/portal/t/${id}`, `/r/${id}?x=1`, `/other/${id}`]) {
    const landing = signupAttribution(header({ landingPage: path }));
    expect(landing?.attrLandingPage).toContain("[Filtered]");
    expect(landing?.attrLandingPage).not.toContain(id);
  }
});

it("gives null without the cookie", () => {
  expect(signupAttribution(null)).toBeNull();
  expect(signupAttribution("other=1")).toBeNull();
});
