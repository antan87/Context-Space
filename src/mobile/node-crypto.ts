/**
 * @module mobile/node-crypto
 * Node's own keys and hashes in the shape `shared/noise` asks for. The cipher is a library's, the one the phone app uses:
 * the desktop app runs in Electron, whose Node has no ChaCha20-Poly1305.
 */

import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { createHash, createHmac, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync } from 'node:crypto';

import { NOISE_KEY_BYTES, type NoiseCrypto, type NoiseKeyPair } from '../shared/noise.js';

// Node reads a raw X25519 key only inside its DER wrapping, which is the same for every key.
const PRIVATE_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex');
const PUBLIC_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');

const privateKeyOf = (raw: Uint8Array) => createPrivateKey({ key: Buffer.concat([PRIVATE_PREFIX, raw]), format: 'der', type: 'pkcs8' });
const publicKeyOf = (raw: Uint8Array) => createPublicKey({ key: Buffer.concat([PUBLIC_PREFIX, raw]), format: 'der', type: 'spki' });

/** The public key that belongs to a private one. */
export function publicKeyFor(privateKey: Uint8Array): Uint8Array {
  return new Uint8Array(createPublicKey(privateKeyOf(privateKey)).export({ format: 'der', type: 'spki' }).subarray(-NOISE_KEY_BYTES));
}

function generateKeyPair(): NoiseKeyPair {
  const pair = generateKeyPairSync('x25519');
  return {
    publicKey: new Uint8Array(pair.publicKey.export({ format: 'der', type: 'spki' }).subarray(-NOISE_KEY_BYTES)),
    privateKey: new Uint8Array(pair.privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-NOISE_KEY_BYTES)),
  };
}

export const nodeNoiseCrypto: NoiseCrypto = {
  generateKeyPair,
  dh(privateKey, publicKey) {
    const shared = diffieHellman({ privateKey: privateKeyOf(privateKey), publicKey: publicKeyOf(publicKey) });
    if (shared.every((byte) => byte === 0)) throw new Error('The public key is not usable.');
    return new Uint8Array(shared);
  },
  sha256: (data) => new Uint8Array(createHash('sha256').update(data).digest()),
  hmacSha256: (key, data) => new Uint8Array(createHmac('sha256', key).update(data).digest()),
  encrypt: (key, nonce, ad, plaintext) => chacha20poly1305(key, nonce, ad).encrypt(plaintext),
  decrypt: (key, nonce, ad, ciphertext) => chacha20poly1305(key, nonce, ad).decrypt(ciphertext),
};
