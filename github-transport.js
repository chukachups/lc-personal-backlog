(() => {
  "use strict";
  const repository = "chukachups/lc-personal-backlog-data";
  const root = "https://api.github.com/repos/" + repository;
  const filename = "/contents/personal-backlog.json";
  const empty = () => ({version: 1, tasks: [], projects: [], receipts: []});
  const kinds = ["tasks", "projects"];
  const conflict = () => new Error("Эту задачу или проект изменили на другом устройстве. Скопируйте несохранённый текст перед обновлением страницы.");

  function encode(text) {
    const bytes = new TextEncoder().encode(text);
    if (bytes.toBase64) return bytes.toBase64();
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 8192) binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
    return btoa(binary);
  }

  function decode(text) {
    const bytes = Uint8Array.fromBase64 ? Uint8Array.fromBase64(text) : Uint8Array.from(atob(text), char => char.charCodeAt(0));
    return new TextDecoder("utf-8", {fatal: true}).decode(bytes);
  }

  function parse(text) {
    try {
      const state = JSON.parse(text);
      if (state?.version !== 1 || !Array.isArray(state.receipts) ||
        !kinds.every(kind => Array.isArray(state[kind]) && state[kind].every(record =>
          typeof record?.id === "string" && Number.isSafeInteger(record.revision) &&
          (kind === "projects" ? typeof record.name === "string" :
            typeof record.title === "string" && Array.isArray(record.steps) && Array.isArray(record.journal))))) {
        throw new Error("Invalid data");
      }
      return state;
    } catch {
      throw new Error("Не удалось прочитать файл персонального бэклога из GitHub.");
    }
  }

  function applyChanges(state, changes, token) {
    const tables = Object.fromEntries(kinds.map(kind => [kind, new Map(state[kind].map(record => [record.id, record]))]));
    for (const {store, id, revision, value} of changes) {
      const rows = tables[store];
      if ((rows.get(id)?.revision ?? 0) !== revision) throw conflict();
      if (value) rows.set(id, {...value, revision: revision + 1});
      else rows.delete(id);
    }
    return {version: 1, tasks: [...tables.tasks.values()], projects: [...tables.projects.values()],
      receipts: [...state.receipts.slice(-95), token]};
  }

  function connect(token) {
    if (!/^github_pat_[\w]{10,250}$/.test(token)) throw new Error("Введите fine-grained ключ GitHub.");
    async function request(path, {method = "GET", body, media = "application/vnd.github+json", tag} = {}) {
      try {
        return await fetch(root + path, {
          method, body, cache: "no-store", redirect: "error", referrerPolicy: "no-referrer",
          signal: AbortSignal.timeout(18000), headers: {
            Accept: media, Authorization: "Bearer " + token,
            ...(body ? {"Content-Type": "application/json"} : {}),
            ...(tag ? {"If-None-Match": tag} : {})
          }
        });
      } catch {
        throw new Error("GitHub API недоступен. Проверьте соединение и повторите.");
      }
    }

    function check(response) {
      if (response.ok) return response;
      if (response.status === 401) throw new Error("GitHub отклонил ключ. Проверьте срок действия или введите новый ключ.");
      if (response.status === 429 || response.headers.get("X-RateLimit-Remaining") === "0") throw new Error("Достигнут лимит GitHub. Повторите позже.");
      if ([403, 404].includes(response.status)) throw new Error("Проверьте доступ ключа к " + repository + " и разрешение Contents: Read and write.");
      throw new Error("GitHub вернул ошибку " + response.status + ".");
    }

    async function verify() {
      const repo = await check(await request("")).json();
      if (repo.visibility !== "private" || repo.private !== true) throw new Error("Хранилище GitHub должно иметь видимость Private.");
    }

    async function read(tag) {
      const response = await request(filename, {media: "application/vnd.github.object+json", tag: tag === "" ? null : tag});
      if (response.status === 304) return null;
      if (response.status === 404) {
        // Confirm access to repository contents before treating a 404 as an empty backlog.
        check(await request("/contents/README.md"));
        return tag === "" ? null : {sha: "", tag: "", state: empty()};
      }
      const record = await check(response).json();
      if (record.type !== "file" || !/^[a-f\d]{40}$/.test(record.sha)) throw new Error("У файла бэклога на GitHub неизвестный формат.");
      const text = record.encoding === "base64" ? decode(record.content) :
        await check(await request("/git/blobs/" + record.sha, {media: "application/vnd.github.raw+json"})).text();
      return {sha: record.sha, tag: response.headers.get("ETag"), state: parse(text)};
    }

    async function write(changes, token) {
      await verify();
      for (let attempt = 0; attempt < 3; attempt++) {
        const {sha, state} = await read();
        if (state.receipts.includes(token)) return;
        const next = applyChanges(state, changes, token);
        const response = await request(filename, {
          method: "PUT",
          body: JSON.stringify({message: "Обновить персональный бэклог", content: encode(JSON.stringify(next)), ...(sha ? {sha} : {})})
        });
        if (response.ok) return;
        if (![409, 422].includes(response.status)) check(response);
        const updated = await read();
        if (updated.state.receipts.includes(token)) return;
        if (updated.sha === sha) check(response);
      }
      throw new Error("GitHub несколько раз получил параллельные правки. Нажмите «Повторить».");
    }

    return {verify, read, write};
  }

  globalThis.PersonalGitHub = {repository, connect};
})();
