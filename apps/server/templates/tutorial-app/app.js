import { addTask, readTasks, removeTask, toggleTask } from "./list.js";

/** Where the browser keeps the list. */
const KEY = "little-list";

const form = document.querySelector("#new-task");
const field = document.querySelector("#title");
const list = document.querySelector("#tasks");

let tasks = readTasks(localStorage.getItem(KEY));

/** Saves the new list and shows it. */
function change(next) {
  tasks = next;
  localStorage.setItem(KEY, JSON.stringify(tasks));
  show();
}

function icon(path) {
  return `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}" /></svg>`;
}

function row(task) {
  const item = document.createElement("li");
  item.classList.toggle("done", task.done);

  const tick = document.createElement("button");
  tick.type = "button";
  tick.className = "tick";
  tick.setAttribute("aria-pressed", String(task.done));
  tick.innerHTML = `<span class="box">${icon("M5 12.5l4.5 4.5L19 7.5")}</span>`;
  const title = document.createElement("span");
  title.className = "title";
  title.textContent = task.title;
  tick.append(title);
  tick.addEventListener("click", () => change(toggleTask(tasks, task.id)));

  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "remove";
  remove.setAttribute("aria-label", `Remove ${task.title}`);
  remove.innerHTML = icon("M7 7l10 10M17 7L7 17");
  remove.addEventListener("click", () => change(removeTask(tasks, task.id)));

  item.append(tick, remove);
  return item;
}

function show() {
  list.replaceChildren(...tasks.map(row));
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  change(addTask(tasks, field.value));
  field.value = "";
  field.focus();
});

document.querySelector("#today").textContent = new Date().toLocaleDateString(undefined, {
  weekday: "long",
  day: "numeric",
  month: "long",
});
show();
field.focus();
