import { describe, it, expect } from "vitest";
import { ASSISTANT_ACTIVITY } from "./assistantChat";
import type { AssistantResult } from "./assistantResult";
import type { ErrorInfo } from "./errors";
import { createTranslator } from "./i18n/translate";
import {
  activityRows as rowsWith, activitySummary, liveStatusLine as lineWith, prettyArgs, skillNameArg, type ActivityPhrases,
} from "./inlineActivity";
import { initialRunView, type RunView, type StepEntry, type TaskView } from "./runView";

const usage = { durationMs: 12_300, inputTokens: 1, outputTokens: 1 };
const t = createTranslator("zh");
const MODEL_ERROR: ErrorInfo = { code: "MODEL_CALL_FAILED", params: { detail: "401" } };
const succeeded: AssistantResult = { status: "succeeded", reply: "好", usage, tasks: [] };
const failed: AssistantResult = { status: "failed", error: MODEL_ERROR, usage, tasks: [] };

// The drawer's phrases: the mapping the owner asked for.
const phrases: ActivityPhrases = ASSISTANT_ACTIVITY;
const liveStatusLine = (view: RunView<AssistantResult>) => lineWith(view, phrases, t);
const activityRows = (view: RunView<AssistantResult>) => rowsWith(view, phrases, t);

let seq = 0;
function tool(name: string, args = ""): StepEntry {
  seq += 1;
  return { seq, kind: "tool", tool: name, text: args };
}
function obs(name: string, result = "ok", isError = false): StepEntry {
  seq += 1;
  return { seq, kind: "observation", tool: name, text: result, isError };
}
function thinking(text: string): StepEntry {
  seq += 1;
  return { seq, kind: "thinking", text };
}

function running(entries: StepEntry[], task: Partial<TaskView> = {}): RunView<AssistantResult> {
  return {
    ...initialRunView, phase: "running",
    tasks: [{ index: 1, title: "assistant", skill: "assistant", generated: false, status: "running", entries, ...task }],
  };
}
function done(entries: StepEntry[], result: AssistantResult | null): RunView<AssistantResult> {
  return { ...running(entries, { status: "succeeded", durationMs: 9_000 }), phase: "done", result };
}

describe("skillNameArg", () => {
  it("reads the name from complete JSON arguments", () => {
    expect(skillNameArg('{"name":"generate-resume"}')).toBe("generate-resume");
  });

  it("reads the name from arguments cut off after it", () => {
    expect(skillNameArg('{"name":"select-highlights","skillMd":"# 选定亮点\\n很长的…')).toBe("select-highlights");
  });

  it("gives none when the name itself is cut off", () => {
    expect(skillNameArg('{"name":"select-hi')).toBeNull();
  });

  it("gives none when the arguments are not JSON", () => {
    expect(skillNameArg("not json")).toBeNull();
  });

  it("gives none when the name is not a string", () => {
    expect(skillNameArg('{"name":42}')).toBeNull();
  });

  it("gives none for empty arguments", () => {
    expect(skillNameArg("")).toBeNull();
  });
});

describe("liveStatusLine", () => {
  it("says it is starting before the run has begun", () => {
    expect(liveStatusLine(initialRunView)).toBe("正在启动…");
  });

  it("says it is thinking before the first step", () => {
    expect(liveStatusLine(running([]))).toBe("正在思考…");
  });

  it("says it is looking at the skill list", () => {
    expect(liveStatusLine(running([tool("list_skills", "{}")]))).toBe("正在查看 skill 列表…");
  });

  it("names the skill being read", () => {
    expect(liveStatusLine(running([tool("read_skill", '{"name":"generate-resume"}')]))).toBe("正在读取 skill：generate-resume…");
  });

  it("names the skill being written", () => {
    expect(liveStatusLine(running([tool("write_skill", '{"name":"select-highlights","skillMd":"x"}')])))
      .toBe("正在写入 skill：select-highlights…");
  });

  it("names the skill being deleted", () => {
    expect(liveStatusLine(running([tool("delete_skill", '{"name":"old-one"}')]))).toBe("正在删除 skill：old-one…");
  });

  it("leaves out the skill name when it cannot be read", () => {
    expect(liveStatusLine(running([tool("read_skill", '{"na')]))).toBe("正在读取 skill…");
  });

  it("names an unknown tool", () => {
    expect(liveStatusLine(running([tool("fetch_url", '{"url":"x"}')]))).toBe("正在调用 fetch_url…");
  });

  it("says it is thinking after the model wrote some thoughts", () => {
    expect(liveStatusLine(running([thinking("先看看列表")]))).toBe("正在思考…");
  });

  it("says it is thinking once a tool has returned", () => {
    expect(liveStatusLine(running([tool("list_skills", "{}"), obs("list_skills")]))).toBe("正在思考…");
  });

  it("uses the page's own line before the first step", () => {
    expect(lineWith(running([]), { start: "experience.distill.extracting", tools: {} }, t)).toBe("正在提炼亮点…");
  });

  it("says it is putting the result together when it submits again", () => {
    expect(lineWith(running([tool("submit_result", "{}")]), { start: "chat.activity.thinking", tools: {} }, t)).toBe("正在整理结果…");
  });
});

