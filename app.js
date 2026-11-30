(() => {
  "use strict";
  const data = PersonalData;
  const {el, renderMarkdown, formatSelection} = PersonalJournal;
  const {today, normalize, validDate} = Backlog;
  const $ = id => document.getElementById(id);
  const workspace = $("workspace");
  const dialog = $("dialog");
  const dateShort = new Intl.DateTimeFormat("ru", {day: "numeric", month: "short", timeZone: "UTC"});
  const dateGroup = new Intl.DateTimeFormat("ru", {day: "numeric", month: "long", weekday: "short", timeZone: "UTC"});
  const dateLong = new Intl.DateTimeFormat("ru", {day: "numeric", month: "long", year: "numeric", weekday: "short", timeZone: "UTC"});
  const clock = new Intl.DateTimeFormat("ru", {hour: "2-digit", minute: "2-digit", timeZone: "Europe/Moscow"});
  const dateText = date => date ? dateShort.format(new Date(date + "T00:00:00Z")) : "";
  const dateNode = (date, className) => {
    const node = el("time", className, dateText(date));
    node.dateTime = date;
    node.title = Backlog.dateLabel(date);
    return node;
  };
  const hasText = (query, ...values) => values.some(value => normalize(value).includes(query));
  const defaults = {id: "ui", taskId: "", section: "tasks", theme: "dark", nav: 184, list: 304, steps: 440, hideNav: false, hideSteps: false, order: "ascending", scroll: {}, sort: "number", status: "", projectOrder: [], layoutVersion: 2};
  const sections = {tasks: "Задачи", today: "Сегодня", future: "Предстоящие", overdue: "Просроченные"};
  const pending = new Map();
  const revisions = new Map();
  let tasks = [], projects = [], prefs = structuredClone(defaults);
  let db, ready = false, saving = false, failed = false, inFlight = [], retryBatch, preferenceTimer, noticeTimer;
  let tag, refreshing = false, editVersion = 0, flushTimer, flushSince = 0;
  let journalQuery = "", editing = "", collapsed = new Set();

  function button(label, action, className) {
    const node = el("button", className, label);
    node.type = "button";
    node.onclick = action;
    return node;
  }

  function control(type, label, value = "") {
    const node = el(type === "textarea" ? "textarea" : "input");
    if (type !== "textarea") node.type = type;
    else node.rows = 3;
    node.value = value;
    node.setAttribute("aria-label", label);
    return node;
  }

  function select(label, options, value) {
    const node = el("select");
    node.setAttribute("aria-label", label);
    for (const [key, text] of Object.entries(options)) node.add(new Option(text, key));
    node.value = value;
    return node;
  }

  function field(label, input) {
    const node = el("label", "field");
    node.append(el("span", "", label), input);
    return node;
  }

  function notice(text) {
    clearTimeout(noticeTimer);
    $("notice").textContent = text;
    $("notice").hidden = false;
    noticeTimer = setTimeout(() => { $("notice").hidden = true; }, 2500);
  }

  function storageError(error) {
    failed = true;
    $("storage-error").textContent = error?.message || "Не удалось сохранить данные.";
    $("storage-alert").hidden = false;
  }

  const keyOf = ({store, id}) => store + "/" + id;
  function save(store, value, id = value.id) {
    const change = {store, id, value};
    pending.set(keyOf(change), change);
    if (store !== "preferences") editVersion++;
    if (data.writeDelay && !saving && [...pending.values()].some(change => change.store !== "preferences")) {
      flushSince ||= Date.now();
      clearTimeout(flushTimer);
      flushTimer = setTimeout(flush, Math.max(0, Math.min(data.writeDelay, 5000 - (Date.now() - flushSince))));
    } else void flush();
  }

  async function flush() {
    clearTimeout(flushTimer);
    flushSince = 0;
    if (!ready || saving || failed || (!pending.size && !retryBatch)) return;
    saving = true;
    while (retryBatch || pending.size) {
      if (!retryBatch) {
        retryBatch = {
          token: Backlog.uid(),
          changes: [...pending].map(([key, change]) => ({
            ...change, value: structuredClone(change.value), revision: revisions.get(key) ?? 0
          }))
        };
        pending.clear();
      }
      inFlight = retryBatch.changes;
      try {
        await data.write(db, inFlight, retryBatch.token);
        for (const change of inFlight) revisions.set(keyOf(change), change.value ? change.revision + 1 : 0);
        retryBatch = null;
      } catch (error) {
        storageError(error);
        break;
      } finally {
        inFlight = [];
      }
    }
    saving = false;
  }

  async function refreshRemote() {
    if (!data.refresh || !ready || document.hidden || saving || failed || pending.size || editing || dialog.open || refreshing) return;
    const lastEdit = editVersion;
    refreshing = true;
    try {
      const state = await data.refresh(tag);
      if (!state || lastEdit !== editVersion || saving || failed || pending.size || editing || dialog.open) return;
      tag = state.tag;
      const unchanged = (store, existing, remote) => existing.length === remote.length &&
        remote.every(record => revisions.get(store + "/" + record.id) === record.revision);
      if (unchanged("tasks", tasks, state.tasks) && unchanged("projects", projects, state.projects)) return;
      const scroll = $("detail").scrollTop;
      loadRecords(state);
      if (!sections[prefs.section] && !projectSection()) prefs.section = "tasks";
      if (!selectedTask()) prefs.taskId = visibleTasks()[0]?.id || "";
      render();
      $("detail").scrollTop = scroll;
    } catch {
      // Background refresh is retried on the next poll. Writes report failures immediately.
    } finally {
      refreshing = false;
    }
  }

  function loadRecords(state) {
    ({tasks, projects} = state);
    for (const key of revisions.keys()) if (!key.startsWith("preferences/")) revisions.delete(key);
    for (const [store, records] of [["tasks", tasks], ["projects", projects]]) {
      for (const record of records) revisions.set(store + "/" + record.id, record.revision ?? 0);
    }
  }

  function savePreferences() {
    clearTimeout(preferenceTimer);
    save("preferences", prefs);
  }

  function schedulePreferences() {
    clearTimeout(preferenceTimer);
    preferenceTimer = setTimeout(savePreferences, 250);
  }

  function touch(task) {
    task.updated = data.now();
    save("tasks", task);
  }

  function projectName(task) {
    return projects.find(project => project.id === task.projectId)?.name || "";
  }

  function orderedProjects() {
    const order = [...new Set([...prefs.projectOrder, ...Backlog.sheets])];
    const rank = id => order.includes(id) ? order.indexOf(id) : order.length;
    return [...projects].sort((a, b) => rank(a.id) - rank(b.id) || a.name.localeCompare(b.name, "ru"));
  }

  function taskNumber(task) {
    const match = /^(FTE|ТМЗ|Уточняю) (?:(\d+)$|· )/.exec(task.id);
    const number = match?.[2] || task.number;
    return match && number ? {sheet: match[1], number: Number(number), label: `${match[1]} ${number}`} : null;
  }

  function taskTitle(task, tag, className) {
    const title = el(tag, className);
    const number = taskNumber(task);
    if (number) title.append(el("span", "task-code", number.label), " ");
    title.append(task.title);
    return title;
  }

  const selectedTask = () => tasks.find(task => task.id === prefs.taskId);
  const stepFor = (task, item) => task.steps.find(step => step.id === item.stepId);
  const projectSection = () => projects.find(project => prefs.section === "project/" + project.id);

  function visibleTasks() {
    const day = today();
    const query = normalize($("task-search").value);
    const status = $("task-filter").value;
    const sort = $("task-sort").value;
    const priority = Object.keys(data.priorities);
    const project = projectSection();
    const matchesSection = task => {
      if (project) return task.projectId === project.id;
      if (prefs.section === "tasks") return true;
      if (data.isClosed(task)) return false;
      const dates = [task.due, task.nextDate, ...task.steps.filter(step => step.state !== "done").map(step => step.due)].filter(Boolean);
      return dates.some(date => prefs.section === "today" ? date === day : prefs.section === "future" ? date > day : date < day);
    };
    const byRecent = (a, b) => b.updated.localeCompare(a.updated);
    const byDue = (a, b) => (a.due || "9999").localeCompare(b.due || "9999");
    const byPriority = (a, b) => priority.indexOf(a.priority) - priority.indexOf(b.priority);
    const projectOrder = [...new Set([...orderedProjects().map(project => project.id), ...Backlog.sheets])];
    const byNumber = (a, b) => {
      const first = taskNumber(a);
      const second = taskNumber(b);
      if (!first) return second ? 1 : 0;
      if (!second) return -1;
      return projectOrder.indexOf(first.sheet) - projectOrder.indexOf(second.sheet) || first.number - second.number;
    };
    const compare = {due: byDue, priority: byPriority, number: byNumber}[sort] || byRecent;
    return tasks.filter(task => matchesSection(task) && (!status || task.status === status) &&
      hasText(query, task.title, taskNumber(task)?.label, projectName(task), task.tags, task.next))
      .sort((a, b) => compare(a, b) || byRecent(a, b));
  }

  function showSection(section) {
    prefs.section = section;
    prefs.status = "";
    $("task-search").value = "";
    $("task-filter").value = "";
    selectTask(visibleTasks()[0]?.id || "");
  }

  function renderNavigation() {
    const nav = $("sections");
    const projectNav = $("projects");
    nav.replaceChildren();
    projectNav.replaceChildren();
    const append = (parent, id, label, icon) => {
      const node = button("", () => showSection(id), "nav-item");
      const glyph = el("span", "nav-icon", icon);
      glyph.setAttribute("aria-hidden", "true");
      node.append(glyph, el("span", "nav-text", label));
      node.title = label;
      node.setAttribute("aria-label", label);
      if (id === prefs.section) node.setAttribute("aria-current", "page");
      parent.append(node);
    };
    Object.entries(sections).forEach(([id, label], i) => append(nav, id, label, ["▦", "◷", "□", "◴"][i]));
    for (const project of orderedProjects()) {
      append(projectNav, "project/" + project.id, project.name, "▪");
    }
  }

  function meter(percent) {
    const node = el("progress");
    node.max = 100;
    node.value = percent;
    node.setAttribute("aria-label", "Прогресс по шагам");
    return node;
  }

  function renderList() {
    const list = $("task-list");
    const project = projectSection();
    const title = $("registry-title");
    title.textContent = project?.name || sections[prefs.section];
    title.title = title.textContent;
    $("project-info")?.remove();
    if (project) {
      const info = el("div", "project-info");
      info.id = "project-info";
      if (project.description) info.append(el("p", "", project.description));
      info.append(button("Изменить проект", () => editProject(project), "quiet"));
      list.before(info);
    }
    list.replaceChildren();
    const results = visibleTasks();
    for (const task of results) {
      const row = button("", () => selectTask(task.id), "task-row");
      const selected = task.id === prefs.taskId;
      row.setAttribute("aria-pressed", String(selected));
      const top = el("span", "row-heading");
      top.append(taskTitle(task, "strong"));
      if (task.due) top.append(dateNode(task.due, task.due < today() && !data.isClosed(task) ? "late" : ""));
      row.append(top);
      row.append(el("span", "task-project", [projectName(task), data.statuses[task.status], task.priority === "none" ? "" : data.priorities[task.priority]].filter(Boolean).join(" · ")));
      if (task.next) row.append(el("span", "task-next", task.next));
      const progress = data.progress(task);
      if (progress) {
        const line = el("span", "task-progress");
        line.append(el("span", "", `${progress.done} из ${progress.total}`), meter(progress.percent), el("span", "", `${progress.percent}%`));
        row.append(line);
      }
      list.append(row);
    }
    if (results.length) return;
    list.append(el("p", "empty", tasks.length ? "По этим условиям задач нет." : "Задач пока нет."));
    if (!tasks.length && !projects.length) list.append(button("Загрузить пример", loadSample, "sample"));
  }

  function selectTask(id) {
    if (id !== prefs.taskId) {
      rememberScroll();
      prefs.taskId = id;
      editing = "";
      journalQuery = "";
      collapsed = new Set();
    }
    render();
    $("detail").scrollTop = prefs.scroll[id] || 0;
    savePreferences();
  }

  function rememberScroll() {
    if (prefs.taskId) prefs.scroll[prefs.taskId] = $("detail").scrollTop;
  }

  function refreshFilter() {
    const visible = visibleTasks();
    if (!visible.some(task => task.id === prefs.taskId)) selectTask(visible[0]?.id || "");
    else renderList();
  }

  function renderHeading(task) {
    const host = $("task-heading");
    host.replaceChildren();
    if (!task) {
      host.append(el("h2", "", "Задача не выбрана"), el("p", "empty", "Выберите задачу из списка или создайте новую."));
      return;
    }
    const top = el("div", "detail-top");
    top.append(el("span", "muted", projectName(task) || "Без проекта"), button("Изменить", () => editTask(task), "quiet"));
    const title = taskTitle(task, "h1", "task-title");
    const info = el("div", "task-meta");
    const status = select("Статус задачи", data.statuses, task.status);
    status.className = "status-select";
    const due = el("span", task.due && task.due < today() && !data.isClosed(task) ? "late" : "", task.due ? "Срок " + dateText(task.due) : "Без срока");
    status.onchange = () => {
      data.setTaskStatus(task, status.value);
      due.classList.toggle("late", Boolean(task.due && task.due < today() && !data.isClosed(task)));
      touch(task);
      refreshFilter();
      if (selectedTask() === task) renderSteps(task);
    };
    info.append(status, due);
    if (task.next) info.append(el("span", "", "Следующее действие · " + task.next + (task.nextDate ? " · " + dateText(task.nextDate) : "")));
    host.append(top, title, info);
    const facts = el("div", "task-facts");
    for (const [label, text] of [["Цель", task.goal], ["Ожидаемый результат", task.expected], ["Фактический результат", task.result], ["Описание", task.description], ["Теги", task.tags]]) {
      if (!text) continue;
      facts.append(el("h2", "", label), el("p", "", text));
    }
    if (facts.childElementCount) host.append(facts);
  }

  function toggleStep(task, step, checked) {
    data.setStepState(step, checked ? "done" : step.resumeState || "planned");
    touch(task);
    renderList();
    renderSteps(task);
    renderEntries(task);
  }

  function checkbox(label, checked, action) {
    const node = control("checkbox", label);
    node.checked = checked;
    node.onchange = () => action(node.checked);
    return node;
  }

  function renderSteps(task) {
    const host = $("steps-content");
    host.replaceChildren();
    if (!task) return;
    const progress = data.progress(task);
    if (progress) {
      const summary = el("div", "steps-progress");
      const line = el("div", "spread");
      line.append(el("span", "", `${progress.done} из ${progress.total} выполнено`), el("span", "", `${progress.percent}%`));
      summary.append(line, meter(progress.percent));
      host.append(summary);
    }
    for (const [key, heading] of Object.entries(data.stepStates)) {
      const steps = task.steps.filter(step => step.state === key);
      if (!steps.length) continue;
      const section = el("section", "step-group " + key);
      section.append(el("h3", "", heading + " (" + steps.length + ")"));
      for (const step of steps) {
        const row = el("div", "step-row");
        const checked = step.state === "done";
        const label = "Отметить шаг «" + step.text + "»";
        row.append(checkbox(label, checked, value => {
          toggleStep(task, step, value);
          $("steps-content").querySelectorAll("input").forEach(node => {
            if (node.getAttribute("aria-label") === label) node.focus({preventScroll: true});
          });
        }));
        if (step.entryId) row.append(button(step.text, () => revealEntry(task, step.entryId), "step-link"));
        else row.append(el("span", "step-name", step.text));
        if (checked && step.completed) row.append(dateNode(step.completed));
        else if (step.due) row.append(dateNode(step.due, step.due < today() ? "late" : ""));
        const edit = button("…", () => editStep(task, step), "icon step-edit");
        edit.title = "Изменить шаг";
        edit.setAttribute("aria-label", "Изменить шаг «" + step.text + "»");
        row.append(edit);
        section.append(row);
      }
      host.append(section);
    }
    host.append(button("+ Шаг", () => editStep(task), "add-step"));
    const meta = el("section", "step-group key-info");
    meta.append(el("h3", "", "Ключевая информация"));
    const list = el("dl");
    for (const [label, value] of [["Создана", clockDate(task.created)], ["Начата", dateText(task.start)], ["Срок", dateText(task.due)], ["Следующее действие", task.next], ["Завершена", dateText(task.completed)]]) {
      if (value) list.append(el("dt", "", label), el("dd", "", value));
    }
    meta.append(list);
    host.append(meta);
  }

  function clockDate(iso) {
    return new Intl.DateTimeFormat("ru", {day: "numeric", month: "short", year: "numeric", timeZone: "Europe/Moscow"}).format(new Date(iso));
  }

  function renderJournal(task) {
    const host = $("journal");
    host.replaceChildren();
    if (!task) return;
    const heading = el("div", "journal-heading");
    heading.append(el("h2", "", "Рабочий дневник"), button("+ Запись", () => addEntry(task), "primary"));
    const tools = el("div", "journal-tools");
    const search = control("search", "Поиск по дневнику", journalQuery);
    search.id = "journal-search";
    search.placeholder = "Поиск по дневнику";
    search.oninput = () => { journalQuery = search.value; renderEntries(task); };
    const order = select("Порядок записей", {ascending: "Сначала старые", descending: "Сначала новые"}, prefs.order);
    order.onchange = () => { prefs.order = order.value; savePreferences(); renderEntries(task); };
    tools.append(search, order);
    const entries = el("div");
    entries.id = "journal-entries";
    const controls = el("div", "journal-controls");
    controls.append(heading, tools);
    host.append(controls, entries);
    renderEntries(task);
  }

  function renderEntries(task) {
    const host = $("journal-entries");
    if (!host) return;
    const query = normalize(journalQuery);
    const entries = task.journal.filter(entry => entry.id === editing || hasText(query, entry.title, entry.body) ||
      entry.items.some(item => hasText(query, stepFor(task, item)?.text || item.text)));
    entries.sort((a, b) => {
      const order = a.date.localeCompare(b.date) || a.created.localeCompare(b.created);
      return prefs.order === "ascending" ? order : -order;
    });
    host.replaceChildren();
    const pinned = entries.filter(entry => entry.pinned);
    if (pinned.length) {
      const nav = el("nav", "pinned");
      nav.setAttribute("aria-label", "Закреплённые записи");
      for (const entry of pinned) nav.append(button(entry.title || dateText(entry.date), () => revealEntry(task, entry.id), "quiet"));
      host.append(nav);
    }
    const groups = Map.groupBy(entries, entry => entry.date);
    const thisYear = today().slice(0, 4);
    for (const [date, notes] of groups) {
      const group = el("section", "date-group");
      const dateValue = new Date(date + "T00:00:00Z");
      const dateLabel = (date.startsWith(thisYear) ? dateGroup : dateLong).format(dateValue);
      const toggle = button(dateLabel, () => {
        if (collapsed.has(date)) collapsed.delete(date);
        else collapsed.add(date);
        const open = !collapsed.has(date);
        toggle.setAttribute("aria-expanded", String(open));
        body.hidden = !open;
      }, "date-toggle");
      toggle.title = dateLong.format(dateValue);
      const body = el("div", "date-notes");
      toggle.setAttribute("aria-expanded", String(!collapsed.has(date)));
      body.hidden = collapsed.has(date);
      for (const entry of notes) body.append(renderEntry(task, entry));
      const wrap = el("h3", "date-label");
      wrap.append(toggle);
      group.append(wrap, body);
      host.append(group);
    }
    if (!entries.length) host.append(el("p", "empty", query ? "Совпадений в дневнике нет." : "Записей пока нет."));
  }

  function renderEntry(task, entry) {
    const node = el("article", "entry");
    node.id = "entry-" + entry.id;
    node.tabIndex = -1;
    const actions = el("div", "entry-actions");
    actions.append(el("time", "muted", clock.format(new Date(entry.created))));
    if (editing === entry.id) {
      actions.append(button("Готово", () => {
        editing = "";
        renderEntries(task);
        $(node.id).focus({preventScroll: true});
      }));
      node.append(actions, entryEditor(task, entry));
    } else {
      const title = el("div", "entry-title");
      if (entry.title) title.append(el("h4", "", entry.title));
      actions.append(button(entry.pinned ? "Открепить" : "Закрепить", () => {
        entry.pinned = !entry.pinned;
        touch(task);
        renderEntries(task);
      }, "quiet"), button("Изменить", () => {
        editing = entry.id;
        renderEntries(task);
        $(node.id).querySelector("textarea").focus({preventScroll: true});
      }, "quiet"));
      title.append(actions);
      node.append(title);
      if (entry.body) node.append(renderMarkdown(entry.body));
    }
    if (entry.items.length) {
      const list = el("ul", "checklist");
      for (const item of entry.items) list.append(renderItem(task, entry, item));
      node.append(list);
    }
    if (editing === entry.id) {
      const controls = el("div", "entry-actions");
      controls.append(button("+ Пункт", () => editItem(task, entry)), button("Удалить запись", () => confirmDelete("Удалить запись?", entry.title || dateText(entry.date), () => {
        data.detachEntry(task, entry.id);
        editing = "";
        touch(task);
        renderEntries(task);
        renderSteps(task);
      }), "quiet danger"));
      node.append(controls);
    }
    return node;
  }

  function entryEditor(task, entry) {
    const node = el("div", "entry-editor");
    const title = control("text", "Заголовок записи", entry.title);
    title.placeholder = "Заголовок";
    const date = control("date", "Дата записи", entry.date);
    const body = control("textarea", "Текст записи", entry.body);
    body.rows = 14;
    body.wrap = "soft";
    body.placeholder = "Напиши отчёт. Enter начинает новый абзац.";
    date.onchange = () => {
      if (!validDate(date.value)) { date.value = entry.date; return; }
      entry.date = date.value;
      touch(task);
      revealEntry(task, entry.id);
    };
    title.oninput = () => { entry.title = title.value; touch(task); };
    body.oninput = () => { entry.body = body.value; touch(task); };
    const top = el("div", "editor-fields");
    top.append(title, date);
    const toolbar = el("div", "format-tools");
    toolbar.setAttribute("role", "group");
    toolbar.setAttribute("aria-label", "Форматирование");
    for (const [label, before, after, sample] of [
      ["Заголовок", "\n## ", "", "Заголовок"], ["Полужирный", "**", "**", "текст"], ["Курсив", "*", "*", "текст"],
      ["Список", "\n- ", "", "пункт"], ["Ссылка", "[", "](https://)", "название"],
      ["Таблица", "\n", "\n", "| Поле | Значение |\n| --- | --- |\n| Пример | Значение |"]
    ]) toolbar.append(button(label, () => formatSelection(body, before, after, sample), "quiet"));
    const expand = button("На всю ширину", () => {
      const expanded = node.classList.toggle("entry-editor-expanded");
      expand.textContent = expanded ? "Обычная ширина" : "На всю ширину";
      expand.setAttribute("aria-pressed", String(expanded));
      node.scrollIntoView({block: "nearest"});
    }, "quiet");
    expand.setAttribute("aria-pressed", "false");
    toolbar.append(expand);
    node.append(top, toolbar, body);
    return node;
  }

  function renderItem(task, entry, item) {
    const step = stepFor(task, item);
    const text = step?.text || item.text;
    const row = el("li", "check-item");
    row.dataset.depth = item.depth;
    const label = el("label");
    const check = checkbox(text, step ? step.state === "done" : item.done, checked => {
      if (step) {
        toggleStep(task, step, checked);
        $(row.id)?.querySelector("input").focus({preventScroll: true});
      } else {
        item.done = checked;
        touch(task);
      }
    });
    row.id = "item-" + item.id;
    label.append(check, el("span", "", text));
    row.append(label);
    if (step) {
      const marker = el("span", "item-type", "Шаг");
      marker.title = "Связан с панелью шагов";
      row.append(marker);
    }
    if (editing === entry.id) {
      const edit = button("…", () => editItem(task, entry, item), "icon");
      edit.setAttribute("aria-label", "Изменить пункт «" + text + "»");
      row.append(edit);
    }
    return row;
  }

  function revealEntry(task, id) {
    const entry = task.journal.find(entry => entry.id === id);
    if (!entry) return;
    collapsed.delete(entry.date);
    journalQuery = "";
    $("journal-search").value = "";
    renderEntries(task);
    const node = $("entry-" + id);
    node.scrollIntoView({block: "nearest"});
    node.focus({preventScroll: true});
  }

  function addEntry(task) {
    const entry = data.newEntry();
    task.journal.push(entry);
    editing = entry.id;
    touch(task);
    revealEntry(task, entry.id);
    $("entry-" + entry.id).querySelector("textarea").focus();
  }

  function openDialog(title, body, onSave, {label = "Сохранить", secondary} = {}) {
    $("dialog-title").textContent = title;
    $("dialog-body").replaceChildren(body);
    const submit = el("button", "primary", label);
    submit.type = "submit";
    $("dialog-actions").replaceChildren(...(secondary ? [secondary] : []), submit);
    $("dialog-form").onsubmit = event => {
      event.preventDefault();
      if (onSave() !== false && dialog.open) dialog.close();
    };
    if (!dialog.open) dialog.showModal();
    const first = body.querySelector("input, textarea, select");
    (first || submit).focus();
  }

  function requiredText(label, value) {
    const input = control("text", label, value);
    input.required = true;
    input.oninput = () => input.setCustomValidity("");
    return input;
  }

  function trimValue(input) {
    const value = input.value.trim();
    if (!value) {
      input.setCustomValidity("Введите текст.");
      input.reportValidity();
    }
    return value;
  }

  function confirmDelete(title, description, action) {
    openDialog(title, el("p", "", description), () => { dialog.close(); action(); }, {label: "Удалить"});
  }

  function editProject(project) {
    const name = requiredText("Название проекта", project?.name);
    const description = control("textarea", "Описание проекта", project?.description);
    const body = el("div", "fields");
    body.append(field("Название", name), field("Описание", description));
    const secondary = project && button("Удалить проект", () => {
      const count = tasks.filter(task => task.projectId === project.id).length;
      const message = project.name + (count ? ". Задачи проекта останутся в общем списке." : "");
      confirmDelete("Удалить проект?", message, () => {
        for (const task of tasks.filter(task => task.projectId === project.id)) {
          task.projectId = "";
          task.updated = data.now();
          const change = {store: "tasks", id: task.id, value: task};
          pending.set(keyOf(change), change);
        }
        projects = projects.filter(item => item.id !== project.id);
        save("projects", null, project.id);
        showSection("tasks");
      });
    }, "danger");
    openDialog(project ? "Изменить проект" : "Новый проект", body, () => {
      const value = trimValue(name);
      if (!value) return false;
      const record = project || data.newProject();
      record.name = value;
      record.description = description.value;
      if (!project) projects.push(record);
      save("projects", record);
      if (!project) showSection("project/" + record.id);
      else render();
    }, {secondary});
  }

  function editTask(task) {
    const record = task || data.newTask({projectId: projectSection()?.id || ""});
    const title = requiredText("Название задачи", record.title);
    const projectOptions = Object.fromEntries([["", "Без проекта"], ...projects.map(project => [project.id, project.name])]);
    const fields = {
      projectId: ["Проект", select("Проект", projectOptions, record.projectId)],
      status: ["Статус", select("Статус", data.statuses, record.status)],
      priority: ["Приоритет", select("Приоритет", data.priorities, record.priority)],
      start: ["Дата начала", control("date", "Дата начала", record.start)],
      due: ["Срок задачи", control("date", "Срок задачи", record.due)],
      nextDate: ["Дата следующего действия", control("date", "Дата следующего действия", record.nextDate)],
      next: ["Следующее действие", control("text", "Следующее действие", record.next)],
      tags: ["Теги", control("text", "Теги", record.tags)],
      goal: ["Цель", control("textarea", "Цель", record.goal)],
      expected: ["Ожидаемый результат", control("textarea", "Ожидаемый результат", record.expected)],
      result: ["Фактический результат", control("textarea", "Фактический результат", record.result)],
      description: ["Описание", control("textarea", "Описание", record.description)]
    };
    const body = el("div", "fields");
    body.append(field("Название", title));
    const grid = el("div", "form-grid");
    Object.values(fields).forEach(([label, input], i) => (i < 6 ? grid : body).append(field(label, input)));
    body.children[0].after(grid);
    const secondary = task && button("Удалить задачу", () => confirmDelete("Удалить задачу?", task.title + ". Дневник и шаги задачи будут удалены.", () => {
      tasks = tasks.filter(item => item.id !== task.id);
      save("tasks", null, task.id);
      selectTask(visibleTasks()[0]?.id || "");
      delete prefs.scroll[task.id];
      savePreferences();
    }), "danger");
    openDialog(task ? "Изменить задачу" : "Новая задача", body, () => {
      const value = trimValue(title);
      if (!value) return false;
      record.title = value;
      for (const [key, [, input]] of Object.entries(fields)) {
        if (key === "status") data.setTaskStatus(record, input.value);
        else record[key] = input.value;
      }
      if (!task) tasks.push(record);
      touch(record);
      if (!visibleTasks().includes(record)) {
        prefs.section = "tasks";
        prefs.status = "";
        $("task-search").value = "";
        $("task-filter").value = "";
      }
      selectTask(record.id);
    }, {secondary});
  }

  function editStep(task, step) {
    const record = step || data.newStep();
    const text = requiredText("Название шага", record.text);
    const state = select("Состояние шага", data.stepStates, record.state);
    const due = control("date", "Срок шага", record.due);
    const notes = Object.fromEntries([["", "Без записи"], ...task.journal.map(entry =>
      [entry.id, dateText(entry.date) + " · " + (entry.title || entry.body.trim().split("\n")[0].slice(0, 70) || "Запись")])]);
    const origin = select("Запись дневника", notes, record.entryId);
    const body = el("div", "fields");
    body.append(field("Название", text), field("Состояние", state), field("Срок", due));
    if (task.journal.length) body.append(field("Запись дневника", origin));
    const secondary = step && button("Удалить шаг", () => confirmDelete("Удалить шаг?", step.text, () => {
      data.removeStep(task, step);
      touch(task);
      render();
    }), "danger");
    openDialog(step ? "Изменить шаг" : "Новый шаг", body, () => {
      const value = trimValue(text);
      if (!value) return false;
      record.text = value;
      record.due = due.value;
      data.setStepState(record, state.value);
      data.linkStep(task, record, origin.value);
      if (!step) task.steps.push(record);
      touch(task);
      render();
    }, {secondary});
  }

  function editItem(task, entry, item) {
    const record = item || data.newItem();
    const linked = stepFor(task, record);
    const text = requiredText("Текст пункта", linked?.text || record.text);
    const convert = checkbox("Добавить как шаг задачи", Boolean(linked), () => {});
    convert.disabled = Boolean(linked);
    const depth = select("Уровень пункта", {0: "Основной", 1: "Вложенный", 2: "Вложенный второго уровня"}, String(record.depth));
    const body = el("div", "fields");
    const conversion = el("label", "inline-field");
    conversion.append(convert, el("span", "", "Добавить как шаг задачи"));
    body.append(field("Текст", text), field("Уровень", depth), conversion);
    const secondary = item && button("Удалить пункт", () => confirmDelete("Удалить пункт из записи?", linked?.text || item.text, () => {
      if (linked) linked.entryId = "";
      entry.items = entry.items.filter(other => other.id !== item.id);
      touch(task);
      render();
    }), "danger");
    openDialog(item ? "Изменить пункт" : "Новый пункт", body, () => {
      const value = trimValue(text);
      if (!value) return false;
      if (linked) linked.text = value;
      else if (convert.checked) {
        const step = data.newStep({text: value, entryId: entry.id});
        if (record.done) data.setStepState(step, "done");
        task.steps.push(step);
        record.stepId = step.id;
        delete record.text;
        delete record.done;
      } else record.text = value;
      record.depth = Number(depth.value);
      if (!item) entry.items.push(record);
      touch(task);
      render();
    }, {secondary});
  }

  function downloadFile(blob, name) {
    const url = URL.createObjectURL(blob);
    const link = el("a");
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function leadershipReport() {
    const headings = ["Зачем делаем", "Что уже сделали", "Что предстоит", "Куда движемся"];
    let taskHeadings = [];
    const from = control("date", "Начало периода", Backlog.addDays(today(), -6));
    const to = control("date", "Конец периода", today());
    const includeUndated = control("checkbox", "Включить выполненные шаги без даты");
    const draft = control("textarea", "Черновик отчёта");
    draft.rows = 16;
    const scope = select("Задачи для отчёта", {"": "Все задачи", ...Object.fromEntries(
      orderedProjects().map(project => ["project/" + project.id, project.name])),
      ...Object.fromEntries(tasks.map(task => ["task/" + task.id,
        [taskNumber(task)?.label, task.title].filter(Boolean).join(" · ")]))}, "");
    const body = el("div", "fields");
    const dates = el("div", "form-grid");
    dates.append(field("Начало периода", from), field("Конец периода", to));
    const feedback = el("p", "muted");
    feedback.setAttribute("role", "status");
    const word = button("Скачать Word", () => {
      downloadFile(BacklogOffice.exportWord(draft.value, [...headings, ...taskHeadings]),
        "Отчёт для руководства — " + today() + ".docx");
    });
    word.disabled = true;
    draft.oninput = () => { word.disabled = !draft.value.trim(); };
    const generate = () => {
      if (!from.value || !to.value || from.value > to.value) {
        feedback.textContent = "Укажи начало и конец периода в правильном порядке.";
        return false;
      }
      const selected = tasks.filter(task => !scope.value || scope.value === "task/" + task.id ||
        scope.value === "project/" + task.projectId);
      if (!selected.length) {
        feedback.textContent = "Для отчёта нужны задачи.";
        return false;
      }
      const inPeriod = date => date && date >= from.value && date <= to.value;
      const lines = ["Отчёт для руководства", Backlog.dateLabel(from.value) + " — " + Backlog.dateLabel(to.value)];
      taskHeadings = selected.map(task => [taskNumber(task)?.label, task.title].filter(Boolean).join(" · "));
      for (const [index, task] of selected.entries()) {
        const completed = task.steps.filter(step => step.state === "done" &&
          (inPeriod(step.completed) || (!step.completed && includeUndated.checked)));
        const journal = task.journal.filter(entry => inPeriod(entry.date)).sort((a, b) => a.date.localeCompare(b.date));
        const pending = task.steps.filter(step => step.state !== "done")
          .sort((a, b) => (a.due || "9999").localeCompare(b.due || "9999"));
        const idea = /^Идея — (.+)$/m.exec(task.description)?.[1];
        const plan = /^Этапы по Ганту — (.+)$/m.exec(task.description)?.[1];
        const formatStep = step => "• " + step.text + (step.due ? " · срок " + Backlog.dateLabel(step.due) : "");
        lines.push("", taskHeadings[index], headings[0],
          task.goal || idea || "[Уточнить цель задачи]", headings[1]);
        if (task.result) lines.push("Зафиксированный результат — " + task.result);
        for (const step of completed) lines.push("• " + step.text + (step.completed ? " · " + Backlog.dateLabel(step.completed) : " · дата не указана"));
        for (const entry of journal) {
          if (entry.title || entry.body) lines.push("• " + Backlog.dateLabel(entry.date) + " · " +
            [entry.title, entry.body].filter(Boolean).join(" — "));
        }
        if (!task.result && !completed.length && !journal.some(entry => entry.title || entry.body)) lines.push("За период записи и выполненные шаги отсутствуют.");
        lines.push(headings[2]);
        if (data.isClosed(task)) lines.push("Статус — " + data.statuses[task.status]);
        else {
          if (task.next) lines.push("Ближайшее действие — " + task.next + (task.nextDate ? " · " + Backlog.dateLabel(task.nextDate) : ""));
          lines.push(...pending.map(formatStep));
          if (!task.next && !pending.length) lines.push("[Уточнить ближайшее действие]");
        }
        lines.push(headings[3], task.expected || "[Уточнить ожидаемый результат или следующий этап]");
        if (plan) lines.push("Этапы по плану — " + plan);
      }
      draft.value = lines.join("\n");
      word.disabled = false;
      feedback.textContent = "";
      draft.focus();
      return false;
    };
    body.append(dates, field("Задачи", scope), field("Включить выполненные шаги без даты", includeUndated),
      feedback, field("Черновик отчёта", draft));
    openDialog("Отчёт для руководства", body, generate, {label: "Собрать отчёт", secondary: word});
  }

  function settings() {
    const theme = select("Тема", {dark: "Тёмная", light: "Светлая"}, prefs.theme);
    const body = el("div", "fields");
    body.append(field("Тема интерфейса", theme));
    if (globalThis.BacklogOffice?.exportPersonalExcel) {
      body.append(button("Отчёт для руководства", leadershipReport));
      const workbook=control("file","Исходная книга Excel");
      workbook.accept=".xlsx";
      workbook.hidden=true;
      const feedback=el("p","muted");
      feedback.setAttribute("role","status");
      const exportExcel=button("Выгрузить задачи в Excel",()=>workbook.click());
      workbook.onchange=async()=>{
        const file=workbook.files[0];
        if (!file) return;
        exportExcel.disabled=true;
        feedback.textContent="Готовим копию книги…";
        try {
          const blob=await BacklogOffice.exportPersonalExcel(file,structuredClone(tasks));
          downloadFile(blob,"Беклог автоматизация_исполнители — "+today()+".xlsx");
          feedback.textContent="Книга выгружена.";
        } catch (error) {
          feedback.textContent=error.message;
        } finally {
          workbook.value="";
          exportExcel.disabled=false;
        }
      };
      body.append(exportExcel,workbook,feedback);
    }
    if (projects.length > 1) {
      const order = el("ol", "project-order");
      order.setAttribute("aria-label", "Порядок проектов");
      function renderOrder(focusId, direction) {
        order.replaceChildren();
        const records = orderedProjects();
        records.forEach((project, index) => {
          const row = el("li");
          row.append(el("span", "", project.name));
          for (const [offset, label, icon] of [[-1, "Выше", "↑"], [1, "Ниже", "↓"]]) {
            const move = button(icon, () => {
              const ids = records.map(item => item.id);
              [ids[index], ids[index + offset]] = [ids[index + offset], ids[index]];
              prefs.projectOrder = ids;
              savePreferences();
              renderNavigation();
              renderList();
              renderOrder(project.id, offset);
            });
            move.setAttribute("aria-label", label + " — " + project.name);
            move.title = label;
            move.disabled = !records[index + offset];
            row.append(move);
          }
          order.append(row);
          if (project.id === focusId) {
            const controls = [...row.querySelectorAll("button")];
            const preferred = controls[direction < 0 ? 0 : 1];
            (preferred.disabled ? controls.find(control => !control.disabled) : preferred)?.focus();
          }
        });
      }
      renderOrder();
      body.append(el("h3", "", "Порядок проектов"), order);
    }
    if (data.reconnect) body.append(button("Сменить ключ GitHub", async () => {
      dialog.close();
      if (await data.reconnect()) {
        failed = false;
        $("storage-alert").hidden = true;
        await flush();
        void refreshRemote();
      }
    }));
    theme.onchange = () => {
      prefs.theme = theme.value;
      applyLayout();
      savePreferences();
    };
    openDialog("Настройки", body, () => {}, {label: "Готово"});
  }

  function applyLayout() {
    for (const key of ["nav", "list", "steps"]) workspace.style.setProperty("--" + key + "-width", prefs[key] + "px");
    document.documentElement.dataset.theme = prefs.theme;
    workspace.classList.toggle("nav-collapsed", prefs.hideNav);
    workspace.classList.toggle("steps-collapsed", prefs.hideSteps);
    const expandLabel = prefs.hideNav ? "Развернуть навигацию" : "Свернуть навигацию";
    const stepsLabel = prefs.hideSteps ? "Развернуть шаги" : "Свернуть шаги";
    for (const [id, label, expanded] of [["toggle-nav", expandLabel, !prefs.hideNav], ["toggle-steps", stepsLabel, !prefs.hideSteps]]) {
      $(id).setAttribute("aria-expanded", String(expanded));
      $(id).setAttribute("aria-label", label);
      $(id).title = label;
    }
  }

  function bindResize(key, min, max, direction) {
    const handle = $("resize-" + key);
    function resize(width) {
      prefs[key] = Math.max(min, Math.min(max, width));
      handle.setAttribute("aria-valuenow", String(prefs[key]));
      applyLayout();
      schedulePreferences();
    }
    handle.setAttribute("aria-valuemin", String(min));
    handle.setAttribute("aria-valuemax", String(max));
    handle.setAttribute("aria-valuenow", String(prefs[key]));
    handle.onpointerdown = event => {
      if (event.button !== 0) return;
      event.preventDefault();
      handle.setPointerCapture(event.pointerId);
      const start = event.clientX;
      const width = prefs[key];
      handle.onpointermove = move => resize(width + direction * (move.clientX - start));
      handle.onlostpointercapture = () => { handle.onpointermove = null; savePreferences(); };
    };
    handle.onkeydown = event => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      if (event.key === "Home") resize(min);
      else if (event.key === "End") resize(max);
      else resize(prefs[key] + direction * (event.key === "ArrowRight" ? 12 : -12));
    };
  }

  function render() {
    const task = selectedTask();
    renderNavigation();
    renderList();
    renderHeading(task);
    renderJournal(task);
    renderSteps(task);
  }

  function loadSample() {
    if (tasks.length || projects.length) return;
    ({tasks, projects} = data.sample());
    editVersion++;
    for (const [store, records] of [["projects", projects], ["tasks", tasks]]) {
      for (const value of records) {
        const change = {store, id: value.id, value};
        pending.set(keyOf(change), change);
      }
    }
    selectTask(tasks[0].id);
    notice("Пример добавлен");
  }

  $("retry-save").onclick = () => {
    failed = false;
    $("storage-alert").hidden = true;
    if (ready) void flush();
    else void start();
  };
  $("close-dialog").onclick = () => dialog.close();
  $("new-task").onclick = () => editTask();
  $("new-project").onclick = () => editProject();
  $("settings").onclick = settings;
  $("toggle-nav").onclick = () => { prefs.hideNav = !prefs.hideNav; applyLayout(); savePreferences(); };
  $("toggle-steps").onclick = () => { prefs.hideSteps = !prefs.hideSteps; applyLayout(); savePreferences(); };
  $("task-search").oninput = refreshFilter;
  $("task-sort").onchange = () => {
    prefs.sort = $("task-sort").value;
    savePreferences();
    renderList();
  };
  $("detail").onscroll = () => { rememberScroll(); schedulePreferences(); };
  document.addEventListener("visibilitychange", () => {
    if (ready && document.hidden) {
      savePreferences();
      void flush();
    }
    if (!document.hidden) void refreshRemote();
  });
  window.addEventListener("beforeunload", event => {
    if (![...pending.values(), ...inFlight, ...(retryBatch?.changes || [])].some(change => change.store !== "preferences")) return;
    event.preventDefault();
    event.returnValue = "";
  });

  async function start() {
    workspace.inert = true;
    try {
      db = await data.open();
      const stored = await data.read(db);
      loadRecords(stored);
      tag = stored.tag;
      prefs = {...defaults, ...stored.preferences, scroll: {...stored.preferences?.scroll}};
      if (stored.preferences?.layoutVersion !== defaults.layoutVersion) {
        prefs.steps = Math.max(prefs.steps, defaults.steps);
        prefs.sort = defaults.sort;
        prefs.layoutVersion = defaults.layoutVersion;
      }
      revisions.set("preferences/ui", prefs.revision ?? 0);
      if (!sections[prefs.section] && !projectSection()) prefs.section = "tasks";
      $("task-sort").value = prefs.sort;
      const filter = select("Фильтр по статусу", {"": "Все статусы", ...data.statuses}, prefs.status);
      filter.id = "task-filter";
      filter.onchange = () => {
        prefs.status = filter.value;
        savePreferences();
        refreshFilter();
      };
      $("task-filter").replaceWith(filter);
      if (!selectedTask()) prefs.taskId = visibleTasks()[0]?.id || "";
      applyLayout();
      bindResize("nav", 142, 214, 1);
      bindResize("list", 220, 370, 1);
      bindResize("steps", 280, 560, -1);
      render();
      $("detail").scrollTop = prefs.scroll[prefs.taskId] || 0;
      workspace.inert = false;
      ready = true;
      if (data.refresh) setInterval(refreshRemote, data.refreshInterval || 7000);
    } catch (error) {
      db?.close();
      storageError(error);
    } finally {
      workspace.setAttribute("aria-busy", "false");
    }
  }

  void start();
})();
