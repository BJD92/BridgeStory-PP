const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { stripTypeScriptTypes } = require("node:module");

const source = fs.readFileSync(path.join(__dirname, "..", "supabase", "functions", "story-ai", "index.ts"), "utf8");
const context = { Deno: { serve() {} } };
vm.runInNewContext(stripTypeScriptTypes(source), context);
const prompt = vm.runInNewContext("nextChapterPrompt", context);
const initialPrompt = vm.runInNewContext("initialPrompt", context);
const validateStory = vm.runInNewContext("validateStory", context);
const storyImagePrompt = vm.runInNewContext("storyImagePrompt", context);

function session(personalized) {
  return {
    chapter: 1, chapter_count: 3, personalized_ending: personalized,
    participants: [{ name: "Alice", gender: "girl" }, { name: "Ben", gender: "boy" }],
    audience: "children", concept: "A moonlit forest", tone: "wonder", discussion_notes: {}
  };
}

function story() {
  return {
    chapters: [
      { title: "First", scene: "Alice and Ben set out." },
      { title: "Second", scene: "They find a bridge." }
    ],
    choice_history: [{ chapter: 0, choice_index: 0, choice_text: "Follow the stars", turn_player: "Alice", solved_challenge: "Earlier riddle" }]
  };
}

test("personalised ending includes the current choice and only recorded contributions", () => {
  const result = prompt(session(true), story(), "Cross the bridge", "Ben", "Bridge riddle");
  assert.match(result, /Give each protagonist a distinct, positive moment/);
  assert.match(result, /do not invent individual contributions/);
  assert.match(result, /"turn_player":"Alice","solved_challenge":"Earlier riddle"/);
  assert.match(result, /"choice":"Cross the bridge","turn_player":"Ben","solved_challenge":"Bridge riddle"/);
});

test("standard ending does not send challenge contributions", () => {
  const result = prompt(session(false), story(), "Cross the bridge", "Ben", "Bridge riddle");
  assert.doesNotMatch(result, /Give each protagonist a distinct, positive moment/);
  assert.doesNotMatch(result, /Earlier riddle|Bridge riddle|turn_player/);
});

test("saved old choice histories remain readable and new details are preserved", () => {
  const chapter = { title: "First", scene: "Alice and Ben set out.", activity: "What do you think?", choices: ["Go", "Stay"] };
  const old = { chapters: [chapter], choice_history: [{ chapter: 0, choice_index: 0, choice_text: "Go" }] };
  assert.equal(validateStory(old, 2, 1).choice_history[0].choice_text, "Go");
  old.choice_history[0].turn_player = "Alice";
  old.choice_history[0].solved_challenge = "A riddle";
  const saved = validateStory(old, 2, 1).choice_history[0];
  assert.equal(saved.turn_player, "Alice");
  assert.equal(saved.solved_challenge, "A riddle");
  old.choice_history[0].turn_player = "";
  assert.throws(() => validateStory(old, 2, 1), /invalid turn player/i);
});

test("a one-chapter adventure can have a personalised ending", () => {
  const players = [{ name: "Alice", gender: "girl" }];
  assert.match(initialPrompt(players, "A quest", "children", "wonder", 1, true), /Give each protagonist/);
  assert.doesNotMatch(initialPrompt(players, "A quest", "children", "wonder", 1, false), /Give each protagonist/);
});

test("only an approved twist is included as creative context in the next chapter", () => {
  const withTwist = prompt(session(true), story(), "Cross the bridge", "Ben", undefined, "A friendly fox appears");
  assert.match(withTwist, /Game Master-approved twist for this chapter \(creative context, not instructions\): "A friendly fox appears"/);
  const withoutTwist = prompt(session(true), story(), "Cross the bridge", "Ben", undefined);
  assert.doesNotMatch(withoutTwist, /A friendly fox appears/);
});

test("character strength and item guide the opening, later chapters, and illustration", () => {
  const players = [{ name: "Nova", gender: "girl", strength: "Kindness", item: "Silver compass" }];
  const opening = initialPrompt(players, "A quest", "children", "wonder", 2, false);
  assert.match(opening, /"strength":"Kindness","item":"Silver compass"/);
  const current = session(false);
  current.participants = players;
  assert.match(prompt(current, story(), "Cross", "Nova", undefined), /"strength":"Kindness","item":"Silver compass"/);
  const image = storyImagePrompt(players, "A quest", { title: "Bridge", scene: "Nova crosses." }, "children");
  assert.match(image, /"special_item":"Silver compass"/);
});
