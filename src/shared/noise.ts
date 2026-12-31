/**
 * @module shared/noise
 * The locked connection between a phone and this computer: the IK and IKpsk1 handshakes of the Noise Protocol Framework
 * (revision 34, https://noiseprotocol.org/noise.html) with 25519, ChaChaPoly and SHA256. The phone starts and already
 * knows the computer's public key, from the code it scanned. Pairing also proves that it knows the code's secret (psk1).
 *
 * It holds no cipher of its own: the caller passes them in, so the same steps run in Node and in the phone app. The test
 * runs them against the public test vectors. Any error means the connection must be closed, never tried again.
 */

export interface NoiseKeyPair {
  readonly publicKey: Uint8Array;
  readonly privateKey: Uint8Array;
}

export interface NoiseCrypto {
  generateKeyPair(): NoiseKeyPair;
  /** X25519. Must throw when the result is all zeros, which a harmful public key can cause. */
  dh(privateKey: Uint8Array, publicKey: Uint8Array): Uint8Array;
  sha256(data: Uint8Array): Uint8Array;
  hmacSha256(key: Uint8Array, data: Uint8Array): Uint8Array;
  /** ChaCha20-Poly1305 with a 12 byte nonce; the 16 byte tag follows the text. */
  encrypt(key: Uint8Array, nonce: Uint8Array, ad: Uint8Array, plaintext: Uint8Array): Uint8Array;
  /** Throws when the tag does not match. */
  decrypt(key: Uint8Array, nonce: Uint8Array, ad: Uint8Array, ciphertext: Uint8Array): Uint8Array;
}

export const NOISE_KEY_BYTES = 32;
export const NOISE_TAG_BYTES = 16;
/** The largest message Noise allows, tag included. */
export const NOISE_MAX_MESSAGE_BYTES = 65_535;

const EMPTY = new Uint8Array(0);

export class NoiseError extends Error {
  override readonly name = 'NoiseError';
}

export function concatBytes(...parts: readonly Uint8Array[]): Uint8Array {
  const joined = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
  }
  return joined;
}

function assertKey(key: Uint8Array, what: string): void {
  if (key.length !== NOISE_KEY_BYTES) throw new NoiseError(`${what} must be ${NOISE_KEY_BYTES} bytes.`);
}

/** One direction of the connection. Every message has its own number, so a repeated, dropped or reordered one fails. */
export class NoiseCipher {
  private nonce = 0;
  private broken = false;

  constructor(private readonly crypto: NoiseCrypto, private readonly key: Uint8Array) {}

  encrypt(plaintext: Uint8Array, ad: Uint8Array = EMPTY): Uint8Array {
    if (plaintext.length + NOISE_TAG_BYTES > NOISE_MAX_MESSAGE_BYTES) throw new NoiseError('The message is too long.');
    return this.next((nonce) => this.crypto.encrypt(this.key, nonce, ad, plaintext));
  }

  decrypt(ciphertext: Uint8Array, ad: Uint8Array = EMPTY): Uint8Array {
    return this.next((nonce) => {
      if (ciphertext.length < NOISE_TAG_BYTES || ciphertext.length > NOISE_MAX_MESSAGE_BYTES) throw new NoiseError('The message has a wrong length.');
      return this.crypto.decrypt(this.key, nonce, ad, ciphertext);
    });
  }

  private next(run: (nonce: Uint8Array) => Uint8Array): Uint8Array {
    if (this.broken || this.nonce >= Number.MAX_SAFE_INTEGER) throw new NoiseError('This connection can no longer be used.');
    const nonce = new Uint8Array(12);
    // Four zero bytes, then the number as 64 bits, lowest byte first.
    const view = new DataView(nonce.buffer);
    view.setUint32(4, this.nonce % 0x1_0000_0000, true);
    view.setUint32(8, Math.floor(this.nonce / 0x1_0000_0000), true);
    try {
      const result = run(nonce);
      this.nonce += 1;
      return result;
    } catch (error) {
      this.broken = true;
      throw error instanceof NoiseError ? error : new NoiseError('The message could not be unlocked.');
    }
  }
}

export interface NoiseSession {
  readonly send: NoiseCipher;
  readonly receive: NoiseCipher;
  /** The same on both sides, and different for every connection. */
  readonly handshakeHash: Uint8Array;
  readonly remoteStatic: Uint8Array;
}

/** What both handshake sides keep while the keys are made: Noise's SymmetricState. */
class SymmetricState {
  private chainingKey: Uint8Array;
  private cipher: NoiseCipher | null = null;
  hash: Uint8Array;

