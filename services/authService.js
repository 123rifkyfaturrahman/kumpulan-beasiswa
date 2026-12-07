import { randomBytes, scrypt as scryptCallback, timingSafeEqual, randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCallback);
const usersFile = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'users.json');
const passwordKeyLength = 64;
let storeQueue = Promise.resolve();

async function readUsers() {
  try {
    const contents = await readFile(usersFile, 'utf8');
    const users = JSON.parse(contents);
    if (!Array.isArray(users)) {
      throw new Error('Data akun tidak valid.');
    }
    return users;
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

async function saveUsers(users) {
  const temporaryFile = `${usersFile}.${randomBytes(8).toString('hex')}.tmp`;
  await writeFile(temporaryFile, JSON.stringify(users, null, 2), { flag: 'wx' });
  await rename(temporaryFile, usersFile);
}

function withStoreLock(operation) {
  const result = storeQueue.then(operation);
  storeQueue = result.then(() => undefined, () => undefined);
  return result;
}

function publicUser(user) {
  return { id: user.id, name: user.name, email: user.email };
}

export async function registerUser({ name, email, password }) {
  const normalizedName = String(name || '').trim();
  const normalizedEmail = String(email || '').trim().toLowerCase();
  const normalizedPassword = String(password || '');

  if (normalizedName.length < 2 || normalizedName.length > 80) {
    const error = new Error('Nama harus terdiri dari 2 sampai 80 karakter.');
    error.code = 'VALIDATION';
    throw error;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail) || normalizedEmail.length > 254) {
    const error = new Error('Masukkan alamat email yang valid.');
    error.code = 'VALIDATION';
    throw error;
  }
  if (normalizedPassword.length < 8 || normalizedPassword.length > 128) {
    const error = new Error('Kata sandi harus terdiri dari 8 sampai 128 karakter.');
    error.code = 'VALIDATION';
    throw error;
  }

  return withStoreLock(async () => {
    const users = await readUsers();
    if (users.some((user) => user.email === normalizedEmail)) {
      const error = new Error('Email sudah terdaftar. Silakan masuk.');
      error.code = 'EMAIL_EXISTS';
      throw error;
    }

    const salt = randomBytes(16).toString('hex');
    const passwordHash = (await scrypt(normalizedPassword, salt, passwordKeyLength)).toString('hex');
    const user = {
      id: randomUUID(),
      name: normalizedName,
      email: normalizedEmail,
      salt,
      passwordHash,
    };
    users.push(user);
    await saveUsers(users);
    return publicUser(user);
  });
}

export async function authenticateUser({ email, password }) {
  const normalizedEmail = String(email || '').trim().toLowerCase();
  const normalizedPassword = String(password || '');

  return withStoreLock(async () => {
    const users = await readUsers();
    const user = users.find((candidate) => candidate.email === normalizedEmail);
    if (!user || typeof user.salt !== 'string' || typeof user.passwordHash !== 'string') {
      return null;
    }

    const submittedHash = await scrypt(normalizedPassword, user.salt, passwordKeyLength);
    const storedHash = Buffer.from(user.passwordHash, 'hex');
    if (storedHash.length !== submittedHash.length || !timingSafeEqual(storedHash, submittedHash)) {
      return null;
    }
    return publicUser(user);
  });
}
