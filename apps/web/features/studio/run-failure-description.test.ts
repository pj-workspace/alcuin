import assert from "node:assert/strict";
import test from "node:test";
import { failureDescription } from "./run-failure-description.ts";

test("known model limits have localized, stable explanations", () => {
  assert.equal(failureDescription("provider_output_limit", true, true), "回复已达到长度上限。");
  assert.equal(failureDescription("provider_output_limit", false, false), "The reply reached its length limit.");
});

test("missing and untrusted codes get safe copy matching the available output", () => {
  for (const code of [undefined, "__proto__", "private debug message", {}]) {
    assert.equal(failureDescription(code, false, false), "Something went wrong while generating the reply.");
    assert.equal(failureDescription(code, true, true), "上方内容是中断前生成的部分回复。");
  }
});
