const form = document.querySelector("#add");
const input = document.querySelector("#text");
const submit = form.querySelector("button");
const list = document.querySelector("#notes");
const empty = document.querySelector("#empty");
const message = document.querySelector("#message");

async function api(path, options) {
  const response = await fetch(path, options);
  const body = response.status === 204 ? undefined : await response.json();
  if (!response.ok) throw new Error(body.error);
  return body;
}

async function refresh() {
  const notes = await api("/api/notes");
  list.replaceChildren(...notes.map(row));
  empty.hidden = notes.length > 0;
}

function row(note) {
  const item = document.createElement("li");
  const text = document.createElement("span");
  text.textContent = note.text;
  const remove = document.createElement("button");
  remove.type = "button";
  remove.textContent = "Delete";
  remove.setAttribute("aria-label", `Delete ${note.text}`);
  remove.addEventListener("click", () =>
    run(remove, () => api(`/api/notes/${note.id}`, { method: "DELETE" })),
  );
  item.append(text, remove);
  return item;
}

/** Runs one change with its button disabled, then shows the current notes. */
async function run(button, change) {
  button.disabled = true;
  message.textContent = "";
  try {
    await change();
    await refresh();
  } catch (error) {
    message.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  run(submit, async () => {
    await api("/api/notes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: input.value }),
    });
    form.reset();
    input.focus();
  });
});

refresh().catch((error) => {
  message.textContent = error.message;
});
