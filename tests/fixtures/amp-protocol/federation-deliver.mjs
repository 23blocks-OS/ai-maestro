// What a provider must do with POST /v1/federation/deliver (spec 04, 06, 07, 22), as tests any implementation can run.
// Real keys and signatures; nothing of the implementation is stubbed except how it finds the peer's key and stores agents.
// See README.md for the adapter.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomUUID, sign as edSign } from "node:crypto";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const iso = (ms) => new Date(ms).toISOString();
const newKey = () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    pem: publicKey.export({ type: "spki", format: "pem" }),
    hex: publicKey.export({ type: "spki", format: "der" }).subarray(-32).toString("hex"),
    sign: (text) => edSign(null, Buffer.from(text), privateKey).toString("base64"),
  };
};
let n = 0;
const newId = () => `msg_${Math.floor(Date.now() / 1000)}_c${(n++).toString(36)}${Math.random().toString(36).slice(2, 10)}`;

/**
 * @param makeProvider async ({ peer }) => adapter, a fresh provider that knows no message and no sender.
 *   peer: { domain, lookup() } where lookup() gives { keys: [{ pem, hex }] } or "unavailable" (the key lookup cannot complete)
 * @param can the optional adapter methods this implementation has: "remove", "pause", "suspend", "fillQueue", "trust"
 */
