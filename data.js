(() => {
  "use strict";
  const {uid, today, addDays} = Backlog;
  const statuses = {inbox: "Входящие", planned: "Запланировано", active: "В работе", waiting: "Ожидание", paused: "Отложено", done: "Завершено", canceled: "Отменено"};
  const priorities = {critical: "Критический", high: "Высокий", medium: "Средний", low: "Низкий", none: "Без приоритета"};
  const stepStates = {done: "Выполнено", active: "В работе", planned: "Предстоит"};
  const now = () => new Date().toISOString();
  const isClosed = task => task.status === "done" || task.status === "canceled";
  const newTask = fields => ({
    id: uid(), title: "", projectId: "", description: "", goal: "", expected: "", result: "", tags: "",
    status: "inbox", priority: "none", start: "", due: "", next: "", nextDate: "", completed: "",
    created: now(), updated: now(), steps: [], journal: [], ...fields
  });
  const newEntry = fields => ({id: uid(), date: today(), created: now(), title: "", body: "", pinned: false, items: [], ...fields});
  const newStep = fields => ({id: uid(), text: "", state: "planned", due: "", created: now(), completed: "", resumeState: "", entryId: "", ...fields});
  const newItem = fields => ({id: uid(), text: "", done: false, depth: 0, ...fields});
  const newProject = fields => ({id: uid(), name: "", description: "", ...fields});

  function setStepState(step, state) {
    if (step.state === state) return;
    if (state === "done") step.resumeState = step.state;
    step.state = state;
    step.completed = state === "done" ? today() : "";
  }

  function setTaskStatus(task, state) {
    if (task.status === state) return;
    task.status = state;
    task.completed = state === "done" ? today() : "";
  }

  function progress(task) {
    const total = task.steps.length;
    if (!total) return null;
    const done = task.steps.filter(step => step.state === "done").length;
    return {total, done, percent: Math.round(100 * done / total)};
  }

  function detachEntry(task, entryId) {
    // Remove the origin link while keeping task steps and their completion dates.
    for (const step of task.steps) if (step.entryId === entryId) step.entryId = "";
    task.journal = task.journal.filter(entry => entry.id !== entryId);
  }

  function removeStep(task, step) {
    task.steps = task.steps.filter(item => item.id !== step.id);
    for (const entry of task.journal) {
      for (const item of entry.items.filter(item => item.stepId === step.id)) {
        delete item.stepId;
        item.text = step.text;
        item.done = step.state === "done";
      }
    }
  }

  function linkStep(task, step, entryId) {
    if (step.entryId === entryId) return;
    const previous = task.journal.find(entry => entry.id === step.entryId);
    if (previous) previous.items = previous.items.filter(item => item.stepId !== step.id);
    const entry = task.journal.find(entry => entry.id === entryId);
    step.entryId = entry?.id || "";
    if (entry) entry.items.push(newItem({stepId: step.id}));
  }

  function sample() {
    const day = today();
    const projects = ["Маркетплейсы", "Аналитика", "Автоматизация"].map(name => newProject({name}));
    const task = newTask({
      title: "Анализ тарифов Ozon", projectId: projects[0].id, status: "active", priority: "high",
      due: addDays(day, 1), next: "Закончить калькулятор", nextDate: addDays(day, 1),
      goal: "Определить экономическую эффективность схем доставки RealFBS.",
      expected: "Калькулятор затрат и сравнение схем доставки."
    });
    const addNote = (offset, title, body, steps) => {
      const entry = newEntry({date: addDays(day, offset), title, body});
      for (const [text, state] of steps) {
        const step = newStep({text, state, entryId: entry.id, completed: state === "done" ? entry.date : "", due: state === "done" ? "" : task.due});
        task.steps.push(step);
        entry.items.push(newItem({stepId: step.id}));
      }
      task.journal.push(entry);
    };
    addNote(-4, "Тарифы и комиссии", "Начал изучение условий RealFBS. Разобрался в базовых тарифах.\n\n**Результат.** Собраны основные условия по схемам доставки.", [
      ["Изучить тарифы доставки", "done"], ["Проверить комиссии", "done"]
    ]);
    addNote(-2, "Дополнительные расходы", "Проверил ограничения и штрафы. Их нужно учесть в калькуляторе.", [["Проверить штрафы и ограничения", "done"]]);
    addNote(0, "Калькулятор", "Базовая модель собрана. Нужно добавить расходы на собственную логистику.", [
      ["Подготовить калькулятор", "active"], ["Проверить расчёты на заказах", "planned"]
    ]);
    const prior = days => new Date(addDays(day, -days) + "T12:00:00Z").toISOString();
    return {projects, tasks: [
      task,
      newTask({title: "Сезонные коэффициенты", projectId: projects[1].id, status: "active", due: addDays(day, 6), updated: prior(1)}),
      newTask({title: "Автоматизация отчётности", projectId: projects[2].id, status: "planned", due: addDays(day, 8), updated: prior(2)})
    ]};
  }

  function open() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open("personal-work-backlog", 1);
      request.onupgradeneeded = () => {
        for (const name of ["tasks", "projects", "preferences"]) request.result.createObjectStore(name, {keyPath: "id"});
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error("Закройте другие вкладки бэклога и повторите."));
    });
  }

  function read(db) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(["tasks", "projects", "preferences"]);
      const tasks = tx.objectStore("tasks").getAll();
      const projects = tx.objectStore("projects").getAll();
      const preferences = tx.objectStore("preferences").get("ui");
      tx.oncomplete = () => resolve({tasks: tasks.result, projects: projects.result, preferences: preferences.result});
      tx.onabort = () => reject(tx.error);
    });
  }

  function write(db, changes) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction([...new Set(changes.map(change => change.store))], "readwrite", {durability: "strict"});
      let conflict = false;
      for (const change of changes) {
        const store = tx.objectStore(change.store);
        const request = store.get(change.id);
        request.onsuccess = () => {
          if (change.store !== "preferences" && (request.result?.revision ?? 0) !== change.revision) {
            conflict = true;
            tx.abort();
            return;
          }
          if (change.value) store.put({...change.value, revision: change.revision + 1});
          else store.delete(change.id);
        };
      }
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(conflict ? new Error("Запись изменена в другой вкладке. Перенесите несохранённый текст перед обновлением страницы.") : tx.error);
    });
  }

  globalThis.PersonalData = {statuses, priorities, stepStates, now, isClosed, newTask, newEntry, newStep, newItem, newProject,
    setStepState, setTaskStatus, progress, detachEntry, removeStep, linkStep, sample, open, read, write};
})();
