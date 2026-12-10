const test = require("node:test");
const assert = require("node:assert/strict");
const { createCloudApiRequestHandler } = require("../../src/helpers/cloudApiRequest");
const { installBrowserGlobals } = require("../lib/rendererTestHarness");

const QUERY = "ACCOUNT_A_PRIVATE_QUERY_CANARY";
const deferred = () => {
  let resolve;
  const promise = new Promise((answer) => {
    resolve = answer;
  });
  return { promise, resolve };
};

async function setup(t, { teamCount = 11, respond, beforeIpc, validated = true } = {}) {
  const auth = await import("../../src/lib/authRequestContext.ts");
  auth.resetAuthRequestContextForTests();
  t.after(() => auth.resetAuthRequestContextForTests());
  let state = { token: "token-a", generation: 1 };
  const requests = [];
  const attempts = [];
  const teams = Array.from({ length: teamCount }, (_, index) => ({
    id: 100 + index,
    name: `Team ${index}`,
    kind: "team",
    cloud_space_id: `team-${index}`,
  }));
  const main = createCloudApiRequestHandler({
    getApiUrl: () => "https://api.openwhispr.test",
    getAppVersion: () => "1.0.0",
    tokenStore: { getState: () => ({ ...state }) },
    proxyFetch: async (_url, options) => {
      const request = {
        authorization: options.headers.Authorization,
        body: JSON.parse(options.body),
      };
      requests.push(request);
      if (respond) return respond(request, requests.length);
      return new Response(JSON.stringify({ notes: [] }));
    },
  });
  installBrowserGlobals(t, {
    window: {
      location: { origin: "https://desktop.test", search: "?panel=true" },
      electronAPI: {
        getSpaces: async () => teams,
        semanticSearchNotes: async () => [],
        searchNotes: async () => [],
        authGetTokenState: async () => ({ ...state }),
        cloudApiRequest: async (options) => {
          attempts.push(options);
          await beforeIpc?.(options, attempts.length);
          return main(options);
        },
      },
    },
  });
  const validate = async (userId, generation) => {
    state = { token: userId === "account-a" ? "token-a" : "token-b", generation };
    await auth.handleAuthRequestSuccess({
      data: { user: { id: userId }, session: { id: "session" } },
      response: new Response("{}"),
      request: {
        url: "https://auth.test/get-session",
        headers: { Authorization: `Bearer ${state.token}` },
        openWhisprAuthGeneration: generation,
      },
    });
    assert.equal(auth.commitValidatedAuthContext(generation, userId), true);
  };
  if (validated) await validate("account-a", 1);
  const { createSearchNotesTool } = await import("../../src/services/tools/searchNotesTool.ts");
  const { executeTool } = await import("../../src/services/tools/ToolRegistry.ts");
  const tool = createSearchNotesTool({
    useCloudSearch: true,
    scopeSpaceIds: teams.map((team) => team.id),
  });
  let completion;
  const execute = tool.execute;
  tool.execute = (...args) => (completion = execute(...args));
  return {
    requests,
    attempts,
    validate,
    run: (signal) => executeTool(tool, { query: QUERY }, { signal }),
    completed: () => completion,
  };
}

for (const validated of [true, false]) {
  test(`account changes during the initial space read cannot adopt new credentials (${validated})`, async (t) => {
    const f = await setup(t, { validated });
    const spaces = deferred();
    const original = globalThis.window.electronAPI.getSpaces;
    globalThis.window.electronAPI.getSpaces = () => spaces.promise;
    const result = f.run(new AbortController().signal);
    await f.validate("account-b", 2);
    spaces.resolve(await original());
    assert.equal((await result).success, false);
    assert.deepEqual(f.requests, []);
  });
}

for (const phase of ["spaces"]) {
  test(`cancellation during ${phase} prevents fallback and result publication`, async (t) => {
    const { createSearchNotesTool } = await import("../../src/services/tools/searchNotesTool.ts");
    const f = await setup(t);
    const controller = new AbortController();
    const reads = [];
    const api = globalThis.window.electronAPI;
    const methods = {
      spaces: "getSpaces",
      semantic: "semanticSearchNotes",
      keyword: "searchNotes",
    };
    for (const [name, method] of Object.entries(methods)) {
      const original = api[method];
      api[method] = async (...args) => {
        reads.push(name);
        if (name === phase) controller.abort();
        return original(...args);
      };
    }
    const protectNotes = async () => {
      reads.push("protect");
      if (phase === "protect") controller.abort();
    };
    const tool = createSearchNotesTool({
      useCloudSearch: true,
      scopeSpaceIds: [100],
      protectNotes,
    });
    const result = await tool.execute({ query: QUERY }, { signal: controller.signal });
    assert.equal(result.success, false);
    assert.equal(result.data, null);
    assert.equal(reads.at(-1), phase);
    assert.equal(f.requests.length, phase === "spaces" ? 0 : 1);
  });
}

test("an unvalidated search uses only local fallback", async (t) => {
  const f = await setup(t, { validated: false });
  const result = await f.run(new AbortController().signal);
  assert.equal(result.success, true);
  assert.deepEqual(result.data, []);
  assert.deepEqual(f.requests, []);
});

test("a previously cancelled call does not read spaces", async (t) => {
  const f = await setup(t);
  let reads = 0;
  globalThis.window.electronAPI.getSpaces = async () => {
    reads++;
    return [];
  };
  const controller = new AbortController();
  controller.abort();
  assert.equal((await f.run(controller.signal)).success, false);
  assert.equal(reads, 0);
});
