import { modelMaxOutput } from "../src/budget-config.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { startDshGateway } from "../src/dsh/gateway.js";
process.env.MODEL_BUDGET_MODE = "disabled";
async function fixture(status = 200) {
  let calls = 0;
  const upstream = createServer(async (req, res) => {
    for await (const _ of req) {
    }
    assert.equal(req.headers["x-api-key"], "provider-secret-test");
    calls++;
    res.writeHead(status, { "content-type": "text/event-stream" });
    res.end(
      status === 200 ? "event: message_stop\ndata: {}\n\n" : "provider failure",
    );
  });
  await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
  const reservations: number[] = [];
  const abort = new AbortController();
  const gateway = await startDshGateway({
    run: { id: "fixture", claim: "fixture" },
    model: "deepseek-flash",
    key: "provider-secret-test",
    baseURL: `http://127.0.0.1:${(upstream.address() as any).port}`,
    signal: abort.signal,
    reserve: async (_r, ordinal) => {
      reservations.push(ordinal);
    },
  });
  const send = (
    body: any = {
      model: "deepseek-flash",
      max_tokens: modelMaxOutput(),
      stream: true,
    },
    token = gateway.token,
    endpoint = "/v1/messages",
  ) =>
    fetch(gateway.url + endpoint, {
      method: "POST",
      headers: { "x-api-key": token, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  return {
    gateway,
    send,
    reservations,
    abort,
    get calls() {
      return calls;
    },
    async close() {
      await gateway.close();
      upstream.closeAllConnections();
      await new Promise<void>((r) => upstream.close(() => r()));
    },
  };
}
test("DSH broker hides provider credentials, denies other endpoints/tokens and allows calls beyond the former six-call cap", async () => {
  const f = await fixture();
  try {
    assert.notEqual(f.gateway.token, "provider-secret-test");
    assert.equal((await f.send(undefined, "wrong")).status, 403);
    assert.equal((await f.send(undefined, undefined, "/v1/files")).status, 403);
    assert.equal(f.calls, 0);
    assert.equal(f.reservations.length, 0);
    for (let i = 0; i < 8; i++) {
      const r = await f.send();
      assert.equal(r.status, 200);
      await r.text();
    }
    assert.equal(f.calls, 8);
    assert.deepEqual(f.reservations, [1, 2, 3, 4, 5, 6, 7, 8]);
  } finally {
    await f.close();
  }
});
test("DSH broker does not retry uncertain upstream failures or dispatch after abort", async () => {
  const f = await fixture(503);
  try {
    const r = await f.send();
    assert.equal(r.status, 502);
    assert.match(await r.text(), /503/);
    assert.equal((await f.send()).status, 409);
    assert.equal(f.calls, 1);
    assert.deepEqual(f.reservations, [1]);
  } finally {
    await f.close();
  }
  const g = await fixture();
  try {
    g.abort.abort();
    assert.equal((await g.send()).status, 409);
    assert.equal(g.calls, 0);
  } finally {
    await g.close();
  }
});
test("DSH broker rejects model/token/stream changes before reservation", async () => {
  for (const changed of [
    { model: "other" },
    { max_tokens: modelMaxOutput() + 1 },
    { stream: false },
  ]) {
    const f = await fixture();
    try {
      assert.equal(
        (
          await f.send({
            model: "deepseek-flash",
            max_tokens: modelMaxOutput(),
            stream: true,
            ...changed,
          })
        ).status,
        502,
      );
      assert.equal(f.calls, 0);
      assert.equal(f.reservations.length, 0);
    } finally {
      await f.close();
    }
  }
});

test("DSH broker queues concurrent model requests without losing either dispatch", async () => {
  let active = 0;
  let maxActive = 0;
  const upstream = createServer(async (req, res) => {
    for await (const _ of req) {
    }
    active++;
    maxActive = Math.max(maxActive, active);
    await new Promise((resolve) => setTimeout(resolve, 30));
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end("event: message_stop\ndata: {}\n\n");
    active--;
  });
  await new Promise<void>((resolve) =>
    upstream.listen(0, "127.0.0.1", resolve),
  );
  const reservations: number[] = [];
  const gateway = await startDshGateway({
    run: { id: "concurrent", claim: "concurrent" },
    model: "deepseek-flash",
    key: "provider-secret-test",
    baseURL: `http://127.0.0.1:${(upstream.address() as any).port}`,
    signal: new AbortController().signal,
    reserve: async (_run, ordinal) => {
      reservations.push(ordinal);
    },
  });
  try {
    const body = JSON.stringify({
      model: "deepseek-flash",
      max_tokens: modelMaxOutput(),
      stream: true,
    });
    const send = () =>
      fetch(gateway.url + "/v1/messages", {
        method: "POST",
        headers: {
          "x-api-key": gateway.token,
          "content-type": "application/json",
        },
        body,
      });
    const responses = await Promise.all([send(), send()]);
    assert.deepEqual(
      responses.map((response) => response.status),
      [200, 200],
    );
    await Promise.all(responses.map((response) => response.text()));
    assert.equal(maxActive, 1);
    assert.deepEqual(reservations, [1, 2]);
  } finally {
    await gateway.close();
    upstream.closeAllConnections();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("client disconnect after a model stream does not poison explicit structured recovery", async () => {
  let calls = 0;
  const upstream = createServer(async (req, res) => {
    for await (const _ of req) {
    }
    calls++;
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write("event: content_block_delta\ndata: {}\n\n");
    if (calls > 1) res.end();
  });
  await new Promise<void>((resolve) =>
    upstream.listen(0, "127.0.0.1", resolve),
  );
  const reservations: number[] = [];
  const gateway = await startDshGateway({
    run: { id: "disconnect-recovery", claim: "disconnect-recovery" },
    model: "deepseek-flash",
    key: "provider-secret-test",
    baseURL: `http://127.0.0.1:${(upstream.address() as any).port}`,
    signal: new AbortController().signal,
    reserve: async (_run, ordinal) => {
      reservations.push(ordinal);
    },
  });
  const body = {
    model: "deepseek-flash",
    max_tokens: modelMaxOutput(),
    stream: true,
  };
  try {
    const controller = new AbortController();
    const first = await fetch(gateway.url + "/v1/messages", {
      method: "POST",
      headers: {
        "x-api-key": gateway.token,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const reader = first.body!.getReader();
    await reader.read();
    controller.abort();
    await new Promise((resolve) => setTimeout(resolve, 80));
    const recovered = await fetch(gateway.url + "/v1/messages", {
      method: "POST",
      headers: {
        "x-api-key": gateway.token,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
    assert.equal(recovered.status, 200);
    await recovered.text();
    assert.deepEqual(reservations, [1, 2]);
  } finally {
    await gateway.close();
    upstream.closeAllConnections();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});
