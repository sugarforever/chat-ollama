import { expect, test } from "vitest";
import { conversationTitle } from "../src/lib/server/runtime/conversation-title";

test.each([
  ["Hello!\n\n## Please fix `login_redirect.ts`.\n\nReproduction steps", "Fix login_redirect.ts"],
  ["你好！\n\n## 请帮我修复登录后的跳转问题", "修复登录后的跳转问题"],
  ["Could you please help me plan a focused workday?", "Plan a focused workday"],
  ["请求合并代码变更", "请求合并代码变更"],
  ["```ts\nfunction makeRequest() {}\n```\n\n解释这段代码。", "解释这段代码"],
  ["```ts\nfunction makeRequest() {}\n```", "Code discussion"],
])("generates a readable title from %j", (content, title) => {
  expect(conversationTitle(content)).toBe(title);
});

test("long titles end on a whole Unicode character", () => {
  const icon = "👩🏽‍💻";
  expect(conversationTitle(icon.repeat(150))).toBe(`${icon.repeat(59)}…`);
});
