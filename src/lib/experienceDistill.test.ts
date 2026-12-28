import { describe, it, expect, vi } from "vitest";
import type { DistillResult } from "./distillResult";
import {
  applyDistillOutcome, chatRequest, distillOutcome, extractMessage, extractRequest, mentionedIndexes,
  isExtractMessage, reduceDistillRunView, replyIndex, streamDistill, withChatMessage, type DistillDraft, EXTRACT_ACTIVITY, EXTRACT_STAND_IN,
} from "./experienceDistill";
import { createTranslator } from "./i18n/translate";
import { liveStatusLine } from "./inlineActivity";
import { initialRunView } from "./runView";

const highlight = {
  title: "迁移消息队列", situation: "", task: "", action: "迁到 Kafka", result: "", quantify: "",
  resumeBullet: "Migrated the queue to Kafka", tags: ["backend"], skills: ["Kafka"],
};
const draft: DistillDraft = {
  type: "intern", title: "后端实习", org: "Acme", rawInput: "把队列迁到了 Kafka",
  highlights: [{ id: "h1", ...highlight }, { ...highlight, title: "第二条" }],
  chatHistory: [{ role: "user", content: "上一轮" }, { role: "assistant", content: "上一轮的回复" }],
};
const usage = { durationMs: 1, inputTokens: 1, outputTokens: 1 };
const t = createTranslator("zh");
const succeeded: DistillResult = { status: "succeeded", reply: "第 1 条缺少数字。", highlights: [highlight], usage, tasks: [] };
const failed: DistillResult = { status: "failed", error: { code: "MODEL_CALL_FAILED", params: { detail: "401" } }, usage, tasks: [] };

describe("extractMessage", () => {
  it("shows the experience header and the raw text", () => {
    expect(extractMessage(draft)).toBe("Type: intern\nTitle: 后端实习\nOrganization: Acme\n\nRaw description:\n把队列迁到了 Kafka");
  });
});

describe("extractRequest", () => {
  it("asks for a fresh extraction from the raw text with the conversation so far", () => {
    expect(extractRequest(draft)).toEqual({
      experience: { type: "intern", title: "后端实习", org: "Acme", rawInput: "把队列迁到了 Kafka" },
      message: "", highlights: [], mentionedIndexes: [], history: draft.chatHistory,
    });
  });
});

describe("chatRequest", () => {
  it("sends the message with the current highlights, without their ids", () => {
    const request = chatRequest(draft, "改短", []);
    expect(request).toMatchObject({ message: "改短", history: draft.chatHistory });
    expect(request.highlights).toEqual([highlight, { ...highlight, title: "第二条" }]);
  });

  it("turns the mentioned highlight ids into list indexes", () => {
    expect(chatRequest(draft, "改短", ["1"]).mentionedIndexes).toEqual([1]);
  });
});

describe("history", () => {
  it("sends a short stand-in for an extraction message, without the raw text", () => {
    const chatHistory = [
      { role: "user" as const, content: extractMessage(draft) },
      { role: "assistant" as const, content: "拆成 2 条" },
    ];
    const history = chatRequest({ ...draft, chatHistory }, "改短", []).history;
    expect(history).toEqual([{ role: "user", content: EXTRACT_STAND_IN }, chatHistory[1]]);
  });

  it("sends only the last 20 messages of a long conversation", () => {
    const chatHistory = Array.from({ length: 25 }, (_, i) => ({ role: "user" as const, content: String(i) }));
    const history = chatRequest({ ...draft, chatHistory }, "改短", []).history;
    expect(history.map((m) => m.content)).toEqual(chatHistory.slice(5).map((m) => m.content));
  });
});

describe("mentionedIndexes", () => {
  it("keeps valid indexes once, in order", () => {
    expect(mentionedIndexes(["2", "0", "2"], 3)).toEqual([0, 2]);
  });

  it("drops ids that are not an index of the current list", () => {
    expect(mentionedIndexes(["x", "-1", "1.5", "3"], 3)).toEqual([]);
  });
});

