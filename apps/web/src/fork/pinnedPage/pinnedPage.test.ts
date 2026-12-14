import { describe, expect, it } from "vite-plus/test";

import { resolvePinnedPageUrl, showsPinnedPage } from "./pinnedPage";

describe("showsPinnedPage", () => {
  const pinned = "https://puffin.example.ts.net/reports/progress/";

  it("matches the page and pages below it on the same origin", () => {
    expect(showsPinnedPage(pinned, pinned)).toBe(true);
    expect(showsPinnedPage("https://puffin.example.ts.net/reports/progress", pinned)).toBe(true);
    expect(showsPinnedPage(`${pinned}area/build?open=1#top`, pinned)).toBe(true);
  });

  it("leaves other pages, origins and unparsable URLs alone", () => {
    expect(showsPinnedPage("https://puffin.example.ts.net/reports/progress-old/", pinned)).toBe(
      false,
    );
    expect(showsPinnedPage("https://puffin.example.ts.net/reports/", pinned)).toBe(false);
    expect(showsPinnedPage("http://puffin.example.ts.net/reports/progress/", pinned)).toBe(false);
    expect(showsPinnedPage("not a url", pinned)).toBe(false);
  });
});

describe("resolvePinnedPageUrl", () => {
  it("prefers this device's pin or unpin over the environment's default", () => {
    const fallback = "https://status.example/";
    expect(resolvePinnedPageUrl(null, fallback)).toBe(fallback);
    expect(resolvePinnedPageUrl("https://mine.example/", fallback)).toBe("https://mine.example/");
    expect(resolvePinnedPageUrl("", fallback)).toBeNull();
    expect(resolvePinnedPageUrl(null, undefined)).toBeNull();
    expect(resolvePinnedPageUrl(null, "")).toBeNull();
  });
});
