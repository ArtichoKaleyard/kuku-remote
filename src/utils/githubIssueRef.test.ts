interface NodeTestApi {
  describe(name: string, fn: () => void | Promise<void>): Promise<void>;
  it(name: string, fn: () => void | Promise<void>): Promise<void>;
}

interface NodeAssertStrict {
  equal<T>(actual: T, expected: T, message?: string): void;
  deepEqual<T>(actual: T, expected: T, message?: string): void;
}

const NODE_TEST_SPEC: string = "node:test";
const NODE_ASSERT_SPEC: string = "node:assert/strict";

const { describe, it }: NodeTestApi = (await import(NODE_TEST_SPEC)) as NodeTestApi;
const assert: NodeAssertStrict = (
  (await import(NODE_ASSERT_SPEC)) as { default: NodeAssertStrict }
).default;

import {
  attachGithubIssueToFeedbackDescription,
  parseGithubIssueRef,
} from "./githubIssueRef.ts";

await describe("githubIssueRef", async () => {
  await it("parses bare numbers, #numbers, issues/N, and full GitHub URLs", () => {
    const expected = {
      issueNumber: 74,
      url: "https://github.com/kukuvm/kuku-remote/issues/74",
    };
    assert.deepEqual(parseGithubIssueRef("74"), expected);
    assert.deepEqual(parseGithubIssueRef(" #74 "), expected);
    assert.deepEqual(parseGithubIssueRef("issues/74"), expected);
    assert.deepEqual(
      parseGithubIssueRef("https://github.com/kukuvm/kuku-remote/issues/74?foo=1#top"),
      expected
    );
    assert.equal(parseGithubIssueRef(""), null);
    assert.equal(parseGithubIssueRef("#0"), null);
    assert.equal(parseGithubIssueRef("abc"), null);
    assert.equal(parseGithubIssueRef("https://github.com/other/repo/issues/1"), null);
  });

  await it("prepends canonical GitHub Issue header without duplicating existing refs", () => {
    assert.equal(
      attachGithubIssueToFeedbackDescription("Logs attached", "#70"),
      "[GitHub Issue #70] https://github.com/kukuvm/kuku-remote/issues/70\n\nLogs attached"
    );
    assert.equal(
      attachGithubIssueToFeedbackDescription("Repro for #70 still happens", "70"),
      "Repro for #70 still happens"
    );
    assert.equal(
      attachGithubIssueToFeedbackDescription("See https://github.com/kukuvm/kuku-remote/issues/70", "70"),
      "See https://github.com/kukuvm/kuku-remote/issues/70"
    );
    assert.equal(attachGithubIssueToFeedbackDescription("No issue", "invalid"), "No issue");
  });
});
