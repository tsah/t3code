// oxlint-disable effecttsgo/node-builtin-import -- Fork-only: reads the repository's own docs.
// Fork-only: FORK.md is how teammates find the fork's features, so every page it links to must
// exist, and every fork feature folder must be named there. Runs in the daily upstream sync.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";

const root = NodePath.resolve(import.meta.dirname, "../../../..");
const forkMd = NodeFS.readFileSync(NodePath.join(root, "FORK.md"), "utf8");

/** Relative Markdown links in a file, without their #anchors. */
const localLinks = (markdown: string): ReadonlyArray<string> =>
  [...markdown.matchAll(/\]\(([^)\s]+)\)/g)]
    .map((match) => match[1]!)
    .filter((target) => !/^[a-z]+:/i.test(target) && !target.startsWith("#"))
    .map((target) => target.split("#")[0]!);

describe("FORK.md", () => {
  it("links only to pages that exist, and so do the pages it links to", () => {
    const pages = localLinks(forkMd).filter((target) => target.endsWith(".md"));
    expect(pages.length).toBeGreaterThan(0);
    const missing: string[] = [];
    for (const page of pages) {
      const path = NodePath.join(root, page);
      if (!NodeFS.existsSync(path)) {
        missing.push(page);
        continue;
      }
      for (const link of localLinks(NodeFS.readFileSync(path, "utf8"))) {
        if (!NodeFS.existsSync(NodePath.join(NodePath.dirname(path), link))) {
          missing.push(`${page} -> ${link}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it("names every fork feature folder", () => {
    const folders = [
      ...NodeFS.readdirSync(NodePath.join(root, "apps/web/src/fork"), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => `apps/web/src/fork/${entry.name}`),
      ...NodeFS.readdirSync(NodePath.join(root, "apps/desktop/src/fork"), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => `apps/desktop/src/fork/${entry.name}`),
    ];
    expect(folders.filter((folder) => !forkMd.includes(folder))).toEqual([]);
  });
});
