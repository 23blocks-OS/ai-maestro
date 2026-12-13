// src/e2e/errors.ts
var E2EError = class extends Error {
  code;
  constructor(code, message) {
    super(message);
    this.name = "E2EError";
    this.code = code;
  }
};
var NOT_IN_V1 = "not_in_v1";

// src/e2e/encoding.ts
import { createHash } from "node:crypto";
var enc = new TextEncoder();
var dec = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
var utf8 = (s) => enc.encode(s);
var fromUtf8 = (b) => dec.decode(b);
function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
var sha256 = (b) => new Uint8Array(createHash("sha256").update(b).digest());
var b64 = (b) => Buffer.from(b).toString("base64");
var b64u = (b) => Buffer.from(b).toString("base64url");
function fromB64u(s) {
  if (typeof s !== "string" || !/^[A-Za-z0-9_-]*$/.test(s) || s.length % 4 === 1) {
    throw new Error("invalid base64url");
  }
  const b = Buffer.from(s, "base64url");
  if (b.toString("base64url") !== s) throw new Error("non-canonical base64url");
  return new Uint8Array(b);
}
function fromB64(s) {
  if (typeof s !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(s) || s.length % 4 !== 0) {
    throw new Error("invalid base64");
  }
  const b = Buffer.from(s, "base64");
  if (b.toString("base64") !== s) throw new Error("non-canonical base64");
  return new Uint8Array(b);
}
function canonicalJson(value) {
  if (value === null) return "null";
  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "number":
      if (!Number.isFinite(value)) throw new Error("non-finite number");
      if (Number.isInteger(value) && !Number.isSafeInteger(value)) throw new Error("integer out of range");
      return JSON.stringify(value);
    case "string":
      if (!value.isWellFormed()) throw new Error("lone surrogate in string");
      return JSON.stringify(value);
    case "object": {
      if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
      const obj = value;
      const keys = Object.keys(obj).filter((k) => obj[k] !== void 0).sort();
      return "{" + keys.map((k) => canonicalJson(k) + ":" + canonicalJson(obj[k])).join(",") + "}";
    }
    default:
      throw new Error(`cannot canonicalize ${typeof value}`);
  }
}
var payloadHash = (payload) => b64(sha256(utf8(canonicalJson(payload))));
var utcSeconds = (d) => d.toISOString().replace(/\.\d{3}Z$/, "Z");
var UTC_SECONDS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
function parseUtcSeconds(s) {
  if (typeof s !== "string" || !UTC_SECONDS_RE.test(s)) throw new Error("bad timestamp format");
  const t2 = Date.parse(s);
  if (Number.isNaN(t2) || utcSeconds(new Date(t2)) !== s) throw new Error("bad timestamp");
  return t2;
}

// src/e2e/keys.ts
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
var SUITE = "amp-e2e-v1";
var PREFIX_BINDING = "amp-encryption-key-v1\n";
var PREFIX_REVOKE = "amp-encryption-revoke-v1\n";
var PREFIX_ARCHIVE = "amp-archive-key-v1\n";
var DAY = 864e5;
var MAX_KEY_LIFE = 180 * DAY;
var FUTURE_SKEW = 5 * 6e4;
var FINGERPRINT_RE = /^SHA256:[A-Za-z0-9+/]{43}=$/;
var DER = {
  x25519Pkcs8: Buffer.from("302e020100300506032b656e04220420", "hex"),
  ed25519Pkcs8: Buffer.from("302e020100300506032b657004220420", "hex")
};
function rawPublicKey(key) {
  const pub = key.type === "private" ? createPublicKey(key) : key;
  const x = pub.export({ format: "jwk" }).x;
  if (!x) throw new E2EError("key_invalid", "not an OKP key");
  return new Uint8Array(Buffer.from(x, "base64url"));
}
function rawPrivateKey(key) {
  const d = key.export({ format: "jwk" }).d;
  if (!d) throw new E2EError("key_invalid", "not an OKP private key");
  return new Uint8Array(Buffer.from(d, "base64url"));
}
var fingerprint = (key) => "SHA256:" + b64(sha256(rawPublicKey(key)));
var publicPem = (key) => (key.type === "private" ? createPublicKey(key) : key).export({ format: "pem", type: "spki" }).toString();
function generateEncryptionKey() {
  return generateKeyPairSync("x25519");
}
function assertEd25519(key, type) {
  if (key.asymmetricKeyType !== "ed25519" || key.type !== type) {
    throw new E2EError("unsupported_identity_key", `identity key must be an Ed25519 ${type} key in this implementation`);
  }
}
function signIdentity(identityPrivateKey, data) {
  assertEd25519(identityPrivateKey, "private");
  return b64(new Uint8Array(sign(null, data, identityPrivateKey)));
}
function verifyIdentity(identityPublicKey, data, signature) {
  assertEd25519(identityPublicKey, "public");
  let sig;
  try {
    sig = fromB64(signature);
  } catch {
    return false;
  }
  if (sig.length !== 64) return false;
  return verify(null, data, identityPublicKey, sig);
}
var signedBytes = (prefix, obj) => {
  const { signature: _omit, ...fields } = obj;
  return concat(utf8(prefix), utf8(canonicalJson(fields)));
};
function hasOnly(obj, required, optional) {
  const allowed = /* @__PURE__ */ new Set([...required, ...optional]);
  return required.every((k) => typeof obj[k] === "string") && Object.keys(obj).every((k) => allowed.has(k) && typeof obj[k] === "string");
}
function x25519FromPem(pem, fp) {
  try {
    const key = createPublicKey({ key: pem, format: "pem" });
    if (key.asymmetricKeyType !== "x25519" || publicPem(key).trim() !== pem.trim()) return null;
    return fingerprint(key) === fp ? key : null;
  } catch {
    return null;
  }
}
function checkLifetime(created, expires, now) {
  let c, e;
  try {
    c = parseUtcSeconds(created);
    e = parseUtcSeconds(expires);
  } catch {
    return "bad_timestamp";
  }
  if (e <= now) return "expired";
  if (c > now + FUTURE_SKEW) return "created_in_future";
  if (e <= c || e - c > MAX_KEY_LIFE) return "lifetime_over_180_days";
  return null;
}
function createKeyBinding(opts) {
  if (!UTC_SECONDS_RE.test(opts.createdAt) || !UTC_SECONDS_RE.test(opts.expiresAt)) {
    throw new E2EError("bad_timestamp", "times must be YYYY-MM-DDTHH:MM:SSZ");
  }
  if (parseUtcSeconds(opts.expiresAt) - parseUtcSeconds(opts.createdAt) > MAX_KEY_LIFE) {
    throw new E2EError("bad_lifetime", "expires_at must be at most 180 days after created_at");
  }
  const b = {
    key_algorithm: "X25519",
    public_key: publicPem(opts.encryptionPublicKey),
    fingerprint: fingerprint(opts.encryptionPublicKey),
    suite: SUITE,
    identity_fingerprint: fingerprint(opts.identityPrivateKey),
    ...opts.keyId !== void 0 ? { key_id: opts.keyId } : {},
    created_at: opts.createdAt,
    expires_at: opts.expiresAt
  };
  return { ...b, signature: signIdentity(opts.identityPrivateKey, signedBytes(PREFIX_BINDING, b)) };
}
function verifyKeyBinding(binding, opts) {
  if (typeof binding !== "object" || binding === null || Array.isArray(binding)) return { ok: false, reason: "format" };
  const b = binding;
  const req = ["key_algorithm", "public_key", "fingerprint", "suite", "identity_fingerprint", "created_at", "expires_at", "signature"];
  if (!hasOnly(b, req, ["key_id"]) || b.key_algorithm !== "X25519" || !FINGERPRINT_RE.test(b.fingerprint)) {
    return { ok: false, reason: "format" };
  }
  if (b.key_id !== opts.keyId) return { ok: false, reason: "key_id_mismatch" };
  if (b.identity_fingerprint !== fingerprint(opts.identityPublicKey)) return { ok: false, reason: "identity_mismatch" };
  if (!verifyIdentity(opts.identityPublicKey, signedBytes(PREFIX_BINDING, b), b.signature)) {
    return { ok: false, reason: "signature_invalid" };
  }
  const publicKey = x25519FromPem(b.public_key, b.fingerprint);
  if (!publicKey) return { ok: false, reason: "fingerprint_mismatch" };
  const life = checkLifetime(b.created_at, b.expires_at, opts.now.getTime());
  if (life) return { ok: false, reason: life };
  if (opts.isRevoked?.(b.fingerprint)) return { ok: false, reason: "revoked" };
  if (b.suite !== SUITE) return { ok: false, reason: "unsupported_suite" };
  return { ok: true, value: b, publicKey };
}
function createKeyRevocation(opts) {
  const r = {
    fingerprint: opts.fingerprint,
    identity_fingerprint: fingerprint(opts.identityPrivateKey),
    ...opts.keyId !== void 0 ? { key_id: opts.keyId } : {},
    revoked_at: opts.revokedAt,
    reason: opts.reason,
    ...opts.supersededBy !== void 0 ? { superseded_by: opts.supersededBy } : {}
  };
  return { ...r, signature: signIdentity(opts.identityPrivateKey, signedBytes(PREFIX_REVOKE, r)) };
}
function verifyKeyRevocation(revocation, opts) {
  if (typeof revocation !== "object" || revocation === null || Array.isArray(revocation)) return { ok: false, reason: "format" };
  const r = revocation;
  if (!hasOnly(r, ["fingerprint", "identity_fingerprint", "revoked_at", "reason", "signature"], ["key_id", "superseded_by"]) || !FINGERPRINT_RE.test(r.fingerprint) || r.superseded_by !== void 0 && !FINGERPRINT_RE.test(r.superseded_by) || !["key_compromise", "key_loss", "key_rotation"].includes(r.reason) || !UTC_SECONDS_RE.test(r.revoked_at)) {
    return { ok: false, reason: "format" };
  }
  if (r.key_id !== opts.keyId) return { ok: false, reason: "key_id_mismatch" };
  if (r.identity_fingerprint !== fingerprint(opts.identityPublicKey)) return { ok: false, reason: "identity_mismatch" };
  if (!verifyIdentity(opts.identityPublicKey, signedBytes(PREFIX_REVOKE, r), r.signature)) {
    return { ok: false, reason: "signature_invalid" };
  }
  return { ok: true, value: r, publicKey: opts.identityPublicKey };
}
function createArchiveStatement(opts) {
  const s = {
    archive_owner: opts.archiveOwner,
    address: opts.address,
    key_algorithm: "X25519",
    public_key: publicPem(opts.archivePublicKey),
    fingerprint: fingerprint(opts.archivePublicKey),
    suite: SUITE,
    tenant_key_fingerprint: fingerprint(opts.tenantPrivateKey),
    created_at: opts.createdAt,
    expires_at: opts.expiresAt
  };
  return { ...s, signature: signIdentity(opts.tenantPrivateKey, signedBytes(PREFIX_ARCHIVE, s)) };
}
function verifyArchiveStatement(statement, opts) {
  if (typeof statement !== "object" || statement === null || Array.isArray(statement)) return { ok: false, reason: "format" };
  const s = statement;
  const req = ["archive_owner", "address", "key_algorithm", "public_key", "fingerprint", "suite", "tenant_key_fingerprint", "created_at", "expires_at", "signature"];
  if (!hasOnly(s, req, []) || s.key_algorithm !== "X25519" || !FINGERPRINT_RE.test(s.fingerprint)) {
    return { ok: false, reason: "format" };
  }
  if (s.archive_owner.toLowerCase() !== opts.ownTenantDomain.toLowerCase()) return { ok: false, reason: "other_tenant" };
  const tenantKey = opts.tenantKeys.find((k) => fingerprint(k) === s.tenant_key_fingerprint);
  if (!tenantKey) return { ok: false, reason: "tenant_key_not_configured" };
  if (!verifyIdentity(tenantKey, signedBytes(PREFIX_ARCHIVE, s), s.signature)) return { ok: false, reason: "signature_invalid" };
  const publicKey = x25519FromPem(s.public_key, s.fingerprint);
  if (!publicKey) return { ok: false, reason: "fingerprint_mismatch" };
  const life = checkLifetime(s.created_at, s.expires_at, opts.now.getTime());
  if (life) return { ok: false, reason: life };
  if (s.suite !== SUITE) return { ok: false, reason: "unsupported_suite" };
  return { ok: true, value: s, publicKey };
}

