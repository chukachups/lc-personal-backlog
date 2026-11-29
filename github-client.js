(() => {
  "use strict";
  const local = PersonalData;
  const credentials = BacklogCredentials;
  const {repository, connect} = PersonalGitHub;
  const {el} = PersonalJournal;
  const mode = "personal";
  let github;

  function connectDialog(message = "", required = true) {
    const dialog = el("dialog");
    dialog.setAttribute("aria-labelledby", "github-title");
    const title = el("h2", "", "Подключить GitHub");
    title.id = "github-title";
    const header = el("header", "pane-header");
    header.append(title);
    const form = el("form", "fields");
    const link = el("a", "", "Создать ключ GitHub");
    link.href = "https://github.com/settings/personal-access-tokens/new?name=Personal+backlog&target_name=chukachups&expires_in=90&contents=write";
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    const input = el("input");
    input.type = "password";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.required = true;
    const field = el("label", "field");
    field.append(el("span", "", "Ключ доступа GitHub"), input);
    const keep = el("input");
    keep.type = "checkbox";
    keep.checked = credentials.available();
    keep.disabled = !credentials.available();
    const label = el("label", "inline-field");
    label.append(keep, el("span", "", "Запомнить на этом устройстве"));
    const feedback = el("p", "danger", message);
    feedback.setAttribute("role", "status");
    const submit = el("button", "primary", "Подключить");
    submit.type = "submit";
    const actions = el("div", "spread");
    actions.append(submit);
    if (!required) {
      const cancel = el("button", "", "Отмена");
      cancel.type = "button";
      cancel.onclick = () => { if (!submit.disabled) dialog.close(); };
      actions.append(cancel);
    }
    form.append(el("p", "", "В GitHub выберите только репозиторий " + repository + " с правом Contents: Read and write."), link, field, label, feedback, actions);
    form.classList.add("github-fields");
    dialog.append(header, form);
    document.body.append(dialog);
    dialog.showModal();
    return new Promise(resolve => {
      let connected = false;
      dialog.oncancel = event => { if (required || submit.disabled) event.preventDefault(); };
      dialog.onclose = () => { dialog.remove(); resolve(connected); };
      form.onsubmit = async event => {
        event.preventDefault();
        submit.disabled = true;
        feedback.textContent = "Проверяем ключ…";
        const token = input.value.trim();
        try {
          const candidate = connect(token);
          await candidate.verify();
          await candidate.read();
          if (!dialog.open) return;
          if (keep.checked) await credentials.save(repository, token, mode);
          else await credentials.clear(mode);
          github = candidate;
          connected = true;
          input.value = "";
          dialog.close();
        } catch (error) {
          feedback.textContent = error.message;
        } finally {
          submit.disabled = false;
        }
      };
    });
  }

  async function refresh(tag) {
    const result = await github.read(tag);
    return result && {tasks: result.state.tasks, projects: result.state.projects, tag: result.tag};
  }

  globalThis.PersonalData = {
    ...local,
    writeDelay: 1500,
    refreshInterval: 18000,
    refresh,
    reconnect: () => connectDialog("", false),
    async open() {
      const device = await local.open().catch(() => null);
      let message = "";
      try {
        const stored = await credentials.load(mode);
        if (stored?.repo === repository) {
          const candidate = connect(stored.token);
          await candidate.verify();
          github = candidate;
        }
      } catch (error) {
        message = error.message;
      }
      if (!github) await connectDialog(message);
      return {device, close: () => device?.close()};
    },
    async read(db) {
      const [state, device] = await Promise.all([refresh(), db.device && local.read(db.device).catch(() => null)]);
      return {...state, preferences: device?.preferences};
    },
    async write(db, records, token) {
      const changes = records.filter(change => change.store !== "preferences");
      if (changes.length) await github.write(changes, token);
      const preferences = records.filter(change => change.store === "preferences");
      if (db.device && preferences.length) await local.write(db.device, preferences).catch(() => {});
    }
  };
})();
