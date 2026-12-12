const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function harness(auth) {
  const source = fs.readFileSync(path.join(__dirname, "..", "js", "host.js"), "utf8");
  const marker = '  $("auth-form").addEventListener("submit", authenticate);';
  assert.ok(source.includes(marker));
  const elements = new Map();
  function element(id) {
    if (!elements.has(id)) elements.set(id, {
      value: "", textContent: "", disabled: false,
      classList: {toggle() {}}
    });
    return elements.get(id);
  }
  const context = {
    URL,
    document: {getElementById: element},
    window: {location: {origin: "https://example.test", pathname: "/game/host.html"}, setInterval() { return 1; }}
  };
  vm.runInNewContext(source.slice(0, source.indexOf(marker)) + `
    setAuthenticated = function (value) { window.authenticated = value; };
    window.testAuth = {
      setup: function (api) { client = {auth: api}; },
      submit: authenticate,
      switchMode: switchAuthMode
    };
  }());`, context);
  context.window.testAuth.setup(auth);
  element("email").value = " gm@example.test ";
  element("password").value = "example-password";
  return {api: context.window.testAuth, element, window: context.window};
}

function submit(api) {
  return api.submit({preventDefault() {}});
}

test("sign-up requests email confirmation and stays signed out without a session", async () => {
  let request;
  const mock = harness({signUp: async data => {
    request = data;
    return {data: {user: {id: "pending"}, session: null}, error: null};
  }});
  mock.api.switchMode();
  assert.equal(mock.element("password").autocomplete, "new-password");
  mock.element("password").value = "example-password";
  await submit(mock.api);
  assert.equal(request.email, "gm@example.test");
  assert.equal(request.options.emailRedirectTo, "https://example.test/game/host.html");
  assert.match(mock.element("auth-message").textContent, /check your email/i);
  assert.equal(mock.element("password").value, "");
  assert.notEqual(mock.window.authenticated, true);
});

test("sign-up supports immediate sessions and reports provider errors", async () => {
  const mock = harness({signUp: async () => ({
    data: {session: {user: {id: "user"}}}, error: null
  })});
  mock.api.switchMode();
  mock.element("password").value = "example-password";
  await submit(mock.api);
  assert.equal(mock.window.authenticated, true);

  const failure = harness({signUp: async () => ({
    data: null, error: {message: "Signups not allowed"}
  })});
  failure.api.switchMode();
  await submit(failure.api);
  assert.match(failure.element("auth-message").textContent, /signups not allowed/i);
  assert.equal(failure.element("sign-in").disabled, false);
  assert.equal(failure.element("auth-switch").disabled, false);
});

test("sign-in remains available and duplicate submissions are blocked", async () => {
  let calls = 0;
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const mock = harness({signInWithPassword: async () => {
    calls++;
    await pending;
    return {data: {session: {user: {id: "user"}}}, error: null};
  }});
  const first = submit(mock.api);
  await submit(mock.api);
  assert.equal(calls, 1);
  assert.equal(mock.element("auth-switch").disabled, true);
  release();
  await first;
  assert.equal(mock.window.authenticated, true);
  mock.api.switchMode();
  mock.api.switchMode();
  assert.equal(mock.element("password").autocomplete, "current-password");
});