// src/e2e/padding.ts
function padme(L) {
  if (!Number.isSafeInteger(L) || L < 0) throw new RangeError("bad length");
  if (L <= 2) return L;
  const E = L.toString(2).length - 1;
  const S = E.toString(2).length;
  const step = 2 ** (E - S);
  return Math.ceil(L / step) * step;
}
var paddedLength = (L) => Math.max(256, padme(L + 1));
function pad(data) {
  const out = new Uint8Array(paddedLength(data.length));
  out.set(data);
  out[data.length] = 128;
  return out;
}
function unpad(padded) {
  let i = padded.length - 1;
  while (i >= 0 && padded[i] === 0) i--;
  if (i < 0 || padded[i] !== 128) throw new Error("padding: no 0x80 marker");
  if (padded.length !== paddedLength(i)) throw new Error("padding: not the Padm\xE9 length");
  return padded.subarray(0, i);
}

// src/e2e/seal.ts
import { randomBytes } from "node:crypto";

// src/e2e/crypto.ts
import { createCipheriv, createDecipheriv, hkdfSync } from "node:crypto";

// node_modules/hpke/index.js
function ComputeNonce(base_nonce, seq, Nn) {
  const nonce = new Uint8Array(Nn);
  nonce.set(base_nonce);
  let s = seq;
  for (let i = Nn - 1; i >= 0 && s > 0; i--) {
    nonce[i] = nonce[i] ^ s & 255;
    s = Math.floor(s / 256);
  }
  return nonce;
}
function MaxSeq(Nn) {
  return Math.min(2 ** (8 * Nn) - 1, Number.MAX_SAFE_INTEGER);
}
function IncrementSeq(seq, maxSeq) {
  if (seq >= maxSeq) {
    throw new MessageLimitReachedError("Sequence number overflow");
  }
  return ++seq;
}
async function Export_OneStage(KDF, suite_id, exporter_secret, exporter_context, L) {
  checkLength(exporter_context, "Exporter context", MAX_LENGTH_ONE_STAGE);
  return await LabeledDerive(KDF, suite_id, exporter_secret, L_sec, exporter_context, L);
}
async function Export_TwoStage(KDF, suite_id, exporter_secret, exporter_context, L) {
  checkLength(exporter_context, "Exporter context", MAX_LENGTH_TWO_STAGE);
  return await LabeledExpand(KDF, suite_id, exporter_secret, L_sec, exporter_context, L);
}
async function ContextExport(suite2, exporterSecret, exporterContext, L) {
  checkUint8Array(exporterContext, "exporterContext");
  const stages = KDFStages(suite2.KDF);
  if (!Number.isInteger(L) || L <= 0 || L > 65535) {
    throw new TypeError('"L" must be a positive integer not exceeding 65535');
  }
  if (stages === 2 && L > 255 * suite2.KDF.Nh) {
    throw new TypeError('"L" must not exceed 255*Nh of the cipher suite KDF');
  }
  const Export = stages === 1 ? Export_OneStage : Export_TwoStage;
  return await Export(suite2.KDF, suite2.id, exporterSecret, exporterContext, L);
}
var Mutex = class {
  #locked = Promise.resolve();
  async lock() {
    let releaseLock;
    const nextLock = new Promise((resolve) => {
      releaseLock = resolve;
    });
    const previousLock = this.#locked;
    this.#locked = nextLock;
    await previousLock;
    return releaseLock;
  }
};
function createContextState(suite2, mode, key, base_nonce, exporter_secret) {
  return {
    suite: suite2,
    mode,
    key,
    base_nonce,
    exporter_secret,
    max_seq: MaxSeq(suite2.AEAD.Nn),
    seq: 0,
    mutex: void 0
  };
}
var SenderContext = class {
  #state;
  constructor(suite2, mode, key, base_nonce, exporter_secret) {
    this.#state = createContextState(suite2, mode, key, base_nonce, exporter_secret);
  }
  get mode() {
    return this.#state.mode;
  }
  get seq() {
    return this.#state.seq;
  }
  async Seal(plaintext, aad) {
    checkUint8Array(plaintext, "plaintext");
    aad ??= new Uint8Array();
    checkUint8Array(aad, "aad");
    const state = this.#state;
    if (state.suite.AEAD.id === EXPORT_ONLY) {
      throw new TypeError("Export-only AEAD cannot be used with Seal");
    }
    state.mutex ??= new Mutex();
    const release = await state.mutex.lock();
    let ct;
    try {
      ct = await state.suite.AEAD.Seal(
        state.key,
        ComputeNonce(state.base_nonce, state.seq, state.suite.AEAD.Nn),
        aad,
        plaintext
      );
      state.seq = IncrementSeq(state.seq, state.max_seq);
      return ct;
    } finally {
      release();
    }
  }
  async Export(exporterContext, length) {
    return await ContextExport(
      this.#state.suite,
      this.#state.exporter_secret,
      exporterContext,
      length
    );
  }
  get Nt() {
    return this.#state.suite.AEAD.Nt;
  }
};
var RecipientContext = class {
  #state;
  constructor(suite2, mode, key, base_nonce, exporter_secret) {
    this.#state = createContextState(suite2, mode, key, base_nonce, exporter_secret);
  }
  get mode() {
    return this.#state.mode;
  }
  get seq() {
    return this.#state.seq;
  }
  async Open(ciphertext, aad) {
    checkUint8Array(ciphertext, "ciphertext");
    aad ??= new Uint8Array();
    checkUint8Array(aad, "aad");
    const state = this.#state;
    if (state.suite.AEAD.id === EXPORT_ONLY) {
      throw new TypeError("Export-only AEAD cannot be used with Open");
    }
    state.mutex ??= new Mutex();
    const release = await state.mutex.lock();
    try {
      let pt;
      try {
        pt = await state.suite.AEAD.Open(
          state.key,
          ComputeNonce(state.base_nonce, state.seq, state.suite.AEAD.Nn),
          aad,
          ciphertext
        );
      } catch (cause) {
        if (cause instanceof MessageLimitReachedError || cause instanceof NotSupportedError) {
          throw cause;
        }
        throw new OpenError("AEAD decryption failed", { cause });
      }
      state.seq = IncrementSeq(state.seq, state.max_seq);
      return pt;
    } finally {
      release();
    }
  }
  async Export(exporterContext, length) {
    return await ContextExport(
      this.#state.suite,
      this.#state.exporter_secret,
      exporterContext,
      length
    );
  }
};
var validate = (factory, type) => {
  try {
    const result = factory();
    if (result.type !== type) {
      throw new Error(`Invalid "${type}" return discriminator`);
    }
    return result;
  } catch (cause) {
    throw new TypeError(`Invalid "${type}"`, { cause });
  }
};
var CipherSuite = class {
  #suite;
  constructor(KEM, KDF, AEAD) {
    const kem = validate(KEM, "KEM");
    const kdf = validate(KDF, "KDF");
    const aead = validate(AEAD, "AEAD");
    this.#suite = {
      KEM: kem,
      KDF: kdf,
      AEAD: aead,
      id: concat2(L_HPKE, I2OSP(kem.id, 2), I2OSP(kdf.id, 2), I2OSP(aead.id, 2))
    };
  }
  get KEM() {
    return {
      id: this.#suite.KEM.id,
      name: this.#suite.KEM.name,
      Nsecret: this.#suite.KEM.Nsecret,
      Nenc: this.#suite.KEM.Nenc,
      Npk: this.#suite.KEM.Npk,
      Nsk: this.#suite.KEM.Nsk
    };
  }
  get KDF() {
    return {
      id: this.#suite.KDF.id,
      name: this.#suite.KDF.name,
      stages: this.#suite.KDF.stages,
      Nh: this.#suite.KDF.Nh
    };
  }
  get AEAD() {
    return {
      id: this.#suite.AEAD.id,
      name: this.#suite.AEAD.name,
      Nk: this.#suite.AEAD.Nk,
      Nn: this.#suite.AEAD.Nn,
      Nt: this.#suite.AEAD.Nt
    };
  }
  async GenerateKeyPair(extractable) {
    extractable ??= false;
    checkExtractable(extractable);
    return await this.#suite.KEM.GenerateKeyPair(extractable);
  }
  async DeriveKeyPair(ikm, extractable) {
    extractable ??= false;
    checkExtractable(extractable);
    checkUint8Array(ikm, "ikm");
    if (ikm.byteLength < this.#suite.KEM.Nsk) {
      throw new DeriveKeyPairError('Insufficient "ikm" length');
    }
    try {
      return await this.#suite.KEM.DeriveKeyPair(ikm, extractable);
    } catch (cause) {
      if (cause instanceof NotSupportedError) {
        throw cause;
      }
      throw new DeriveKeyPairError("Key derivation failed", { cause });
    }
  }
  async SerializePrivateKey(privateKey) {
    isKey(privateKey, "private", true);
    return await this.#suite.KEM.SerializePrivateKey(privateKey);
  }
  async SerializePublicKey(publicKey) {
    isKey(publicKey, "public", true);
    return await this.#suite.KEM.SerializePublicKey(publicKey);
  }
  async DeserializePrivateKey(privateKey, extractable) {
    extractable ??= false;
    checkExtractable(extractable);
    checkUint8Array(privateKey, "privateKey");
    try {
      if (privateKey.byteLength !== this.#suite.KEM.Nsk) {
        throw new Error('Invalid "privateKey" length');
      }
      return await this.#suite.KEM.DeserializePrivateKey(privateKey, extractable);
    } catch (cause) {
      if (cause instanceof NotSupportedError) {
        throw cause;
      }
      throw new DeserializeError("Private key deserialization failed", { cause });
    }
  }
  async DeserializePublicKey(publicKey) {
    checkUint8Array(publicKey, "publicKey");
    try {
      if (publicKey.byteLength !== this.#suite.KEM.Npk) {
        throw new Error('Invalid "publicKey" length');
      }
      return await this.#suite.KEM.DeserializePublicKey(publicKey);
    } catch (cause) {
      if (cause instanceof NotSupportedError) {
        throw cause;
      }
      throw new DeserializeError("Public key deserialization failed", { cause });
    }
  }
  async Seal(publicKey, plaintext, options) {
    if (this.#suite.AEAD.id === EXPORT_ONLY) {
      throw new TypeError("Export-only AEAD cannot be used with Seal");
    }
    const { encapsulatedSecret, ctx } = await this.SetupSender(publicKey, options);
    const ciphertext = await ctx.Seal(plaintext, options?.aad);
    return { encapsulatedSecret, ciphertext };
  }
  async Open(privateKey, encapsulatedSecret, ciphertext, options) {
    if (this.#suite.AEAD.id === EXPORT_ONLY) {
      throw new TypeError("Export-only AEAD cannot be used with Open");
    }
    const ctx = await this.SetupRecipient(privateKey, encapsulatedSecret, options);
    return await ctx.Open(ciphertext, options?.aad);
  }
  async SendExport(publicKey, exporterContext, length, options) {
    const { encapsulatedSecret, ctx } = await this.SetupSender(publicKey, options);
    const exportedSecret = await ctx.Export(exporterContext, length);
    return { encapsulatedSecret, exportedSecret };
  }
  async ReceiveExport(privateKey, encapsulatedSecret, exporterContext, length, options) {
    const ctx = await this.SetupRecipient(privateKey, encapsulatedSecret, options);
    return await ctx.Export(exporterContext, length);
  }
  async SetupSender(publicKey, options) {
    isKey(publicKey, "public");
    let shared_secret;
    let enc2;
    try {
      const result = await this.#suite.KEM.Encap(publicKey);
      shared_secret = result.shared_secret;
      enc2 = result.enc;
    } catch (cause) {
      if (cause instanceof ValidationError || cause instanceof NotSupportedError) {
        throw cause;
      }
      throw new EncapError("Encapsulation failed", { cause });
    }
    const mode = options?.psk?.byteLength ? MODE_PSK : MODE_BASE;
    const { key, base_nonce, exporter_secret } = await KeySchedule(
      this.#suite,
      mode,
      shared_secret,
      options?.info,
      options?.psk,
      options?.pskId
    );
    const ctx = new SenderContext(this.#suite, mode, key, base_nonce, exporter_secret);
    return { encapsulatedSecret: enc2, ctx };
  }
  async SetupRecipient(privateKey, encapsulatedSecret, options) {
    const { skR, pkR } = this.#extractRecipientKeys(privateKey);
    checkUint8Array(encapsulatedSecret, "encapsulatedSecret");
    if (encapsulatedSecret.byteLength !== this.#suite.KEM.Nenc) {
      throw new DecapError("Invalid encapsulated secret length");
    }
    let shared_secret;
    try {
      shared_secret = await this.#suite.KEM.Decap(encapsulatedSecret, skR, pkR);
    } catch (cause) {
      if (cause instanceof ValidationError || cause instanceof NotSupportedError) {
        throw cause;
      }
      throw new DecapError("Decapsulation failed", { cause });
    }
    const mode = options?.psk?.byteLength ? MODE_PSK : MODE_BASE;
    const { key, base_nonce, exporter_secret } = await KeySchedule(
      this.#suite,
      mode,
      shared_secret,
      options?.info,
      options?.psk,
      options?.pskId
    );
    return new RecipientContext(this.#suite, mode, key, base_nonce, exporter_secret);
  }
  #extractRecipientKeys(skR) {
    if (isKeyPair(skR)) {
      return { skR: skR.privateKey, pkR: skR.publicKey };
    }
    isKey(skR, "private");
    return { skR, pkR: void 0 };
  }
};
var ValidationError = class _ValidationError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = "ValidationError";
    Error.captureStackTrace?.(this, _ValidationError);
  }
};
var DeserializeError = class _DeserializeError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = "DeserializeError";
    Error.captureStackTrace?.(this, _DeserializeError);
  }
};
var EncapError = class _EncapError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = "EncapError";
    Error.captureStackTrace?.(this, _EncapError);
  }
};
var DecapError = class _DecapError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = "DecapError";
    Error.captureStackTrace?.(this, _DecapError);
  }
};
var OpenError = class _OpenError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = "OpenError";
    Error.captureStackTrace?.(this, _OpenError);
  }
};
var MessageLimitReachedError = class _MessageLimitReachedError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = "MessageLimitReachedError";
    Error.captureStackTrace?.(this, _MessageLimitReachedError);
  }
};
var DeriveKeyPairError = class _DeriveKeyPairError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = "DeriveKeyPairError";
    Error.captureStackTrace?.(this, _DeriveKeyPairError);
  }
};
var NotSupportedError = class _NotSupportedError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = "NotSupportedError";
    Error.captureStackTrace?.(this, _NotSupportedError);
  }
};
var MODE_BASE = 0;
var MODE_PSK = 1;
function concat2(...buffers) {
  const size = buffers.reduce((acc, { length }) => acc + length, 0);
  const buf = new Uint8Array(size);
  let i = 0;
  for (const buffer of buffers) {
    buf.set(buffer, i);
    i += buffer.length;
  }
  return buf;
}
function slice(buffer, start, end) {
  return Uint8Array.prototype.slice.call(buffer, start, end);
}
function encode(string) {
  const bytes = new Uint8Array(string.length);
  for (let i = 0; i < string.length; i++) {
    const code = string.charCodeAt(i);
    if (code > 127) {
      throw new TypeError("Input string must contain only ASCII characters");
    }
    bytes[i] = code;
  }
  return bytes;
}
function I2OSP(n, w) {
  if (!Number.isSafeInteger(w) || w <= 0) {
    throw new Error("w must be a positive safe integer");
  }
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new Error("n must be a non-negative safe integer");
  }
  const max = Math.pow(256, w);
  if (n >= max) {
    throw new Error("n too large to fit in w-length byte string");
  }
  const ret = new Uint8Array(w);
  let num = n;
  for (let i = 0; i < w && num; i++) {
    ret[w - (i + 1)] = num % 256;
    num = Math.floor(num / 256);
  }
  return ret;
}
var L_HPKE_v1 = /* @__PURE__ */ encode("HPKE-v1");
var L_HPKE = /* @__PURE__ */ encode("HPKE");
var L_KEM = /* @__PURE__ */ encode("KEM");
var L_sec = /* @__PURE__ */ encode("sec");
var L_secret = /* @__PURE__ */ encode("secret");
var L_key = /* @__PURE__ */ encode("key");
var L_base_nonce = /* @__PURE__ */ encode("base_nonce");
var L_exp = /* @__PURE__ */ encode("exp");
var L_psk_id_hash = /* @__PURE__ */ encode("psk_id_hash");
var L_info_hash = /* @__PURE__ */ encode("info_hash");
var L_dkp_prk = /* @__PURE__ */ encode("dkp_prk");
var L_eae_prk = /* @__PURE__ */ encode("eae_prk");
var L_shared_secret = /* @__PURE__ */ encode("shared_secret");
var L_sk = /* @__PURE__ */ encode("sk");
function lengthPrefixed(x) {
  return concat2(I2OSP(x.byteLength, 2), x);
}
var MAX_LENGTH_TWO_STAGE = 65535;
var MAX_LENGTH_ONE_STAGE = 65535;
function checkLength(data, name, maxLength) {
  if (data.byteLength > maxLength) {
    throw new TypeError(`${name} length must not exceed ${maxLength} bytes`);
  }
}
function checkUint8Array(input, name) {
  if (!(input instanceof Uint8Array)) {
    throw new TypeError(`"${name}" must be Uint8Array`);
  }
  if (typeof SharedArrayBuffer !== "undefined" && input.buffer instanceof SharedArrayBuffer) {
    throw new TypeError(`"${name}" must not be backed by a SharedArrayBuffer`);
  }
}
function checkExtractable(extractable) {
  if (typeof extractable !== "boolean") {
    throw new TypeError('"extractable" must be boolean');
  }
}
async function LabeledDerive(KDF, suite_id, ikm, label, context, L) {
  const labeled_ikm = concat2(ikm, L_HPKE_v1, suite_id, lengthPrefixed(label), I2OSP(L, 2), context);
  return await KDF.Derive(labeled_ikm, L);
}
async function LabeledExtract(KDF, suite_id, salt, label, ikm) {
  const labeled_ikm = concat2(L_HPKE_v1, suite_id, label, ikm);
  return await KDF.Extract(salt, labeled_ikm);
}
async function LabeledExpand(KDF, suite_id, prk, label, info, L) {
  const labeled_info = concat2(I2OSP(L, 2), L_HPKE_v1, suite_id, label, info);
  return await KDF.Expand(prk, labeled_info, L);
}
function isKeyPair(skR) {
  if (!skR || typeof skR !== "object") return false;
  if ("publicKey" in skR && "privateKey" in skR) {
    const pkR = skR.publicKey;
    skR = skR.privateKey;
    try {
      isKey(pkR, "public");
      isKey(skR, "private");
      if (pkR.algorithm.name !== skR.algorithm.name) {
        throw new TypeError("key pair algorithms do not match");
      }
    } catch (cause) {
      throw new TypeError('Invalid "privateKey"', { cause });
    }
    return true;
  }
  return false;
}
function isKey(key, type, extractable) {
  const k = key;
  if (typeof k.algorithm !== "object" || typeof k.algorithm.name !== "string" || typeof k.extractable !== "boolean" || typeof k.type !== "string" || k.type !== type) {
    throw new TypeError(`Invalid "${type}Key"`);
  }
  if (extractable && k.extractable !== true) {
    throw new TypeError(`"${type}Key" must be extractable`);
  }
}
function KDFStages(KDF) {
  if (KDF.stages === 1 || KDF.stages === 2) {
    return KDF.stages;
  }
  throw new Error("unreachable");
}
async function CombineSecrets_OneStage(suite2, mode, shared_secret, info, psk, psk_id) {
  checkLength(psk, "PSK", MAX_LENGTH_ONE_STAGE);
  checkLength(psk_id, "PSK ID", MAX_LENGTH_ONE_STAGE);
  checkLength(info, "Info", MAX_LENGTH_ONE_STAGE);
  const secrets = concat2(lengthPrefixed(psk), lengthPrefixed(shared_secret));
  const context = concat2(I2OSP(mode, 1), lengthPrefixed(psk_id), lengthPrefixed(info));
  const secret = await LabeledDerive(
    suite2.KDF,
    suite2.id,
    secrets,
    L_secret,
    context,
    suite2.AEAD.Nk + suite2.AEAD.Nn + suite2.KDF.Nh
  );
  const key = slice(secret, 0, suite2.AEAD.Nk);
  const base_nonce = slice(secret, suite2.AEAD.Nk, suite2.AEAD.Nk + suite2.AEAD.Nn);
  const exporter_secret = slice(secret, suite2.AEAD.Nk + suite2.AEAD.Nn);
  return { key, base_nonce, exporter_secret };
}
async function CombineSecrets_TwoStage(suite2, mode, shared_secret, info, psk, psk_id) {
  checkLength(psk, "PSK", MAX_LENGTH_TWO_STAGE);
  checkLength(psk_id, "PSK ID", MAX_LENGTH_TWO_STAGE);
  checkLength(info, "Info", MAX_LENGTH_TWO_STAGE);
  const [psk_id_hash, info_hash] = await Promise.all([
    LabeledExtract(suite2.KDF, suite2.id, new Uint8Array(), L_psk_id_hash, psk_id),
    LabeledExtract(suite2.KDF, suite2.id, new Uint8Array(), L_info_hash, info)
  ]);
  const key_schedule_context = concat2(I2OSP(mode, 1), psk_id_hash, info_hash);
  const secret = await LabeledExtract(suite2.KDF, suite2.id, shared_secret, L_secret, psk);
  if (suite2.AEAD.id === EXPORT_ONLY) {
    const exporter_secret2 = await LabeledExpand(
      suite2.KDF,
      suite2.id,
      secret,
      L_exp,
      key_schedule_context,
      suite2.KDF.Nh
    );
    return { key: new Uint8Array(), base_nonce: new Uint8Array(), exporter_secret: exporter_secret2 };
  }
  const [key, base_nonce, exporter_secret] = await Promise.all([
    LabeledExpand(suite2.KDF, suite2.id, secret, L_key, key_schedule_context, suite2.AEAD.Nk),
    LabeledExpand(suite2.KDF, suite2.id, secret, L_base_nonce, key_schedule_context, suite2.AEAD.Nn),
    LabeledExpand(suite2.KDF, suite2.id, secret, L_exp, key_schedule_context, suite2.KDF.Nh)
  ]);
  return { key, base_nonce, exporter_secret };
}
async function KeySchedule(suite2, mode, shared_secret, info, psk, pskId) {
  info ??= new Uint8Array();
  checkUint8Array(info, "info");
  psk ??= new Uint8Array();
  checkUint8Array(psk, "psk");
  pskId ??= new Uint8Array();
  checkUint8Array(pskId, "pskId");
  const stages = KDFStages(suite2.KDF);
  const CombineSecrets = stages === 1 ? CombineSecrets_OneStage : CombineSecrets_TwoStage;
  VerifyPSKInputs(psk, pskId);
  return await CombineSecrets(suite2, mode, shared_secret, info, psk, pskId);
}
function VerifyPSKInputs(psk, psk_id) {
  if (psk.byteLength && psk_id.byteLength) {
    if (psk.byteLength < 32) {
      throw new TypeError("Insufficient PSK length");
    }
    return;
  }
  if (!psk.byteLength && !psk_id.byteLength) {
    return;
  }
  throw new TypeError("Inconsistent PSK inputs");
}
var NotApplicable = () => {
  throw new Error("unreachable");
};
var EXPORT_ONLY = 65535;
var AES_GCM_P_MAX = 2 ** 36 - 31;
var CHACHA20_POLY1305_P_MAX = 2 ** 38 - 64;
async function subtle(promise, name) {
  try {
    return await promise(crypto.subtle);
  } catch (cause) {
    if (cause instanceof TypeError || cause instanceof DOMException && cause.name === "NotSupportedError") {
      throw new NotSupportedError(`${name} is unsupported in this runtime`, { cause });
    }
    throw cause;
  }
}
async function getCachedCryptoKey(cache, keyBytes, init) {
  const cached = cache.get(keyBytes);
  if (cached && cached.bytes.byteLength === keyBytes.byteLength && cached.bytes.every((byte, index) => byte === keyBytes[index])) {
    return cached.key;
  }
  const bytes = slice(keyBytes);
  const entry = { bytes, key: init(bytes) };
  cache.set(keyBytes, entry);
  try {
    return await entry.key;
  } catch (cause) {
    if (cache.get(keyBytes) === entry) cache.delete(keyBytes);
    throw cause;
  }
}
function HKDF_SHARED() {
  let emptySalt;
  async function importKey(salt) {
    return await subtle(
      (c) => c.importKey("raw", salt, { name: "HMAC", hash: this.hash }, false, ["sign"]),
      this.name
    );
  }
  const cache = /* @__PURE__ */ new WeakMap();
  return {
    stages: 2,
    Derive: NotApplicable,
    async Extract(salt, ikm) {
      const key = salt.byteLength === 0 ? emptySalt ??= await importKey.call(this, new ArrayBuffer(this.Nh)) : await importKey.call(this, salt);
      return new Uint8Array(
        await subtle((c) => c.sign("HMAC", key, ikm), this.name)
      );
    },
    async Expand(prk, info, L) {
      if (prk.byteLength < this.Nh) {
        throw new Error("prk.byteLength < this.Nh");
      }
      if (L > 255 * this.Nh) {
        throw new Error("L must be <= 255*Nh");
      }
      const N = Math.ceil(L / this.Nh);
      const key = await getCachedCryptoKey(
        cache,
        prk,
        (bytes) => importKey.call(this, bytes)
      );
      const T = new Uint8Array(N * this.Nh);
      let T_prev = new Uint8Array();
      for (let i = 0; i < N; i++) {
        const input = new Uint8Array(T_prev.byteLength + info.byteLength + 1);
        input.set(T_prev);
        input.set(info, T_prev.byteLength);
        input[T_prev.byteLength + info.byteLength] = i + 1;
        const T_i = new Uint8Array(await subtle((c) => c.sign("HMAC", key, input), this.name));
        T.set(T_i, i * this.Nh);
        T_prev = T_i;
      }
      return slice(T, 0, L);
    }
  };
}
var KDF_HKDF_SHA256 = function() {
  return { id: 1, type: "KDF", name: "HKDF-SHA256", Nh: 32, hash: "SHA-256", ...HKDF_SHARED() };
};
async function getPublicKeyByExport(name, key, usages) {
  if (!key.extractable) {
    throw new TypeError(
      '"privateKey" must be extractable or a Key Pair must be used in this runtime'
    );
  }
  return await subtle(async (c) => {
    const jwk = await c.exportKey("jwk", key);
    return c.importKey(
      "jwk",
      { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y },
      key.algorithm,
      true,
      usages
    );
  }, name);
}
async function getPublicKey(name, key, usages) {
  return await subtle((c) => c.getPublicKey?.(key, usages), name) || await getPublicKeyByExport(name, key, usages);
}
function fromBase64(input) {
  input = input.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(input);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}
