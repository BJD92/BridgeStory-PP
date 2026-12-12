const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const {stripTypeScriptTypes} = require("node:module");

const source = fs.readFileSync(path.join(__dirname, "..", "supabase", "functions", "story-ai", "index.ts"), "utf8");

function service(responses) {
  const calls = [];
  const context = {
    Deno: {serve() {}, env: {get: key => key === "OPENAI_API_KEY" ? "test-key" : undefined}},
    Response, TypeError, setTimeout: fn => { fn(); return 1; },
    crypto: {randomUUID: () => "11111111-1111-4111-8111-111111111111"},
    console: {error() {}, warn() {}},
    fetch: async (...args) => {
      calls.push(args);
      if (!responses.length) throw new Error("Unexpected extra request");
      const response = responses.shift();
      if (response instanceof Error) throw response;
      return response;
    }
  };
  vm.runInNewContext(stripTypeScriptTypes(source), context);
  return {
    calls,
    context,
    request: vm.runInNewContext("requestOpenAi", context),
    chapter: vm.runInNewContext("generateNextChapter", context),
    advance: vm.runInNewContext("advanceSession", context)
  };
}

function failure(status, code, headers = {}) {
  return new Response(JSON.stringify({error: {type: code, code}}), {status, headers});
}

function completion(content) {
  return new Response(JSON.stringify({choices: [{message: {content}}]}), {status: 200});
}

test("temporary provider failures are retried once", async () => {
  const mock = service([failure(429, "rate_limit_exceeded", {"retry-after": "0"}), completion("{}")]);
  const result = await mock.request("https://example.test", {method: "POST", body: "{}"}, "story generation");
  assert.equal(result.status, 200);
  assert.equal(mock.calls.length, 2);
});

test("quota errors, invalid requests and long retry-after values are not automatically retried", async () => {
  for (const response of [
    failure(429, "insufficient_quota"),
    failure(400, "invalid_request_error"),
    failure(429, "rate_limit_exceeded", {"retry-after": "60"})
  ]) {
    const mock = service([response]);
    const result = await mock.request("https://example.test", {}, "illustration generation");
    assert.equal(result.ok, false);
    assert.equal(mock.calls.length, 1);
  }
});

test("a network failure retries text once but never repeats an uncertain image request", async () => {
  const text = service([new TypeError("network"), completion("{}")]);
  assert.equal((await text.request("https://example.test", {}, "story generation")).status, 200);
  assert.equal(text.calls.length, 2);
  const image = service([new TypeError("network")]);
  await assert.rejects(image.request("https://example.test", {}, "illustration generation"), /couldn't be reached/);
  assert.equal(image.calls.length, 1);
});

test("malformed generated story data gets one corrected generation", async () => {
  const valid = {title: "The path", scene: "Alice sees a path.", activity: "Where might it lead?", choices: ["Go", "Wait"]};
  const mock = service([completion("{invalid"), completion(JSON.stringify(valid))]);
  const chapter = await mock.chapter("Write a story", ["Alice"], "children");
  assert.equal(chapter.title, "The path");
  assert.equal(mock.calls.length, 2);
  assert.match(JSON.parse(mock.calls[1][1].body).messages[1].content, /Output format reminder/);
});

test("repeated provider errors do not trigger an additional content retry", async () => {
  const mock = service([failure(503, "server_error", {"retry-after": "0"}), failure(503, "server_error")]);
  await assert.rejects(mock.chapter("Write a story", ["Alice"], "children"), /couldn't complete/);
  assert.equal(mock.calls.length, 2);
});

test("chapter illustrations are retained when a save outcome is uncertain", async () => {
  for (const [response, shouldClean] of [
    [failure(400, "invalid"), true],
    [failure(502, "gateway_error"), false],
    [new TypeError("network"), false]
  ]) {
    const mock = service([response]);
    mock.context.testSession = {
      id: "session", parent_id: "owner", chapter: 0, chapter_count: 2,
      participants: [{name: "Alice", gender: "girl"}], participant_count: 1,
      turn_order: [0], turn_position: 0, started: true, ended: false, paused: true,
      remaining_seconds: 160, choice_override: false, challenge: null, challenge_solved: false,
      audience: "children", concept: "A quest", tone: "wonder", discussion_notes: {},
      generated_story: {chapters: [{title: "First", scene: "Alice starts.", activity: "Why?", choices: ["Go", "Stay"]}]}
    };
    mock.context.cleaned = [];
    vm.runInNewContext(`
      getSession = async () => ({session: testSession, participantSlot: 0});
      getStoryTwist = async () => null;
      generateNextChapter = async () => ({title: "Next", scene: "Alice continues.", activity: "How?", choices: ["Go", "Stay"]});
      generateChapterImage = async () => "generated-image";
      removeStoredImages = async paths => cleaned.push(...paths);
      getSupabaseConfig = () => ({url: "https://example.test", serviceKey: "test"});
    `, mock.context);
    await assert.rejects(mock.advance("a".repeat(64), 0, null, "owner"));
    assert.equal(mock.calls.length, 1);
    assert.equal(mock.context.cleaned.length, shouldClean ? 1 : 0);
  }
});

test("a stale choice is rejected before generating or saving another chapter", async () => {
  const mock = service([]);
  mock.context.testSession = {parent_id: "owner", chapter: 1};
  vm.runInNewContext("getSession = async () => ({session: testSession, participantSlot: 0});", mock.context);
  await assert.rejects(mock.advance("a".repeat(64), 0, null, "owner", 0), /moved on/i);
  assert.equal(mock.calls.length, 0);
});