export function federationDeliverConformance(makeProvider, { can = [] } = {}) {
  const PEER = "peer.example";

  async function setup(t) {
    const key = newKey();
    let down = false;
    const provider = await makeProvider({ peer: { domain: PEER, lookup: () => (down ? "unavailable" : { keys: [{ pem: key.pem, hex: key.hex }] }) } });
    t.after(() => provider.stop?.());
    const to = await provider.addAgent("kai");
    const sender = newKey();
    const message = (over = {}, { signer = sender, text = "hello" } = {}) => {
      const envelope = { version: "amp/0.1", id: newId(), from: `luma@acme.${PEER}`, to, subject: "Conformance", priority: "normal", timestamp: iso(Date.now()), ...over };
      const payload = { type: "notification", message: text };
      const hash = createHash("sha256").update(JSON.stringify({ message: payload.message, type: payload.type })).digest("base64");
      envelope.signature = signer.sign([envelope.from, envelope.to, envelope.subject, envelope.priority, envelope.in_reply_to ?? "", hash].join("|"));
      return { envelope, payload, sender_public_key: signer.pem };
    };
    const send = (body, { at = Date.now(), as = key, domain = PEER } = {}) => {
      const raw = JSON.stringify(body);
      const ts = String(Math.floor(at / 1000));
      return provider.deliver({
        headers: { "Content-Type": "application/json", "X-AMP-Provider": domain, "X-AMP-Timestamp": ts, "X-AMP-Signature": as.sign(`${ts}.${raw}`) },
        body: raw,
      });
    };
    const copies = async (id, address = to) => (await provider.inbox(address)).filter((x) => x === id).length;
    return { provider, to, message, send, copies, lookupDown: (v) => (down = v) };
  }

  const accepted = (r) => {
    assert.ok(r.status >= 200 && r.status < 300, `expected 2xx, got ${r.status} ${JSON.stringify(r.body)}`);
    assert.equal(r.body.accepted, true, "06 Response: accepted must be true");
  };
  const refused = (r, status, error) => {
    assert.equal(`${r.status} ${r.body.error}`, `${status} ${error}`);
    assert.equal(r.body.accepted, false, "06 Error Responses: accepted must be false");
  };
  const it = (name, fn, needs) => (needs && !can.includes(needs) ? test.skip : test)(`federation deliver: ${name}`, fn);

  // --- normal mail ---
  it("a signed message is accepted and reaches the agent once (06)", async (t) => {
    const s = await setup(t), m = s.message();
    const r = await s.send(m);
    accepted(r);
    assert.equal(r.body.id, m.envelope.id);
    assert.equal(typeof r.body.delivered, "boolean");
    assert.equal(await s.copies(m.envelope.id), 1);
  });

  // --- who is sending ---
  it("a request signed with another key is refused: 403 signature_invalid (06)", async (t) => {
    const s = await setup(t), m = s.message();
    refused(await s.send(m, { as: newKey() }), 403, "signature_invalid");
    assert.equal(await s.copies(m.envelope.id), 0);
  });
  it("a sender of another provider is refused (06)", async (t) => {
    const s = await setup(t), m = s.message({ from: "luma@acme.other.example" });
    const r = await s.send(m);
    assert.equal(r.status, 403);
    assert.equal(r.body.accepted, false);
    assert.equal(await s.copies(m.envelope.id), 0);
  });
  it("a changed message is refused, or marked untrusted (07)", async (t) => {
    const s = await setup(t), m = s.message();
    m.payload.message = "changed";
    const r = await s.send(m);
    if (r.status >= 400) return assert.equal(await s.copies(m.envelope.id), 0);
    assert.equal(await s.provider.trust(s.to, m.envelope.id), "untrusted");
  }, "trust");
  it("a stranger whose tenant is named like the recipient's is external (07)", async (t) => {
    const s = await setup(t);
    const tenant = s.to.split("@")[1].split(".")[0];
    const m = s.message({ from: `luma@${tenant}.${PEER}` });
    accepted(await s.send(m));
    assert.equal(await s.provider.trust(s.to, m.envelope.id), "external");
  }, "trust");

  // --- late and repeated mail (06 Retried Deliver Requests) ---
  it("a message that waited 6 hours, or 6 days, is accepted (06)", async (t) => {
    const s = await setup(t);
    for (const age of [6 * HOUR, 6 * DAY]) accepted(await s.send(s.message({ timestamp: iso(Date.now() - age) })));
  });
  it("after its lifetime a message is refused: 400 message_expired (06)", async (t) => {
    const s = await setup(t);
    refused(await s.send(s.message({ timestamp: iso(Date.now() - 8 * DAY) })), 400, "message_expired");
    refused(await s.send(s.message({ timestamp: iso(Date.now() - HOUR), expires_at: iso(Date.now() - MIN) })), 400, "message_expired");
  });
  it("an old request, or one from the future, is refused: 400 timestamp_expired (06)", async (t) => {
    const s = await setup(t);
    refused(await s.send(s.message(), { at: Date.now() - 6 * MIN }), 400, "timestamp_expired");
    refused(await s.send(s.message(), { at: Date.now() + 2 * MIN }), 400, "timestamp_expired");
  });
  it("a repeat is refused, and the agent has it once: 409 duplicate_message (06)", async (t) => {
    const s = await setup(t), m = s.message();
    accepted(await s.send(m));
    refused(await s.send(m), 409, "duplicate_message");
    assert.equal(await s.copies(m.envelope.id), 1);
  });
  it("the same message twice at once is accepted once (07)", async (t) => {
    const s = await setup(t), m = s.message();
    const both = await Promise.all([s.send(m), s.send(m)]);
    assert.deepEqual(both.map((r) => r.body.accepted).sort(), [false, true]);
    assert.equal(await s.copies(m.envelope.id), 1);
  });
  it("the same id for another recipient is another message (06)", async (t) => {
    const s = await setup(t), other = await s.provider.addAgent("rook"), m = s.message();
    accepted(await s.send(m));
    accepted(await s.send(s.message({ id: m.envelope.id, to: other })));
  });

  // --- the sender's idempotency_key, under a new message id (04, 06 item 8) ---
  const keyed = () => ({ idempotency_key: `idk_${randomUUID()}` });
  it("the same idempotency_key under a new id gives the first answer, and one message (06)", async (t) => {
    const s = await setup(t), k = keyed(), m = s.message(k), again = s.message(k);
    const first = await s.send(m), second = await s.send(again);
    accepted(first);
    accepted(second);
    assert.equal(second.body.id, m.envelope.id, "the id of the message that was accepted");
    assert.equal(await s.copies(m.envelope.id) + await s.copies(again.envelope.id), 1);
  });
  it("two ids with one idempotency_key at once are one message (04, 06)", async (t) => {
    const s = await setup(t), k = keyed(), a = s.message(k), b = s.message(k);
    const both = await Promise.all([s.send(a), s.send(b)]);
    // A provider waits for the first one, or answers 503 and the message is sent again
    for (const [i, m] of [a, b].entries()) if (both[i].status === 503) {
      assert.ok(Number(both[i].headers["retry-after"]) > 0, "Retry-After");
      both[i] = await s.send(m);
    }
    const [x, y] = both;
    accepted(x);
    accepted(y);
    assert.equal(x.body.id, y.body.id);
    assert.equal(await s.copies(a.envelope.id) + await s.copies(b.envelope.id), 1);
  });
  it("the same idempotency_key with another message: 409 duplicate_idempotency_key (06)", async (t) => {
    const s = await setup(t), k = keyed(), other = s.message(k, { text: "another" });
    accepted(await s.send(s.message(k)));
    refused(await s.send(other), 409, "duplicate_idempotency_key");
    assert.equal(await s.copies(other.envelope.id), 0);
  });
  it("two unsigned messages with one idempotency_key are not taken for one (06)", async (t) => {
    const s = await setup(t), k = keyed(), a = s.message(k), b = s.message(k, { text: "another" });
    delete a.envelope.signature;
    delete b.envelope.signature;
    const first = await s.send(a), second = await s.send(b);
    if (first.status < 300) refused(second, 409, "duplicate_idempotency_key");
    else assert.equal(second.body.accepted, false, "unsigned mail is refused here");
  });
  it("another sender using the same idempotency_key sends its own message (04)", async (t) => {
    const s = await setup(t), k = keyed(), m = s.message({ ...k, from: `rhea@acme.${PEER}` }, { signer: newKey() });
    accepted(await s.send(s.message(k)));
    const r = await s.send(m);
    accepted(r);
    assert.equal(r.body.id, m.envelope.id);
    assert.equal(await s.copies(m.envelope.id), 1);
  });
  it("after a refusal the same idempotency_key can still send (04)", async (t) => {
    const s = await setup(t), over = { ...keyed(), to: s.to.replace("kai@", "vera@") };
    refused(await s.send(s.message(over)), 404, "recipient_not_found");
    await s.provider.addAgent("vera");
    accepted(await s.send(s.message(over)));
  });

  // --- a refusal leaves no trace ---
  it("while the key lookup cannot complete: 503 with Retry-After, and the retry is accepted (06)", async (t) => {
    const s = await setup(t), m = s.message();
    s.lookupDown(true);
    const r = await s.send(m);
    refused(r, 503, "provider_key_unavailable");
    assert.ok(Number(r.headers["retry-after"]) > 0, "Retry-After");
    assert.equal(Number(r.body.retry_after), Number(r.headers["retry-after"]));
    s.lookupDown(false);
    await s.provider.forgetLookups?.();
    accepted(await s.send(m));
  });
  it("a message for an unknown agent is refused, and accepted once the agent exists (06)", async (t) => {
    const s = await setup(t), m = s.message({ to: s.to.replace("kai@", "nova@") });
    refused(await s.send(m), 404, "recipient_not_found");
    await s.provider.addAgent("nova");
    accepted(await s.send(m));
  });

  // --- the recipient's state ---
  it("a deleted agent answers like one that never existed (22.7)", async (t) => {
    const s = await setup(t);
    const never = await s.send(s.message({ to: s.to.replace("kai@", "kay@") }));
    await s.provider.remove(s.to);
    const gone = await s.send(s.message());
    refused(gone, 404, "recipient_not_found");
    const plain = (r) => JSON.stringify(r.body).replace(/msg_\w+/g, "ID").replace(/kay/g, "kai");
    assert.equal(plain(gone), plain(never));
  }, "remove");
  it("a paused agent's mail is accepted and waits (22.5.4)", async (t) => {
    const s = await setup(t), m = s.message();
    await s.provider.pause(s.to);
    const r = await s.send(m);
    accepted(r);
    assert.equal(r.body.delivered, false);
  }, "pause");
  it("a suspended agent: 403 recipient_suspended (06)", async (t) => {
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
  }, "fillQueue");
}