function b64u2(input) {
  return Uint8Array.fromBase64?.(input, { alphabet: "base64url" }) || fromBase64(input);
}
async function DeriveKeyPairBytes(DHKEM, ikm, label, context) {
  if (KDFStages(DHKEM.kdf) === 1) {
    return await LabeledDerive(DHKEM.kdf, DHKEM.suite_id, ikm, label, context, DHKEM.Nsk);
  }
  const dkp_prk = await LabeledExtract(DHKEM.kdf, DHKEM.suite_id, new Uint8Array(), L_dkp_prk, ikm);
  return await LabeledExpand(DHKEM.kdf, DHKEM.suite_id, dkp_prk, label, context, DHKEM.Nsk);
}
function assertKeyAlgorithm(key, expectedAlgorithm) {
  if (key.algorithm.name !== expectedAlgorithm.name) {
    throw new TypeError(`key algorithm must be ${expectedAlgorithm.name}`);
  }
  if (key.algorithm.namedCurve !== expectedAlgorithm.namedCurve) {
    throw new TypeError(
      `key namedCurve must be ${expectedAlgorithm.namedCurve}`
    );
  }
}
function assertCryptoKey(key) {
  if (key[Symbol.toStringTag] !== "CryptoKey") {
    if (key instanceof CryptoKey) return;
    throw new TypeError("unexpected key constructor");
  }
}
async function ExtractAndExpand_OneStage(DHKEM, dh, kem_context) {
  return await LabeledDerive(
    DHKEM.kdf,
    DHKEM.suite_id,
    dh,
    L_shared_secret,
    kem_context,
    DHKEM.Nsecret
  );
}
async function ExtractAndExpand_TwoStage(DHKEM, dh, kem_context) {
  const eae_prk = await LabeledExtract(DHKEM.kdf, DHKEM.suite_id, new Uint8Array(), L_eae_prk, dh);
  return await LabeledExpand(
    DHKEM.kdf,
    DHKEM.suite_id,
    eae_prk,
    L_shared_secret,
    kem_context,
    DHKEM.Nsecret
  );
}
async function ExtractAndExpand(DHKEM, dh, kem_context) {
  const Fn = KDFStages(DHKEM.kdf) === 1 ? ExtractAndExpand_OneStage : ExtractAndExpand_TwoStage;
  return await Fn(DHKEM, dh, kem_context);
}
function DHKEM_SHARED() {
  return {
    async GenerateKeyPair(extractable) {
      return await subtle(
        (c) => c.generateKey(this.algorithm, extractable, ["deriveBits"]),
        this.name
      );
    },
    async SerializePublicKey(key) {
      assertKeyAlgorithm(key, this.algorithm);
      assertCryptoKey(key);
      return new Uint8Array(await subtle((c) => c.exportKey("raw", key), this.name));
    },
    async DeserializePublicKey(key) {
      if (this.algorithm.name === "ECDH" && key[0] !== 4) {
        throw new Error("Invalid public key encoding");
      }
      return await subtle(
        (c) => c.importKey("raw", key, this.algorithm, true, []),
        this.name
      );
    },
    async SerializePrivateKey(key) {
      assertKeyAlgorithm(key, this.algorithm);
      assertCryptoKey(key);
      const { d } = await subtle((c) => c.exportKey("jwk", key), this.name);
      return b64u2(d);
    },
    async Encap(pkR) {
      assertKeyAlgorithm(pkR, this.algorithm);
      assertCryptoKey(pkR);
      const ekp = await this.GenerateKeyPair(false);
      const skE = ekp.privateKey;
      const pkE = ekp.publicKey;
      const dh = new Uint8Array(
        await subtle(
          (c) => c.deriveBits({ name: skE.algorithm.name, public: pkR }, skE, this.Ndh << 3),
          this.name
        )
      );
      const enc2 = await this.SerializePublicKey(pkE);
      const pkRm = await this.SerializePublicKey(pkR);
      const kem_context = concat2(enc2, pkRm);
      const shared_secret = await ExtractAndExpand(this, dh, kem_context);
      return { shared_secret, enc: enc2 };
    },
    async Decap(enc2, skR, pkR) {
      assertKeyAlgorithm(skR, this.algorithm);
      assertCryptoKey(skR);
      if (pkR) {
        assertKeyAlgorithm(pkR, this.algorithm);
        assertCryptoKey(pkR);
      } else {
        pkR = await getPublicKey(this.name, skR, []);
      }
      const pkE = await this.DeserializePublicKey(enc2);
      const dh = new Uint8Array(
        await subtle(
          (c) => c.deriveBits({ name: skR.algorithm.name, public: pkE }, skR, this.Ndh << 3),
          this.name
        )
      );
      const pkRm = await this.SerializePublicKey(pkR);
      const kem_context = concat2(enc2, pkRm);
      const shared_secret = await ExtractAndExpand(this, dh, kem_context);
      return shared_secret;
    }
  };
}
async function createKeyPairFromPrivateKey(DHKEM, key, extractable) {
  let privateKey;
  let publicKey;
  if (!extractable && typeof crypto.subtle.getPublicKey !== "function") {
    privateKey = await DHKEM.DeserializePrivateKey(key, true);
    publicKey = await getPublicKey(DHKEM.name, privateKey, []);
    privateKey = await DHKEM.DeserializePrivateKey(key, false);
  } else {
    privateKey = await DHKEM.DeserializePrivateKey(key, extractable);
    publicKey = await getPublicKey(DHKEM.name, privateKey, []);
  }
  return { privateKey, publicKey };
}
async function CurveKeyFromD(name, Nsk, template, algorithm, key, extractable) {
  const tmpl = slice(template);
  const pkcs8 = new Uint8Array(Nsk + tmpl.byteLength);
  pkcs8.set(tmpl);
  pkcs8.set(key, tmpl.byteLength);
  return await subtle(
    (c) => c.importKey("pkcs8", pkcs8, algorithm, extractable, ["deriveBits"]),
    name
  );
}
async function DeriveKeyPairX(ikm, extractable) {
  const sk = await DeriveKeyPairBytes(this, ikm, L_sk, new Uint8Array());
  return await createKeyPairFromPrivateKey(this, sk, extractable);
}
var KEM_DHKEM_X25519_HKDF_SHA256 = function() {
  const id = 32;
  const name = "DHKEM(X25519, HKDF-SHA256)";
  const kdf = KDF_HKDF_SHA256();
  kdf.name = name;
  return {
    id,
    suite_id: concat2(L_KEM, I2OSP(id, 2)),
    type: "KEM",
    name,
    kdf,
    Nsecret: 32,
    Nenc: 32,
    Npk: 32,
    Nsk: 32,
    Ndh: 32,
    algorithm: { name: "X25519" },
    pkcs8: Uint8Array.of(48, 46, 2, 1, 0, 48, 5, 6, 3, 43, 101, 110, 4, 34, 4, 32),
    DeriveKeyPair: DeriveKeyPairX,
    async DeserializePrivateKey(key, extractable) {
      return await CurveKeyFromD(name, this.Nsk, this.pkcs8, this.algorithm, key, extractable);
    },
    ...DHKEM_SHARED()
  };
};