  constructor(private readonly crypto: NoiseCrypto, protocolName: string) {
    const name = new TextEncoder().encode(protocolName);
    // A name of up to 32 bytes is filled up with zeros; a longer one is hashed.
    this.hash = name.length <= 32 ? concatBytes(name, new Uint8Array(32 - name.length)) : crypto.sha256(name);
    this.chainingKey = this.hash;
  }

  mixHash(data: Uint8Array): void {
    this.hash = this.crypto.sha256(concatBytes(this.hash, data));
  }

  mixKey(input: Uint8Array): void {
    const [chainingKey, key] = this.derive(input, 2);
    this.chainingKey = chainingKey!;
    this.cipher = new NoiseCipher(this.crypto, key!);
  }

  mixKeyAndHash(input: Uint8Array): void {
    const [chainingKey, hash, key] = this.derive(input, 3);
    this.chainingKey = chainingKey!;
    this.mixHash(hash!);
    this.cipher = new NoiseCipher(this.crypto, key!);
  }

  encryptAndHash(plaintext: Uint8Array): Uint8Array {
    if (!this.cipher) throw new NoiseError('The handshake has no key yet.');
    const ciphertext = this.cipher.encrypt(plaintext, this.hash);
    this.mixHash(ciphertext);
    return ciphertext;
  }

  decryptAndHash(ciphertext: Uint8Array): Uint8Array {
    if (!this.cipher) throw new NoiseError('The handshake has no key yet.');
    const plaintext = this.cipher.decrypt(ciphertext, this.hash);
    this.mixHash(ciphertext);
    return plaintext;
  }

  split(): [NoiseCipher, NoiseCipher] {
    const [first, second] = this.derive(EMPTY, 2);
    return [new NoiseCipher(this.crypto, first!), new NoiseCipher(this.crypto, second!)];
  }

  /** Noise's HKDF. */
  private derive(input: Uint8Array, outputs: 2 | 3): Uint8Array[] {
    const secret = this.crypto.hmacSha256(this.chainingKey, input);
    const result: Uint8Array[] = [];
    let previous: Uint8Array = EMPTY;
    for (let index = 1; index <= outputs; index += 1) {
      previous = this.crypto.hmacSha256(secret, concatBytes(previous, Uint8Array.of(index)));
      result.push(previous);
    }
    return result;
  }
}

interface HandshakeOptions {
  readonly crypto: NoiseCrypto;
  readonly staticKeys: NoiseKeyPair;
  /** What both sides must agree on before they start, such as the version. A difference makes the handshake fail. */
  readonly prologue: Uint8Array;
  /** The code's secret. Given: IKpsk1, for pairing. Absent: IK, for a phone that is known. */
  readonly psk?: Uint8Array;
  /** Only for the test vectors. A key used twice breaks the protection. */
  readonly testEphemeral?: NoiseKeyPair;
}

function startHandshake(options: HandshakeOptions, responderStatic: Uint8Array): SymmetricState {
  assertKey(responderStatic, 'The computer key');
  if (options.psk) assertKey(options.psk, 'The pairing secret');
  const state = new SymmetricState(options.crypto, `Noise_IK${options.psk ? 'psk1' : ''}_25519_ChaChaPoly_SHA256`);
  state.mixHash(options.prologue);
  state.mixHash(responderStatic);
  return state;
}

function mixEphemeral(state: SymmetricState, publicKey: Uint8Array, hasPsk: boolean): void {
  state.mixHash(publicKey);
  if (hasPsk) state.mixKey(publicKey);
}

/** Turns what goes wrong in a cipher or key into one error, so nothing says which check failed. */
function closing<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    throw error instanceof NoiseError ? error : new NoiseError('The connection could not be made.');
  }
}

/** The limit is for a whole message, also the parts of it that are not encrypted. */
function assertLength(message: Uint8Array): Uint8Array {
  if (message.length > NOISE_MAX_MESSAGE_BYTES) throw new NoiseError('The message is too long.');
  return message;
}

/** The phone's side: `writeHello`, then `readAnswer`. */
export class NoiseInitiator {
  private readonly state: SymmetricState;
  private ephemeral: NoiseKeyPair | null = null;
  private done = false;

  constructor(private readonly options: HandshakeOptions & { readonly remoteStatic: Uint8Array }) {
    this.state = startHandshake(options, options.remoteStatic);
  }

