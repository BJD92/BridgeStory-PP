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
    Response, TypeError, atob, setTimeout: fn => { fn(); return 1; },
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
    image: vm.runInNewContext("generateChapterImage", context),
    advance: vm.runInNewContext("advanceSession", context)
  };
}

function failure(status, code, headers = {}) {
  return new Response(JSON.stringify({error: {type: code, code}}), {status, headers});
}

function completion(content) {
  return new Response(JSON.stringify({choices: [{message: {content}}]}), {status: 200});
}

function moderation(flagged = false) {
  return new Response(JSON.stringify({results: [{flagged}]}));
}

function description(text) {
  return completion(JSON.stringify({description: text}));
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
    failure(429, "moderation_blocked"),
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

test("a rejected illustration gets one checked, story-related fallback", async () => {
  for (const [scene, setting] of [
    ["A ship approaches a glowing moon.", "A starlit space station and a glowing moon"],
    ["A submarine reaches a coral city.", "A colorful coral city beneath the sea"]
  ]) {
    const mock = service([
      failure(400, "moderation_blocked"), moderation(), description(setting), moderation(),
      new Response(JSON.stringify({data: [{b64_json: "aW1hZ2U="}]})), new Response("", {status: 200})
    ]);
    vm.runInNewContext(`
      sha256 = async () => "owner-hash";
      getSupabaseConfig = () => ({url: "https://example.test", serviceKey: "test"});
    `, mock.context);
    const image = await mock.image(
      {title: "The journey", scene}, [{name: "Alice", gender: "girl"}],
      "A journey", "owner", "session", 1, "generation", "children"
    );
    assert.equal(image, "owner-hash/session/generation/chapter-2.jpg");
    assert.equal(mock.calls.length, 6);
    const original = JSON.parse(mock.calls[0][1].body);
    const checkedContext = JSON.parse(mock.calls[1][1].body);
    const textRequest = JSON.parse(mock.calls[2][1].body);
    const checkedDescription = JSON.parse(mock.calls[3][1].body);
    const fallback = JSON.parse(mock.calls[4][1].body);
    assert.equal(JSON.parse(checkedContext.input).scene, scene);
    assert.match(textRequest.messages[1].content, /Story context:/);
    assert.equal(checkedDescription.input, setting);
    assert.ok(fallback.prompt.includes(setting));
    assert.equal(fallback.safety_identifier, original.safety_identifier);
    assert.equal(fallback.model, original.model);
    assert.match(mock.calls[5][0], /storage\/v1\/object\/story-art/);
  }
});

test("a rejected story-related fallback stops without further image requests", async () => {
  const mock = service([
    failure(400, "moderation_blocked"), moderation(), description("A moonlit forest"), moderation(),
    failure(400, "moderation_blocked")
  ]);
  vm.runInNewContext('sha256 = async () => "owner-hash";', mock.context);
  await assert.rejects(
    mock.image({title: "A path", scene: "A forest"}, [{name: "Alice", gender: "girl"}],
      "A quest", "owner", "session", 1, "generation", "children"),
    /safety check rejected this illustration.*story-related replacement was also rejected.*restarts the adventure/i
  );
  assert.equal(mock.calls.length, 5);
});

test("a successful original image does not start fallback checks", async () => {
  const mock = service([
    new Response(JSON.stringify({data: [{b64_json: "aW1hZ2U="}]})), new Response("", {status: 200})
  ]);
  vm.runInNewContext(`
    sha256 = async () => "owner-hash";
    getSupabaseConfig = () => ({url: "https://example.test", serviceKey: "test"});
  `, mock.context);
  await mock.image({title: "A path", scene: "A forest"}, [{name: "Alice", gender: "girl"}],
    "A quest", "owner", "session", 1, "generation", "children");
  assert.equal(mock.calls.length, 2);
  assert.match(mock.calls[0][0], /images\/generations$/);
  assert.match(mock.calls[1][0], /storage\/v1\/object\/story-art/);
});

test("a failed story-related fallback preserves the safety rejection and failure reason", async () => {
  for (const [fallback, message] of [
    [failure(400, "invalid_model"), /story-related replacement also failed.*couldn't create/i],
    [new TypeError("network"), /story-related replacement also failed.*couldn't be reached/i]
  ]) {
    const mock = service([
      failure(400, "moderation_blocked"), moderation(), description("A forest clearing"), moderation(), fallback
    ]);
    vm.runInNewContext('sha256 = async () => "owner-hash";', mock.context);
    await assert.rejects(
      mock.image({title: "A path", scene: "A forest"}, [{name: "Alice", gender: "girl"}],
        "A quest", "owner", "session", 1, "generation", "children"),
      message
    );
    assert.equal(mock.calls.length, 5);
  }
});

test("flagged context or description stops before generating a replacement", async () => {
  for (const [responses, message, expectedCalls] of [
    [[failure(400, "moderation_blocked"), moderation(true)], /story context was flagged/i, 2],
    [[failure(400, "moderation_blocked"), moderation(), description("A setting"), moderation(true)],
      /description was flagged/i, 4],
    [[failure(400, "moderation_blocked"), new Response(JSON.stringify({results: []}))],
      /safety check returned an invalid response/i, 2],
    [[failure(400, "moderation_blocked"), moderation(), description(null)], /no suitable story-related/i, 3]
  ]) {
    const mock = service(responses);
    vm.runInNewContext('sha256 = async () => "owner-hash";', mock.context);
    await assert.rejects(mock.image(
      {title: "A path", scene: "A forest"}, [{name: "Alice", gender: "girl"}],
      "A quest", "owner", "session", 1, "generation", "children"
    ), message);
    assert.equal(mock.calls.length, expectedCalls);
  }
});

function prepareImageAdvance(mock) {
  mock.context.testSession = {
    id: "22222222-2222-4222-8222-222222222222", parent_id: "owner", chapter: 0, chapter_count: 2,
    participants: [{name: "Alice", gender: "girl"}], participant_count: 1,
    turn_order: [0], turn_position: 0, started: true, ended: false, paused: false,
    remaining_seconds: 160, choice_override: false, challenge: null, challenge_solved: false,
    audience: "children", concept: "A quest", tone: "wonder", discussion_notes: {},
    generated_story: {chapters: [{title: "First", scene: "Alice starts.", activity: "Why?", choices: ["Go", "Stay"]}]}
  };
  vm.runInNewContext(`
    getSession = async () => ({session: testSession, participantSlot: 0});
    getStoryTwist = async () => null;
    generateNextChapter = async () => ({title: "Next", scene: "Alice continues.", activity: "How?", choices: ["Go", "Stay"]});
    sha256 = async () => "a".repeat(64);
    getSupabaseConfig = () => ({url: "https://example.test", serviceKey: "test"});
  `, mock.context);
}

test("a successful fallback saves and advances the story without pausing", async () => {
  const mock = service([
    failure(400, "moderation_blocked"), moderation(), description("A path through the forest"), moderation(),
    new Response(JSON.stringify({data: [{b64_json: "aW1hZ2U="}]})),
    new Response("", {status: 200}),
    new Response(JSON.stringify({chapter: 1}))
  ]);
  prepareImageAdvance(mock);
  const result = await mock.advance("a".repeat(64), 0, null, "owner", 0);
  assert.equal(result.chapter, 1);
  assert.equal(mock.calls.length, 7);
  assert.match(mock.calls[6][0], /advance_ai_child_option$/);
  const saved = JSON.parse(mock.calls[6][1].body);
  assert.equal(saved.p_generated_story.chapters[1].title, "Next");
  assert.match(saved.p_generated_story.chapters[1].image_path, /chapter-2\.jpg$/);
});

test("a rejected fallback pauses rather than advancing the chapter", async () => {
  const mock = service([
    failure(400, "moderation_blocked"), moderation(), description("A path through the forest"), moderation(),
    failure(400, "moderation_blocked"),
    new Response(JSON.stringify("paused"))
  ]);
  prepareImageAdvance(mock);
  await assert.rejects(mock.advance("a".repeat(64), 0, null, "owner", 0),
    /story-related replacement was also rejected.*timer is paused/i);
  assert.equal(mock.calls.length, 6);
  assert.match(mock.calls[5][0], /pause_timer_after_image_rejection$/);
});

test("other image errors are not reported as safety rejections", async () => {
  const mock = service([failure(400, "invalid_model")]);
  vm.runInNewContext('sha256 = async () => "owner-hash";', mock.context);
  await assert.rejects(
    mock.image({title: "A path", scene: "A forest"}, [{name: "Alice", gender: "girl"}],
      "A quest", "owner", "session", 1, "generation", "children"),
    /couldn't create a chapter illustration/
  );
  assert.equal(mock.calls.length, 1);
});

test("a rejected next illustration pauses the same story and explains the result", async () => {
  for (const [result, message] of [
    [new Response(JSON.stringify("paused")), /timer is paused/],
    [new Response(JSON.stringify("expired")), /timer expired/],
    [new Response(JSON.stringify("changed")), /adventure changed/],
    [new Response("unavailable", {status: 503}), /pause couldn't be confirmed/],
    [new TypeError("network"), /pause couldn't be confirmed/]
  ]) {
    const mock = service([result]);
    mock.context.testSession = {
      id: "session", parent_id: "owner", chapter: 0, chapter_count: 2,
      participants: [{name: "Alice", gender: "girl"}], participant_count: 1,
      turn_order: [0], turn_position: 0, started: true, ended: false, paused: false,
      remaining_seconds: 160, choice_override: false, challenge: null, challenge_solved: false,
      audience: "children", concept: "A quest", tone: "wonder", discussion_notes: {},
      generated_story: {chapters: [{title: "First", scene: "Alice starts.", activity: "Why?", choices: ["Go", "Stay"]}]}
    };
    vm.runInNewContext(`
      getSession = async () => ({session: testSession, participantSlot: 0});
      getStoryTwist = async () => null;
      generateNextChapter = async () => ({title: "Next", scene: "Alice continues.", activity: "How?", choices: ["Go", "Stay"]});
      generateChapterImage = async () => { throw new ImageModerationError(); };
      getSupabaseConfig = () => ({url: "https://example.test", serviceKey: "test"});
    `, mock.context);
    await assert.rejects(mock.advance("a".repeat(64), 0, null, "owner"), message);
    assert.equal(mock.calls.length, 1);
    assert.match(mock.calls[0][0], /pause_timer_after_image_rejection$/);
    const body = JSON.parse(mock.calls[0][1].body);
    assert.equal(body.p_session_id, "session");
    assert.equal(body.p_expected_chapter, 0);
    assert.equal(body.p_expected_story.chapters[0].title, "First");
  }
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

test("a safety-paused adventure rejects choices before generating images", async () => {
  const mock = service([]);
  mock.context.testSession = {parent_id: "owner", chapter: 0, image_safety_paused: true};
  vm.runInNewContext("getSession = async () => ({session: testSession, participantSlot: 0});", mock.context);
  await assert.rejects(mock.advance("a".repeat(64), 0, null, "owner", 0), /Resume the safety-paused timer/);
  assert.equal(mock.calls.length, 0);
});
