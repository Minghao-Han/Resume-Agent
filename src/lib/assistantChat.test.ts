import { describe, it, expect, vi } from "vitest";
import type { AssistantResult } from "./assistantResult";
import {
  assistantOutcome, assistantRequest, mentionedSkills, parseMentionables, readStoredMessages, reduceAssistantRunView,
  storedState, streamAssistant, type ChatMessage,
} from "./assistantChat";
import { createTranslator } from "./i18n/translate";
import { initialRunView } from "./runView";

const t = createTranslator("zh");
const usage = { durationMs: 1, inputTokens: 1, outputTokens: 1 };
const succeeded: AssistantResult = { status: "succeeded", reply: "已修改 analyze-jd。", usage, tasks: [] };
const mentionables = [{ id: "analyze-jd", label: "analyze-jd" }, { id: "planning", label: "planning" }];
const history: ChatMessage[] = [{ role: "user", content: "上一轮" }, { role: "assistant", content: "上一轮的回复" }];

describe("readStoredMessages", () => {
  it("reads the saved conversation", () => {
    expect(readStoredMessages(storedState(history))).toEqual(history);
  });

  it("keeps the messages of the old format and drops its session id", () => {
    expect(readStoredMessages(JSON.stringify({ sessionId: "s1", messages: history }))).toEqual(history);
  });

  it("starts empty when nothing is saved", () => {
    expect(readStoredMessages(null)).toEqual([]);
  });

  it("starts empty when the saved state is corrupt", () => {
    expect(readStoredMessages("{not json")).toEqual([]);
  });

  it("starts empty when a saved message has the wrong shape", () => {
    expect(readStoredMessages(JSON.stringify({ messages: [{ role: "system", content: "x" }] }))).toEqual([]);
  });
});

describe("storedState", () => {
  it("saves only the messages", () => {
    expect(JSON.parse(storedState(history))).toEqual({ messages: history });
  });

  it("does not save what the drawer keeps beside a message", () => {
    const withActivity = [{ ...history[1], activity: { view: initialRunView, connectionLost: false } }];
    expect(JSON.parse(storedState(withActivity))).toEqual({ messages: [history[1]] });
  });
});

describe("mentionedSkills", () => {
  it("keeps the mentioned ids that name a listed skill, once each", () => {
    expect(mentionedSkills(["analyze-jd", "gone", "analyze-jd"], mentionables)).toEqual(["analyze-jd"]);
  });
});

describe("assistantRequest", () => {
  it("sends the message, the mentioned skills and the conversation before it", () => {
    expect(assistantRequest(history, "改成快档", ["analyze-jd"], mentionables)).toEqual({
      message: "改成快档", mentionedSkills: ["analyze-jd"], history,
    });
  });

  it("sends at most the last 20 messages", () => {
    const long = Array.from({ length: 30 }, (_, i): ChatMessage => ({ role: "user", content: `m${i}` }));
    expect(assistantRequest(long, "x", [], mentionables).history).toEqual(long.slice(-20));
  });

  it("sends only the role and content of each earlier message", () => {
    const withActivity = [{ ...history[1], activity: { view: initialRunView, connectionLost: false } }];
    expect(assistantRequest(withActivity, "x", [], mentionables).history).toEqual([history[1]]);
  });
});

describe("assistantOutcome", () => {
  it("shows the reply of a succeeded turn", () => {
    expect(assistantOutcome(succeeded, t)).toEqual({ message: "已修改 analyze-jd。", toast: null });
  });

  it("shows the error of a failed turn and toasts it", () => {
    const outcome = assistantOutcome({ status: "failed", error: { code: "MODEL_CALL_FAILED", params: { detail: "401" } }, usage, tasks: [] }, t);
    expect(outcome).toEqual({ message: "⚠️ 运行失败：模型调用失败：401", toast: "运行失败：模型调用失败：401" });
  });

  it("reports a missing result", () => {
    expect(assistantOutcome(null, t).toast).toBe("运行失败：没有收到有效的回复。");
  });
});

describe("parseMentionables", () => {
  it("keeps a list of mention items", () => {
    expect(parseMentionables(mentionables)).toEqual(mentionables);
  });

  it("turns anything else into an empty list", () => {
    expect(parseMentionables({ error: "x" })).toEqual([]);
  });
});

describe("reduceAssistantRunView", () => {
  it("keeps the reply of RUN_FINISHED as the result", () => {
    const view = reduceAssistantRunView(initialRunView, { type: "RUN_FINISHED", seq: 1, ts: "t", data: succeeded });
    expect(view.result).toEqual(succeeded);
  });
});

describe("streamAssistant", () => {
  it("posts to the assistant endpoint", async () => {
    const frame = `event: RUN_FINISHED\ndata: ${JSON.stringify({ type: "RUN_FINISHED", seq: 1, ts: "t", data: succeeded })}\n\n`;
    const fetch = vi.fn().mockResolvedValue(new Response(frame, { headers: { "Content-Type": "text/event-stream" } }));
    await streamAssistant(assistantRequest([], "x", [], []), () => {}, { fetch });
    expect(fetch).toHaveBeenCalledWith("/api/assistant", expect.objectContaining({ method: "POST" }));
  });
});