describe("activityRows", () => {
  it("merges a tool call with its result into one row", () => {
    const rows = activityRows(running([tool("read_skill", '{"name":"a"}'), obs("read_skill", "内容")]));
    expect(rows).toMatchObject([{ kind: "tool", tool: "read_skill", args: '{"name":"a"}', result: "内容", status: "succeeded" }]);
  });

  it("labels a tool row and gives the skill as its key argument", () => {
    const rows = activityRows(running([tool("write_skill", '{"name":"select-highlights"}')]));
    expect(rows[0]).toMatchObject({ label: "写入 skill", arg: "select-highlights" });
  });

  it("gives the list row no key argument", () => {
    expect(activityRows(running([tool("list_skills", "{}")]))[0]).toMatchObject({ label: "查看 skill 列表", arg: null });
  });

  it("labels an unknown tool by its name", () => {
    expect(activityRows(running([tool("fetch_url", '{"url":"x"}')]))[0]).toMatchObject({ label: "调用 fetch_url", arg: null });
  });

  it("marks a tool that returned an error as failed", () => {
    expect(activityRows(running([tool("write_skill"), obs("write_skill", "加载不了", true)]))[0]).toMatchObject({ status: "failed" });
  });

  it("marks a tool still waiting for its result as running", () => {
    expect(activityRows(running([tool("list_skills", "{}")]))[0]).toMatchObject({ status: "running", result: null });
  });

  it("keeps the model's thoughts as their own rows, in order", () => {
    const rows = activityRows(running([thinking("先看列表"), tool("list_skills", "{}"), obs("list_skills"), thinking("改它")]));
    expect(rows.map((r) => r.kind)).toEqual(["thinking", "tool", "thinking"]);
  });

  it("shows a result without a matching call as its own tool row", () => {
    expect(activityRows(running([obs("list_skills", "x")]))).toMatchObject([{ kind: "tool", tool: "list_skills", result: "x" }]);
  });

  it("has no rows before the run has begun", () => {
    expect(activityRows(initialRunView)).toEqual([]);
  });
});

describe("activitySummary", () => {
  it("takes the step count from the run's result", () => {
    const counted: AssistantResult = {
      ...succeeded, tasks: [{ index: 1, title: "t", skill: "s", status: "succeeded", durationMs: 1, inputTokens: 1, outputTokens: 1, steps: 4 }],
    };
    expect(activitySummary(done([], counted), false, t).text).toBe("已完成 · 4 步 · 12 秒");
  });

  it("counts the tool calls and the seconds when the result has no tasks", () => {
    const view = done([tool("list_skills", "{}"), obs("list_skills"), tool("read_skill", "{}"), obs("read_skill")], succeeded);
    expect(activitySummary(view, false, t)).toEqual({ text: "已完成 · 2 步 · 12 秒", failed: false, error: null });
  });

  it("does not count the model's thoughts as steps", () => {
    expect(activitySummary(done([thinking("嗯")], succeeded), false, t).text).toBe("已完成 · 12 秒");
  });

  it("takes the task's duration when the run has no result", () => {
    expect(activitySummary(done([], null), false, t).text).toContain("9 秒");
  });

  it("shows at least one second for a very short run", () => {
    const quick: AssistantResult = { ...succeeded, usage: { ...usage, durationMs: 200 } };
    expect(activitySummary(done([], quick), false, t).text).toBe("已完成 · 1 秒");
  });

  it("reports a failed run with its error", () => {
    expect(activitySummary(done([], failed), false, t)).toEqual({ text: "失败 · 12 秒", failed: true, error: MODEL_ERROR });
  });

  it("reports a run that finished without a usable result as failed", () => {
    expect(activitySummary(done([], null), false, t)).toMatchObject({ failed: true, error: null });
  });

  it("words the summary in English with plural steps", () => {
    const en = createTranslator("en");
    const one = done([tool("list_skills", "{}"), obs("list_skills")], succeeded);
    const two = done([tool("list_skills", "{}"), obs("list_skills"), tool("read_skill", "{}"), obs("read_skill")], succeeded);
    expect([activitySummary(one, false, en).text, activitySummary(two, false, en).text]).toEqual(["Done · 1 step · 12 s", "Done · 2 steps · 12 s"]);
  });

  it("names the skill in the English live line", () => {
    expect(lineWith(running([tool("read_skill", '{"name":"generate-resume"}')]), phrases, createTranslator("en"))).toBe("Reading skill generate-resume…");
  });

  it("reports a broken connection", () => {
    const view = running([tool("list_skills", "{}")]);
    expect(activitySummary(view, true, t)).toEqual({ text: "连接中断 · 1 步", failed: true, error: null });
  });
});

describe("prettyArgs", () => {
  it("indents complete JSON arguments", () => {
    expect(prettyArgs('{"name":"a"}')).toBe('{\n  "name": "a"\n}');
  });

  it("keeps cut-off arguments as they came", () => {
    expect(prettyArgs('{"name":"a","skillMd":"…')).toBe('{"name":"a","skillMd":"…');
  });
});
