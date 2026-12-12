const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const script = fs.readFileSync(path.join(__dirname, "..", "js", "story.js"), "utf8");
const token = "a".repeat(64);
const connection = "b".repeat(64);

async function loadPlayer(result, savedToken = token, storageBlocked = false) {
  const values = new Map([
    ["storybridge.last-joined-token", savedToken],
    ["storybridge.connection." + token, connection]
  ]);
  const elements = new Map();
  function element(id) {
    if (!elements.has(id)) {
      const classes = new Set(id === "retry-connection" ? ["hidden"] : []);
      elements.set(id, {
        textContent: "",
        classList: {
          add: value => classes.add(value),
          remove: value => classes.delete(value),
          contains: value => classes.has(value),
          toggle: (value, force) => force ? classes.add(value) : classes.delete(value)
        },
        addEventListener() {},
        querySelector: selector => element(id + selector)
      });
    }
    return elements.get(id);
  }
  const window = {
    location: {
      search: "?token=" + token,
      href: "https://example.test/story.html?token=" + token,
      replace: url => { window.destination = url; }
    },
    localStorage: {
      getItem: key => values.get(key) || null,
      setItem: (key, value) => values.set(key, value),
      removeItem: key => {
        if (storageBlocked) throw new Error("Storage unavailable");
        values.delete(key);
      }
    },
    StoryBridge: { getClient: () => ({rpc: async () => result}) },
    setInterval: () => 1,
    clearInterval() {}
  };
  vm.runInNewContext(script, {
    window, document: {hidden: false, getElementById: element}, URL, URLSearchParams, console
  });
  await new Promise(resolve => setImmediate(resolve));
  return {window, values, element};
}

test("host-ended and player-completed adventures return players to codes", async () => {
  for (const data of [{ended_by_parent: true}, {completed_by_players: true}]) {
    const player = await loadPlayer({data, error: null});
    assert.equal(player.window.destination, "https://example.test/story.html");
    assert.equal(player.values.has("storybridge.connection." + token), false);
    assert.equal(player.values.has("storybridge.last-joined-token"), false);
  }
});

test("an end racing with a player request returns to codes without deleting another saved adventure", async () => {
  const otherToken = "c".repeat(64);
  const player = await loadPlayer({data: null, error: {message: "Adventure has ended"}}, otherToken);
  assert.equal(player.window.destination, "https://example.test/story.html");
  assert.equal(player.values.get("storybridge.last-joined-token"), otherToken);
  assert.equal(player.values.has("storybridge.connection." + token), false);
});

test("a manually released connection still offers reconnection instead of ending the adventure", async () => {
  const player = await loadPlayer({data: null, error: {message: "Player connection released"}});
  assert.equal(player.window.destination, undefined);
  assert.equal(player.values.get("storybridge.last-joined-token"), token);
  assert.equal(player.element("retry-connection").classList.contains("hidden"), false);
});

test("storage failure shows a useful ending message rather than hiding the code form", async () => {
  const player = await loadPlayer({data: {ended_by_parent: true}, error: null}, token, true);
  assert.equal(player.window.destination, undefined);
  assert.match(player.element("child-message.lead").textContent, /browser storage/i);
  assert.equal(player.element("join-form").classList.contains("hidden"), false);
});
