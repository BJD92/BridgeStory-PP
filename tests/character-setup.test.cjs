const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "..", "js", "host.js"), "utf8");
const revision = "11111111-1111-4111-8111-111111111111";

function harness(options = {}) {
  const calls = {lock: 0, generate: 0, save: 0, unlock: 0};
  const session = {
    id: "session", character_setup: true, characters_locked: false, generated_story: null,
    started: false, ended: false, participant_count: 2, concept: "A quest",
    tone: "wonder", audience: "children", chapter_count: 10
  };
  const players = [
    {slot: 0, label: "Alice", gender: "girl", character_name: "Scout", character_strength: "kindness", character_item: "map"},
    {slot: 1, label: "Bob", gender: "boy", character_name: null, character_strength: null, character_item: null}
  ];
  const elements = new Map();
  function element(id) {
    if (!elements.has(id)) {
      const classes = new Set();
      elements.set(id, {
        textContent: "", value: "", dataset: {}, options: [], children: [],
        classList: {
          toggle: (name, force) => force ? classes.add(name) : classes.delete(name),
          contains: name => classes.has(name)
        },
        replaceChildren() { this.children = []; this.options = []; },
        appendChild(child) { this.children.push(child); if (id === "character-player") this.options.push(child); }
      });
    }
    return elements.get(id);
  }
  const client = {
    rpc: async name => {
      if (name === "parent_lock_characters") {
        calls.lock++;
        if (options.lockWait) await options.lockWait;
        return {data: {revision, participants: players.map(p => ({
          name: p.character_name, gender: p.gender, strength: p.character_strength, item: p.character_item
        }))}, error: null};
      }
      if (name === "parent_unlock_characters") { calls.unlock++; return {error: null}; }
      throw new Error("Unexpected RPC " + name);
    },
    functions: {invoke: async (_name, args) => {
      calls.generate++;
      calls.generationArgs = args.body;
      if (options.failGeneration) return {error: {message: "AI unavailable"}};
      return {data: {generated_story: {chapters: [{title: "Opening"}]}}, error: null};
    }},
    from: table => {
      if (table === "adventure_participants") return {
        select: () => ({eq: () => ({order: async () => ({data: players.map(p => ({...p})), error: null})})})
      };
      if (table !== "adventure_sessions") throw new Error("Unexpected table " + table);
      return {
        update: values => ({eq: () => ({select: () => ({single: async () => {
          calls.save++;
          calls.savedStory = values.generated_story;
          if (options.saveError) return {error: {message: "Connection lost"}};
          return {data: {...session, characters_locked: true, generated_story: values.generated_story}, error: null};
        }})})}),
        select: () => ({eq: () => ({single: async () => {
          if (options.checkError) return {error: {message: "Cannot check"}};
          return {data: {...session, generated_story: options.savedOnServer ? {chapters: [{title: "Opening"}]} : null}, error: null};
        }})})
      };
    }
  };
  const context = {
    window: {StoryBridge: {edgeErrorMessage: async error => error.message}},
    document: {getElementById: element, createElement: () => ({textContent: "", value: ""})},
    console
  };
  const marker = '  $("auth-form").addEventListener("submit", authenticate);';
  assert.ok(source.includes(marker));
  const script = source.slice(0, source.indexOf(marker)) + `
    renderParticipantReadiness = function () {};
    showSession = function (value) { currentSession = value; };
    setMessage = function () {};
    window.testHost = {
      setup: function (db, session) { client = db; currentSession = session; },
      refresh: refreshParticipantReadiness,
      retry: retryCharacterGeneration,
      getState: function () { return { busy: characterBusy, failed: characterGenerationFailed, status: characterStatus, session: currentSession }; }
    };
  }());`;
  vm.runInNewContext(script, context);
  context.window.testHost.setup(client, session);
  return {host: context.window.testHost, players, calls, element, options};
}

async function settled(host) {
  for (let i = 0; i < 20 && host.getState().busy; i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(host.getState().busy, false, "Character generation did not finish");
}

test("the opening is generated once after every character is saved", async () => {
  let release;
  const mock = harness({lockWait: new Promise(resolve => { release = resolve; })});
  await mock.host.refresh("session");
  assert.equal(mock.calls.lock, 0);
  assert.match(mock.element("character-review-list").children[0].textContent, /Scout.*kindness.*map/);
  Object.assign(mock.players[1], {character_name: "Sage", character_strength: "bravery", character_item: "key"});
  await mock.host.refresh("session");
  await mock.host.refresh("session");
  assert.equal(mock.calls.lock, 1);
  release();
  await settled(mock.host);
  assert.equal(mock.calls.generate, 1);
  assert.equal(mock.calls.save, 1);
  assert.equal(mock.calls.generationArgs.participants[1].item, "key");
  assert.equal(mock.calls.savedStory._character_revision, revision);
  assert.equal(mock.element("character-review").classList.contains("hidden"), false);
});

test("generation failures do not repeat until the host requests a retry", async () => {
  const mock = harness({failGeneration: true});
  Object.assign(mock.players[1], {character_name: "Sage", character_strength: "bravery", character_item: "key"});
  await mock.host.refresh("session");
  await settled(mock.host);
  assert.equal(mock.calls.unlock, 1);
  assert.match(mock.host.getState().status, /AI unavailable/);
  await mock.host.refresh("session");
  assert.equal(mock.calls.generate, 1);
  assert.equal(mock.element("retry-character-generation").classList.contains("hidden"), false);
  mock.options.failGeneration = false;
  mock.host.retry();
  await settled(mock.host);
  assert.equal(mock.calls.generate, 2);
  assert.equal(mock.calls.save, 1);
});

test("a lost save response does not trigger a duplicate opening", async () => {
  for (const options of [{saveError: true, savedOnServer: true}, {saveError: true, checkError: true}]) {
    const mock = harness(options);
    Object.assign(mock.players[1], {character_name: "Sage", character_strength: "bravery", character_item: "key"});
    await mock.host.refresh("session");
    await settled(mock.host);
    assert.equal(mock.calls.unlock, 0);
    assert.equal(mock.calls.generate, 1);
    if (options.savedOnServer) assert.ok(mock.host.getState().session.generated_story);
    else {
      assert.match(mock.host.getState().status, /save could not be checked/);
      await mock.host.refresh("session");
      assert.equal(mock.calls.generate, 1);
    }
  }
});
