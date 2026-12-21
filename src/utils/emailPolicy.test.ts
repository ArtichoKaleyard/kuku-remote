const testModule: string = "node:test";
const assertModule: string = "node:assert/strict";
const { default: test } = (await import(testModule)) as {
  default(name: string, fn: () => Promise<void> | void): Promise<void>;
};
const assert = (await import(assertModule)).default as {
  equal(actual: unknown, expected: unknown, message?: string): void;
  deepEqual(actual: unknown, expected: unknown, message?: string): void;
};
import {
  formatAllowedDomainsHint,
  formatAllowedDomainsLabel,
  isAllowedRegistrationEmail,
  resolveAllowedDomains,
} from "./emailPolicy.ts";

test("resolveAllowedDomains defaults to qq.com and gmail.com when undefined", () => {
  assert.deepEqual(resolveAllowedDomains(undefined), ["qq.com", "gmail.com"]);
  assert.deepEqual(resolveAllowedDomains([]), []);
  assert.deepEqual(resolveAllowedDomains(["  Example.COM ", ""]), ["example.com"]);
});

test("formatAllowedDomainsHint and label reflect restricted and unrestricted modes", () => {
  assert.equal(formatAllowedDomainsHint(["qq.com", "gmail.com"]), "name@qq.com / name@gmail.com");
  assert.equal(formatAllowedDomainsHint([], "you@example.com"), "you@example.com");
  assert.equal(formatAllowedDomainsLabel(["qq.com", "outlook.com"]), "@qq.com / @outlook.com");
  assert.equal(formatAllowedDomainsLabel([]), "");
});

test("isAllowedRegistrationEmail validates syntax and domain whitelist", () => {
  assert.equal(isAllowedRegistrationEmail("alice@qq.com"), true);
  assert.equal(isAllowedRegistrationEmail("bob+1@GMAIL.COM"), true);
  assert.equal(isAllowedRegistrationEmail("user@example.com"), false);
  assert.equal(isAllowedRegistrationEmail("user@example.com", []), true);
  assert.equal(isAllowedRegistrationEmail("bad..dot@qq.com"), false);
  assert.equal(isAllowedRegistrationEmail("no-at-sign"), false);
  assert.equal(isAllowedRegistrationEmail("a@b@qq.com"), false);
});
