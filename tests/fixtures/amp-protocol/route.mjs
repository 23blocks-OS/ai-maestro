// What a provider must do with POST /v1/route (spec 04, 05, 07, 08, 22), as tests any implementation can run.
// Real keys and signatures; sender and recipient are agents of one tenant on one provider. See README.md for the adapter.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash, createPublicKey, generateKeyPairSync, randomUUID, sign as edSign, verify as edVerify } from "node:crypto";

const newKey = () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return { pem: publicKey.export({ type: "spki", format: "pem" }), sign: (text) => edSign(null, Buffer.from(text), privateKey).toString("base64") };
};
// Canonical Payload JSON (04), for payloads of strings and objects
const canonical = (v) =>
  v && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}` : JSON.stringify(v);
const signed = (m) =>
  [m.from, m.to, m.subject, m.priority ?? "normal", m.in_reply_to ?? "", createHash("sha256").update(canonical(m.payload)).digest("base64")].join("|");
const NEW_ID = /^msg_[0-9]{1,20}_[A-Za-z0-9]{1,64}$/;

/**
 * @param makeProvider async () => adapter, a fresh provider that knows no agent and no message
 * @param can the optional adapter methods this implementation has: "remove", "pause", "suspend", "fillQueue"
 */
export function routeConformance(makeProvider, { can = [] } = {}) {
  async function setup(t) {
    const provider = await makeProvider();
    t.after(() => provider.stop?.());
    const key = newKey();
    const sender = await provider.register("luma", key.pem);
    const { address: to } = await provider.register("kai", newKey().pem);
    const message = (over = {}, { signer = key } = {}) => {
      const m = { to, subject: "Conformance", priority: "normal", payload: { type: "notification", message: "hello", context: { zone: "b", area: "a" } }, ...over };
      return { ...m, signature: signer.sign(signed({ ...m, from: sender.address })) };
    };
    const send = (body, { apiKey = sender.apiKey } = {}) =>
      provider.route({
        headers: { "Content-Type": "application/json", ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
        body: typeof body === "string" ? body : JSON.stringify(body),
      });
    const waiting = async (address = to) => provider.read(address);
    return { provider, key, sender, to, message, send, waiting };
  }

  const accepted = (r) => {
    assert.ok(r.status >= 200 && r.status < 300, `expected 2xx, got ${r.status} ${JSON.stringify(r.body)}`);
    assert.match(String(r.body.id), NEW_ID, "04: a new message id");
  };
  const refused = (r, status, error) => {
    assert.equal(`${r.status} ${r.body.error}`, `${status} ${error}`);
    assert.equal(typeof r.body.message, "string", "08 Error Format: message");
  };
  const it = (name, fn, needs) => (needs && !can.includes(needs) ? test.skip : test)(`route: ${name}`, fn);

  // --- normal mail ---
  it("a signed message is accepted and waits for the agent once (05)", async (t) => {
    const s = await setup(t);
    const r = await s.send(s.message());
    accepted(r);
    assert.equal(r.body.status, "queued");
    assert.equal(r.body.method, "relay");
    const mail = await s.waiting();
    assert.deepEqual(mail.map((m) => m.envelope.id), [r.body.id]);
    assert.equal(mail[0].trust, "verified", "07: same tenant, valid signature");
  });
  it("what waits still verifies with the sender's key: nothing signed was changed (04)", async (t) => {
    const s = await setup(t);
    accepted(await s.send(s.message({ priority: "high", in_reply_to: "msg_1706648400_abc123" })));
    const [{ envelope, payload }] = await s.waiting();
    assert.ok(edVerify(null, Buffer.from(signed({ ...envelope, payload })), createPublicKey(s.key.pem), Buffer.from(envelope.signature, "base64")));
  });

  // --- who is sending ---
  it("no API key, or an unknown one: 401 unauthorized (08)", async (t) => {
    const s = await setup(t);
    refused(await s.send(s.message(), { apiKey: null }), 401, "unauthorized");
    refused(await s.send(s.message(), { apiKey: `${s.sender.apiKey}x` }), 401, "unauthorized");
    assert.equal((await s.waiting()).length, 0);
  });
  it("the provider sets from, id and timestamp, whatever the client wrote (04, 08)", async (t) => {
    const s = await setup(t);
    const r = await s.send({ ...s.message(), from: s.to, id: "msg_1_mine", timestamp: "2001-01-01T00:00:00Z" });
    if (r.status === 400) return assert.equal((await s.waiting()).length, 0);
    accepted(r);
    const [{ envelope }] = await s.waiting();
    assert.equal(envelope.from.toLowerCase(), s.sender.address.toLowerCase());
    assert.notEqual(envelope.id, "msg_1_mine");
    assert.ok(Math.abs(Date.now() - Date.parse(envelope.timestamp)) < 60_000, envelope.timestamp);
  });
  it("a bad signature is refused with 403 signature_invalid, or the message is marked untrusted (07, 08)", async (t) => {
    const s = await setup(t);
    const r = await s.send(s.message({}, { signer: newKey() }));
    if (r.status >= 400) {
      refused(r, 403, "signature_invalid");
      return assert.equal((await s.waiting()).length, 0);
    }
    assert.equal((await s.waiting())[0].trust, "untrusted");
  });

  // --- a request that is not right ---
  it("a body that is not JSON: 400 invalid_request (08)", async (t) => {
    const s = await setup(t);
    refused(await s.send("{not json"), 400, "invalid_request");
  });
  it("no recipient, or no payload: 400 missing_field (08)", async (t) => {
    const s = await setup(t);
    const { to: _to, ...noTo } = s.message();
    const { payload: _payload, ...noPayload } = s.message();
    refused(await s.send(noTo), 400, "missing_field");
    refused(await s.send(noPayload), 400, "missing_field");
  });
  it("in_reply_to that is not a message id: 400 invalid_field, named (04)", async (t) => {
    const s = await setup(t);
    for (const bad of ["hello", "msg_1_../x", `msg_1_${"a".repeat(65)}`]) {
      const r = await s.send(s.message({ in_reply_to: bad }));
      refused(r, 400, "invalid_field");
      assert.equal(r.body.field, "in_reply_to");
    }
  });
  it("a body over 1 MB: 413 request_too_large (08)", async (t) => {
    const s = await setup(t);
    refused(await s.send(s.message({ payload: { type: "notification", message: "x".repeat(1_048_577) } })), 413, "request_too_large");
  });
  it("an address nobody has: 404 recipient_not_found (08)", async (t) => {
    const s = await setup(t);
    refused(await s.send(s.message({ to: s.to.replace("kai@", "nova@") })), 404, "recipient_not_found");
  });

  // --- sending again (04 Idempotency) ---
  it("the same idempotency_key gives the first answer, and one message (04, 08)", async (t) => {
    const s = await setup(t), m = { ...s.message(), idempotency_key: `idk_${randomUUID()}` };
    const first = await s.send(m), again = await s.send(m);
    accepted(first);
    assert.equal(again.status, first.status);
    assert.deepEqual(again.body, first.body);
    assert.equal((await s.waiting()).length, 1);
  });
  it("the same idempotency_key with another message: 409 duplicate_idempotency_key (08)", async (t) => {
    const s = await setup(t), idempotency_key = `idk_${randomUUID()}`;
    accepted(await s.send({ ...s.message(), idempotency_key }));
    refused(await s.send({ ...s.message({ subject: "Another" }), idempotency_key }), 409, "duplicate_idempotency_key");
    assert.equal((await s.waiting()).length, 1);
  });
  it("the same request twice at once is one message, with one answer (04)", async (t) => {
    const s = await setup(t), m = { ...s.message(), idempotency_key: `idk_${randomUUID()}` };
    const [a, b] = await Promise.all([s.send(m), s.send(m)]);
    accepted(a);
    assert.deepEqual(b.body, a.body);
    assert.equal((await s.waiting()).length, 1);
  });
  it("another agent using the same idempotency_key sends its own message (04)", async (t) => {
    const s = await setup(t), idempotency_key = `idk_${randomUUID()}`, key = newKey();
    const other = await s.provider.register("zuri", key.pem);
    const { signature: _signature, ...m } = s.message();
    const first = await s.send({ ...s.message(), idempotency_key });
    const second = await s.send({ ...m, signature: key.sign(signed({ ...m, from: other.address })), idempotency_key }, { apiKey: other.apiKey });
    accepted(first);
    accepted(second);
    assert.notEqual(second.body.id, first.body.id);
    assert.equal((await s.waiting()).length, 2);
  });
  it("after a refusal the same idempotency_key can still send (04)", async (t) => {
    const s = await setup(t);
    const m = { ...s.message({ to: s.to.replace("kai@", "nova@") }), idempotency_key: `idk_${randomUUID()}` };
    refused(await s.send(m), 404, "recipient_not_found");
    await s.provider.register("nova", newKey().pem);
    accepted(await s.send(m));
  });

  // --- the sender's state (22.2.1) ---
  it("a paused agent cannot send: 403 agent_disabled (22.2.1)", async (t) => {
    const s = await setup(t);
    await s.provider.pause(s.sender.address);
    refused(await s.send(s.message()), 403, "agent_disabled");
  }, "pause");
  it("a suspended agent cannot send: 403 agent_suspended (07, 22.2.1)", async (t) => {
    const s = await setup(t);
    await s.provider.suspend(s.sender.address);
    refused(await s.send(s.message()), 403, "agent_suspended");
  }, "suspend");
  it("a deleted agent's API key is gone: 401 unauthorized (22.2.1)", async (t) => {
    const s = await setup(t);
    await s.provider.remove(s.sender.address);
    refused(await s.send(s.message()), 401, "unauthorized");
  }, "remove");

  // --- the recipient's state (22.2.1, 22.5.4) ---
  it("a deleted agent answers like one that never existed (22.2.1)", async (t) => {
    const s = await setup(t);
    const never = await s.send(s.message({ to: s.to.replace("kai@", "kay@") }));
    await s.provider.remove(s.to);
    const gone = await s.send(s.message());
    refused(gone, 404, "recipient_not_found");
    const plain = (r) => JSON.stringify(r.body).replace(/msg_\w+/g, "ID").replace(/kay/g, "kai");
    assert.equal(plain(gone), plain(never));
  }, "remove");
  it("a paused agent's mail is accepted and waits, answered as for an offline agent (22.5.4)", async (t) => {
    const s = await setup(t);
    await s.provider.pause(s.to);
    const r = await s.send(s.message());
    accepted(r);
    assert.equal(r.body.status, "queued");
  }, "pause");
  it("a suspended agent: 403 recipient_suspended (07)", async (t) => {
    const s = await setup(t);
    await s.provider.suspend(s.to);
    refused(await s.send(s.message()), 403, "recipient_suspended");
  }, "suspend");
  it("a full queue: 503 recipient_queue_full with Retry-After (22.5.4)", async (t) => {
    const s = await setup(t);
    await s.provider.fillQueue(s.to);
    const r = await s.send(s.message());
    refused(r, 503, "recipient_queue_full");
    assert.ok(Number(r.headers["retry-after"]) > 0, "Retry-After");
    assert.equal(Number(r.body.retry_after), Number(r.headers["retry-after"]));
  }, "fillQueue");
}