describe("distillOutcome", () => {
  it("takes the highlights and the reply of a succeeded turn", () => {
    expect(distillOutcome(succeeded, t)).toEqual({ highlights: [highlight], message: "第 1 条缺少数字。", toast: null });
  });

  it("falls back to a fixed reply when the model wrote none", () => {
    expect(distillOutcome({ ...succeeded, reply: "" }, t).message).toBe("已更新亮点。");
  });

  it("keeps the highlights and reports the reason of a failed turn", () => {
    expect(distillOutcome(failed, t)).toEqual({
      highlights: null, message: "⚠️ 运行失败：模型调用失败：401", toast: "运行失败：模型调用失败：401",
    });
  });

  it("reports a final event without a usable result as a failure", () => {
    expect(distillOutcome(null, t)).toMatchObject({ highlights: null, toast: "运行失败：没有收到有效的提炼结果。" });
    expect(distillOutcome(null, createTranslator("en")).toast).toBe("The run failed: No usable result came back.");
  });
});

describe("withChatMessage", () => {
  it("appends one message to the conversation", () => {
    expect(withChatMessage(draft, "assistant", "⚠️ 出错了").chatHistory.at(-1)).toEqual({ role: "assistant", content: "⚠️ 出错了" });
  });
});

describe("applyDistillOutcome", () => {
  it("replaces the highlights and appends the reply", () => {
    const next = applyDistillOutcome(draft, distillOutcome(succeeded, t));
    expect(next.highlights).toEqual([highlight]);
    expect(next.chatHistory.at(-1)).toEqual({ role: "assistant", content: "第 1 条缺少数字。" });
  });

  it("leaves the highlights alone after a failed turn", () => {
    expect(applyDistillOutcome(draft, distillOutcome(failed, t)).highlights).toBe(draft.highlights);
  });
});

describe("reduceDistillRunView", () => {
  it("stores a distill result as the final result", () => {
    const event = { type: "RUN_FINISHED" as const, seq: 2, ts: "t", data: succeeded };
    expect(reduceDistillRunView(initialRunView, event).result).toEqual(succeeded);
  });
});

describe("isExtractMessage", () => {
  const draft: DistillDraft = {
    type: "intern", title: "后端实习", org: "N7", rawInput: "做了缓存\n\n提升 30%", highlights: [], chatHistory: [],
  };

  it("recognises the message the extract button adds", () => {
    expect(isExtractMessage({ role: "user", content: extractMessage(draft) })).toBe(true);
  });

  it("recognises it with empty title and organization", () => {
    expect(isExtractMessage({ role: "user", content: extractMessage({ ...draft, title: "", org: "" }) })).toBe(true);
  });

  it("leaves a message the user typed alone", () => {
    expect(isExtractMessage({ role: "user", content: "第二条再量化一下" })).toBe(false);
  });

  it("leaves an assistant message alone even if it looks the same", () => {
    expect(isExtractMessage({ role: "assistant", content: extractMessage(draft) })).toBe(false);
  });
});

describe("replyIndex", () => {
  it("is the index after the user message the turn adds", () => {
    expect(replyIndex({ chatHistory: [{ role: "user", content: "a" }, { role: "assistant", content: "b" }] })).toBe(3);
  });
});

describe("EXTRACT_ACTIVITY", () => {
  it("says it is extracting before the first step", () => {
    const view = { ...initialRunView, phase: "running" as const, tasks: [
      { index: 1, title: "t", skill: "s", generated: false, status: "running" as const, entries: [] },
    ] };
    expect(liveStatusLine(view, EXTRACT_ACTIVITY, t)).toBe("正在提炼亮点…");
  });
});

describe("streamDistill", () => {
  it("posts to the distill endpoint", async () => {
    const frame = `event: RUN_FINISHED\ndata: ${JSON.stringify({ type: "RUN_FINISHED", seq: 1, ts: "t", data: succeeded })}\n\n`;
    const fetch = vi.fn().mockResolvedValue(new Response(frame, { headers: { "Content-Type": "text/event-stream" } }));
    await streamDistill(extractRequest(draft), () => {}, { fetch });
    expect(fetch).toHaveBeenCalledWith("/api/experience/distill", expect.objectContaining({ method: "POST" }));
  });
});
