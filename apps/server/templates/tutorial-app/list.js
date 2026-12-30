/**
 * What the list can do, without a page: every function takes a list of tasks and returns a new
 * one, so it can be tested by itself (`tests/list-test.mjs`).
 *
 * A task is `{ id, title, done }`.
 */

/** Adds a task at the end. Nothing happens for an empty title. */
export function addTask(tasks, title, id = crypto.randomUUID()) {
  const text = title.trim();
  return text ? [...tasks, { id, title: text, done: false }] : tasks;
}

/** Ticks a task off, or back on. */
export function toggleTask(tasks, id) {
  return tasks.map((task) => (task.id === id ? { ...task, done: !task.done } : task));
}

export function removeTask(tasks, id) {
  return tasks.filter((task) => task.id !== id);
}

/** Reads what was saved. Anything that isn't a list of tasks counts as an empty one. */
export function readTasks(saved) {
  try {
    const tasks = JSON.parse(saved ?? "[]");
    return Array.isArray(tasks) ? tasks.filter((task) => task?.id && task.title) : [];
  } catch {
    return [];
  }
}
