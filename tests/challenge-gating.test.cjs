const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const context = { window: {} };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "js", "common.js"), "utf8"), context);
const storyBridge = context.window.StoryBridge;

function story(overrides) {
  return Object.assign({
    chapter_count: 2,
    chapter: 0,
    started: true,
    ended: false,
    paused: false,
    remaining_seconds: 180,
    turn_order: [0],
    turn_position: 0,
    is_my_turn: true,
    challenge: { question: "What is 2 + 3?", options: ["4", "5", "6"] },
    challenge_solved: false
  }, overrides);
}

test("an unsolved challenge blocks choices even after an early timer unlock", () => {
  const current = story({ choice_override: true });
  assert.equal(storyBridge.canChoose(current), false);
  assert.equal(storyBridge.canChooseForSlot(current, 0), false);
  assert.match(storyBridge.choiceGateMessage(current), /Solve the chapter challenge/);
});

test("a solved challenge still requires the normal timer and active turn", () => {
  const current = story({ challenge_solved: true, remaining_seconds: 300 });
  assert.equal(storyBridge.canChoose(current), false);
  current.remaining_seconds = 180;
  assert.equal(storyBridge.canChoose(current), true);
  current.is_my_turn = false;
  assert.equal(storyBridge.canChoose(current), false);
  assert.equal(storyBridge.canChooseForSlot(current, 1), false);
});

test("chapters without a challenge retain their choice behavior", () => {
  assert.equal(storyBridge.canChoose(story({ challenge: null })), true);
  assert.equal(storyBridge.canChoose(story({ challenge: null, chapter: 1 })), false);
});

test("a safety pause blocks choices until resumed without changing normal pauses", () => {
  const current = story({challenge: null, paused: true, image_safety_paused: true});
  assert.equal(storyBridge.canChoose(current), false);
  assert.equal(storyBridge.canChooseForSlot(current, 0), false);
  current.image_safety_paused = false;
  assert.equal(storyBridge.canChoose(current), true);
});

test("AI generation and failure continue to block early choices", () => {
  for (const status of ["pending", "generating", "failed"]) {
    const current = story({ choice_override: true, challenge: { id: "puzzle", status, source: "ai" } });
    assert.equal(storyBridge.hasPendingChallenge(current), true);
    assert.equal(storyBridge.canChoose(current), false);
  }
});

test("a skipped challenge no longer blocks the normal choice gates", () => {
  const current = story({ challenge: { status: "skipped" }, challenge_solved: true });
  assert.equal(storyBridge.hasPendingChallenge(current), false);
  assert.equal(storyBridge.canChoose(current), true);
  current.remaining_seconds = 300;
  assert.equal(storyBridge.canChoose(current), false);
});

test("final chapter guidance asks players to finish rather than waiting for the timer", () => {
  const guidance = storyBridge.choiceGateMessage(story({ chapter: 1, challenge: null }));
  assert.match(guidance, /players can finish/i);
  assert.doesNotMatch(guidance, /ends when the timer reaches zero/i);
});
