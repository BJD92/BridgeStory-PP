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
  element("first-name").value = " Ada ";
  element("last-name").value = " Lovelace ";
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
  mock.element("mobile-number").value = " +44 7700 900123 ";
  await submit(mock.api);
  assert.equal(request.email, "gm@example.test");
  assert.equal(request.options.emailRedirectTo, "https://example.test/game/host.html");
  assert.equal(request.options.data.first_name, "Ada");
  assert.equal(request.options.data.last_name, "Lovelace");
  assert.equal(request.options.data.display_name, "Ada Lovelace");
  assert.equal(request.options.data.phone, "+44 7700 900123");
  assert.match(mock.element("auth-message").textContent, /check your email/i);
  assert.equal(mock.element("sign-in").textContent, "Sign in");
  assert.equal(mock.element("first-name").disabled, true);
  assert.equal(mock.element("email").value, " gm@example.test ");
  assert.equal(mock.element("mobile-number").value, "");
  assert.equal(mock.element("password").value, "");
  assert.notEqual(mock.window.authenticated, true);
});

test("sign-up supports immediate sessions and reports provider errors", async () => {
  let request;
  const mock = harness({signUp: async data => {
    request = data;
    return {
    data: {session: {user: {id: "user"}}}, error: null
    };
  }});
  mock.api.switchMode();
  mock.element("password").value = "example-password";
  await submit(mock.api);
  assert.equal(mock.window.authenticated, true);
  assert.equal(Object.hasOwn(request.options.data, "phone"), false);

  const failure = harness({signUp: async () => ({
    data: null, error: {message: "Signups not allowed"}
  })});
  failure.api.switchMode();
  await submit(failure.api);
  assert.match(failure.element("auth-message").textContent, /signups not allowed/i);
  assert.equal(failure.element("sign-in").disabled, false);
  assert.equal(failure.element("auth-switch").disabled, false);
});

test("sign-up rejects whitespace-only names without calling the provider", async () => {
  let calls = 0;
  const mock = harness({signUp: async () => { calls++; }});
  mock.api.switchMode();
  mock.element("first-name").value = "   ";
  await submit(mock.api);
  assert.equal(calls, 0);
  assert.match(mock.element("auth-message").textContent, /first and last name/i);
  assert.equal(mock.element("first-name").disabled, false);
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