// src/e2e/crypto.ts
var ZERO_NONCE = new Uint8Array(12);
var TAG = 16;
function chachaSeal(key, nonce, aad, pt) {
  const c = createCipheriv("chacha20-poly1305", key, nonce, { authTagLength: TAG });
  c.setAAD(aad, { plaintextLength: pt.length });
  return concat(c.update(pt), c.final(), c.getAuthTag());
}
function chachaOpen(key, nonce, aad, ct) {
  if (ct.length < TAG) throw new Error("ciphertext too short");
  const d = createDecipheriv("chacha20-poly1305", key, nonce, { authTagLength: TAG });
  d.setAuthTag(ct.subarray(ct.length - TAG));
  d.setAAD(aad, { plaintextLength: ct.length - TAG });
  return concat(d.update(ct.subarray(0, ct.length - TAG)), d.final());
}
var AEAD_ChaCha20Poly1305 = () => ({
  id: 3,
  type: "AEAD",
  name: "ChaCha20Poly1305",
  Nk: 32,
  Nn: 12,
  Nt: TAG,
  async Seal(key, nonce, aad, pt) {
    return chachaSeal(key, nonce, aad, pt);
  },
  async Open(key, nonce, aad, ct) {
    return chachaOpen(key, nonce, aad, ct);
  }
});
var fixedEphemeralKem = (ikmE) => () => {
  const kem = KEM_DHKEM_X25519_HKDF_SHA256();
  return { ...kem, GenerateKeyPair: () => kem.DeriveKeyPair(ikmE, false) };
};
var hpkeSuite = (ikmE) => new CipherSuite(ikmE ? fixedEphemeralKem(ikmE) : KEM_DHKEM_X25519_HKDF_SHA256, KDF_HKDF_SHA256, AEAD_ChaCha20Poly1305);
var suite = hpkeSuite();
var wrapInfo = (from, to, fpR) => concat(utf8("amp-e2e-v1 wrap"), sha256(concat(utf8(from), Uint8Array.of(0), utf8(to), Uint8Array.of(0), utf8(fpR))));
var contentAad = (from, to) => concat(utf8("amp-e2e-v1 content"), Uint8Array.of(0), utf8(from), Uint8Array.of(0), utf8(to));
function keySchedule(contentKey) {
  const expand = (info) => new Uint8Array(hkdfSync("sha256", contentKey, "amp-e2e-v1", info, 32));
  return { aeadKey: expand("amp-e2e-v1 aead key"), keyCommitment: expand("amp-e2e-v1 key commitment") };
}
var encryptContent = (aeadKey, from, to, padded) => chachaSeal(aeadKey, ZERO_NONCE, contentAad(from, to), padded);
var decryptContent = (aeadKey, from, to, ct) => chachaOpen(aeadKey, ZERO_NONCE, contentAad(from, to), ct);
async function wrapKey(recipientPublicKey, info, contentKey, ikmE) {
  const s = ikmE ? hpkeSuite(ikmE) : suite;
  const pkR = await s.DeserializePublicKey(rawPublicKey(recipientPublicKey));
  const { encapsulatedSecret, ciphertext } = await s.Seal(pkR, contentKey, { info });
  return { enc: encapsulatedSecret, wrappedKey: ciphertext };
}
async function unwrapKey(recipientPrivateKey, info, enc2, wrappedKey) {
  const privateKey = await suite.DeserializePrivateKey(rawPrivateKey(recipientPrivateKey), false);
  const publicKey = await suite.DeserializePublicKey(rawPublicKey(recipientPrivateKey));
  return suite.Open({ privateKey, publicKey }, enc2, wrappedKey, { info });
}

