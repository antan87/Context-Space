import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

import { NOISE_MAX_MESSAGE_BYTES, NoiseInitiator, NoiseResponder, type NoiseKeyPair } from '../shared/noise.js';
import { nodeNoiseCrypto as crypto, publicKeyFor } from './node-crypto.js';

// The desktop app runs in Electron, whose Node knows only the AES ciphers. All of this must work there too.
vi.mock('node:crypto', async (original) => {
  const unknown = () => { throw new Error('Unknown cipher'); };
  return { ...await original<typeof import('node:crypto')>(), createCipheriv: unknown, createDecipheriv: unknown };
});

interface Vector {
  protocol_name: string;
  init_prologue: string; init_static: string; init_ephemeral: string; init_remote_static: string; init_psks?: string[];
  resp_prologue: string; resp_static: string; resp_ephemeral: string; resp_psks?: string[];
  handshake_hash: string;
  messages: { payload: string; ciphertext: string }[];
}

const { vectors } = JSON.parse(readFileSync(new URL('./noise-vectors.json', import.meta.url), 'utf8')) as { vectors: Vector[] };
const bytes = (hex: string) => new Uint8Array(Buffer.from(hex, 'hex'));
const hex = (data: Uint8Array) => Buffer.from(data).toString('hex');
const pair = (privateHex: string): NoiseKeyPair => ({ privateKey: bytes(privateHex), publicKey: publicKeyFor(bytes(privateHex)) });

const prologue = bytes('01');
function handshake(psk?: Uint8Array, otherPsk = psk, otherPrologue = prologue) {
  const phone = crypto.generateKeyPair();
  const computer = crypto.generateKeyPair();
  return {
    phone, computer,
    initiator: new NoiseInitiator({ crypto, staticKeys: phone, remoteStatic: computer.publicKey, prologue, ...(psk ? { psk } : {}) }),
    responder: new NoiseResponder({ crypto, staticKeys: computer, prologue: otherPrologue, ...(otherPsk ? { psk: otherPsk } : {}) }),
  };
}
function connected() {
  const { initiator, responder } = handshake();
  responder.readHello(initiator.writeHello());
  const answer = responder.writeAnswer();
  return { phone: initiator.readAnswer(answer.message).session, computer: answer.session };
}

describe('the size of a handshake message', () => {
  // What is around the payload: two keys and two tags in the first message, one of each in the answer.
  const room = { hello: NOISE_MAX_MESSAGE_BYTES - 96, answer: NOISE_MAX_MESSAGE_BYTES - 48 };

  it('may be as long as Noise allows, all parts together, and no longer', () => {
    const { initiator, responder } = handshake();
    const hello = initiator.writeHello(new Uint8Array(room.hello));
    expect(hello).toHaveLength(NOISE_MAX_MESSAGE_BYTES);
    expect(responder.readHello(hello).payload).toHaveLength(room.hello);
    const { message } = responder.writeAnswer(new Uint8Array(room.answer));
    expect(message).toHaveLength(NOISE_MAX_MESSAGE_BYTES);
    expect(initiator.readAnswer(message).payload).toHaveLength(room.answer);

    expect(() => handshake().initiator.writeHello(new Uint8Array(room.hello + 1))).toThrow('too long');
    const other = handshake();
    other.responder.readHello(other.initiator.writeHello());
    expect(() => other.responder.writeAnswer(new Uint8Array(room.answer + 1))).toThrow('too long');
  });

  it('is checked before anything is read', () => {
    const { initiator, responder } = handshake();
    expect(() => responder.readHello(new Uint8Array(NOISE_MAX_MESSAGE_BYTES + 1))).toThrow('too long');
    initiator.writeHello();
    expect(() => initiator.readAnswer(new Uint8Array(NOISE_MAX_MESSAGE_BYTES + 1))).toThrow('too long');
  });
});

