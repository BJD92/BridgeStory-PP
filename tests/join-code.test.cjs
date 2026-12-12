const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");
const { TextEncoder, TextDecoder } = require("node:util");

const context = { window: { crypto: webcrypto }, TextEncoder, TextDecoder };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "js", "common.js"), "utf8"), context);
const storyBridge = context.window.StoryBridge;

test("player codes are readable and normalize pasted formatting", () => {
  const code = storyBridge.makeJoinCode();
  assert.match(code, /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{10}$/);
  assert.equal(storyBridge.normalizeJoinCode(` ${code.slice(0, 5).toLowerCase()}-${code.slice(5)} `), code);
});

test("a player token can be recovered only with its code and intact encrypted data", async () => {
  const token = "ab".repeat(32);
  const code = storyBridge.makeJoinCode();
  const encrypted = await storyBridge.encryptJoinToken(code, token);
  assert.match(encrypted.encryptedToken, /^[a-f0-9]{160}$/);
  assert.match(encrypted.iv, /^[a-f0-9]{24}$/);
  assert.equal(await storyBridge.decryptJoinToken(code, encrypted.encryptedToken, encrypted.iv), token);
  const wrongCode = (code[0] === "A" ? "B" : "A") + code.slice(1);
  await assert.rejects(storyBridge.decryptJoinToken(wrongCode, encrypted.encryptedToken, encrypted.iv));
  const tampered = (encrypted.encryptedToken[0] === "0" ? "1" : "0") + encrypted.encryptedToken.slice(1);
  await assert.rejects(storyBridge.decryptJoinToken(code, tampered, encrypted.iv));
});