// src/e2e/seal.ts
var ENCRYPTED_MESSAGE_TEXT = "This message is end-to-end encrypted (AMP Section 14).";
var PRIORITIES = ["urgent", "high", "normal", "low"];
var MAX_RECIPIENTS = 16;
var MAX_MESSAGE_BYTES = 512 * 1024;
var innerCanonical = (f) => "amp-e2e-v1-inner\n" + [f.from, f.to, f.subject, f.priority, f.in_reply_to ?? "", f.sent_at, f.nonce, f.payloadHash].join("|");
var outerCanonical = (from, to, priority, hash) => `${from}|${to}|encrypted|${priority}||${hash}`;
function providerAttachmentIds(payload) {
  const atts = payload.attachments;
  if (atts === void 0) return [];
  if (!Array.isArray(atts)) throw new Error("attachments is not an array");
  return atts.filter((a) => a?.storage === void 0 || a?.storage === "provider").map((a) => {
    if (typeof a?.id !== "string") throw new Error("provider attachment without id");
    return a.id;
  });
}
function validate2(i) {
  for (const [name, addr] of [["from", i.from], ["to", i.to]]) {
    if (typeof addr !== "string" || !addr || addr !== addr.toLowerCase() || addr.includes("\0") || addr.includes("|")) {
      throw new E2EError("bad_address", `${name} must be a lowercase address`);
    }
  }
  if (i.from === "_provider" || i.to === "_provider") throw new E2EError("plaintext_only", "messages to or from _provider are never encrypted");
  if (typeof i.subject !== "string" || i.subject.length < 1 || [...i.subject].length > 256) throw new E2EError("bad_subject", "subject must be 1 to 256 characters");
  if (!PRIORITIES.includes(i.priority)) throw new E2EError("bad_priority", "unknown priority");
  if (typeof i.payload?.type !== "string" || typeof i.payload?.message !== "string") throw new E2EError("bad_payload", "payload needs type and message");
  if (i.payload.type === "encrypted") throw new E2EError("bad_payload", 'payload type "encrypted" is reserved');
  if (i.recipients.length < 1 || i.recipients.length > MAX_RECIPIENTS) throw new E2EError("bad_recipients", `1 to ${MAX_RECIPIENTS} recipient keys`);
  if (!i.recipients.every((r) => r.publicKey?.asymmetricKeyType === "x25519")) throw new E2EError("bad_recipients", "recipient keys must be X25519");
  if (i.recipients.filter((r) => r.role === "archive").length > 1) throw new E2EError("bad_recipients", "at most one archive entry");
  if (i.inReplyTo !== void 0 && !/^msg_[0-9]+_[a-zA-Z0-9]+$/.test(i.inReplyTo)) throw new E2EError("bad_in_reply_to", "in_reply_to is not a message id");
}
function seal(input) {
  return sealWith(input);
}
async function sealWith(input, unsafe) {
  validate2(input);
  const { from, to, priority } = input;
  const rand = (n, fixed) => fixed ? Uint8Array.from(fixed) : new Uint8Array(randomBytes(n));
  const fps = input.recipients.map((r) => fingerprint(r.publicKey));
  if (new Set(fps).size !== fps.length) throw new E2EError("bad_recipients", "a recipient key is listed twice");
  if (unsafe && unsafe.ephemeralIkm.length !== fps.length) throw new E2EError("bad_test_input", "one ephemeral ikm per recipient");
  const sentAt = utcSeconds(input.now ?? /* @__PURE__ */ new Date());
  if (!UTC_SECONDS_RE.test(sentAt)) throw new E2EError("bad_time", "sent_at out of range");
  const nonce = b64u(rand(16, unsafe?.sealedNonce));
  const innerHash = payloadHash(input.payload);
  const unsigned = {
    subject: input.subject,
    priority,
    ...input.inReplyTo !== void 0 ? { in_reply_to: input.inReplyTo } : {},
    sent_at: sentAt,
    nonce,
    payload: input.payload,
    ...input.keyId !== void 0 ? { key_id: input.keyId } : {}
  };
  const innerSig = signIdentity(
    input.identityPrivateKey,
    utf8(innerCanonical({ from, to, subject: input.subject, priority, in_reply_to: input.inReplyTo, sent_at: sentAt, nonce, payloadHash: innerHash }))
  );
  const sealed = { ...unsigned, signature: innerSig };
  const padded = pad(utf8(canonicalJson(sealed)));
  const contentKey = rand(32, unsafe?.contentKey);
  try {
    const { aeadKey, keyCommitment } = keySchedule(contentKey);
    const ciphertext = encryptContent(aeadKey, from, to, padded);
    aeadKey.fill(0);
    const recipients = [];
    for (const [n, r] of input.recipients.entries()) {
      const fp = fps[n];
      const { enc: enc2, wrappedKey } = await wrapKey(r.publicKey, wrapInfo(from, to, fp), contentKey, unsafe?.ephemeralIkm[n]);
      recipients.push({ fingerprint: fp, enc: b64u(enc2), wrapped_key: b64u(wrappedKey), ...r.role ? { role: r.role } : {} });
    }
    const attachmentIds = providerAttachmentIds(input.payload);
    const payload = {
      type: "encrypted",
      message: ENCRYPTED_MESSAGE_TEXT,
      encrypted: {
        suite: SUITE,
        recipients,
        key_commitment: b64u(keyCommitment),
        ciphertext: b64u(ciphertext),
        ...attachmentIds.length ? { attachment_ids: attachmentIds } : {},
        ...input.keyId !== void 0 ? { sent_at: sentAt, nonce: b64u(rand(16, unsafe?.personNonce)) } : {}
      }
    };
    const outerPayloadHash = payloadHash(payload);
    const signature = signIdentity(input.identityPrivateKey, utf8(outerCanonical(from, to, priority, outerPayloadHash)));
    const envelope = { version: "amp/0.2", from, to, subject: "encrypted", priority, signature, ...input.keyId !== void 0 ? { key_id: input.keyId } : {} };
    if (utf8(JSON.stringify({ envelope, payload })).length > MAX_MESSAGE_BYTES) throw new E2EError("message_too_large", "encrypted message is over 512 KB");
    return { envelope, payload, sealed, outerPayloadHash };
  } finally {
    contentKey.fill(0);
  }
}

