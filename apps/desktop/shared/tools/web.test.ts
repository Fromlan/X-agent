/** Protect web-tool opt-in, credential origin checks and read-only mode integration. */
import { expect, it } from "vitest";
import { Value } from "typebox/value";
import { ClientPrefsPatchSchema, DEFAULT_PREFS } from "../ipc";
import { isDeepSeekWebProvider, WEB_TOOLS } from "./web";

it.each(["https://api.deepseek.com", "https://api.deepseek.com/v1/", "https://api.deepseek.com/anthropic", "https://api.deepseek.com/anthropic/v1"])("accepts an official DeepSeek credential endpoint: %s", (baseUrl) => {
  expect(isDeepSeekWebProvider({ baseUrl })).toBe(true);
});

it.each(["garbage", "http://api.deepseek.com", "https://api.deepseek.com.evil.example", "https://api.deepseek.com@evil.example",
  "https://user:pass@api.deepseek.com", "https://api.deepseek.com:444", "https://api.deepseek.com/proxy", "https://api.deepseek.com/?key=x"])("rejects third-party or credential-bearing endpoints: %s", (baseUrl) => {
  expect(isDeepSeekWebProvider({ baseUrl })).toBe(false);
});

it("keeps tools and credentials opt-in and validates the existing prefs IPC contract", () => {
  expect(DEFAULT_PREFS.deepseekWebProviderId).toBeNull();
  expect(DEFAULT_PREFS.tools).not.toEqual(expect.arrayContaining(WEB_TOOLS));
  expect(Value.Check(ClientPrefsPatchSchema, { deepseekWebProviderId: "official" })).toBe(true);
  expect(Value.Check(ClientPrefsPatchSchema, { deepseekWebProviderId: null })).toBe(true);
  expect(Value.Check(ClientPrefsPatchSchema, { deepseekWebProviderId: 1 })).toBe(false);
  expect(Value.Check(ClientPrefsPatchSchema, { deepseekWebApiKey: "secret" })).toBe(false);
});
