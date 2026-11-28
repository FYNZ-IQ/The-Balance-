'use strict';

const crypto = require('node:crypto');

// Field and file encryption with AES-256-GCM.
// Text format:  v1:<keyId>:<iv b64>:<tag b64>:<ciphertext b64>
// Binary format: [1 byte version=1][1 byte keyId length][keyId][12 byte iv][16 byte tag][ciphertext]
// The key ID lets old data stay readable after a new key is introduced.

function makeCipher(dataKeys, currentKeyId) {
  function key(id) {
    const k = dataKeys[id];
    if (!k) throw new Error(`Unknown data key ${id}`);
    return k;
  }

  function encryptBuffer(plain, aad = '') {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', key(currentKeyId), iv);
    if (aad) c.setAAD(Buffer.from(aad));
    const ct = Buffer.concat([c.update(plain), c.final()]);
    return { keyId: currentKeyId, iv, tag: c.getAuthTag(), ct };
  }

  function decryptParts(keyId, iv, tag, ct, aad = '') {
    const d = crypto.createDecipheriv('aes-256-gcm', key(keyId), iv);
    if (aad) d.setAAD(Buffer.from(aad));
    d.setAuthTag(tag);
    return Buffer.concat([d.update(ct), d.final()]);
  }

  return {
    // aad ties a value to where it belongs (e.g. "note:case:12"), so ciphertext copied
    // into another row or case will not decrypt.
    encryptText(text, aad = '') {
      if (text === null || text === undefined) return null;
      const { keyId, iv, tag, ct } = encryptBuffer(Buffer.from(String(text), 'utf8'), aad);
      return ['v1', keyId, iv.toString('base64'), tag.toString('base64'), ct.toString('base64')].join(':');
    },
    decryptText(value, aad = '') {
      if (value === null || value === undefined) return null;
      const parts = String(value).split(':');
      if (parts.length !== 5 || parts[0] !== 'v1') throw new Error('Bad ciphertext format');
      const [, keyId, iv, tag, ct] = parts;
      return decryptParts(keyId, Buffer.from(iv, 'base64'), Buffer.from(tag, 'base64'), Buffer.from(ct, 'base64'), aad).toString('utf8');
    },
    encryptBytes(buf, aad = '') {
      const { keyId, iv, tag, ct } = encryptBuffer(buf, aad);
      const kid = Buffer.from(keyId);
      return Buffer.concat([Buffer.from([1, kid.length]), kid, iv, tag, ct]);
    },
    decryptBytes(blob, aad = '') {
      if (blob[0] !== 1) throw new Error('Bad ciphertext format');
      const kl = blob[1];
      const keyId = blob.subarray(2, 2 + kl).toString();
      let o = 2 + kl;
      const iv = blob.subarray(o, o + 12); o += 12;
      const tag = blob.subarray(o, o + 16); o += 16;
      return decryptParts(keyId, iv, tag, blob.subarray(o), aad);
    },
  };
}

function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

function sha256(s) {
  return crypto.createHash('sha256').update(s).digest('hex');
}

function safeEqual(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

module.exports = { makeCipher, randomToken, sha256, safeEqual };