  /** An eavesdropper can send this message again later, so its payload must never ask for anything to be done. */
  writeHello(payload: Uint8Array = EMPTY): Uint8Array {
    if (this.ephemeral) throw new NoiseError('The handshake has already started.');
    const { crypto, staticKeys, remoteStatic, psk } = this.options;
    const ephemeral = this.options.testEphemeral ?? crypto.generateKeyPair();
    this.ephemeral = ephemeral;
    return closing(() => {
      mixEphemeral(this.state, ephemeral.publicKey, Boolean(psk));
      this.state.mixKey(crypto.dh(ephemeral.privateKey, remoteStatic));
      const lockedStatic = this.state.encryptAndHash(staticKeys.publicKey);
      this.state.mixKey(crypto.dh(staticKeys.privateKey, remoteStatic));
      if (psk) this.state.mixKeyAndHash(psk);
      return assertLength(concatBytes(ephemeral.publicKey, lockedStatic, this.state.encryptAndHash(payload)));
    });
  }

  readAnswer(message: Uint8Array): { payload: Uint8Array; session: NoiseSession } {
    const ephemeral = this.ephemeral;
    if (!ephemeral || this.done) throw new NoiseError('No answer is expected.');
    this.done = true;
    assertLength(message);
    if (message.length < NOISE_KEY_BYTES + NOISE_TAG_BYTES) throw new NoiseError('The answer is too short.');
    return closing(() => {
      const { crypto, staticKeys, remoteStatic, psk } = this.options;
      const remoteEphemeral = message.slice(0, NOISE_KEY_BYTES);
      mixEphemeral(this.state, remoteEphemeral, Boolean(psk));
      this.state.mixKey(crypto.dh(ephemeral.privateKey, remoteEphemeral));
      this.state.mixKey(crypto.dh(staticKeys.privateKey, remoteEphemeral));
      const payload = this.state.decryptAndHash(message.slice(NOISE_KEY_BYTES));
      const [send, receive] = this.state.split();
      return { payload, session: { send, receive, handshakeHash: this.state.hash, remoteStatic } };
    });
  }
}

/** The computer's side: `readHello` says which phone it is, and only after deciding on that comes `writeAnswer`. */
export class NoiseResponder {
  private readonly state: SymmetricState;
  private remote: { ephemeral: Uint8Array; staticKey: Uint8Array } | null = null;
  private started = false;
  private done = false;

  constructor(private readonly options: HandshakeOptions) {
    this.state = startHandshake(options, options.staticKeys.publicKey);
  }

  readHello(message: Uint8Array): { payload: Uint8Array; remoteStatic: Uint8Array } {
    if (this.started) throw new NoiseError('The handshake has already started.');
    this.started = true;
    const staticEnd = NOISE_KEY_BYTES * 2 + NOISE_TAG_BYTES;
    assertLength(message);
    if (message.length < staticEnd + NOISE_TAG_BYTES) throw new NoiseError('The first message is too short.');
    return closing(() => {
      const { crypto, staticKeys, psk } = this.options;
      const ephemeral = message.slice(0, NOISE_KEY_BYTES);
      mixEphemeral(this.state, ephemeral, Boolean(psk));
      this.state.mixKey(crypto.dh(staticKeys.privateKey, ephemeral));
      const staticKey = this.state.decryptAndHash(message.slice(NOISE_KEY_BYTES, staticEnd));
      this.state.mixKey(crypto.dh(staticKeys.privateKey, staticKey));
      if (psk) this.state.mixKeyAndHash(psk);
      const payload = this.state.decryptAndHash(message.slice(staticEnd));
      this.remote = { ephemeral, staticKey };
      return { payload, remoteStatic: staticKey };
    });
  }

  writeAnswer(payload: Uint8Array = EMPTY): { message: Uint8Array; session: NoiseSession } {
    const remote = this.remote;
    if (!remote || this.done) throw new NoiseError('There is nothing to answer.');
    this.done = true;
    return closing(() => {
      const { crypto, psk } = this.options;
      const ephemeral = this.options.testEphemeral ?? crypto.generateKeyPair();
      mixEphemeral(this.state, ephemeral.publicKey, Boolean(psk));
      this.state.mixKey(crypto.dh(ephemeral.privateKey, remote.ephemeral));
      this.state.mixKey(crypto.dh(ephemeral.privateKey, remote.staticKey));
      const message = assertLength(concatBytes(ephemeral.publicKey, this.state.encryptAndHash(payload)));
      const [receive, send] = this.state.split();
      return { message, session: { send, receive, handshakeHash: this.state.hash, remoteStatic: remote.staticKey } };
    });
  }
}
