import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { addTask, readTasks, removeTask, toggleTask } from "../list.js";

const at = (path) => new URL(`../${path}`, import.meta.url);
const milk = { id: "1", title: "Buy milk", done: false };
const post = { id: "2", title: "Post the letter", done: true };

test("adds a task at the end, without the spaces around it", () => {
  assert.deepEqual(addTask([post], "  Buy milk ", "1"), [post, milk]);
});

test("adds nothing for an empty title", () => {
  assert.deepEqual(addTask([milk], "   "), [milk]);
});

test("ticks a task off and back on, and leaves the others alone", () => {
  const ticked = toggleTask([milk, post], "1");
  assert.deepEqual(ticked, [{ ...milk, done: true }, post]);
  assert.deepEqual(toggleTask(ticked, "1"), [milk, post]);
});

test("removes only the task it is told to", () => {
  assert.deepEqual(removeTask([milk, post], "2"), [milk]);
});

test("reads what was saved, and starts empty when that is nothing or broken", () => {
  assert.deepEqual(readTasks(JSON.stringify([milk])), [milk]);
  for (const saved of [null, "", "not json", '{"a":1}', "[null]"]) {
    assert.deepEqual(readTasks(saved), []);
  }
});

test("the page loads files that exist, and its field has a label", () => {
  const page = readFileSync(at("index.html"), "utf8");
  const files = [...page.matchAll(/(?:src|href)="([\w./-]+)"/g)].map((match) => match[1]);
  assert.ok(files.length > 0);
  for (const file of files) assert.ok(existsSync(at(file)), file);
  for (const [, id] of page.matchAll(/<input[^>]*id="([^"]+)"/g)) {
    assert.ok(page.includes(`for="${id}"`), `the field ${id} has a label`);
  }
});
