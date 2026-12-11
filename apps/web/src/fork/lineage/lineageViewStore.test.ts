import { expect, it } from "vite-plus/test";

import { useLineageViewStore } from "./lineageViewStore";

it("builds on groups by default and toggles between groups and links", () => {
  expect(useLineageViewStore.getState().source).toBe("groups");
  useLineageViewStore.getState().toggleSource();
  expect(useLineageViewStore.getState().source).toBe("links");
  useLineageViewStore.getState().toggleSource();
  expect(useLineageViewStore.getState().source).toBe("groups");
});