describe('the public test vectors', () => {
  it('has both handshakes', () => {
    expect(vectors.map((vector) => vector.protocol_name)).toEqual(['Noise_IK_25519_ChaChaPoly_SHA256', 'Noise_IKpsk1_25519_ChaChaPoly_SHA256']);
  });

  it.each(vectors)('$protocol_name gives the same bytes as other implementations', (vector) => {
    const initiator = new NoiseInitiator({
      crypto, staticKeys: pair(vector.init_static), remoteStatic: bytes(vector.init_remote_static), prologue: bytes(vector.init_prologue),
      testEphemeral: pair(vector.init_ephemeral), ...(vector.init_psks ? { psk: bytes(vector.init_psks[0]!) } : {}),
    });
    const responder = new NoiseResponder({
      crypto, staticKeys: pair(vector.resp_static), prologue: bytes(vector.resp_prologue),
      testEphemeral: pair(vector.resp_ephemeral), ...(vector.resp_psks ? { psk: bytes(vector.resp_psks[0]!) } : {}),
    });
    const [hello, answer, ...rest] = vector.messages;
    const first = initiator.writeHello(bytes(hello!.payload));
    expect(hex(first)).toBe(hello!.ciphertext);
    const read = responder.readHello(first);
    expect(hex(read.payload)).toBe(hello!.payload);
    expect(hex(read.remoteStatic)).toBe(hex(pair(vector.init_static).publicKey));
    const second = responder.writeAnswer(bytes(answer!.payload));
    expect(hex(second.message)).toBe(answer!.ciphertext);
    const phone = initiator.readAnswer(second.message);
    expect(hex(phone.payload)).toBe(answer!.payload);
    expect(hex(phone.session.handshakeHash)).toBe(vector.handshake_hash);
    expect(hex(second.session.handshakeHash)).toBe(vector.handshake_hash);
    // The vectors go on in turns, the phone first.
    rest.forEach((message, index) => {
      const [from, to] = index % 2 === 0 ? [phone.session, second.session] : [second.session, phone.session];
      const locked = from.send.encrypt(bytes(message.payload));
      expect(hex(locked)).toBe(message.ciphertext);
      expect(hex(to.receive.decrypt(locked))).toBe(message.payload);
    });
    expect(rest.length).toBeGreaterThan(0);
  });
});

describe('what must not work', () => {
  const secret = new Uint8Array(32).fill(7);

  it('refuses another secret, no secret, and another version', () => {
    for (const { initiator, responder } of [
      handshake(secret, new Uint8Array(32).fill(8)), handshake(undefined, secret), handshake(secret, secret, bytes('02')),
    ]) expect(() => responder.readHello(initiator.writeHello())).toThrow('could not be unlocked');
  });

  it('refuses a computer that does not have the scanned key', () => {
    const { initiator } = handshake();
    const other = new NoiseResponder({ crypto, staticKeys: crypto.generateKeyPair(), prologue });
    expect(() => other.readHello(initiator.writeHello())).toThrow('could not be unlocked');
  });

  it('refuses a changed first message, wherever the change is', () => {
    const { initiator, computer } = handshake();
    const hello = initiator.writeHello(bytes('abcd'));
    for (const index of [0, 40, 85, hello.length - 1]) {
      const changed = hello.slice();
      changed[index]! ^= 1;
      const responder = new NoiseResponder({ crypto, staticKeys: computer, prologue });
      expect(() => responder.readHello(changed)).toThrow();
    }
  });

  it('refuses a public key that would make the secret known', () => {
    const { responder } = handshake();
    expect(() => responder.readHello(new Uint8Array(96))).toThrow('could not be made');
  });

  it.each([0, 31, 95])('refuses a first message of %i bytes', (length) => {
    expect(() => handshake().responder.readHello(new Uint8Array(length))).toThrow('too short');
  });

  it('refuses a repeated message, and everything after it', () => {
    const { phone, computer } = connected();
    const message = phone.send.encrypt(bytes('01'));
    computer.receive.decrypt(message);
    expect(() => computer.receive.decrypt(message)).toThrow('could not be unlocked');
    expect(() => computer.receive.decrypt(phone.send.encrypt(bytes('02')))).toThrow('no longer be used');
  });

  it('notices a message that was left out', () => {
    const { phone, computer } = connected();
    phone.send.encrypt(bytes('01'));
    expect(() => computer.receive.decrypt(phone.send.encrypt(bytes('02')))).toThrow('could not be unlocked');
  });

  it('does not take a message back that it sent itself', () => {
    const { phone } = connected();
    expect(() => phone.receive.decrypt(phone.send.encrypt(bytes('01')))).toThrow('could not be unlocked');
  });

  it('refuses steps out of order', () => {
    const { initiator, responder } = handshake();
    expect(() => initiator.readAnswer(new Uint8Array(48))).toThrow('No answer');
    expect(() => responder.writeAnswer()).toThrow('nothing to answer');
    const hello = initiator.writeHello();
    expect(() => initiator.writeHello()).toThrow('already started');
    responder.readHello(hello);
    expect(() => responder.readHello(hello)).toThrow('already started');
  });
});