// src/e2e/open.ts
import { timingSafeEqual } from "node:crypto";
var MIN = 6e4;
var REPLAY_WINDOW_MS = 7 * 24 * 60 * MIN + 5 * MIN;
var ID_TTL_MS = 24 * 60 * MIN;
var MemoryReplayStore = class {
  #m = /* @__PURE__ */ new Map();
  #now;
  constructor(now = Date.now) {
    this.#now = now;
  }
  has(key) {
    const exp = this.#m.get(key);
    if (exp === void 0) return false;
    if (exp > this.#now()) return true;
    this.#m.delete(key);
    return false;
  }
  // Synchronous, so atomic within one JavaScript process.
  addIfAbsent(entries) {
    if (entries.some((e) => this.has(e.key))) return false;
    for (const e of entries) this.#m.set(e.key, e.expiresAtMs);
    return true;
  }
};
var isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
var safeId = (v) => typeof v === "string" && v.length > 0 && v.length <= 128 && !/[\/\\\0|]|\.\./.test(v);
var onlyKeys = (o, allowed) => Object.keys(o).every((k) => allowed.includes(k));
var Fail = class extends Error {
  reason;
  step;
  constructor(reason, step) {
    super(reason);
    this.reason = reason;
    this.step = step;
  }
};
function versionOk(v) {
  const m = typeof v === "string" ? /^amp\/(\d+)\.(\d+)$/.exec(v) : null;
  if (!m) return false;
  return Number(m[1]) === 0 && Number(m[2]) === 2;
}
function decodeExact(s, len) {
  const b = fromB64u(s);
  if (len !== void 0 && b.length !== len) throw new Error("length");
  return b;
}
function checkFormat(env, payload) {
  const F = () => new Fail("format_invalid", 2);
  if (!versionOk(env.version)) throw F();
  for (const a of [env.from, env.to]) if (typeof a !== "string" || !a || a !== a.toLowerCase() || /[\0|]/.test(a)) throw F();
  if (env.subject !== "encrypted" || env.in_reply_to !== void 0) throw F();
  if (!isObj(payload) || !onlyKeys(payload, ["type", "message", "encrypted"])) throw F();
  if (payload.type !== "encrypted" || payload.message !== ENCRYPTED_MESSAGE_TEXT || !isObj(payload.encrypted)) throw F();
  const e = payload.encrypted;
  if (!onlyKeys(e, ["suite", "recipients", "key_commitment", "ciphertext", "attachment_ids", "sent_at", "nonce"])) throw F();
  if (e.suite !== SUITE || !Array.isArray(e.recipients) || e.recipients.length < 1 || e.recipients.length > MAX_RECIPIENTS) throw F();
  const seen = /* @__PURE__ */ new Set();
  for (const r of e.recipients) {
    if (!isObj(r) || !onlyKeys(r, ["fingerprint", "enc", "wrapped_key", "role"])) throw F();
    if (typeof r.fingerprint !== "string" || !FINGERPRINT_RE.test(r.fingerprint) || seen.has(r.fingerprint)) throw F();
    seen.add(r.fingerprint);
    if (r.role !== void 0 && r.role !== "archive") throw F();
    try {
      decodeExact(r.enc, 32);
      decodeExact(r.wrapped_key, 48);
    } catch {
      throw F();
    }
  }
  try {
    decodeExact(e.key_commitment, 32);
    decodeExact(e.ciphertext);
  } catch {
    throw F();
  }
  if (e.attachment_ids !== void 0) {
    const ids = e.attachment_ids;
    if (!Array.isArray(ids) || ids.length > 10 || new Set(ids).size !== ids.length) throw F();
    if (!ids.every(safeId)) throw F();
  }
  if (e.sent_at === void 0 !== (e.nonce === void 0)) throw F();
  if (env.key_id !== void 0 !== (e.sent_at !== void 0)) throw F();
  if (e.sent_at !== void 0 && (typeof e.sent_at !== "string" || !UTC_SECONDS_RE.test(e.sent_at))) throw F();
  if (e.nonce !== void 0 && (typeof e.nonce !== "string" || e.nonce.length < 22)) throw F();
  return payload;
}
function parseSealed(plain) {
  const F = () => new Fail("format_invalid", 6);
  let text, obj;
  try {
    text = fromUtf8(plain);
    obj = JSON.parse(text);
  } catch {
    throw F();
  }
  let again;
  try {
    again = canonicalJson(obj);
  } catch {
    throw F();
  }
  if (again !== text || !isObj(obj)) throw F();
  const s = obj;
  if (!onlyKeys(s, ["subject", "priority", "in_reply_to", "sent_at", "nonce", "payload", "key_id", "signature"])) throw F();
  if (typeof s.subject !== "string" || s.subject.length < 1 || [...s.subject].length > 256) throw F();
  if (!PRIORITIES.includes(s.priority)) throw F();
  if (s.in_reply_to !== void 0 && (typeof s.in_reply_to !== "string" || !/^msg_[0-9]+_[a-zA-Z0-9]+$/.test(s.in_reply_to))) throw F();
  if (typeof s.sent_at !== "string" || !UTC_SECONDS_RE.test(s.sent_at)) throw F();
  if (typeof s.nonce !== "string" || !/^[A-Za-z0-9_-]{22}$/.test(s.nonce)) throw F();
  try {
    fromB64u(s.nonce);
  } catch {
    throw F();
  }
  if (!isObj(s.payload) || typeof s.payload.type !== "string" || typeof s.payload.message !== "string") throw F();
  if (s.key_id !== void 0 && (typeof s.key_id !== "string" || s.key_id.length < 1 || s.key_id.length > 128)) throw F();
  if (typeof s.signature !== "string") throw F();
  return s;
}
async function open(input) {
  try {
    return await openSteps(input);
  } catch (err) {
    if (err instanceof Fail) return { ok: false, error: err.reason, step: err.step, e2e: { encrypted: true, error: err.reason } };
    throw err;
  }
}
async function openSteps(input) {
  const msg = input.message;
  if (!isObj(msg) || !isObj(msg.envelope)) throw new Fail("format_invalid", 2);
  const env = msg.envelope;
  const recv = input.receivedAt.getTime();
  let outerHash;
  try {
    outerHash = payloadHash(msg.payload);
    const canon = [env.from, env.to, env.subject, env.priority, env.in_reply_to ?? "", outerHash];
    if (!canon.every((f) => typeof f === "string")) throw new Error();
    if (!verifyIdentity(input.senderPublicKey, utf8(canon.join("|")), env.signature)) throw new Error();
  } catch {
    throw new Fail("signature_invalid", 1);
  }
  const from = env.from;
  const to = env.to;
  const p = checkFormat(env, msg.payload);
  const e = p.encrypted;
  const own = input.ownKeys.map((k) => ({ key: k, fp: fingerprint(k) }));
  let contentKey;
  let recipientKey;
  for (const r of e.recipients) {
    const mine = own.find((o) => o.fp === r.fingerprint);
    if (!mine) continue;
    try {
      contentKey = await unwrapKey(mine.key, wrapInfo(from, to, r.fingerprint), fromB64u(r.enc), fromB64u(r.wrapped_key));
      if (contentKey.length !== 32) throw new Error();
      recipientKey = r.fingerprint;
      break;
    } catch {
      contentKey = void 0;
    }
  }
  if (!contentKey || !recipientKey) throw new Fail("decryption_failed", 3);
  let sealedBytes;
  const ciphertext = fromB64u(e.ciphertext);
  try {
    const { aeadKey, keyCommitment } = keySchedule(contentKey);
    if (!timingSafeEqual(keyCommitment, fromB64u(e.key_commitment))) throw new Fail("decryption_failed", 4);
    try {
      sealedBytes = unpad(decryptContent(aeadKey, from, to, ciphertext));
    } catch {
      throw new Fail("decryption_failed", 5);
    } finally {
      aeadKey.fill(0);
    }
  } finally {
    contentKey.fill(0);
  }
  const sealed = parseSealed(sealedBytes);
  const innerHash = payloadHash(sealed.payload);
  const innerString = innerCanonical({ from, to, subject: sealed.subject, priority: sealed.priority, in_reply_to: sealed.in_reply_to, sent_at: sealed.sent_at, nonce: sealed.nonce, payloadHash: innerHash });
  if (!verifyIdentity(input.senderPublicKey, utf8(innerString), sealed.signature)) throw new Fail("signature_invalid", 7);
  const B = () => new Fail("binding_mismatch", 8);
  if (!input.asArchive && to !== input.ownAddress && !(input.ownIsPerson && from === input.ownAddress)) throw B();
  if (sealed.priority !== env.priority) throw B();
  if (sealed.key_id !== env.key_id) throw B();
  let sealedIds;
  try {
    sealedIds = providerAttachmentIds(sealed.payload);
  } catch {
    throw B();
  }
  const visibleIds = new Set(e.attachment_ids ?? []);
  if (new Set(sealedIds).size !== sealedIds.length || sealedIds.length !== visibleIds.size || !sealedIds.every((id) => visibleIds.has(id))) throw B();
  const ctHash = b64(sha256(ciphertext));
  const sigHash = b64(sha256(fromB64(sealed.signature)));
  let history = false;
  if (!input.asArchive) {
    const R = () => new Fail("replay", 9);
    if (e.sent_at !== void 0 && e.sent_at !== sealed.sent_at) throw R();
    let sent, ts;
    try {
      sent = parseUtcSeconds(sealed.sent_at);
      ts = Date.parse(env.timestamp);
    } catch {
      throw R();
    }
    if (typeof env.timestamp !== "string" || Number.isNaN(ts)) throw R();
    if (sent > ts + MIN || sent < ts - 5 * MIN) throw R();
    if (sent > recv + MIN) throw R();
    if (sent < recv - REPLAY_WINDOW_MS) {
      if (!input.allowHistory) throw R();
      history = true;
    }
    if (!history) {
      if (await input.replay.has("ct:" + ctHash) || await input.replay.has("sig:" + sigHash)) throw new Fail("replay", 10);
      const id = env.id;
      if (!safeId(id) || await input.replay.has("id:" + id)) throw new Fail("replay", 11);
      if (!input.fromRelay && (ts < recv - 5 * MIN || ts > recv + MIN)) throw new Fail("replay", 11);
      const until = Math.max(recv, sent) + REPLAY_WINDOW_MS + MIN;
      const added = await input.replay.addIfAbsent([
        { key: "ct:" + ctHash, expiresAtMs: until },
        { key: "sig:" + sigHash, expiresAtMs: until },
        { key: "id:" + id, expiresAtMs: recv + ID_TTL_MS }
      ]);
      if (!added) throw new Fail("replay", 10);
    }
  }
  const known = /* @__PURE__ */ new Set([...own.map((o) => o.fp), ...input.knownKeys ?? []]);
  const unknown = e.recipients.filter((r) => !known.has(r.fingerprint)).map((r) => r.fingerprint);
  const archive = e.recipients.filter((r) => r.role === "archive").map((r) => r.fingerprint);
  const now = utcSeconds(input.now ?? /* @__PURE__ */ new Date());
  const e2e = {
    encrypted: true,
    suite: e.suite,
    recipient_key: recipientKey,
    ...archive.length ? { archive_keys: archive } : {},
    ...unknown.length ? { unknown_keys: unknown } : {},
    sent_at: sealed.sent_at,
    nonce: sealed.nonce,
    ...sealed.key_id !== void 0 ? { key_id: sealed.key_id } : {},
    outer_signature: env.signature,
    outer_payload_hash: outerHash,
    ciphertext_sha256: ctHash,
    inner_signature_sha256: sigHash,
    decrypted_at: now,
    ...history ? { history: true } : {}
  };
  const { in_reply_to: _visible, ...rest } = env;
  const envelope = { ...rest, subject: sealed.subject, signature: sealed.signature };
  if (sealed.in_reply_to !== void 0) envelope.in_reply_to = sealed.in_reply_to;
  return { ok: true, stored: { envelope, payload: sealed.payload, security: { payload_hash: innerHash, verified_at: now, e2e } }, e2e };
}

// src/e2e/policy.ts
var RANK = { none: 0, optional: 1, required: 2 };
var stricter = (a, b) => RANK[a] >= RANK[b] ? a : b;
var modeFor = (p, c) => c === "external" || p.scope === "always" ? p.mode : "none";
function effectiveModes(own, floors = []) {
  const m = (c) => floors.reduce((acc, f) => stricter(acc, modeFor(f, c)), modeFor(own, c));
  return { internal: m("internal"), external: m("external") };
}
var publishedPolicy = (eff) => ({
  mode: eff.external,
  scope: eff.internal === eff.external ? "always" : "external"
});
var recipientRequires = (published, c) => published?.mode === "required" && (c === "external" || published.scope === "always");
var defaultOperatorRun = (providerName) => /(^|\.)local$/i.test(providerName);
function nameCheck(address, providerName) {
  const at = address.lastIndexOf("@");
  if (at < 0) return false;
  const domain = address.slice(at + 1).toLowerCase();
  const p = providerName.toLowerCase();
  return p.length > 0 && (domain === p || domain.endsWith("." + p));
}
function classifyRecipient(i) {
  const names = nameCheck(i.address, i.providerName) || i.recipientProvider !== void 0 && (i.pinnedInternalProviders ?? []).some((q) => q.toLowerCase() === i.recipientProvider.toLowerCase()) && i.partnerListsSender === true;
  const internal = i.operatorRun && names && i.providerConfirmsInternal;
  if (internal && i.pinnedClass === "external") return "conflict";
  return internal ? "internal" : "external";
}
function decideSend(i) {
  const K = i.capabilityOnRoute && i.validKey;
  if (K) {
    if (i.senderMode !== "none" || i.recipientRequired) return { action: "encrypt" };
    if (i.pin?.encryptionCapable && i.pin.pinnedRequired) return { action: "pin_conflict" };
    return { action: "plaintext", internalOnly: i.class === "internal" };
  }
  if (i.senderMode === "required" || i.recipientRequired) {
    return { action: "refuse", code: i.capabilityOnRoute ? "encryption_key_invalid" : "encryption_not_supported" };
  }
  if (i.pin?.encryptionCapable && (i.senderMode !== "none" || i.pin.pinnedRequired)) return { action: "pin_conflict" };
  return { action: "plaintext", internalOnly: i.class === "internal" };
}
function checkPlaintextAtRecipient(i) {
  if (i.from === "_provider") return { ok: true };
  return i.effective[i.class] === "required" ? { ok: false, error: "encryption_required" } : { ok: true };
}

// src/e2e/keyselect.ts
var t = parseUtcSeconds;
var newest = (keys) => keys.reduce((a, k) => !a || t(k.created_at) > t(a.created_at) || t(k.created_at) === t(a.created_at) && k.fingerprint > a.fingerprint ? k : a, void 0);
function selectRecipientKey(i) {
  const revoked = new Map((i.revocations ?? []).map((r) => [r.fingerprint, r]));
  const live = i.validKeys.filter((k) => !revoked.has(k.fingerprint));
  const use = (b, why) => b ? { action: "use", binding: b, pin: { fingerprint: b.fingerprint, created_at: b.created_at, expires_at: b.expires_at, pinned_at: i.pin?.pinned_at ?? utcSeconds(i.now) } } : { action: "pin_conflict", reason: why };
  if (!i.pin) {
    const n = newest(live);
    return n ? use(n, "") : { action: "none" };
  }
  const pin = i.pin;
  const pinCreated = t(pin.created_at);
  const later = live.filter((k) => t(k.created_at) > pinCreated);
  if (i.card && t(i.card.issued_at) > pinCreated && t(i.card.issued_at) > t(pin.pinned_at)) {
    if (i.card.encryption_keys.length === 0) return { action: "stopped" };
    return use(newest(live.filter((k) => i.card.encryption_keys.includes(k.fingerprint))), "fresh card names no served key");
  }
  const rev = revoked.get(pin.fingerprint);
  if (rev) {
    if (rev.superseded_by !== void 0) return use(later.find((k) => k.fingerprint === rev.superseded_by), "superseded_by key not served, or not later than the revoked key");
    return use(newest(later), "revoked, and no later key served");
  }
  if (t(pin.expires_at) <= i.now.getTime()) return use(newest(later), "expired, and no later key served");
  if (!live.some((k) => k.fingerprint === pin.fingerprint)) return { action: "pin_conflict", reason: "newest key dropped without a signed statement" };
  return use(newest([...later, ...live.filter((k) => k.fingerprint === pin.fingerprint)]), "");
}

// src/e2e/unsupported.ts
var notYet = (what) => {
  throw new E2EError(NOT_IN_V1, `${what} is not in this first version of the e2e core`);
};
var encryptAttachment = (_file) => notYet("attachment encryption (14.7)");
var decryptAttachment = (_ciphertext, _fileKey) => notYet("attachment decryption (14.7)");
var buildArchiveRecord = (..._args) => notYet("archive records (14.3.4)");
var openArchiveRecord = (..._args) => notYet("archive record intake (14.3.4)");
export {
  E2EError,
  ENCRYPTED_MESSAGE_TEXT,
  MemoryReplayStore,
  NOT_IN_V1,
  REPLAY_WINDOW_MS,
  SUITE,
  buildArchiveRecord,
  canonicalJson,
  checkPlaintextAtRecipient,
  classifyRecipient,
  createArchiveStatement,
  createKeyBinding,
  createKeyRevocation,
  decideSend,
  decryptAttachment,
  defaultOperatorRun,
  effectiveModes,
  encryptAttachment,
  fingerprint,
  generateEncryptionKey,
  innerCanonical,
  modeFor,
  nameCheck,
  open,
  openArchiveRecord,
  pad,
  padme,
  payloadHash,
  publishedPolicy,
  recipientRequires,
  seal,
  selectRecipientKey,
  unpad,
  verifyArchiveStatement,
  verifyKeyBinding,
  verifyKeyRevocation
};
